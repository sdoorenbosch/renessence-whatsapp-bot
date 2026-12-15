// December 2026: three new facials (Water Lily Hydration Booster, Instant Glow,
// Calm & Restore Barrier Repair) and Stress & Muscle Release for Men (Danny)
// were on the website and in Mindbody, but the bot only knew the Orchid facial
// — and still quoted it at €165 while the website and Mindbody charge €180,
// and told pregnant guests the facial was fine in every trimester (the website
// and Mindbody say week 12 to 36 only). A treatment touches prices, rooms,
// slot times, the pay-first set and the menu; these tests pin all of them.

const { fakeDb } = require('./helpers/fake-settings-db');

jest.mock('stripe', () => jest.fn().mockImplementation(() => ({
  checkout: { sessions: { create: jest.fn(), expire: jest.fn() } },
  webhooks: { constructEvent: jest.fn() },
})));
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/whatsapp.service', () => ({
  sendText: jest.fn(), sendButtons: jest.fn(), sendList: jest.fn(), sendCTAButton: jest.fn(),
}));
jest.mock('../src/services/email.service', () => ({}));
jest.mock('../src/services/gift-card-check.service', () => ({}));
const mockDb = {
  ...fakeDb(),
  getActivePayFirstHolds: jest.fn().mockResolvedValue([]),
  getPendingStripeSessionByAppointment: jest.fn().mockResolvedValue(null),
  logMessage: jest.fn(), logError: jest.fn().mockResolvedValue(true),
  query: jest.fn().mockResolvedValue({ rows: [] }),
};
jest.mock('../src/data/database', () => mockDb);

const settings = require('../src/services/settings.service');
const catalog = require('../src/services/dynamic-catalog.service');
const { PRICE_MAP, requiresOnlinePayment } = require('../src/services/payment.service');
const { RESOURCE_MAP } = require('../src/services/mindbody.service');
const { SERVICE_SLOT_TIMES, SERVICE_DURATIONS } = require('../src/config/slot-times');
const payFirst = require('../src/config/pay-first');
const { BOOKABLE_PRICE_IDS, SERVICE_NAMES } = require('../src/config/prices');
const { TREATMENTS } = require('../src/config/treatments');
const { decodeInput } = require('../src/agents/input-decoder');
const { buildSystemPrompt } = require('../src/agents/system-prompt');

const FACIALS = { 113: 16500, 115: 16500, 114: 16500, 41: 18000 };
const MEN = 118;
const NEW_IDS = [113, 115, 114, 41, MEN];

const prompt = () => buildSystemPrompt('31611111111', 'Alice');
const section = (p, from, to) => p.slice(p.indexOf(from), p.indexOf(to, p.indexOf(from)));

beforeEach(async () => { await settings.load(); });

describe('prices as on the website and in Mindbody', () => {
  test.each(Object.entries(FACIALS))('facial %s costs %i cents', (id, cents) => {
    expect(PRICE_MAP[id]).toBe(cents);
  });
  test('Stress & Muscle Release for Men costs €130', () => {
    expect(PRICE_MAP[MEN]).toBe(13000);
  });
  test('the team can change all of them in the dashboard', () => {
    for (const id of NEW_IDS) expect(BOOKABLE_PRICE_IDS).toContain(id);
  });
});

describe('every new treatment can be booked like the other therapist treatments', () => {
  test.each(NEW_IDS)('session type %i: paid first, has rooms, times, a name and a pause switch', (id) => {
    expect(payFirst.isPayFirst(id)).toBe(true);
    expect(requiresOnlinePayment(id)).toBe(true);
    expect(payFirst.PAY_FIRST_SERVICE_NAMES[id]).toBeTruthy();
    expect(payFirst.ROOM_BLOCK_MINUTES[id]).toBe(70); // Mindbody's own block for these
    expect(RESOURCE_MAP[id].length).toBeGreaterThan(0);
    expect(SERVICE_SLOT_TIMES[id].length).toBeGreaterThan(0);
    expect(SERVICE_DURATIONS[id]).toBe(60);
    expect(SERVICE_NAMES[id]).toBeTruthy();
    expect(TREATMENTS.some(t => t.ids.includes(id))).toBe(true);
  });

  test('the men\'s treatment uses the same rooms as Danny\'s Nervous System Reset', () => {
    expect(RESOURCE_MAP[MEN]).toEqual(RESOURCE_MAP[45]);
  });
});

describe('the WhatsApp menu', () => {
  const rows = () => catalog.buildCategoryWhatsAppSections(catalog.getCatalog(), 'Treatments').flatMap(s => s.rows);

  test('one Facials row opens a list of all four facials, priced from PRICE_MAP', () => {
    expect(rows().find(r => r.id === 'svc_facials')).toEqual({
      id: 'svc_facials', title: 'Facials', description: '€165–180 · 60 min · Hydration · Glow · Calm · Orchid',
    });
    const decoded = decodeInput(null, { id: 'svc_facials', title: 'Facials' });
    for (const id of ['svc_113', 'svc_115', 'svc_114', 'svc_41']) expect(decoded).toContain(`id:${id}`);
    expect(decoded).toContain('€180 · 60 min · botanical anti-ageing');
  });

  test('every facial and the men\'s treatment fits WhatsApp\'s list limits', () => {
    const subs = [
      ...catalog.getCatalog().byGroupId.svc_facials.subOptions,
      catalog.getCatalog().byGroupId.svc_massages.subOptions.find(s => s.id === 'svc_118'),
    ];
    expect(subs).toHaveLength(5);
    for (const s of subs) {
      expect(s.label.length).toBeLessThanOrEqual(24);
      expect(s.desc.length).toBeLessThanOrEqual(72);
    }
  });

  test('tapping a facial or the men\'s treatment goes straight to its session type', () => {
    expect(decodeInput(null, { id: 'svc_113' })).toMatch(/\[sessionTypeIds=113\]/);
    expect(decodeInput(null, { id: 'svc_115' })).toMatch(/\[sessionTypeIds=115\]/);
    expect(decodeInput(null, { id: 'svc_114' })).toMatch(/\[sessionTypeIds=114\]/);
    expect(decodeInput(null, { id: 'svc_118' })).toMatch(/\[sessionTypeIds=118\]/);
  });

  test('an old "Renewal Facial" tap from before December still books the Orchid facial', () => {
    expect(decodeInput(null, { id: 'svc_41', title: 'Renewal Facial' })).toMatch(/\[sessionTypeIds=41\]/);
  });

  test('the first list stays within WhatsApp\'s 10 rows', () => {
    const all = ['Tech Treatments', 'Treatments', 'Classes']
      .flatMap(c => catalog.buildCategoryWhatsAppSections(catalog.getCatalog(), c)).flatMap(s => s.rows);
    expect(all.length).toBeLessThanOrEqual(10);
  });

  test('the prompt shows the facials list and the men\'s treatment under Massages', () => {
    const step2 = section(prompt(), '2. When a parent group is selected', '3. When the final variant is chosen');
    expect(step2).toMatch(/"id":"svc_113","title":"Water Lily Hydration"/);
    expect(step2).toMatch(/"id":"svc_41","title":"Orchid Stem Cell Renewal","description":"€180/);
    expect(step2).toMatch(/"id":"svc_118","title":"Stress & Muscle Release","description":"€130 · 60 min/);
  });
});

describe('what the bot tells guests', () => {
  test('pregnancy: facials only from week 12 up to and including week 36', () => {
    const p = prompt();
    expect(p).toMatch(/Pregnancy: only from week 12 up to and including week 36/);
    expect(p).not.toMatch(/alle trimesters/);
    expect(p).not.toMatch(/Geschikt tijdens zwangerschap\./);
  });

  test('the knowledge base quotes each facial at today\'s price', () => {
    const p = prompt();
    expect(p).toContain('"Orchid Stem Cell Renewal Facial 60 min":"EUR 180"');
    expect(p).toContain('"Orchid Stem Cell Renewal Facial":"EUR 180 —');
    expect(p).toContain('"Water Lily Hydration Booster 60 min":"EUR 165"');
    expect(p).toContain('"stress_muscle_release_men":{"60 min":"EUR 130"}');
    expect(p).not.toMatch(/Orchid[^"]*":"Vanaf EUR 165"/);
  });

  test('the Radiance Package is known, with what it holds', () => {
    expect(prompt()).toMatch(/Radiance Package[\s\S]{0,120}€460/);
  });

  test('the men\'s treatment is never mixed up with the Nervous System Reset', () => {
    expect(prompt()).toMatch(/It is a DIFFERENT treatment from the Nervous System Reset/);
  });
});
