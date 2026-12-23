// Paula, 21 Dec 2026: a journey paid online showed "PAID online" in the notes,
// but Mindbody had no payment, so the desk could not close the invoice. Once
// MINDBODY_ONLINE_PAYMENT_METHOD_ID is set, the bot records the payment as one
// Mindbody sale — only when everything is certain, and never twice.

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
    findSinglePricingOption: jest.fn(), recordOnlinePayment: jest.fn(),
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
  payments.createJourneyCheckout.mockResolvedValue({ sessionId: 'cs_j1', paymentUrl: 'https://pay.stripe.test/cs_j1', expiresAt: 0 });
  mindbody.findSinglePricingOption.mockImplementation(async (stid) => `opt_${stid}`);
  mindbody.recordOnlinePayment.mockResolvedValue('S900');
  process.env.MINDBODY_ONLINE_PAYMENT_METHOD_ID = '25';
});
afterEach(() => {
  jest.useRealTimers();
  delete process.env.MINDBODY_ONLINE_PAYMENT_METHOD_ID;
});

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const regular = (id) => payments.PRICE_MAP[id];

test('off without the payment method: nothing is sent to Mindbody', async () => {
  delete process.env.MINDBODY_ONLINE_PAYMENT_METHOD_ID;
  const jid = await bookRadiance();
  await journeys.handlePaid(paidSession());
  await flush();
  expect(mindbody.recordOnlinePayment).not.toHaveBeenCalled();
  expect(db.__journeys.get(jid).mindbody_sale).toBeNull();
});

test('paid journey → one sale for all steps, at what the guest paid', async () => {
  const jid = await bookRadiance();
  await journeys.handlePaid(paidSession());
  await flush();
  expect(mindbody.recordOnlinePayment).toHaveBeenCalledTimes(1);
  const { clientId, items, amountCents, paymentMethodId } = mindbody.recordOnlinePayment.mock.calls[0][0];
  expect(String(clientId)).toBe('7');
  expect(paymentMethodId).toBe(25);
  expect(amountCents).toBe(db.__journeys.get(jid).price_cents);
  const rows = [...db.__rows.values()];
  expect(items.map(i => i.appointmentId).sort()).toEqual(rows.map(r => r.mindbody_appointment_id).sort());
  expect(items.map(i => i.pricingOptionId).sort()).toEqual(['opt_37', 'opt_64', 'opt_71']);
  // Each item at its regular price minus its discount = its share; together the journey price.
  const regularTotal = [71, 64, 37].reduce((s, id) => s + regular(id), 0);
  expect(items.reduce((s, i) => s + i.discountCents, 0)).toBe(regularTotal - amountCents);
  expect(items.every(i => i.discountCents >= 0)).toBe(true);
  expect(db.__journeys.get(jid).mindbody_sale).toBe('S900');
});

test('a second call or duplicate webhook never records the sale twice', async () => {
  const jid = await bookRadiance();
  await journeys.handlePaid(paidSession());
  await journeys.handlePaid(paidSession());
  await flush();
  expect(await journeys.recordMindbodySale(jid)).toBe('skipped');
  expect(mindbody.recordOnlinePayment).toHaveBeenCalledTimes(1);
});

test('unclear Mindbody answer → marked unknown, team told to check, never retried', async () => {
  const jid = await bookRadiance();
  mindbody.recordOnlinePayment.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'SALE_OUTCOME_UNKNOWN' }));
  await journeys.handlePaid(paidSession());
  await flush();
  expect(db.__journeys.get(jid).mindbody_sale).toBe('unknown');
  expect(db.logError).toHaveBeenCalledWith('journey_sale_unknown', expect.any(String), '', expect.any(String));
  expect(email.sendEscalationEmail).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/Do not record it twice/) }));
  expect(await journeys.recordMindbodySale(jid)).toBe('skipped');
  expect(mindbody.recordOnlinePayment).toHaveBeenCalledTimes(1);
});

test('Mindbody refuses the sale → marked failed, desk closes it by hand, no email', async () => {
  const jid = await bookRadiance();
  mindbody.recordOnlinePayment.mockRejectedValue(Object.assign(new Error('Bad request'), { response: { status: 400, data: { Error: { Message: 'Invalid payment method' } } } }));
  await journeys.handlePaid(paidSession());
  await flush();
  expect(db.__journeys.get(jid).mindbody_sale).toBe('failed');
  expect(db.logError).toHaveBeenCalledWith('journey_sale_failed', expect.stringMatching(/Invalid payment method/), '', expect.any(String));
  expect(email.sendEscalationEmail).not.toHaveBeenCalled();
});

test('no matching pricing option → nothing sent, left to the desk', async () => {
  const jid = await bookRadiance();
  mindbody.findSinglePricingOption.mockImplementation(async (stid) => (stid === 64 ? null : `opt_${stid}`));
  await journeys.handlePaid(paidSession());
  await flush();
  expect(mindbody.recordOnlinePayment).not.toHaveBeenCalled();
  expect(db.logError).toHaveBeenCalledWith('journey_sale_manual', expect.stringMatching(/no single pricing option/), '', expect.any(String));
  expect(db.__journeys.get(jid).mindbody_sale).toBeNull();
});

test('massage not booked after payment → no sale for a half-booked journey', async () => {
  await bookRadiance();
  mindbody.addAppointment.mockRejectedValue(Object.assign(new Error('Staff unavailable'), { response: { data: { Error: { Message: 'Staff member is not available' } } } }));
  mindbody.findAvailableStaffForTime.mockResolvedValue([]);
  await journeys.handlePaid(paidSession());
  await flush();
  expect(mindbody.recordOnlinePayment).not.toHaveBeenCalled();
});

test('a journey booked before this change (no client id) is left to the desk', async () => {
  const jid = await bookRadiance();
  db.__journeys.get(jid).mindbody_client_id = null;
  await journeys.handlePaid(paidSession());
  await flush();
  expect(mindbody.recordOnlinePayment).not.toHaveBeenCalled();
  expect(db.logError).toHaveBeenCalledWith('journey_sale_manual', expect.stringMatching(/client is not known/), '', expect.any(String));
});
