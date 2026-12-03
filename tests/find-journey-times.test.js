// find_journey_times: the server, not the model, builds complete journey
// schedules from real availability and remembers exactly what it offered.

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
  for (const j of actual.JOURNEYS) if (!(j.id === 'radiance' && j.variant === 'short')) j.launchFrom = '2026-01-01';
  return actual;
});

const mindbody = require('../src/services/mindbody.service');
const db = require('../src/data/database');
const conversations = require('../src/services/conversation.service');
const { toolFindJourneyTimes } = require('../src/agents/tool-implementations');

process.env.WHATSAPP_BUSINESS_NUMBER = '+31 20 000 0000';
const PHONE = '31655555555';
const IR = 65, FLOAT = 58, OXY_SEATED = 92, RED = 64, LYMPH = 37;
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
  conversations.addMessage(PHONE, 'user', 'RECOVER op dinsdag graag');
});
afterEach(() => jest.useRealTimers());

test('returns itineraries and records offeredJourneys', async () => {
  // IR 09:20 (ends 09:50) → Float 10:15: 25 minutes of waiting.
  availability({ [IR]: [win(DAY1, IR, '09:00', '10:00')], [FLOAT]: [win(DAY1, FLOAT, '10:00', '12:00')] });
  const r = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY1 });
  expect(r.name).toBe('RECOVER Short');
  expect(r.price).toBe('€103.50');
  expect(r.regular_price).toBe('€115');
  expect(r.itineraries).toEqual([
    { id: 'jrn_recover_short_20261201_0920_1015', steps: [{ label: 'Infrared Sauna', time: '09:20' }, { label: 'Float', time: '10:15' }], waitMinutes: [25] },
  ]);
  const offered = conversations.get(PHONE).offeredJourneys;
  expect(offered).toHaveLength(1);
  expect(offered[0]).toMatchObject({ id: 'jrn_recover_short_20261201_0920_1015', journeyId: 'recover', variant: 'short', date: DAY1 });
  expect(offered[0].steps.map(s => s.dateTime)).toEqual([`${DAY1}T09:20:00`, `${DAY1}T10:15:00`]);
});

test('no itinerary that day → next_available_date is the first later day with one', async () => {
  availability({
    [IR]: [win(DAY2, IR, '09:00', '10:00')],
    [FLOAT]: [win(DAY1, FLOAT, '10:00', '12:00'), win(DAY2, FLOAT, '10:00', '12:00')],
  });
  const r = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY1 });
  expect(r.no_availability).toBe(true);
  expect(r.next_available_date).toBe(DAY2);
  expect(r.itineraries.map(i => i.id)).toEqual(['jrn_recover_short_20261202_0920_1015']);
  expect(conversations.get(PHONE).offeredJourneys[0].date).toBe(DAY2);
});

test('gaps outside 15–45 minutes are never offered', async () => {
  // IR 09:20 ends 09:50; the only float is 11:45 (gap 115).
  availability({ [IR]: [win(DAY1, IR, '09:00', '10:00')], [FLOAT]: [win(DAY1, FLOAT, '11:30', '13:30')] });
  const r = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY1 });
  expect(r.no_availability).toBe(true);
  expect(r.next_available_date).toBeUndefined();
  expect(conversations.get(PHONE)?.offeredJourneys || []).toEqual([]);
});

test('inactive journey → journey_not_available', async () => {
  const r = await toolFindJourneyTimes(PHONE, { journey_id: 'radiance', variant: 'short', oxygen: 'seated', date: DAY1 });
  expect(r.error).toBe('journey_not_available');
  expect(mindbody.getBookableItems).not.toHaveBeenCalled();
});

test('offeredJourneys is persisted with the guard state', async () => {
  availability({ [IR]: [win(DAY1, IR, '09:00', '10:00')], [FLOAT]: [win(DAY1, FLOAT, '10:00', '12:00')] });
  await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY1 });
  const saved = db.saveConversationState.mock.calls.at(-1)[1];
  expect(saved.offeredJourneys.map(o => o.id)).toEqual(['jrn_recover_short_20261201_0920_1015']);
});

test('the same times on two days get different itinerary ids (a Friday tap never books Saturday)', async () => {
  availability({
    [IR]: [win(DAY1, IR, '09:00', '10:00'), win(DAY2, IR, '09:00', '10:00')],
    [FLOAT]: [win(DAY1, FLOAT, '10:00', '12:00'), win(DAY2, FLOAT, '10:00', '12:00')],
  });
  const a = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY1 });
  const b = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY2 });
  expect(a.itineraries[0].id).not.toBe(b.itineraries[0].id);
  const offered = conversations.get(PHONE).offeredJourneys;
  expect(offered.find(o => o.id === a.itineraries[0].id).date).toBe(DAY1);
  expect(offered.find(o => o.id === b.itineraries[0].id).date).toBe(DAY2);
});

describe('RADIANCE: Oxygen position, therapist on request, web chat', () => {
  // Oxygen seated 09:00 (block 35 → 09:35) → Red Light 09:55 (block 20 → 10:15) → massage 10:40.
  const radianceDay = (extraMassage = []) => availability({
    [OXY_SEATED]: [win(DAY1, OXY_SEATED, '08:50', '09:40')],
    [RED]: [win(DAY1, RED, '09:50', '10:20')],
    [LYMPH]: [win(DAY1, LYMPH, '10:40', '11:45', 5), ...extraMassage],
  });

  test('the Oxygen position must be chosen first', async () => {
    const r = await toolFindJourneyTimes(PHONE, { journey_id: 'radiance', variant: 'full', date: DAY1 });
    expect(r.error).toBe('oxygen_choice_required');
    expect(mindbody.getBookableItems).not.toHaveBeenCalled();
  });

  test('seated Oxygen is searched and named in the itinerary id', async () => {
    radianceDay();
    const r = await toolFindJourneyTimes(PHONE, { journey_id: 'radiance', variant: 'full', oxygen: 'seated', date: DAY1 });
    expect(r.itineraries.map(i => i.id)).toEqual(['jrn_radiance_full_seated_20261201_0900_0955_1040']);
    expect(r.price).toBe('€202.50');
    const offered = conversations.get(PHONE).offeredJourneys[0];
    expect(offered.steps.map(s => s.sessionTypeId)).toEqual([OXY_SEATED, RED, LYMPH]);
    expect(offered.oxygen).toBe('seated');
  });

  test('a therapist the guest asked for: only their massage times, marked as requested', async () => {
    radianceDay([win(DAY1, LYMPH, '10:40', '11:45', 6)]);
    const r = await toolFindJourneyTimes(PHONE, { journey_id: 'radiance', variant: 'full', oxygen: 'seated', date: DAY1, therapist_id: 6 });
    expect(r.itineraries).toHaveLength(1);
    const massage = conversations.get(PHONE).offeredJourneys[0].steps[2];
    expect(massage).toMatchObject({ staffId: 6, staffRequested: true });
  });

  test('web chat: a journey with a massage points to WhatsApp', async () => {
    const WEB = 'web_journey1';
    const r = await toolFindJourneyTimes(WEB, { journey_id: 'radiance', variant: 'full', oxygen: 'seated', date: DAY1 });
    expect(r.error).toBe('whatsapp_only');
    expect(r.message).toMatch(/wa\.me\//);
    expect(mindbody.getBookableItems).not.toHaveBeenCalled();
    conversations.clear(WEB);
    conversations.addMessage(WEB, 'user', 'Tomorrow please');
  });
});

test.each([['not-a-date'], ['2026-11-29'], ['2027-06-01']])('a date the model invents (%s) is refused before Mindbody is asked', async (date) => {
  const r = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date });
  expect(r.error).toBe('invalid_date');
  expect(mindbody.getBookableItems).not.toHaveBeenCalled();
});

describe("the customer names the day first (Sam's test, 3 Dec 2026)", () => {
  test('no day named → nothing is searched, the bot asks the day', async () => {
    conversations.clear(PHONE);
    conversations.addMessage(PHONE, 'user', 'RECOVER Short [journey_id=recover variant=short]');
    const r = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY1 });
    expect(r.error).toBe('ask_day_first');
    expect(r.message).toMatch(/date_today/);
    expect(mindbody.getBookableItems).not.toHaveBeenCalled();
  });

  test.each(['Vandaag', 'volgende vrijdag', 'on the 4/12', 'zaterdag 12 december'])('"%s" counts as a day', async (text) => {
    conversations.clear(PHONE);
    conversations.addMessage(PHONE, 'user', text);
    availability({ [IR]: [win(DAY1, IR, '09:00', '10:00')], [FLOAT]: [win(DAY1, FLOAT, '10:00', '12:00')] });
    const r = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY1 });
    expect(r.error).toBeUndefined();
  });

  test('a day word inside the decoder hint does not count', async () => {
    conversations.clear(PHONE);
    conversations.addMessage(PHONE, 'user', 'RECOVER [next: ASK THE DAY (Today / Other date buttons)]');
    const r = await toolFindJourneyTimes(PHONE, { journey_id: 'recover', variant: 'short', date: DAY1 });
    expect(r.error).toBe('ask_day_first');
  });
});
