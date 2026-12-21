/**
 * Journeys — fixed sequences of treatments that are booked and paid as ONE
 * order (Robin/Femke, Nov–Dec 2026). The bot only offers complete schedules in
 * which every step is free and the wait between steps stays within
 * MIN/MAX_GAP_MINUTES; the planner (journey-planner.service.js) enforces it in
 * code, so the model never combines times itself.
 *
 * Price: no package prices — a journey is its treatments' regular prices minus
 * JOURNEY_DISCOUNT (team, 1 Dec 2026: one price structure, never stacked with
 * other discounts). Computed from PRICE_MAP, so a price change follows by itself.
 *
 * A journey is offered only from launchFrom (YYYY-MM-DD, server clock) — the
 * offering.js pattern, so a launch needs no redeploy on the day. null = not
 * offered yet. RECONNECT (duo) is not here: duo journeys go to the team.
 */
// Read lazily: some tests mock payment.service without PRICE_MAP.
const priceOf = (id) => (require('../services/payment.service').PRICE_MAP || {})[id] || 0;

// Waiting time between the end of one step's room block (shower and changing
// included) and the next step's journey time (Femke). Inclusive.
const MIN_GAP_MINUTES = 15;
const MAX_GAP_MINUTES = 45;

const JOURNEY_DISCOUNT = 0.10;

// Hyperbaric Oxygen Hydroxy 30 min: the guest chooses lying or seated.
const OXYGEN_30 = { lying: 71, seated: 92 };
const OXYGEN = { oxygen: true, label: 'Oxygen Hydroxy' };

const DESCRIPTIONS = {
  recover: 'A targeted combination of treatments designed to support physical recovery, release muscle tension and promote deep relaxation and better sleep.',
  radiance: 'A journey designed to stimulate circulation, support lymphatic flow and enhance your skin\'s natural radiance.',
};

const JOURNEYS = [
  {
    id: 'recover', variant: 'full', name: 'RECOVER',
    steps: [OXYGEN, { sessionTypeId: 65, label: 'Infrared Sauna' }, { sessionTypeId: 58, label: 'Float' }],
    launchFrom: '2026-12-15',
  },
  {
    id: 'recover', variant: 'short', name: 'RECOVER Short',
    steps: [{ sessionTypeId: 65, label: 'Infrared Sauna' }, { sessionTypeId: 58, label: 'Float' }],
    launchFrom: '2026-12-15',
  },
  {
    id: 'radiance', variant: 'full', name: 'RADIANCE',
    steps: [OXYGEN, { sessionTypeId: 64, label: 'Red Light Therapy' }, { sessionTypeId: 37, label: 'Lymphatic Drainage' }],
    launchFrom: '2026-12-15',
  },
  {
    id: 'radiance', variant: 'short', name: 'RADIANCE Short',
    steps: [OXYGEN, { sessionTypeId: 64, label: 'Red Light Therapy' }, { sessionTypeId: 80, label: 'Hydrowave' }],
    launchFrom: '2026-12-15',
  },
];

/*
 * Sauna + Massage (marketing, Dec 2026): when a guest books a massage, the bot
 * suggests a sauna BEFOREHAND — the heat loosens the muscles first. Always
 * sauna first, never after (Sam: "not convenient after"). Booked as a journey
 * so the server times the sauna 15–45 min before the massage and it is one
 * payment; an order like this would otherwise hit the €150 team rule.
 * Regular prices, no discount (Sam). Hidden: not in the combinations list —
 * only offered as the tip at the massage confirmation. Prenatal is left out on
 * purpose: no sauna heat in pregnancy.
 */
const SAUNA_BEFORE_MASSAGE = { ir: { sessionTypeId: 65, label: 'Infrared Sauna' }, fin: { sessionTypeId: 87, label: 'Finnish Sauna' } };
const MASSAGES_WITH_SAUNA_TIP = { 31: 'Tailored Massage 60 min', 32: 'Tailored Massage 80 min', 37: 'Lymphatic Drainage 60 min', 38: 'Lymphatic Drainage 80 min' };
const SAUNA_MASSAGE_LAUNCH = '2026-12-21';
for (const [sauna, step] of Object.entries(SAUNA_BEFORE_MASSAGE)) {
  for (const [massageId, massageLabel] of Object.entries(MASSAGES_WITH_SAUNA_TIP)) {
    JOURNEYS.push({
      id: 'saunamassage', variant: `${sauna}${massageId}`, name: `${step.label} + ${massageLabel}`,
      steps: [{ ...step }, { sessionTypeId: Number(massageId), label: massageLabel }],
      discount: 0, hidden: true, launchFrom: SAUNA_MASSAGE_LAUNCH,
    });
  }
}
const SAUNA_MASSAGE_VARIANTS = JOURNEYS.filter(j => j.id === 'saunamassage').map(j => j.variant);

function localDay(now) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const isActive = (j, now = new Date()) => !!j.launchFrom && localDay(now) >= j.launchFrom;
const needsOxygen = (j) => j.steps.some(s => s.oxygen);

/** Regular prices minus the journey discount (10% unless the journey says otherwise), in cents. */
function journeyPriceCents(steps, discount = JOURNEY_DISCOUNT) {
  const regular = steps.reduce((sum, s) => sum + priceOf(s.sessionTypeId || OXYGEN_30.lying), 0);
  return Math.round(regular * (1 - discount));
}

const discountOf = (j) => (typeof j.discount === 'number' ? j.discount : JOURNEY_DISCOUNT);

function regularPriceCents(steps) {
  return steps.reduce((sum, s) => sum + priceOf(s.sessionTypeId || OXYGEN_30.lying), 0);
}

/** The journey with concrete steps (Oxygen as lying/seated) and its price. */
function resolve(j, { oxygen } = {}) {
  const steps = j.steps.map(s => (s.oxygen ? { sessionTypeId: OXYGEN_30[oxygen] || null, label: s.label } : { ...s }));
  return { ...j, description: DESCRIPTIONS[j.id], steps, discount: discountOf(j), priceCents: journeyPriceCents(j.steps, discountOf(j)), regularCents: regularPriceCents(j.steps), needsOxygen: needsOxygen(j), oxygen: needsOxygen(j) ? (OXYGEN_30[oxygen] ? oxygen : null) : null };
}

/** The combinations shown in the list and the prompt (hidden ones are only offered as a tip). */
function activeJourneys(now = new Date()) {
  return JOURNEYS.filter(j => isActive(j, now) && !j.hidden).map(j => resolve(j));
}

/** Is the sauna-before-massage tip on (launched) for this massage session type? */
function saunaTipFor(massageSessionTypeId, now = new Date()) {
  return !!MASSAGES_WITH_SAUNA_TIP[Number(massageSessionTypeId)]
    && JOURNEYS.some(j => j.id === 'saunamassage' && isActive(j, now));
}

/** The journey for id + variant (+ oxygen position), or null when unknown or not (yet) offered. */
function getJourney(id, variant, { oxygen, now = new Date() } = {}) {
  const j = JOURNEYS.find(x => x.id === id && x.variant === variant);
  return j && isActive(j, now) ? resolve(j, { oxygen }) : null;
}

module.exports = { JOURNEYS, MIN_GAP_MINUTES, MAX_GAP_MINUTES, JOURNEY_DISCOUNT, OXYGEN_30, SAUNA_BEFORE_MASSAGE, MASSAGES_WITH_SAUNA_TIP, SAUNA_MASSAGE_VARIANTS, activeJourneys, getJourney, journeyPriceCents, saunaTipFor };
