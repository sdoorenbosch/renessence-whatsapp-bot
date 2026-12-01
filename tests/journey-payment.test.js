// After the journey link: Stripe's paid/expired events and the sweep settle the
// WHOLE journey. Money that arrives for a released journey is never silent.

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
    addAppointment: jest.fn(), cancelAppointment: jest.fn(), updateAppointmentNotes: jest.fn().mockResolvedValue(true),
    findClientAppointmentAt: jest.fn(), getBookableItems: jest.fn(),
  };
});
jest.mock('../src/services/payment.service', () => ({
  ...jest.requireActual('../src/services/payment.service'),
  createJourneyCheckout: jest.fn(),
  getSessionDetails: jest.fn(),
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
const whatsapp = require('../src/services/whatsapp.service');
const email = require('../src/services/email.service');
const conversations = require('../src/services/conversation.service');
const tools = require('../src/agents/tool-implementations');
const journeys = require('../src/services/journey.service');
const payFirst = require('../src/services/pay-first.service');

const PHONE = '31613131313';
const CLIENT = { Id: 7, FirstName: 'Sanne', LastName: 'de Vries', Email: 'sanne@guest.fixture' };
const DAY = '2026-12-03';
const at = (hhmm) => `${DAY}T${hhmm}:00`;
const RADIANCE = { id: 'jrn_1000_1050_1140', journeyId: 'radiance', variant: 'full', oxygen: 'lying', date: DAY, steps: [
  { sessionTypeId: 71, dateTime: at('10:00'), staffId: 5, staffName: 'Desk', label: 'Oxygen Hydroxy' },
  { sessionTypeId: 64, dateTime: at('10:50'), staffId: 5, staffName: 'Desk', label: 'Red Light Therapy' },
  { sessionTypeId: 37, dateTime: at('11:40'), staffId: 5, staffName: 'Lisa', label: 'Lymphatic Drainage' },
] };
const paidSession = (id = 'cs_j1') => ({ id, payment_status: 'paid', amount_total: 20250, payment_intent: 'pi_1', payment_method_types: ['card'], metadata: { journey: 'true' } });

async function bookRadiance() {
  conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredJourneys: [RADIANCE] });
  const r = await tools.toolBookJourney(PHONE, { itinerary_id: RADIANCE.id, client_name: 'Sanne de Vries', client_email: 'sanne@guest.fixture' });
  expect(r.success).toBe(true);
  jest.clearAllMocks();
  return r.journey_booking_id;
}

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
  mindbody.addAppointment.mockImplementation(async () => ({ Id: ++apt, StaffId: 5 }));
  mindbody.cancelAppointment.mockResolvedValue(true);
  mindbody.findClientAppointmentAt.mockResolvedValue(null);
  payments.createJourneyCheckout.mockResolvedValue({ sessionId: 'cs_j1', paymentUrl: 'https://pay.stripe.test/cs_j1', expiresAt: 0 });
});
afterEach(() => jest.useRealTimers());

test('paid → rooms paid, massage booked, one confirmation listing every step', async () => {
  const jid = await bookRadiance();
  const res = await journeys.handlePaid(paidSession());
  expect(res).toEqual({ httpStatus: 200, handled: true });
  expect(db.__journeys.get(jid).status).toBe('paid');
  const rows = [...db.__rows.values()];
  expect(rows.map(r => r.status)).toEqual(['paid', 'paid', 'paid']);
  expect(rows.find(r => r.session_type_id === 37).mindbody_appointment_id).toBeTruthy();
  expect(mindbody.addAppointment).toHaveBeenCalledTimes(1); // only the massage, after payment
  const texts = whatsapp.sendText.mock.calls.map(c => c[1]);
  expect(texts).toHaveLength(1);
  expect(texts[0]).toMatch(/RADIANCE/);
  expect(texts[0]).toMatch(/10:00.*Oxygen[\s\S]*10:50.*Red Light[\s\S]*11:40.*Lymphatic/);
});

test('duplicate webhook books nothing twice', async () => {
  await bookRadiance();
  await journeys.handlePaid(paidSession());
  await journeys.handlePaid(paidSession());
  expect(mindbody.addAppointment).toHaveBeenCalledTimes(1);
  expect(whatsapp.sendText).toHaveBeenCalledTimes(1);
});

test('paid after the journey was released → paid_unbooked, team email, needs reply', async () => {
  const jid = await bookRadiance();
  await journeys.releaseJourney(db.__journeys.get(jid), 'unpaid_timeout');
  jest.clearAllMocks();
  await journeys.handlePaid(paidSession());
  expect(db.__journeys.get(jid).status).toBe('paid_unbooked');
  expect(db.logError).toHaveBeenCalledWith('journey_paid_unbooked', expect.any(String), '', expect.any(String));
  expect(db.markConversationEscalated).toHaveBeenCalled();
  expect(email.sendEscalationEmail).toHaveBeenCalledTimes(1);
  expect(mindbody.addAppointment).not.toHaveBeenCalled();
});

test('massage cannot be booked after payment → journey paid_unbooked, room steps stay paid', async () => {
  const jid = await bookRadiance();
  mindbody.addAppointment.mockRejectedValue(Object.assign(new Error('Staff unavailable'), { response: { data: { Error: { Message: 'Staff member is not available' } } } }));
  mindbody.findAvailableStaffForTime.mockResolvedValue([]);
  await journeys.handlePaid(paidSession());
  expect(db.__journeys.get(jid).status).toBe('paid_unbooked');
  const rows = [...db.__rows.values()];
  expect(rows.filter(r => r.session_type_id !== 37).map(r => r.status)).toEqual(['paid', 'paid']);
  expect(rows.find(r => r.session_type_id === 37).status).toBe('paid_unbooked');
  expect(mindbody.cancelAppointment).not.toHaveBeenCalled();
});

test('expired → every room appointment cancelled, massage row expired, one guest message', async () => {
  const jid = await bookRadiance();
  const res = await journeys.handleExpired({ id: 'cs_j1', metadata: { journey: 'true' } });
  expect(res).toEqual({ httpStatus: 200, handled: true });
  expect(db.__journeys.get(jid).status).toBe('expired');
  expect(mindbody.cancelAppointment.mock.calls.map(c => c[0]).sort()).toEqual([7001, 7002]);
  expect([...db.__rows.values()].map(r => r.status)).toEqual(['expired', 'expired', 'expired']);
  expect(whatsapp.sendText).toHaveBeenCalledTimes(1);
  expect(whatsapp.sendText.mock.calls[0][1]).toMatch(/RADIANCE/);
});

test('sessions that are not journeys are left to the other handlers', async () => {
  expect(await journeys.handlePaid({ id: 'cs_other', metadata: { pay_first: 'true' } })).toEqual({ httpStatus: 200, handled: false });
  expect(await journeys.handleExpired({ id: 'cs_other', metadata: {} })).toEqual({ httpStatus: 200, handled: false });
});

test('pay-first sweep leaves an unpaid journey massage to the journey', async () => {
  await bookRadiance();
  jest.setSystemTime(new Date('2026-12-01T09:40:00'));
  payments.getSessionDetails.mockResolvedValue({ status: 'expired', paymentStatus: 'unpaid' });
  await payFirst.sweep();
  expect([...db.__rows.values()].find(r => r.session_type_id === 37).status).toBe('awaiting_payment');
});

test('journey sweep: expired session releases, paid session is handled as paid', async () => {
  const jid = await bookRadiance();
  payments.getSessionDetails.mockResolvedValue({ status: 'complete', paymentStatus: 'paid', paymentIntent: 'pi_9', amountTotal: 20250 });
  await journeys.sweep();
  expect(db.__journeys.get(jid).status).toBe('paid');
  expect(mindbody.cancelAppointment).not.toHaveBeenCalled();
});

test('journey sweep releases an expired, unpaid journey', async () => {
  const jid = await bookRadiance();
  payments.getSessionDetails.mockResolvedValue({ status: 'expired', paymentStatus: 'unpaid' });
  await journeys.sweep();
  expect(db.__journeys.get(jid).status).toBe('expired');
  expect(mindbody.cancelAppointment).toHaveBeenCalledTimes(2);
});

describe('review fixes', () => {
  test('a journey stuck in paying with its massage booked is finished by the sweep', async () => {
    const jid = await bookRadiance();
    db.__journeys.get(jid).status = 'paying';
    const massage = [...db.__rows.values()].find(r => r.session_type_id === 37);
    Object.assign(massage, { status: 'paid', mindbody_appointment_id: 7999 });
    await journeys.sweep();
    expect(db.__journeys.get(jid).status).toBe('paid');
    expect(whatsapp.sendText).toHaveBeenCalledTimes(1);
    expect(whatsapp.sendText.mock.calls[0][1]).toMatch(/paid and booked/);
  });

  test('a journey stuck in paying with its massage not booked goes to the team', async () => {
    const jid = await bookRadiance();
    db.__journeys.get(jid).status = 'paying';
    [...db.__rows.values()].find(r => r.session_type_id === 37).status = 'booking';
    await journeys.sweep();
    expect(db.__journeys.get(jid).status).toBe('needs_review');
    expect(email.sendEscalationEmail).toHaveBeenCalledTimes(1);
    expect(db.markConversationEscalated).toHaveBeenCalled();
  });

  test('paid but the steps cannot be read → team alert, never "paid and booked"', async () => {
    const jid = await bookRadiance();
    db.getJourneyStepRows.mockResolvedValueOnce([]);
    await journeys.handlePaid(paidSession());
    expect(db.__journeys.get(jid).status).toBe('needs_review');
    expect(email.sendEscalationEmail).toHaveBeenCalled();
    expect(whatsapp.sendText.mock.calls.map(c => c[1]).join(' ')).not.toMatch(/paid and booked/);
  });

  test('a handoff does not close the journey link', async () => {
    await bookRadiance();
    payments.expireSession = payments.expireSession || jest.fn();
    const closed = await payFirst.closeOpenCheckoutsForHandoff(PHONE);
    expect(closed).toEqual([]);
    expect([...db.__rows.values()].find(r => r.session_type_id === 37).status).toBe('awaiting_payment');
  });

  test('booking another massage never offers to replace the journey massage', async () => {
    await bookRadiance();
    const g = await payFirst.guardExisting(PHONE, 31, `${DAY}T15:00:00`, { replacePending: true });
    expect(g?.replaceRows || []).toEqual([]);
    expect(g?.error).not.toBe('open_checkout_exists');
  });
});
