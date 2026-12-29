// December 2026: the team changed the rules for the Prenatal Massage. The bot
// said "after the first trimester up to week 36"; there is no medical reason to
// stop earlier in an uncomplicated pregnancy. Now: weeks 0-12 not available,
// weeks 13-35 available for an uncomplicated pregnancy, weeks 36-40 only with
// the midwife's approval before the treatment. With complications the guest
// consults the midwife at any stage. The old limit was in five places, so these
// tests also check that none of them still says it.

jest.mock('stripe', () => jest.fn().mockImplementation(() => ({ checkout: { sessions: {} }, webhooks: {} })));

const { buildSystemPrompt } = require('../src/agents/system-prompt');
const kb = require('../src/data/knowledge-base.json');
const services = require('../src/data/services.json');

const prompt = () => buildSystemPrompt('31611111111', 'Alice');
const rules = () => {
  const p = prompt();
  const start = p.indexOf('\n## Prenatal Massage');
  return start < 0 ? '' : p.slice(start, p.indexOf('\n## ', start + 5));
};
const rule = (label) => rules().split('\n').find(line => line.startsWith(`- **${label}`)) || '';

describe('the three periods', () => {
  test('weeks 0-12: not available', () => {
    expect(rule('Weeks 0–12')).toMatch(/not available/);
  });

  test('weeks 13-35: available for an uncomplicated pregnancy, without a midwife condition', () => {
    expect(rule('Weeks 13–35')).toMatch(/available for guests with an uncomplicated pregnancy/);
    expect(rule('Weeks 13–35')).toMatch(/name that condition/);
    expect(rule('Weeks 13–35')).not.toMatch(/midwife/);
  });

  test('weeks 36-40: available only with the midwife\'s approval before the treatment', () => {
    expect(rule('Weeks 36–40')).toMatch(/available, provided the guest has approval from their midwife before the treatment/);
    // The model first told a guest to have it "before you book".
    expect(rule('Weeks 36–40')).toMatch(/before the treatment, not before booking/);
  });
});

test('complications at any stage: the guest consults the midwife first', () => {
  expect(rule('Pregnancy-related complications')).toMatch(/at any stage.*consult their midwife/);
});

test('a guest who books ahead is judged on the day of the massage, not on today', () => {
  expect(rules()).toMatch(/on the day of the massage/);
  // The model answered "39 weeks now, massage in two weeks" with the rule of week 39.
  expect(rules()).toMatch(/39 weeks now and a massage in two weeks = week 41/);
});

test('after week 40 the team has no guideline: the bot does not make one up', () => {
  // The model first gave a guest of 41 weeks the rule of weeks 36-40.
  expect(rule('Week 41 or later')).toMatch(/rule of weeks 36–40 does not apply/);
  expect(rule('Week 41 or later')).toMatch(/Do not say yes or no/);
  expect(rule('Week 41 or later')).toMatch(/our team can confirm/i);
  expect(kb.treatments.pregnancy_overview.suitable).not.toMatch(/vanaf week 36/);
});

describe('no trace of the old limit', () => {
  test('the knowledge base text about the Prenatal Massage', () => {
    const { types, pregnancy } = kb.treatments.traditional.massage;
    expect(types['Prenatal Massage']).not.toMatch(/t\/m week 36|trimester/);
    expect(types['Prenatal Massage']).toMatch(/week 13 t\/m 40.*week 36-40 alleen met vooraf akkoord van de verloskundige/i);
    expect(pregnancy).not.toMatch(/^Alle massages/);
    expect(kb.treatments.pregnancy_overview.suitable).not.toMatch(/Prenatal Massage \([^)]*(trimester|t\/m week 36)/);
  });

  test('the service descriptions copied from Mindbody', () => {
    for (const id of [35, 36]) {
      const { Description } = services.find(s => s.Id === id);
      expect(Description).not.toMatch(/up until 36 weeks|\(12 weeks\)/);
      expect(Description).toMatch(/Weeks 36–40[^<]*midwife/);
    }
  });

  test('the general "ask your doctor and contact us first" answers leave the Prenatal Massage out', () => {
    for (const text of [kb.policies.pregnancy, kb.faq.pregnancy, kb.treatments.pregnancy_overview.advice]) {
      expect(text).toMatch(/Prenatal Massage/);
    }
  });
});

test('the pregnancy rules of the other treatments are unchanged', () => {
  expect(prompt()).toMatch(/Pregnancy: only from week 12 up to and including week 36/);
  expect(kb.treatments.tech.sensory_deprivation_float.pregnancy).toBe('Geschikt van week 12 tot week 36.');
  expect(kb.treatments.traditional.facial.suitable_for).toMatch(/alleen van week 12 tot en met week 36/);
  expect(kb.treatments.pregnancy_overview.not_suitable).toBe('Infrared Sauna, Oxygen Hydroxy, IV Drips');
});
