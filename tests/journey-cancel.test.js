// Cancelling a combination (journey). Team meeting 3 Dec 2026: before payment
// it goes as a whole; after payment per treatment, and a treatment cancelled
// more than 24 hours ahead becomes CREDIT on the account (no refund) — one
// credit request per journey to the welcome team. 24 hours is per treatment.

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
  sendCancellationNotificationEmail: jest.fn().mockResolvedValue({}), sendRefundNotificationEmail: jest.fn().mockResolvedValue({}),
  sendCreditRequestEmail: jest.fn().mockResolvedValue({}),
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
  expireSession: jest.fn().mockResolvedValue(true),
  cancelPendingPaymentByAppointment: jest.fn().mockResolvedValue(true),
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
const email = require('../src/services/email.service');
const conversations = require('../src/services/conversation.service');
const tools = require('../src/agents/tool-implementations');
const journeys = require('../src/services/journey.service');

const PHONE = '31614141414';
const CLIENT = { Id: 7, FirstName: 'Sanne', LastName: 'de Vries', Email: 'sanne@guest.fixture' };
const DAY = '2026-12-03';
const at = (hhmm) => `${DAY}T${hhmm}:00`;
const RADIANCE = { id: 'jrn_1000_1050_1140', journeyId: 'radiance', variant: 'full', oxygen: 'lying', date: DAY, steps: [
  { sessionTypeId: 71, dateTime: at('10:00'), staffId: 5, staffName: 'Desk', label: 'Oxygen Hydroxy' },
  { sessionTypeId: 64, dateTime: at('10:50'), staffId: 5, staffName: 'Desk', label: 'Red Light Therapy' },
  { sessionTypeId: 37, dateTime: at('11:40'), staffId: 5, staffName: 'Lisa', label: 'Lymphatic Drainage' },
] };

async function bookAndPay() {
  conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredJourneys: [RADIANCE] });
  const r = await tools.toolBookJourney(PHONE, { itinerary_id: RADIANCE.id, client_name: 'Sanne de Vries', client_email: 'sanne@guest.fixture' });
  await journeys.handlePaid({ id: 'cs_j1', payment_status: 'paid', payment_intent: 'pi_1', metadata: { journey: 'true' } });
  jest.clearAllMocks();
  return r.journey_booking_id;
}

// As after get_appointments: the guest was shown all three treatments.
const SHOWN = { 7001: { dateTime: at('10:00'), serviceName: 'Oxygen Hydroxy' }, 7002: { dateTime: at('10:50'), serviceName: 'Red Light Therapy' }, 7003: { dateTime: at('11:40'), serviceName: 'Lymphatic Drainage' } };
function cancel(ids) {
  conversations.set(PHONE, { cancelConfirmedAt: Date.now(), knownAppointments: { ...SHOWN, ...(conversations.get(PHONE)?.knownAppointments || {}) } });
  return tools.toolCancelAppointments(PHONE, { appointment_ids: ids, is_reschedule: false, is_within_24h: false, service_name: 'Oxygen Hydroxy', date_time: at('10:00') });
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
  mindbody.cancelAppointment.mockResolvedValue({ Status: 'Cancelled' });
  mindbody.findClientAppointmentAt.mockResolvedValue(null);
  payments.createJourneyCheckout.mockResolvedValue({ sessionId: 'cs_j1', paymentUrl: 'https://pay.stripe.test/cs_j1', expiresAt: 0 });
  // The paid-row lookup inside cancel_appointments.
  db.query.mockImplementation(async (sql, params) => {
    if (/SELECT .* FROM booking_events WHERE mindbody_appointment_id/.test(sql)) {
      const r = [...db.__rows.values()].find(x => String(x.mindbody_appointment_id) === String(params[0]) && x.status === 'paid');
      return { rows: r ? [{ id: r.id, customer_name: r.customer_name, service_name: r.service_name, amount_cents: r.amount_cents, start_date_time: r.appointment_date }] : [] };
    }
    return { rows: [] };
  });
});
afterEach(() => jest.useRealTimers());

test('paid: cancelling one treatment cancels only that one (team, 3 Dec 2026)', async () => {
  const jid = await bookAndPay();
  const r = await cancel([7002]);
  expect(mindbody.cancelAppointment.mock.calls.map(c => Number(c[0]))).toEqual([7002]);
  expect(r.cancelled).toEqual([7002]);
  expect(db.__journeys.get(jid).status).toBe('paid');
});

test('paid: cancelled well ahead → credit for that treatment, never a refund', async () => {
  await bookAndPay();
  const r = await cancel([7002]);
  expect(email.sendRefundNotificationEmail).not.toHaveBeenCalled();
  expect(email.sendCreditRequestEmail).toHaveBeenCalledTimes(1);
  const mail = email.sendCreditRequestEmail.mock.calls[0][0];
  expect(mail.amountCents).toBe(4050);
  expect(mail.serviceName).toMatch(/RADIANCE combination: Red Light/);
  expect(r.credit_note).toMatch(/NO refund/);
  const whatsapp = require('../src/services/whatsapp.service');
  expect(whatsapp.sendText.mock.calls.map(c => c[1]).join('\n')).toMatch(/€40\.50 as credit/);
  expect(whatsapp.sendText.mock.calls.map(c => c[1]).join('\n')).not.toMatch(/refund/i);
});

test('paid: cancelling every treatment closes the journey, one credit request', async () => {
  const jid = await bookAndPay();
  const r = await cancel([7001, 7002, 7003]);
  expect(r.cancelled).toHaveLength(3);
  expect(db.__journeys.get(jid).status).toBe('cancelled');
  expect(email.sendCreditRequestEmail).toHaveBeenCalledTimes(1);
  expect(email.sendCreditRequestEmail.mock.calls[0][0].amountCents).toBe(20250);
});

test('24h is per treatment: credit only for the treatments still more than 24h away (team, 1 Dec 2026)', async () => {
  await bookAndPay();
  // 10:30 the day before: Oxygen 10:00 is inside 24h; Red Light 10:50 and the massage 11:40 are not.
  jest.setSystemTime(new Date('2026-12-02T10:30:00'));
  const r = await cancel([7001, 7002, 7003]);
  expect(r.within24h).toBe(true);
  expect(email.sendCreditRequestEmail).toHaveBeenCalledTimes(1);
  const mail = email.sendCreditRequestEmail.mock.calls[0][0];
  expect(mail.amountCents).toBe(4050 + 11700);
  expect(mail.serviceName).toMatch(/Red Light/);
  expect(mail.serviceName).toMatch(/Lymphatic/);
  expect(mail.serviceName).not.toMatch(/Oxygen/);
});

test('Dutch guests get the credit amount with a decimal comma', async () => {
  await bookAndPay();
  conversations.set(PHONE, { lang: 'nl', cancelConfirmedAt: Date.now(), knownAppointments: SHOWN });
  await tools.toolCancelAppointments(PHONE, { appointment_ids: [7002], is_reschedule: false, is_within_24h: false });
  const whatsapp = require('../src/services/whatsapp.service');
  expect(whatsapp.sendText.mock.calls.map(c => c[1]).join('\n')).toMatch(/€40,50 tegoed/);
});

test('unpaid: cancelling one step still cancels the whole journey', async () => {
  conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredJourneys: [RADIANCE] });
  const { journey_booking_id: jid } = await tools.toolBookJourney(PHONE, { itinerary_id: RADIANCE.id, client_name: 'Sanne de Vries', client_email: 'sanne@guest.fixture' });
  jest.clearAllMocks();
  await cancel([7001]);
  expect(mindbody.cancelAppointment.mock.calls.map(c => Number(c[0])).sort()).toEqual([7001, 7002]);
  expect(db.__journeys.get(jid).status).toBe('cancelled');
  expect(email.sendCreditRequestEmail).not.toHaveBeenCalled();
});

test('cancelling an unpaid journey closes its payment link, and a late payment is flagged', async () => {
  conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredJourneys: [RADIANCE] });
  const { journey_booking_id: jid } = await tools.toolBookJourney(PHONE, { itinerary_id: RADIANCE.id, client_name: 'Sanne de Vries', client_email: 'sanne@guest.fixture' });
  await cancel([7001]);
  expect(payments.expireSession).toHaveBeenCalledWith('cs_j1');
  expect(db.__journeys.get(jid).status).toBe('cancelled');
  expect([...db.__rows.values()].find(r => r.session_type_id === 37).status).toBe('expired');
  await journeys.handlePaid({ id: 'cs_j1', payment_status: 'paid', metadata: { journey: 'true' } });
  expect(db.__journeys.get(jid).status).toBe('paid_unbooked');
  expect(email.sendEscalationEmail).toHaveBeenCalled();
});

test('ordinary cancellations are unchanged', async () => {
  conversations.set(PHONE, { knownAppointments: { 4242: { dateTime: at('10:00'), serviceName: 'Float' } } });
  const r = await cancel([4242]);
  expect(mindbody.cancelAppointment).toHaveBeenCalledTimes(1);
  expect(r.cancelled).toEqual([4242]);
});

test('an unpaid journey is closed BEFORE its rooms are released in Mindbody', async () => {
  conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredJourneys: [RADIANCE] });
  await tools.toolBookJourney(PHONE, { itinerary_id: RADIANCE.id, client_name: 'Sanne de Vries', client_email: 'sanne@guest.fixture' });
  jest.clearAllMocks();
  await cancel([7001]);
  const closeCall = db.updateJourneyIfStatus.mock.calls.findIndex(c => c[2]?.status === 'cancelled');
  expect(closeCall).toBeGreaterThanOrEqual(0);
  expect(db.updateJourneyIfStatus.mock.invocationCallOrder[closeCall]).toBeLessThan(mindbody.cancelAppointment.mock.invocationCallOrder[0]);
});

test('someone else\'s journey is never pulled into a cancellation', async () => {
  const jid = await bookAndPay();
  db.__journeys.get(jid).phone = '31699999999';
  conversations.set(PHONE, { knownAppointments: { 7001: { dateTime: at('10:00'), serviceName: 'Oxygen' } } });
  await cancel([7001]);
  expect(mindbody.cancelAppointment.mock.calls.map(c => Number(c[0]))).toEqual([7001]);
});

test('a journey whose payment is being processed is not cancelled (security review, 3 Dec 2026)', async () => {
  const jid = await bookAndPay();
  db.__journeys.get(jid).status = 'paying';
  const r = await cancel([7002]);
  expect(r.error).toBe('journey_payment_processing');
  expect(mindbody.cancelAppointment).not.toHaveBeenCalled();
  expect(email.sendCreditRequestEmail).not.toHaveBeenCalled();
});

test('a journey already with the team is not cancelled by the bot', async () => {
  const jid = await bookAndPay();
  db.__journeys.get(jid).status = 'needs_review';
  const r = await cancel([7002]);
  expect(r.error).toBe('journey_with_team');
  expect(mindbody.cancelAppointment).not.toHaveBeenCalled();
});

// Security review of PR #15 (23 Dec 2026): once a journey is a Mindbody sale, a
// cancelled step can come back as an unused session, on top of the credit.
describe('a paid journey that is also a Mindbody sale', () => {
  test('sale recorded → the credit email and the team reason say to remove the returned session first', async () => {
    const jid = await bookAndPay();
    db.__journeys.get(jid).mindbody_sale = '900';
    const r = await cancel([7001]);
    expect(r.cancelled).toEqual([7001]);
    expect(email.sendCreditRequestEmail).toHaveBeenCalledWith(expect.objectContaining({ saleNote: expect.stringMatching(/sale 900.*unused session/) }));
    expect(db.markConversationEscalated).toHaveBeenCalledWith(PHONE, expect.stringMatching(/sale 900/));
  });

  test('sale outcome unknown → the team is warned too', async () => {
    const jid = await bookAndPay();
    db.__journeys.get(jid).mindbody_sale = 'unknown';
    await cancel([7001]);
    expect(email.sendCreditRequestEmail).toHaveBeenCalledWith(expect.objectContaining({ saleNote: expect.stringMatching(/possibly in Mindbody/) }));
  });

  test('sale being recorded right now → nothing is cancelled; after a restart it no longer blocks', async () => {
    const jid = await bookAndPay();
    Object.assign(db.__journeys.get(jid), { mindbody_sale: 'recording', paid_at: new Date().toISOString() });
    expect((await cancel([7001])).error).toBe('journey_payment_processing');
    expect(mindbody.cancelAppointment).not.toHaveBeenCalled();
    db.__journeys.get(jid).paid_at = new Date(Date.now() - 6 * 60000).toISOString();
    expect((await cancel([7001])).cancelled).toEqual([7001]);
  });

  test('no sale yet → the cancel claims it, so none can start afterwards', async () => {
    const jid = await bookAndPay();
    await cancel([7001]);
    expect(db.__journeys.get(jid).mindbody_sale).toBe('manual');
    expect(email.sendCreditRequestEmail.mock.calls[0][0].saleNote).toBeUndefined();
    process.env.MINDBODY_ONLINE_PAYMENT_METHOD_ID = '17';
    try { expect(await journeys.recordMindbodySale(jid)).toBe('skipped'); } finally { delete process.env.MINDBODY_ONLINE_PAYMENT_METHOD_ID; }
  });
});
