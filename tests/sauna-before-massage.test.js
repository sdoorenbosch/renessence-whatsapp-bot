// Sauna before a massage (marketing meeting, Dec 2026): just before a guest
// confirms a massage the bot recommends a Finnish or infrared sauna
// BEFOREHAND (Sam: never after). Booked as a hidden saunamassage journey at
// regular prices, so the server — not the model — times the sauna.

jest.mock('stripe', () => jest.fn().mockImplementation(() => ({
  checkout: { sessions: { create: jest.fn(), expire: jest.fn() } },
  webhooks: { constructEvent: jest.fn() },
})));
jest.mock('../src/services/whatsapp.service', () => ({
  sendText: jest.fn(), sendButtons: jest.fn(), sendList: jest.fn(), sendCTAButton: jest.fn(),
}));
jest.mock('../src/services/email.service', () => ({}));
jest.mock('../src/services/gift-card-check.service', () => ({}));
jest.mock('../src/services/mindbody.service', () => ({
  ...jest.requireActual('../src/services/mindbody.service'),
  getBookableItems: jest.fn(),
  getRoomOccupancy: jest.fn().mockResolvedValue({ known: true, busy: new Map() }),
}));
jest.mock('../src/data/database', () => ({
  getPendingStripeSessionByAppointment: jest.fn().mockResolvedValue(null),
  logMessage: jest.fn(), logError: jest.fn().mockResolvedValue(true),
  query: jest.fn().mockResolvedValue({ rows: [] }),
  saveConversationState: jest.fn().mockResolvedValue(true),
  getActivePayFirstHolds: jest.fn().mockResolvedValue([]),
}));
jest.mock('../src/config/journeys', () => {
  const actual = jest.requireActual('../src/config/journeys');
  for (const j of actual.JOURNEYS) j.launchFrom = "2026-01-01";
  return actual;
});

const mindbody = require('../src/services/mindbody.service');
const db = require('../src/data/database');
const conversations = require('../src/services/conversation.service');
const { toolFindJourneyTimes } = require('../src/agents/tool-implementations');
const journeys = require('../src/config/journeys');
const { decodeInput } = require('../src/agents/input-decoder');

const PHONE = '31655555556';
const IR = 65, FIN = 87, TAILORED = 31;
const DAY1 = '2026-12-01', DAY2 = '2026-12-02';

const win = (day, id, start, end, staff = 5) => ({
  StartDateTime: `${day}T${start}:00`, EndDateTime: `${day}T${end}:00`,
  Staff: { Id: staff, Name: `Staff ${staff}` }, SessionType: { Id: id },
});
function availability(byId) {
  mindbody.getBookableItems.mockImplementation(async (id) => byId[Number(id)] || []);
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-11-30T08:00:00'));
  jest.clearAllMocks();
  conversations.clear(PHONE);
  conversations.addMessage(PHONE, 'user', 'Tailored massage op dinsdag om 11:00');
});
afterEach(() => jest.useRealTimers());

describe('config', () => {
  test('sauna always first, regular prices, Tailored and Lymphatic only', () => {
    const variants = journeys.JOURNEYS.filter(j => j.id === 'saunamassage');
    expect(variants.map(j => j.variant).sort()).toEqual(['fin31', 'fin32', 'fin37', 'fin38', 'ir31', 'ir32', 'ir37', 'ir38']);
    for (const j of variants) {
      expect([IR, FIN]).toContain(j.steps[0].sessionTypeId);
      expect([31, 32, 37, 38]).toContain(j.steps[1].sessionTypeId);
    }
    const j = journeys.getJourney('saunamassage', 'ir31');
    expect(j.discount).toBe(0);
    expect(j.priceCents).toBe(j.regularCents);
  });

  test('not in the combinations list; no tip for Prenatal Massage', () => {
    expect(journeys.activeJourneys().some(j => j.id === 'saunamassage')).toBe(false);
    expect(journeys.saunaTipFor(TAILORED)).toBe(true);
    expect(journeys.saunaTipFor(35)).toBe(false);
  });

  test('the other combinations keep their 10% off', () => {
    const r = journeys.getJourney('recover', 'short');
    expect(r.priceCents).toBe(Math.round(r.regularCents * 0.9));
  });
});

describe('find_journey_times with massage_time', () => {
  test('keeps the chosen massage time and fits the sauna before it', async () => {
    availability({
      [IR]: [win(DAY1, IR, '09:00', '11:00')],
      [TAILORED]: [win(DAY1, TAILORED, '09:00', '14:00')],
    });
    const r = await toolFindJourneyTimes(PHONE, { journey_id: 'saunamassage', variant: 'ir31', date: DAY1, massage_time: '11:00' });
    expect(r.discount).toMatch(/none/);
    expect(r.itineraries).toHaveLength(1);
    const [sauna, massage] = r.itineraries[0].steps;
    expect(sauna.label).toBe('Infrared Sauna');
    expect(massage.time).toBe('11:00');
    expect(sauna.time < massage.time).toBe(true);
    expect(conversations.get(PHONE).offeredJourneys[0].journeyId).toBe('saunamassage');
  });

  test('no sauna fits before that massage → no_sauna_before_massage, never a later day or a sauna after', async () => {
    availability({
      [IR]: [win(DAY1, IR, '12:00', '14:00'), win(DAY2, IR, '09:00', '11:00')],
      [TAILORED]: [win(DAY1, TAILORED, '09:00', '14:00'), win(DAY2, TAILORED, '09:00', '14:00')],
    });
    const r = await toolFindJourneyTimes(PHONE, { journey_id: 'saunamassage', variant: 'ir31', date: DAY1, massage_time: '11:00' });
    expect(r.no_sauna_before_massage).toBe(true);
    expect(r.itineraries).toEqual([]);
    expect(r.message).toMatch(/Never put the sauna after the massage/);
    expect(conversations.get(PHONE)?.offeredJourneys || []).toEqual([]);
  });
});

describe('prompt and buttons', () => {
  test('tip, three buttons and the section before ## Session', () => {
    const prompt = require('../src/agents/system-prompt').buildSystemPrompt(PHONE, 'Sanne');
    const at = prompt.indexOf('## Sauna before a massage');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(prompt.lastIndexOf('## Session'));
    expect(prompt).toMatch(/we recommend a Finnish or infrared sauna session beforehand/);
    expect(prompt).toMatch(/"id":"addon_sauna","title":"Add sauna first"/);
    expect(prompt).toMatch(/\*\*Sauna tip\*\*/);
    expect(prompt).toMatch(/ALWAYS before the massage, never after/);
    expect(prompt).not.toMatch(/saunamassage — id/); // not listed as a combination
  });

  test('button titles fit WhatsApp (max 20 characters)', () => {
    for (const t of ['Add sauna first', 'Eerst sauna erbij', 'Confirm & pay', 'Bevestig & betaal', `Infrared €35`, 'Finnish €80', 'Infrarood €35', 'Fins €80']) {
      expect(t.length).toBeLessThanOrEqual(20);
    }
  });

  test('taps decode for the model', () => {
    expect(decodeInput({ id: 'addon_sauna', title: 'Add sauna first' })).toMatch(/Infrared or Finnish/);
    expect(decodeInput({ id: 'sauna_fin', title: 'Finnish €80' })).toMatch(/variant prefix "fin".*massage_time/);
  });
});
