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

function localDay(now) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const isActive = (j, now = new Date()) => !!j.launchFrom && localDay(now) >= j.launchFrom;
const needsOxygen = (j) => j.steps.some(s => s.oxygen);

/** Regular prices minus the journey discount, in cents. */
function journeyPriceCents(steps) {
  const regular = steps.reduce((sum, s) => sum + priceOf(s.sessionTypeId || OXYGEN_30.lying), 0);
  return Math.round(regular * (1 - JOURNEY_DISCOUNT));
}

function regularPriceCents(steps) {
  return steps.reduce((sum, s) => sum + priceOf(s.sessionTypeId || OXYGEN_30.lying), 0);
}

/** The journey with concrete steps (Oxygen as lying/seated) and its price. */
function resolve(j, { oxygen } = {}) {
  const steps = j.steps.map(s => (s.oxygen ? { sessionTypeId: OXYGEN_30[oxygen] || null, label: s.label } : { ...s }));
  return { ...j, description: DESCRIPTIONS[j.id], steps, priceCents: journeyPriceCents(j.steps), regularCents: regularPriceCents(j.steps), needsOxygen: needsOxygen(j), oxygen: needsOxygen(j) ? (OXYGEN_30[oxygen] ? oxygen : null) : null };
}

function activeJourneys(now = new Date()) {
  return JOURNEYS.filter(j => isActive(j, now)).map(j => resolve(j));
}

/** The journey for id + variant (+ oxygen position), or null when unknown or not (yet) offered. */
function getJourney(id, variant, { oxygen, now = new Date() } = {}) {
  const j = JOURNEYS.find(x => x.id === id && x.variant === variant);
  return j && isActive(j, now) ? resolve(j, { oxygen }) : null;
}

module.exports = { JOURNEYS, MIN_GAP_MINUTES, MAX_GAP_MINUTES, JOURNEY_DISCOUNT, OXYGEN_30, activeJourneys, getJourney, journeyPriceCents };
