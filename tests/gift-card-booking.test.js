// Booking with a gift card (team decision, Dec 2026). Before, every gift-card
// booking went to the team by email. Now the bot checks the balance in
// Mindbody and books when it covers the treatment; the desk redeems the card,
// also on a no-show or a cancel inside 24 hours. These tests pin what the code
// guarantees whatever the model does: the balance comes from Mindbody, an
// amount already booked on the card counts as spoken for, 0 means "cannot
// tell", the balance never reaches the model, lookups are capped, and the
// guest saw the no-show terms before the Confirm tap.

jest.mock('stripe', () => jest.fn().mockImplementation(() => ({
  checkout: { sessions: { create: jest.fn(), expire: jest.fn() } },
  webhooks: { constructEvent: jest.fn() },
})));
jest.mock('../src/services/whatsapp.service', () => ({
  sendText: jest.fn().mockResolvedValue({}),
  sendButtons: jest.fn().mockResolvedValue({}),
  sendList: jest.fn().mockResolvedValue({}),
  sendCTAButton: jest.fn().mockResolvedValue({}),
}));
jest.mock('../src/services/email.service', () => ({
  sendGiftCardBookedEmail: jest.fn().mockResolvedValue(),
  sendCancellationNotificationEmail: jest.fn().mockResolvedValue({}),
  sendRefundNotificationEmail: jest.fn().mockResolvedValue({}),
  sendEscalationEmail: jest.fn().mockResolvedValue({}),
}));
jest.mock('../src/services/mindbody.service', () => ({
  getGiftCardBalanceCents: jest.fn(),
  getClientByPhone: jest.fn(),
  addAppointment: jest.fn(),
  cancelAppointment: jest.fn().mockResolvedValue({}),
  findClientAppointmentAt: jest.fn().mockResolvedValue(null),
  findAvailableStaffForTime: jest.fn().mockResolvedValue([]),
  searchClientByEmail: jest.fn().mockResolvedValue(null),
  findSinglePricingOption: jest.fn(),
  payAppointmentWithGiftCard: jest.fn(),
  returnSaleToAccountCredit: jest.fn(),
  updateAppointmentNotes: jest.fn().mockResolvedValue({}),
}));
jest.mock('../src/data/database', () => ({
  getGiftCardReservedCents: jest.fn().mockResolvedValue(0),
  markGiftCardRedeemed: jest.fn().mockResolvedValue(true),
  logBookingEvent: jest.fn().mockResolvedValue(900),
  getRecentBooking: jest.fn().mockResolvedValue(null),
  tombstoneByAppointment: jest.fn().mockResolvedValue(0),
  getActivePayFirstHolds: jest.fn().mockResolvedValue([]),
  getPayFirstRowsForPhone: jest.fn().mockResolvedValue([]),
  getPendingStripeSessionByAppointment: jest.fn().mockResolvedValue(null),
  markConversationEscalated: jest.fn(),
  logMessage: jest.fn().mockResolvedValue({}),
  logError: jest.fn().mockResolvedValue(true),
  query: jest.fn().mockResolvedValue({ rows: [] }),
}));

const mindbody = require('../src/services/mindbody.service');
const db = require('../src/data/database');
const email = require('../src/services/email.service');
const payments = require('../src/services/payment.service');
const conversations = require('../src/services/conversation.service');
const giftCards = require('../src/services/gift-card-booking.service');
const replyGuards = require('../src/agents/reply-guards');
const { toolCheckGiftCard, toolBookAppointment, toolCancelAppointments } = require('../src/agents/tool-implementations');

const PHONE = '31633333333';
const MASSAGE_60 = 31; // pay-first in production: with a gift card it is booked straight away
const FLOAT = 58;      // pay on location
const CARD = '1234 5678 9012';
const START = '2026-12-18T14:00:00';
const CLIENT = { Id: 7, FirstName: 'Gift', LastName: 'Guest', Email: 'gift@guest.fixture' };
const price = (id) => payments.getPriceInCents(id);

const summary = (lang = 'en') => ({
  message: lang === 'nl' ? 'Klopt dit? Massage 60 min, vrijdag 18 december om 14:00.' : 'Is this right? Massage 60 min, Friday 18 December at 14:00.',
  ui_type: 'buttons',
  detected_language: lang,
  buttons: [{ id: 'confirm_booking', title: 'Confirm' }, { id: 'cancel_booking', title: 'Cancel' }],
});

/** check_gift_card said "covers", the summary with the terms went out, then the guest tapped Confirm. */
async function checkedShownConfirmed(id = MASSAGE_60) {
  mindbody.getGiftCardBalanceCents.mockResolvedValue(50000);
  const r = await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: id });
  expect(r.covers).toBe(true);
  const sent = replyGuards.correctReply(PHONE, summary(), {});
  replyGuards.onSent(PHONE, sent, {});
  jest.advanceTimersByTime(30 * 1000);
  conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredSlots: [{ sessionTypeId: id, dateTime: START }] });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-10T10:00:00'));
  jest.clearAllMocks();
  conversations.clear(PHONE);
  giftCards._reset();
  db.getGiftCardReservedCents.mockResolvedValue(0);
  db.logBookingEvent.mockResolvedValue(900);
  db.query.mockResolvedValue({ rows: [] });
  mindbody.getClientByPhone.mockResolvedValue(CLIENT);
  mindbody.addAppointment.mockResolvedValue({ Id: 5501 });
  mindbody.findSinglePricingOption.mockResolvedValue('100037');
  mindbody.payAppointmentWithGiftCard.mockResolvedValue('22800');
  mindbody.returnSaleToAccountCredit.mockResolvedValue({});
  delete process.env.GIFT_CARD_AUTO_REDEEM;
});
afterEach(() => { jest.useRealTimers(); delete process.env.GIFT_CARD_AUTO_REDEEM; });

describe('check_gift_card', () => {
  test('without a treatment it does not ask Mindbody for a balance', async () => {
    const r = await toolCheckGiftCard(PHONE, { gift_card_number: CARD });
    expect(r.is_old_system).toBe(false);
    expect(mindbody.getGiftCardBalanceCents).not.toHaveBeenCalled();
  });

  test('covers: says so, remembers the card, never returns the balance', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(48765);
    const r = await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: MASSAGE_60 });
    expect(r.covers).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/487|48765/);
    expect(mindbody.getGiftCardBalanceCents).toHaveBeenCalledWith('123456789012');
    expect(giftCards.currentCard(PHONE)).toMatchObject({ last4: '9012', sessionTypeId: MASSAGE_60 });
  });

  test('a balance of 0 (unknown number or empty card) goes to the team, never "invalid"', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(0);
    const r = await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: MASSAGE_60 });
    expect(r.covers).toBe(false);
    expect(r.message).toMatch(/forward_gift_card_request/);
    expect(r.message).toMatch(/do NOT say the card is invalid/);
    expect(giftCards.currentCard(PHONE)).toBeNull();
  });

  test('too low gets exactly the same answer as unknown/empty (no validity oracle)', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(price(MASSAGE_60) - 1);
    const low = await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: MASSAGE_60 });
    mindbody.getGiftCardBalanceCents.mockResolvedValue(0);
    const unknown = await toolCheckGiftCard(PHONE, { gift_card_number: '999999999', session_type_id: MASSAGE_60 });
    expect(low.covers).toBe(false);
    expect(low).toEqual(unknown);
  });

  test('an amount already booked on the card and not redeemed counts as spoken for', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(price(MASSAGE_60) + 1000);
    db.getGiftCardReservedCents.mockResolvedValue(2000);
    const r = await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: MASSAGE_60 });
    expect(r.covers).toBe(false);
  });

  test('a failing lookup goes to the team', async () => {
    mindbody.getGiftCardBalanceCents.mockRejectedValue(new Error('503'));
    const r = await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: MASSAGE_60 });
    expect(r.covers).toBe(false);
    expect(r.message).toMatch(/forward_gift_card_request/);
  });

  test('a too-short number is not looked up', async () => {
    const r = await toolCheckGiftCard(PHONE, { gift_card_number: '12 3', session_type_id: MASSAGE_60 });
    expect(r.covers).toBe(false);
    expect(mindbody.getGiftCardBalanceCents).not.toHaveBeenCalled();
  });

  test('guessing numbers: a 4th different card in one chat is not looked up', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(0);
    for (const n of ['111111', '222222', '333333']) await toolCheckGiftCard(PHONE, { gift_card_number: n, session_type_id: FLOAT });
    const r = await toolCheckGiftCard(PHONE, { gift_card_number: '444444', session_type_id: FLOAT });
    expect(mindbody.getGiftCardBalanceCents).toHaveBeenCalledTimes(3);
    expect(r.covers).toBe(false);
    expect(r.message).toMatch(/can't check more gift cards/);
  });

  test('all chats together are capped per hour', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(0);
    for (let i = 0; i < giftCards.GLOBAL_LOOKUPS_PER_HOUR; i++) {
      await toolCheckGiftCard(`3160000${String(i).padStart(4, '0')}`, { gift_card_number: '555555', session_type_id: FLOAT });
    }
    await toolCheckGiftCard(PHONE, { gift_card_number: '555555', session_type_id: FLOAT });
    expect(mindbody.getGiftCardBalanceCents).toHaveBeenCalledTimes(giftCards.GLOBAL_LOOKUPS_PER_HOUR);
  });
});

describe('the confirmation summary', () => {
  test('gets the no-show terms in the guest\'s language once a card was checked', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(50000);
    await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: MASSAGE_60 });
    const nl = replyGuards.correctReply(PHONE, summary('nl'), {});
    expect(nl.message).toContain(giftCards.termsText('nl'));
    expect(nl.message).toMatch(/binnen 24 uur/);
    // Not twice.
    expect(replyGuards.correctReply(PHONE, nl, {}).message).toBe(nl.message);
  });

  test('without a checked card nothing is added', () => {
    const out = replyGuards.correctReply(PHONE, summary(), {});
    expect(out.message).toBe(summary().message);
  });
});

describe('book_appointment with pay_with_gift_card', () => {
  test('books a pay-first massage straight away: note with the number, gift_card row, team email, no link', async () => {
    await checkedShownConfirmed();
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.success).toBe(true);
    expect(r.paidWithGiftCard).toBe(true);
    expect(r.requiresPayment).toBe(false);
    const call = mindbody.addAppointment.mock.calls[0][0];
    expect(call.notes).toMatch(/GIFT CARD 123456789012 — NOT REDEEMED YET/);
    expect(call.notes).not.toMatch(/UNPAID — pay on location/);
    expect(db.logBookingEvent).toHaveBeenCalledWith(expect.objectContaining({ status: 'gift_card', giftCardHash: giftCards.hashOf('123456789012'), amountCents: price(MASSAGE_60) }));
    expect(email.sendGiftCardBookedEmail).toHaveBeenCalledWith(expect.objectContaining({ giftCardNumber: '123456789012', amountCents: price(MASSAGE_60) }));
    expect(conversations.get(PHONE)?.pendingBookings || []).toEqual([]);
    expect(conversations.get(PHONE)?.payFirstLinkPending).toBeFalsy();
  });

  test('without a card checked in this chat nothing is booked', async () => {
    conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredSlots: [{ sessionTypeId: MASSAGE_60, dateTime: START }] });
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.error).toBe('gift_card_not_checked');
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
  });

  test('a card checked for another treatment does not pay for this one', async () => {
    await checkedShownConfirmed(FLOAT);
    conversations.set(PHONE, { offeredSlots: [{ sessionTypeId: MASSAGE_60, dateTime: START }] });
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.error).toBe('gift_card_not_checked');
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
  });

  test('the terms must have been shown before the Confirm tap', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(50000);
    await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: MASSAGE_60 });
    conversations.set(PHONE, { lang: 'en', bookingConfirmedAt: Date.now(), offeredSlots: [{ sessionTypeId: MASSAGE_60, dateTime: START }] });
    jest.advanceTimersByTime(1000);
    replyGuards.onSent(PHONE, replyGuards.correctReply(PHONE, summary(), {}), {}); // shown AFTER the tap
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.error).toBe('gift_card_terms_not_shown');
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
  });

  test('the balance is read again right before booking', async () => {
    await checkedShownConfirmed();
    mindbody.getGiftCardBalanceCents.mockResolvedValue(1000); // used since the check
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.error).toBe('gift_card_to_team');
    expect(r.message).toMatch(/forward_gift_card_request/);
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
  });

  test('what is booked on the card elsewhere counts at booking time too', async () => {
    await checkedShownConfirmed();
    db.getGiftCardReservedCents.mockResolvedValue(49000);
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.error).toBe('gift_card_to_team');
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
  });

  test('two bookings on the same card at the same moment: only one gets the balance', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(price(MASSAGE_60) + 1000);
    const card = { number: '123456789012', hash: giftCards.hashOf('123456789012') };
    const [a, b] = await Promise.all([
      giftCards.recheckForBooking(card, price(MASSAGE_60)),
      giftCards.recheckForBooking(card, price(MASSAGE_60)),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    // Once the winner's row is saved the DB counts it and later checks skip the hold.
    jest.advanceTimersByTime(10);
    giftCards.releaseHold(a.holdId || b.holdId);
    jest.advanceTimersByTime(10);
    expect((await giftCards.recheckForBooking(card, price(MASSAGE_60))).ok).toBe(true);
  });

  test('a check whose DB read began before the row was saved still counts the hold', async () => {
    const card = { number: '123456789012', hash: giftCards.hashOf('123456789012') };
    mindbody.getGiftCardBalanceCents.mockResolvedValue(price(MASSAGE_60) + 1000);
    const first = await giftCards.recheckForBooking(card, price(MASSAGE_60));
    expect(first.ok).toBe(true);
    // Second check starts; its reserved-sum read returns before the first row exists...
    let releaseRead;
    db.getGiftCardReservedCents.mockImplementationOnce(() => new Promise(r => { releaseRead = () => r(0); }));
    const second = giftCards.recheckForBooking(card, price(MASSAGE_60));
    await Promise.resolve(); await Promise.resolve();
    // ...then the first booking's row is saved and its hold released.
    jest.advanceTimersByTime(5);
    giftCards.releaseHold(first.holdId);
    releaseRead();
    expect((await second).ok).toBe(false);
  });

  test('a DB error on the reserved amount refuses instead of assuming nothing is booked', async () => {
    await checkedShownConfirmed();
    db.getGiftCardReservedCents.mockRejectedValue(new Error('db down'));
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.error).toBe('gift_card_to_team');
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
  });

  test('no row saved → the appointment is rolled back (the row is what holds the amount on the card)', async () => {
    await checkedShownConfirmed();
    db.logBookingEvent.mockResolvedValue(undefined);
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.error).toBe('booking_failed');
    expect(mindbody.cancelAppointment).toHaveBeenCalledWith(5501);
    expect(email.sendGiftCardBookedEmail).not.toHaveBeenCalled();
  });

  test('a failed team email is flagged for review; the booking stands', async () => {
    await checkedShownConfirmed();
    email.sendGiftCardBookedEmail.mockRejectedValueOnce(new Error('smtp'));
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.success).toBe(true);
    expect(db.logError).toHaveBeenCalledWith('gift_card_email_failed', expect.stringMatching(/redeem it at the visit/), '', expect.any(String));
  });

  test('a repeat of the same booking is never put in the cart for online payment', async () => {
    await checkedShownConfirmed();
    db.getRecentBooking.mockResolvedValueOnce({ id: 900, status: 'gift_card', mindbody_appointment_id: 5501, customer_name: null });
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.already_booked).toBe(true);
    expect(r.requiresPayment).toBe(false);
    expect(mindbody.addAppointment).not.toHaveBeenCalled();
    expect(conversations.get(PHONE)?.pendingBookings || []).toEqual([]);
  });
});

describe('cancelling a gift-card booking', () => {
  const cancelIt = async (start) => {
    conversations.set(PHONE, {
      cancelConfirmedAt: Date.now(),
      knownAppointments: { 5501: { dateTime: start, serviceName: 'Massage 60' } },
    });
    db.query.mockImplementation(async (sql) => (/status IN \('gift_card'/.test(sql) ? { rows: [{ amount_cents: 13000, service_name: 'Massage 60', status: 'gift_card', mindbody_sale_id: null }] } : { rows: [] }));
    return toolCancelAppointments(PHONE, { appointment_ids: [5501] });
  };

  test('inside 24 hours: the team is told to redeem the card, and the amount stays held on the card', async () => {
    const r = await cancelIt('2026-12-10T18:00:00');
    expect(db.query).toHaveBeenCalledWith(expect.stringMatching(/UPDATE booking_events SET status = \$2/), [5501, 'gift_card_owed']);
    expect(r.cancelled).toEqual([5501]);
    expect(db.markConversationEscalated).toHaveBeenCalledWith(PHONE, expect.stringMatching(/Gift-card booking cancelled inside 24h.*redeem €130 from the gift card/));
    expect(email.sendCancellationNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ statusNote: expect.stringMatching(/GIFT CARD.*redeem €130/) }));
  });

  test('in time: nothing to redeem', async () => {
    await cancelIt('2026-12-18T14:00:00');
    expect(db.query).toHaveBeenCalledWith(expect.stringMatching(/UPDATE booking_events SET status = \$2/), [5501, 'cancelled']);
    expect(email.sendCancellationNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ statusNote: expect.stringMatching(/cancelled in time: nothing to redeem/) }));
  });
});

// After Mindbody's API team confirmed (11 Dec 2026) that a gift card can pay
// through the API: with GIFT_CARD_AUTO_REDEEM=on the bot takes the amount off
// the card right after booking, and a cancel in time returns it as account
// credit. Whatever goes wrong there, the booking stands and the desk redeems
// as in the first version — and a payment is never sent twice.
describe('redeeming the card automatically (GIFT_CARD_AUTO_REDEEM=on)', () => {
  beforeEach(() => { process.env.GIFT_CARD_AUTO_REDEEM = 'on'; });

  test('switched off: nothing is charged, the desk redeems', async () => {
    delete process.env.GIFT_CARD_AUTO_REDEEM;
    await checkedShownConfirmed();
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.success).toBe(true);
    expect(mindbody.payAppointmentWithGiftCard).not.toHaveBeenCalled();
    expect(email.sendGiftCardBookedEmail).toHaveBeenCalledWith(expect.objectContaining({ redeemed: 'no' }));
    expect(r.message).toMatch(/bring the gift card/);
  });

  test('the summary carries the credit-back terms', async () => {
    mindbody.getGiftCardBalanceCents.mockResolvedValue(50000);
    await toolCheckGiftCard(PHONE, { gift_card_number: CARD, session_type_id: MASSAGE_60 });
    const sent = replyGuards.correctReply(PHONE, summary('nl'), {});
    expect(sent.message).toMatch(/meteen van je cadeaubon af.*tegoed op je Renessence-account/);
  });

  test('pays the booked appointment from the card, marks the row paid and fixes the note', async () => {
    await checkedShownConfirmed();
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.success).toBe(true);
    expect(mindbody.findSinglePricingOption).toHaveBeenCalledWith(MASSAGE_60, price(MASSAGE_60));
    expect(mindbody.payAppointmentWithGiftCard).toHaveBeenCalledTimes(1);
    expect(mindbody.payAppointmentWithGiftCard).toHaveBeenCalledWith({ clientId: 7, appointmentId: 5501, pricingOptionId: '100037', amountCents: price(MASSAGE_60), cardNumber: '123456789012' });
    expect(db.markGiftCardRedeemed).toHaveBeenCalledWith(900, '22800');
    const note = mindbody.updateAppointmentNotes.mock.calls[0][1];
    expect(note).toMatch(/PAID WITH GIFT CARD 123456789012 \(sale 22800\)/);
    expect(note).not.toMatch(/NOT REDEEMED/);
    expect(email.sendGiftCardBookedEmail).toHaveBeenCalledWith(expect.objectContaining({ redeemed: 'yes', saleId: '22800' }));
    expect(r.message).toMatch(/do not need to bring the gift card/);
  });

  test('no single pricing option at our price: nothing charged, the desk redeems', async () => {
    mindbody.findSinglePricingOption.mockResolvedValue(null);
    await checkedShownConfirmed();
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.success).toBe(true);
    expect(mindbody.payAppointmentWithGiftCard).not.toHaveBeenCalled();
    expect(email.sendGiftCardBookedEmail).toHaveBeenCalledWith(expect.objectContaining({ redeemed: 'no' }));
  });

  test('Mindbody refuses the card: the booking stands, the desk redeems', async () => {
    const err = new Error('400');
    err.response = { status: 400, data: { Error: { Message: 'Insufficient balance' } } };
    mindbody.payAppointmentWithGiftCard.mockRejectedValue(err);
    await checkedShownConfirmed();
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.success).toBe(true);
    expect(mindbody.cancelAppointment).not.toHaveBeenCalled();
    expect(db.markGiftCardRedeemed).not.toHaveBeenCalled();
    expect(email.sendGiftCardBookedEmail).toHaveBeenCalledWith(expect.objectContaining({ redeemed: 'no' }));
  });

  test('an unclear answer is never retried: the team checks the sales', async () => {
    const err = new Error('timeout');
    err.code = 'SALE_OUTCOME_UNKNOWN';
    mindbody.payAppointmentWithGiftCard.mockRejectedValue(err);
    await checkedShownConfirmed();
    const r = await toolBookAppointment(PHONE, { session_type_id: MASSAGE_60, start_date_time: START, pay_with_gift_card: true });
    expect(r.success).toBe(true);
    expect(mindbody.payAppointmentWithGiftCard).toHaveBeenCalledTimes(1);
    expect(db.logError).toHaveBeenCalledWith('gift_card_sale_unknown', expect.stringMatching(/do not redeem twice/), '', expect.any(String));
    expect(email.sendGiftCardBookedEmail).toHaveBeenCalledWith(expect.objectContaining({ redeemed: 'unknown' }));
  });

  describe('cancelling a booking already paid from the card', () => {
    const cancelPaid = async (start, opts = {}) => {
      conversations.set(PHONE, {
        cancelConfirmedAt: Date.now(),
        knownAppointments: { 5501: { dateTime: start, serviceName: 'Massage 60' } },
      });
      db.query.mockImplementation(async (sql) => (/status IN \('gift_card'/.test(sql) ? { rows: [{ amount_cents: 13000, service_name: 'Massage 60', status: 'gift_card_paid', mindbody_sale_id: '22800' }] } : { rows: [] }));
      return toolCancelAppointments(PHONE, { appointment_ids: [5501], ...opts });
    };

    test('in time: the sale goes back as account credit and the guest is told', async () => {
      const r = await cancelPaid('2026-12-18T14:00:00');
      expect(mindbody.returnSaleToAccountCredit).toHaveBeenCalledWith('22800');
      expect(db.query).toHaveBeenCalledWith(expect.stringMatching(/UPDATE booking_events SET status = \$2/), [5501, 'cancelled']);
      expect(r.policy_note).toMatch(/credit on the customer's Renessence account/);
      expect(email.sendCancellationNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ statusNote: expect.stringMatching(/returned the sale.*account credit/) }));
    });

    test('inside 24 hours: the payment is kept, nothing is returned or held', async () => {
      const r = await cancelPaid('2026-12-10T18:00:00');
      expect(mindbody.returnSaleToAccountCredit).not.toHaveBeenCalled();
      expect(db.query).toHaveBeenCalledWith(expect.stringMatching(/UPDATE booking_events SET status = \$2/), [5501, 'cancelled']);
      expect(db.markConversationEscalated).toHaveBeenCalledWith(PHONE, expect.stringMatching(/already paid from the gift card/));
      expect(r.within24h).toBe(true);
    });

    test('the return fails: the team is asked to do it, the guest hears the team will', async () => {
      mindbody.returnSaleToAccountCredit.mockRejectedValue(new Error('500'));
      const r = await cancelPaid('2026-12-18T14:00:00');
      expect(mindbody.returnSaleToAccountCredit).toHaveBeenCalledTimes(1);
      expect(db.logError).toHaveBeenCalledWith('gift_card_return_failed', expect.stringMatching(/never twice/), '', expect.any(String));
      expect(db.markConversationEscalated).toHaveBeenCalledWith(PHONE, expect.stringMatching(/Return gift-card sale 22800/));
      expect(r.policy_note).toMatch(/our team will put the amount back/);
    });

    test('a reschedule keeps the payment and asks the team to link it', async () => {
      await cancelPaid('2026-12-18T14:00:00', { is_reschedule: true });
      expect(mindbody.returnSaleToAccountCredit).not.toHaveBeenCalled();
      expect(db.markConversationEscalated).toHaveBeenCalledWith(PHONE, expect.stringMatching(/link sale 22800/));
    });
  });
});
