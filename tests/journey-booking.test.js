// book_journey: one Confirm tap books the room steps in Mindbody straight away,
// holds the therapist step as a pay-first row (booked only after payment) and
// creates ONE payment link for the journey price. A step that can't be booked
// undoes the others — a half journey never exists before payment.

jest.mock('stripe', () => jest.fn().mockImplementation(() => ({
  checkout: { sessions: { create: jest.fn(), expire: jest.fn(), retrieve: jest.fn() } },
  webhooks: { constructEvent: jest.fn() },
})));
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/whatsapp.service', () => ({
  sendText: jest.fn().mockResolvedValue({}), sendButtons: jest.fn().mockResolvedValue({}),
  sendList: jest.fn().mockResolvedValue({}), sendCTAButton: jest.fn().mockResolvedValue({}),
}));
jest.mock('../src/services/email.service', () => ({
  sendEscalationEmail: jest.fn().mockResolvedValue({}), sendBookingConfirmationEmail: jest.fn().mockResolvedValue({}),
}));
jest.mock('../src/services/gift-card-check.service', () => ({}));
jest.mock('../src/services/mindbody.service', () => {
  const actual = jest.requireActual('../src/services/mindbody.service');
  return {
    RESOURCE_MAP: actual.RESOURCE_MAP, isStaffRejection: actual.isStaffRejection, isRoomRejection: actual.isRoomRejection,
    getClientByPhone: jest.fn(), findAvailableStaffForTime: jest.fn(), getRoomOccupancy: jest.fn(),
    invalidateRoomOccupancy: jest.fn(), getStaff: jest.fn().mockResolvedValue([{ Id: 5, Name: 'Lisa' }]),
    addAppointment: jest.fn(), cancelAppointment: jest.fn(), findClientAppointmentAt: jest.fn(), getBookableItems: jest.fn(),
  };
});
jest.mock('../src/services/payment.service', () => ({
  ...jest.requireActual('../src/services/payment.service'),
  createJourneyCheckout: jest.fn(),
}));
jest.mock('../src/data/database', () => require('./helpers/journey-db'));
jest.mock('../src/config/journeys', () => {
  const actual = jest.requireActual('../src/config/journeys');
  for (const j of actual.JOURNEYS) j.launchFrom = '2026-01-01';
  return actual;
});

const db = require('../src/data/database');
const mindbody = require('../src/services/mindbody.service');
const payments = require('../src/services/payment.service');
const conversations = require('../src/services/conversation.service');
const tools = require('../src/agents/tool-implementations');

const PHONE = '31612121212';
const CLIENT = { Id: 7, FirstName: 'Sanne', LastName: 'de Vries', Email: 'sanne@guest.fixture' };
const DAY = '2026-12-03';
const at = (hhmm) => `${DAY}T${hhmm}:00`;

// RADIANCE full: Oxygen 10:00 → Red Light 10:50 → Lymphatic Drainage 11:40
const RADIANCE = { id: 'jrn_1000_1050_1140', journeyId: 'radiance', variant: 'full', oxygen: 'lying', date: DAY, steps: [
  { sessionTypeId: 71, dateTime: at('10:00'), staffId: 5, staffName: 'Desk', label: 'Oxygen Hydroxy' },
  { sessionTypeId: 64, dateTime: at('10:50'), staffId: 5, staffName: 'Desk', label: 'Red Light Therapy' },
  { sessionTypeId: 37, dateTime: at('11:40'), staffId: 5, staffName: 'Lisa', label: 'Lymphatic Drainage' },
] };
const DEEP_SHORT = { id: 'jrn_0920_1015', journeyId: 'recover', variant: 'short', date: DAY, steps: [
  { sessionTypeId: 65, dateTime: at('09:20'), staffId: 5, staffName: 'Desk', label: 'Infrared Sauna' },
  { sessionTypeId: 58, dateTime: at('10:15'), staffId: 5, staffName: 'Desk', label: 'Float' },
] };

function offeredAndConfirmed(itinerary, extra = {}) {
  conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredJourneys: [itinerary], ...extra });
}
const ARGS = (id) => ({ itinerary_id: id, client_name: 'Sanne de Vries', client_email: 'sanne@guest.fixture' });

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  jest.setSystemTime(new Date('2026-12-01T09:00:00'));
  jest.clearAllMocks();
  db.__reset();
  conversations.clear(PHONE);
  mindbody.getClientByPhone.mockResolvedValue(CLIENT);
  mindbody.findAvailableStaffForTime.mockResolvedValue([5]);
  mindbody.getRoomOccupancy.mockResolvedValue({ known: true, busy: new Map() });
  let apt = 7000;
  mindbody.addAppointment.mockImplementation(async () => ({ Id: ++apt }));
  mindbody.cancelAppointment.mockResolvedValue(true);
  mindbody.findClientAppointmentAt.mockResolvedValue(null);
  payments.createJourneyCheckout.mockResolvedValue({ sessionId: 'cs_j1', paymentUrl: 'https://pay.stripe.test/cs_j1', expiresAt: Math.floor(Date.now() / 1000) + 1860 });
});
afterEach(() => jest.useRealTimers());

test('refuses without a Confirm tap', async () => {
  offeredAndConfirmed(RADIANCE, { bookingConfirmedAt: null });
  const r = await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  expect(r.error).toBe('confirmation_required');
  expect(mindbody.addAppointment).not.toHaveBeenCalled();
});

test('refuses an itinerary that was not offered', async () => {
  offeredAndConfirmed(RADIANCE);
  const r = await tools.toolBookJourney(PHONE, ARGS('jrn_0900_0950_1040'));
  expect(r.error).toBe('journey_not_offered');
  expect(db.insertJourneyBooking).not.toHaveBeenCalled();
});

test('refuses an offered itinerary whose first step already started', async () => {
  offeredAndConfirmed(RADIANCE);
  jest.setSystemTime(new Date(`${DAY}T10:05:00`));
  const r = await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  expect(r.error).toBe('journey_not_offered');
  expect(mindbody.addAppointment).not.toHaveBeenCalled();
});

test('books room steps in order, holds the massage, returns one payment link', async () => {
  offeredAndConfirmed(RADIANCE);
  const r = await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  expect(r.success).toBe(true);
  expect(mindbody.addAppointment.mock.calls.map(c => [c[0].sessionTypeId, c[0].startDateTime])).toEqual([[71, at('10:00')], [64, at('10:50')]]);
  const steps = [...db.__rows.values()];
  const massage = steps.find(s => s.session_type_id === 37);
  expect(massage).toMatchObject({ status: 'awaiting_payment', mindbody_appointment_id: null, stripe_session_id: 'cs_j1' });
  expect(massage.pay_first.journeyBookingId).toBe(r.journey_booking_id);
  expect(steps.filter(s => s.session_type_id !== 37).map(s => s.status)).toEqual(['pending', 'pending']);
  expect(payments.createJourneyCheckout).toHaveBeenCalledTimes(1);
  expect(payments.createJourneyCheckout.mock.calls[0][0]).toMatchObject({ amountCents: 20250, journeyName: 'RADIANCE', journeyBookingId: r.journey_booking_id });
  const journey = db.__journeys.get(r.journey_booking_id);
  expect(journey).toMatchObject({ status: 'awaiting_payment', stripe_session_id: 'cs_j1', price_cents: 20250 });
  expect(conversations.get(PHONE).payFirstLinkPending).toMatchObject({ url: 'https://pay.stripe.test/cs_j1', journeyId: r.journey_booking_id });
  expect(conversations.get(PHONE).offeredJourneys).toEqual([]);
});

test('each treatment carries its own price minus 10%', async () => {
  offeredAndConfirmed(RADIANCE);
  await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  const shares = [...db.__rows.values()].map(s => s.amount_cents);
  expect(shares.reduce((a, b) => a + b, 0)).toBe(20250);
  expect(shares).toEqual([11700, 4500, 4050]); // massage row is written first, then Oxygen and Red Light
});

test('second room step fails → first is cancelled, massage row expired, journey failed', async () => {
  offeredAndConfirmed(RADIANCE);
  mindbody.addAppointment
    .mockResolvedValueOnce({ Id: 7101 })
    .mockRejectedValueOnce(Object.assign(new Error('Resource unavailable'), { code: 'ROOM_UNAVAILABLE' }));
  const r = await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  expect(r.error).toBe('journey_slot_unavailable');
  expect(mindbody.cancelAppointment).toHaveBeenCalledWith(7101);
  const rows = [...db.__rows.values()];
  expect(rows.find(s => s.session_type_id === 71)).toMatchObject({ status: 'cancelled', cancel_reason: 'journey_rollback' });
  expect(rows.find(s => s.session_type_id === 37).status).toBe('expired');
  expect([...db.__journeys.values()][0].status).toBe('failed');
  expect(payments.createJourneyCheckout).not.toHaveBeenCalled();
  expect(conversations.get(PHONE).failedSlots).toEqual(expect.arrayContaining([{ sessionTypeId: 64, dateTime: at('10:50') }]));
});

test('massage slot no longer free → nothing booked in Mindbody', async () => {
  offeredAndConfirmed(RADIANCE);
  mindbody.findAvailableStaffForTime.mockResolvedValue([]);
  const r = await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  expect(r.error).toBe('journey_slot_unavailable');
  expect(mindbody.addAppointment).not.toHaveBeenCalled();
  expect([...db.__journeys.values()][0].status).toBe('failed');
});

test('room-only journey books every step and never touches the cart', async () => {
  offeredAndConfirmed(DEEP_SHORT);
  const r = await tools.toolBookJourney(PHONE, ARGS(DEEP_SHORT.id));
  expect(r.success).toBe(true);
  expect(mindbody.addAppointment).toHaveBeenCalledTimes(2);
  expect(db.insertPayFirstRow).not.toHaveBeenCalled();
  expect(conversations.get(PHONE).pendingBookings || []).toEqual([]);
  expect([...db.__rows.values()].every(s => s.journey_booking_id === r.journey_booking_id)).toBe(true);
});

test('web chat cannot book a journey with a therapist step', async () => {
  const WEB = 'web_abc123';
  conversations.set(WEB, { lang: 'en', bookingConfirmedAt: Date.now(), offeredJourneys: [RADIANCE] });
  const r = await tools.toolBookJourney(WEB, ARGS(RADIANCE.id));
  expect(r.error).toBe('whatsapp_only');
  conversations.clear(WEB);
});

test('a therapist the guest asked for who is no longer free: nothing booked', async () => {
  const withRequest = { ...RADIANCE, steps: RADIANCE.steps.map(s => (s.sessionTypeId === 37 ? { ...s, staffId: 6, staffRequested: true } : s)) };
  offeredAndConfirmed(withRequest);
  mindbody.findAvailableStaffForTime.mockResolvedValue([5]);
  const r = await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  expect(r.error).toBe('therapist_unavailable');
  expect(mindbody.addAppointment).not.toHaveBeenCalled();
});

test('the payment message shows the price with cents', async () => {
  offeredAndConfirmed(RADIANCE);
  await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  expect(conversations.get(PHONE).payFirstLinkPending.text).toMatch(/€202\.50/);
});

test('one open (unpaid) journey per guest: a second is refused before anything is held', async () => {
  offeredAndConfirmed(DEEP_SHORT);
  const first = await tools.toolBookJourney(PHONE, ARGS(DEEP_SHORT.id));
  expect(first.success).toBe(true);
  jest.clearAllMocks();
  offeredAndConfirmed({ ...RADIANCE });
  const second = await tools.toolBookJourney(PHONE, ARGS(RADIANCE.id));
  expect(second.error).toBe('journey_already_open');
  expect(db.insertJourneyBooking).not.toHaveBeenCalled();
  expect(mindbody.addAppointment).not.toHaveBeenCalled();
});
