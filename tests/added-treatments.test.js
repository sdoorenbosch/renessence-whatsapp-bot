// Treatments the team adds in the dashboard (Bot content → Treatments → Add
// treatment). Until Dec 2026 a new treatment was a code change in ten places;
// the three new facials and Stress & Muscle Release for Men waited on a
// developer while they were already on the website. An added treatment must be
// priced, timed, roomed and paid exactly like a built-in one, and a draft must
// never be checkable or bookable by a guest.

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
jest.mock('../src/services/mindbody.service', () => ({
  getBookableItems: jest.fn(),
  getClasses: jest.fn(),
  getClientByPhone: jest.fn(),
  addAppointment: jest.fn(),
  addClientToClass: jest.fn(),
  getRoomOccupancy: jest.fn().mockResolvedValue({ known: true, busy: new Map() }),
  getAllSessionTypes: jest.fn(),
  getPricingOptions: jest.fn(),
  getAppointmentsBetween: jest.fn(),
  getResources: jest.fn(),
  RESOURCE_MAP: {},
}));
const mockDb = {
  ...fakeDb(),
  getActivePayFirstHolds: jest.fn().mockResolvedValue([]),
  getPendingStripeSessionByAppointment: jest.fn().mockResolvedValue(null),
  logMessage: jest.fn(), logError: jest.fn().mockResolvedValue(true),
  query: jest.fn().mockResolvedValue({ rows: [] }),
};
jest.mock('../src/data/database', () => mockDb);

const mindbody = require('../src/services/mindbody.service');
const conversations = require('../src/services/conversation.service');
const settings = require('../src/services/settings.service');
const catalog = require('../src/services/dynamic-catalog.service');
const added = require('../src/services/added-treatments.service');
const payment = require('../src/services/payment.service');
const slotTimes = require('../src/config/slot-times');
const payFirst = require('../src/config/pay-first');
const { SERVICE_NAMES } = require('../src/config/prices');
const { buildSystemPrompt } = require('../src/agents/system-prompt');
const { toolCheckAvailability, toolBookAppointment } = require('../src/agents/tool-implementations');

const PHONE = '31655555556';
const by = 'Fabiana';
const BROW = 124;

const brow = (over = {}) => ({
  id: BROW, mindbodyName: 'Brow Lift, Shape & Tint', name: 'Brow Lift & Tint', note: 'with Bo',
  priceCents: 6500, minutes: 45, blockMinutes: 55, menu: 'group', groupName: 'Beauty',
  payment: 'desk', rooms: [30], times: 'therapist', fixedTimes: [], days: [],
  about: 'A brow lift with shaping and tint by our beauty therapist Bo.', notFor: 'Not during pregnancy.',
  live: true, paused: false, ...over,
});
const saveItems = (items) => settings.save('added_treatments', { items }, { by });
const slotDay = (day, id) => ({ StartDateTime: `${day}T09:00:00`, EndDateTime: `${day}T19:00:00`, Staff: { Id: 7, Name: 'Bo' }, SessionType: { Id: id } });
const prompt = () => buildSystemPrompt('31611111111', 'Alice');

beforeEach(async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-14T08:00:00'));
  jest.clearAllMocks();
  conversations.clear(PHONE);
  mockDb.rows.length = 0;
  await settings.load();
});
afterEach(async () => {
  await saveItems([]);
  jest.useRealTimers();
});

describe('saving', () => {
  test('a complete treatment is accepted', async () => {
    expect((await saveItems([brow()])).ok).toBe(true);
    expect(settings.get('added_treatments').items[0]).toMatchObject({ id: BROW, priceCents: 6500, groupName: 'Beauty' });
  });

  test('a treatment the bot already has is refused', async () => {
    const r = await saveItems([brow({ id: 113 })]);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/already in the bot/);
  });

  test('WhatsApp limits: menu name ≤24, note fits after the price', async () => {
    expect((await saveItems([brow({ name: 'Brow Lift, Shape and Tint by Bo' })])).error).toMatch(/24 characters/);
    expect((await saveItems([brow({ note: 'x'.repeat(60) })])).error).toMatch(/59 characters/);
  });

  test('the first WhatsApp list can not go over 10 rows', async () => {
    const rows = [201, 202, 203, 204, 205, 206].map(id => brow({ id, menu: 'row', name: `Treatment ${id}` }));
    const r = await saveItems(rows);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/at most 10/);
  });

  test('paid online first needs a room, also when saved without the wizard', async () => {
    expect((await saveItems([brow({ payment: 'first', rooms: [] })])).error).toMatch(/at least one room/);
  });

  test('price in whole euros, Mindbody time at least the treatment', async () => {
    expect((await saveItems([brow({ priceCents: 6550 })])).error).toMatch(/whole euros/);
    expect((await saveItems([brow({ blockMinutes: 30 })])).error).toMatch(/at least/);
  });
});

describe('a live added treatment', () => {
  beforeEach(async () => { expect((await saveItems([brow()])).ok).toBe(true); });

  test('is priced, named, timed and roomed like a built-in one', () => {
    expect(payment.PRICE_MAP[BROW]).toBe(6500);
    expect(SERVICE_NAMES[BROW]).toBe('Brow Lift & Tint');
    expect(mindbody.RESOURCE_MAP[BROW]).toEqual([30]);
    expect(slotTimes.SERVICE_DURATIONS[BROW]).toBe(45);
    expect(slotTimes.BOOKING_BLOCK_MINUTES[BROW]).toBe(55);
    expect(slotTimes.SERVICE_SLOT_TIMES[BROW]).toContain('10:00');
    // Paid at reception: never charged online.
    expect(payment.PAY_ONLINE_SERVICES.has(BROW)).toBe(false);
    expect(payFirst.PAY_FIRST_SERVICES.has(BROW)).toBe(false);
  });

  test('shows in the menu as a "Beauty" group, and the bot knows what it is', () => {
    const grp = catalog.getCatalog().byGroupId.svc_grp_beauty;
    expect(grp.subOptions.map(s => s.id)).toEqual([`svc_${BROW}`]);
    expect(grp.subOptions[0].desc).toMatch(/€65 · 45 min · with Bo/);
    expect(catalog.getCatalog().bySessionTypeId[BROW]).toBeTruthy();
    const p = prompt();
    expect(p).toMatch(/## Treatments added by the team/);
    expect(p).toMatch(/Brow Lift & Tint\*\* \(session type 124\): €65, 45 min, booked straight away and paid at reception\. A brow lift/);
  });

  test('can be checked like any treatment', async () => {
    mindbody.getBookableItems.mockResolvedValue([slotDay('2026-12-16', BROW)]);
    const avail = await toolCheckAvailability(PHONE, { session_type_ids: [BROW], start_date: '2026-12-16', end_date: '2026-12-16' });
    expect(avail.error).toBeUndefined();
    expect(avail.slots.length).toBeGreaterThan(0);
    expect(avail.slots[0].serviceName).toBe('Brow Lift & Tint');
  });

  test('pay first: registered as pay-first and online-paid; taken out again when removed', async () => {
    await saveItems([brow({ payment: 'first' })]);
    expect(payFirst.PAY_FIRST_SERVICES.has(BROW)).toBe(true);
    expect(payFirst.ROOM_BLOCK_MINUTES[BROW]).toBe(55);
    expect(payment.PAY_ONLINE_SERVICES.has(BROW)).toBe(true);
    await saveItems([]);
    expect(payFirst.PAY_FIRST_SERVICES.has(BROW)).toBe(false);
    expect(payment.PAY_ONLINE_SERVICES.has(BROW)).toBe(false);
    expect(payment.PRICE_MAP[BROW]).toBeUndefined();
    expect(catalog.getCatalog().bySessionTypeId[BROW]).toBeUndefined();
  });

  test('under Facials it is one more row of the facials list', async () => {
    await saveItems([brow({ menu: 'facials', name: 'Gold Facial' })]);
    expect(catalog.getCatalog().byGroupId.svc_facials.subOptions.map(s => s.id)).toContain(`svc_${BROW}`);
  });

  test('day rule: only the chosen weekday is offered', async () => {
    await saveItems([brow({ days: [3] })]); // Wednesdays
    mindbody.getBookableItems.mockResolvedValue([slotDay('2026-12-15', BROW), slotDay('2026-12-16', BROW)]);
    const avail = await toolCheckAvailability(PHONE, { session_type_ids: [BROW], start_date: '2026-12-15', end_date: '2026-12-16' });
    expect(new Set(avail.slots.map(s => s.dateTime.slice(0, 10)))).toEqual(new Set(['2026-12-16']));
  });
});

describe('a draft (not live yet)', () => {
  beforeEach(async () => { expect((await saveItems([brow({ live: false })])).ok).toBe(true); });

  test('can not be checked or booked by a guest and is not in the menu or prompt', async () => {
    const avail = await toolCheckAvailability(PHONE, { session_type_ids: [BROW], start_date: '2026-12-16', end_date: '2026-12-16' });
    expect(avail.error).toBe('service_paused');
    const book = await toolBookAppointment(PHONE, { session_type_id: BROW, start_date_time: '2026-12-16T10:00:00', client_name: 'Ann Smit', client_email: 'ann@guest.fixture' });
    expect(book.error).toBe('service_paused');
    expect(mindbody.getBookableItems).not.toHaveBeenCalled();
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
    expect(catalog.getCatalog().bySessionTypeId[BROW]).toBeUndefined();
    expect(prompt()).not.toMatch(/Treatments added by the team/);
  });

  test('a scheduled go-live switches it on at that time', async () => {
    const r = await settings.save('added_treatments', { items: [brow()] }, { by, effectiveFrom: '2026-12-15T09:00:00' });
    expect(r.ok).toBe(true);
    expect(settings.pausedTreatment(BROW)).toBeTruthy();
    jest.setSystemTime(new Date('2026-12-15T09:01:00'));
    expect(settings.pausedTreatment(BROW)).toBeNull();
  });
});

describe('the dashboard check', () => {
  test('runs the bot\'s own availability on an unsaved draft, then leaves nothing behind', async () => {
    mindbody.getBookableItems.mockResolvedValue([slotDay('2026-12-16', BROW)]);
    const r = await added.check(brow({ live: false }));
    expect(r.ok).toBe(true);
    expect(r.totalSlots).toBeGreaterThan(0);
    expect(r.examples[0].label).toMatch(/16 December/);
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
    // Gone again: the draft was never saved.
    expect(payment.PRICE_MAP[BROW]).toBeUndefined();
    expect(settings.pausedTreatment(BROW)).toBeNull();
    expect(conversations.get(`dashboard_check_${BROW}`)).toBeFalsy();
  });

  test('says what is wrong: no free time; a pay-first treatment without rooms is refused', async () => {
    mindbody.getBookableItems.mockResolvedValue([]);
    const r = await added.check(brow());
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/no free time/);
    const noRoom = await added.check(brow({ payment: 'first', rooms: [] }));
    expect(noRoom.problems.join(' ')).toMatch(/at least one room/);
  });

  test('an invalid draft is not checked', async () => {
    const r = await added.check(brow({ id: 41 }));
    expect(r.ok).toBe(false);
    expect(mindbody.getBookableItems).not.toHaveBeenCalled();
  });

  test('a guest can not reach the draft while it is being checked', async () => {
    let release;
    mindbody.getBookableItems.mockImplementationOnce(() => new Promise(res => { release = () => res([slotDay('2026-12-16', BROW)]); }));
    const running = added.check(brow({ live: false }));
    await Promise.resolve(); await Promise.resolve();
    await jest.advanceTimersByTimeAsync(0);
    expect(settings.pausedTreatment(BROW)).toBeTruthy();
    release();
    await running;
    expect(settings.pausedTreatment(BROW)).toBeNull();
  });
});

describe('Mindbody candidates', () => {
  test('lists appointment types the bot lacks, with price, rooms and therapists from history', async () => {
    mindbody.getAllSessionTypes.mockResolvedValue([
      { Id: 113, Name: 'Water Lily Hydration Facial', Type: 'Appointment', DefaultTimeLength: 70 },
      { Id: BROW, Name: 'Brow Lift, Shape & Tint', Type: 'Appointment', DefaultTimeLength: 55, OnlineDescription: '<p>Lift &amp; tint</p>' },
      { Id: 77, Name: 'Yoga', Type: 'Class' },
    ]);
    mindbody.getPricingOptions.mockResolvedValue([{ Name: 'Brow Lift, Shape & Tint', Price: 70 }]);
    mindbody.getAppointmentsBetween.mockResolvedValue([
      { SessionTypeId: BROW, Staff: { FirstName: 'Bo' }, Resources: [{ Id: 30, Name: 'Innovative Room' }], StartDateTime: '2026-12-01T10:00:00', EndDateTime: '2026-12-01T10:55:00' },
    ]);
    mindbody.getResources.mockResolvedValue([{ Id: 30, Name: 'Innovative Room' }, { Id: 3, Name: 'TR1' }]);
    const { candidates: list, rooms } = await added.candidates({ fresh: true });
    expect(rooms).toEqual([{ id: 30, name: 'Innovative Room' }, { id: 3, name: 'TR1' }]);
    expect(list.map(c => c.id)).toEqual([BROW]);
    expect(list[0]).toMatchObject({ bookedRecently: 1, priceEuros: 70, blockMinutes: 55, description: 'Lift & tint', staff: [{ name: 'Bo', count: 1 }], rooms: [{ id: 30, name: 'Innovative Room', count: 1 }] });
  });
});
