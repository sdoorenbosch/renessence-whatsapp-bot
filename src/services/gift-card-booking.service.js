const crypto = require('crypto');
const logger = require('../utils/logger');
const db = require('../data/database');
const mindbodyService = require('./mindbody.service');
const conversationService = require('./conversation.service');
const { normalizeGiftCard, isOldGiftCard } = require('./gift-card-check.service');

// Booking with a gift card (team decision, Dec 2026). Before, every gift-card
// booking went to the team by email. Now the bot checks the balance in
// Mindbody and, when it covers the treatment, books it straight away. Nothing
// is redeemed online — the Mindbody API can read a balance but we have not
// verified paying with it — so the desk redeems the card at the visit, and
// also on a no-show or a cancellation inside 24 hours. The guest is told that
// in the confirmation summary (added in code, reply-guards.js) before Confirm.
//
// What the code guarantees, whatever the model does:
//  - the balance comes from Mindbody, never from the model or the guest;
//  - an amount already booked on the same card and not yet redeemed counts as
//    spoken for (booking_events.gift_card_hash), so one card can't pay twice;
//  - a balance of 0 means "cannot tell" (Mindbody answers an unknown number
//    with 0), so it goes to the team like before;
//  - the exact balance is never told to the model or the guest, and lookups
//    are capped per chat and in total, so the bot can't be used to find out
//    which numbers are valid gift cards.

const MIN_LENGTH = 6;
const PER_CHAT_CARDS = 3;            // distinct numbers per chat per day
const PER_CHAT_LOOKUPS = 10;         // lookups per chat per day
const GLOBAL_LOOKUPS_PER_HOUR = 100; // all chats together
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
// How long a checked card stays usable for book_appointment without a new
// check. The balance is read again at booking time anyway.
const CHECK_VALID_MS = 60 * 60 * 1000;

const perChat = new Map(); // from -> [{ at, hash }]
// Bookings between "balance re-read" and "row saved": two chats booking on the
// same card at the same moment must not both see the full balance (review,
// 9 Dec 2026). Check-and-hold happens without an await in between, so it is
// atomic in this single process; a hold is released once the booking row
// exists (it then counts in the DB) and expires on its own as a safety net.
const HOLD_MS = 2 * 60 * 1000;
const holds = new Map(); // id -> { hash, cents, at }
let nextHold = 1;
// A released hold (its row is saved) still counts for a check that STARTED
// before the release: that check's DB read may have run before the row
// existed (review, 9 Dec 2026).
function heldCents(hash, checkStartedAt, now = Date.now()) {
  let sum = 0;
  for (const [id, h] of holds) {
    if (now - h.at > HOLD_MS) { holds.delete(id); continue; }
    if (h.hash !== hash) continue;
    if (!h.savedAt || h.savedAt >= checkStartedAt) sum += h.cents;
  }
  return sum;
}
function releaseHold(id) {
  const h = id ? holds.get(id) : null;
  if (h) h.savedAt = Date.now();
}
let globalLookups = [];    // timestamps

function hashOf(normalized) {
  return crypto.createHash('sha256').update(`renessence-gift-card:${normalized}`).digest('hex');
}

function last4(normalized) {
  return normalized.slice(-4);
}

/** Room for one more lookup of this card from this chat? Records it when there is. */
function takeLookup(from, hash, now = Date.now()) {
  globalLookups = globalLookups.filter(t => now - t < HOUR_MS);
  const mine = (perChat.get(from) || []).filter(x => now - x.at < DAY_MS);
  const cards = new Set(mine.map(x => x.hash));
  if (!cards.has(hash) && cards.size >= PER_CHAT_CARDS) return 'too_many_cards';
  if (mine.length >= PER_CHAT_LOOKUPS) return 'too_many_lookups';
  if (globalLookups.length >= GLOBAL_LOOKUPS_PER_HOUR) return 'busy';
  mine.push({ at: now, hash });
  perChat.set(from, mine);
  globalLookups.push(now);
  return null;
}

/** Balance minus what is already booked on this card and not redeemed yet. Throws on any failure. */
async function availableCents(normalized, hash) {
  const balance = await mindbodyService.getGiftCardBalanceCents(normalized);
  if (!balance) return { balance: 0, available: 0 };
  const reserved = await db.getGiftCardReservedCents(hash);
  return { balance, available: balance - reserved };
}

/**
 * Does this card cover this price? Called by the check_gift_card tool.
 * Returns { status } with one of:
 *   old_system | too_short | limit | unknown (0 or lookup failed) |
 *   not_enough | covers
 * On "covers" the card is remembered on the conversation for book_appointment.
 */
async function checkCard(from, rawNumber, { sessionTypeId, priceCents }) {
  const startedAt = Date.now();
  if (isOldGiftCard(rawNumber)) return { status: 'old_system' };
  const normalized = normalizeGiftCard(rawNumber);
  if (normalized.length < MIN_LENGTH) return { status: 'too_short' };
  const hash = hashOf(normalized);
  const limited = takeLookup(from, hash);
  if (limited) {
    logger.warn(`[${from}] gift-card lookup refused: ${limited}`);
    return { status: 'limit', reason: limited };
  }
  let result;
  try {
    result = await availableCents(normalized, hash);
  } catch (err) {
    logger.error(`[${from}] gift-card balance check failed:`, err.message);
    return { status: 'unknown', reason: 'lookup_failed' };
  }
  // Empty, unknown and too low get ONE answer (review, 9 Dec 2026): telling
  // them apart would show someone guessing numbers which ones are real cards.
  if (!result.balance || result.available - heldCents(hash, startedAt) < priceCents) return { status: 'unknown', reason: result.balance ? 'not_enough' : 'zero_balance' };
  conversationService.set(from, {
    giftCard: { number: normalized, hash, last4: last4(normalized), sessionTypeId: Number(sessionTypeId), priceCents, checkedAt: Date.now(), termsShownAt: null },
  });
  return { status: 'covers' };
}

/** The checked card on this conversation, when it is still fresh. */
function currentCard(from, now = Date.now()) {
  const card = conversationService.get(from)?.giftCard;
  if (!card || !card.checkedAt || now - card.checkedAt > CHECK_VALID_MS) return null;
  return card;
}

/**
 * Right before booking: read the balance again, subtract what is booked or
 * being booked on the card, and hold the amount. Never throws: { ok, holdId }
 * or { ok: false, reason }. The caller releases the hold once the booking row
 * is saved (or the booking failed).
 */
async function recheckForBooking(card, priceCents) {
  const startedAt = Date.now();
  try {
    const { balance, available } = await availableCents(card.number, card.hash);
    // From here to the hold there is no await: check and hold are one step.
    if (!balance) return { ok: false, reason: 'zero_balance' };
    if (available - heldCents(card.hash, startedAt) < priceCents) return { ok: false, reason: 'not_enough' };
    const holdId = nextHold++;
    holds.set(holdId, { hash: card.hash, cents: priceCents, at: Date.now() });
    return { ok: true, holdId };
  } catch (err) {
    logger.error('gift-card recheck before booking failed:', err.message);
    return { ok: false, reason: 'lookup_failed' };
  }
}

const TERMS = {
  nl: '🎁 Je betaalt met je cadeaubon. Neem hem mee naar de balie, daar schrijven we het bedrag af. Kom je niet, of annuleer je binnen 24 uur voor je afspraak, dan schrijven we het bedrag toch van je cadeaubon af.',
  en: "🎁 You're paying with your gift card. Please bring it to reception, where we'll redeem the amount. If you don't show up, or cancel within 24 hours of your appointment, the amount is still redeemed from your gift card.",
};
// With automatic redemption on, the bot takes the amount off the card in
// Mindbody right after booking. A card can't be topped up again through the
// API, so a cancel in time gets the amount back as account credit — done by
// the team after checking the guest owns the card (see toolCancelAppointments).
const TERMS_AUTO = {
  nl: '🎁 Je betaalt met je cadeaubon: we schrijven het bedrag meteen van je cadeaubon af. Annuleer je meer dan 24 uur voor je afspraak, dan krijg je het bedrag terug als tegoed op je Renessence-account. Kom je niet, of annuleer je binnen 24 uur, dan krijg je het niet terug.',
  en: "🎁 You're paying with your gift card: we redeem the amount from your gift card right away. If you cancel more than 24 hours before your appointment, you get the amount back as credit on your Renessence account. If you don't show up, or cancel within 24 hours, it is not returned.",
};
// Off unless GIFT_CARD_AUTO_REDEEM=on: switched on only after a test with a
// real card, so until then the desk redeems as before.
const autoRedeemEnabled = () => String(process.env.GIFT_CARD_AUTO_REDEEM || '').toLowerCase() === 'on';
const termsText = (lang) => {
  const t = autoRedeemEnabled() ? TERMS_AUTO : TERMS;
  return lang === 'nl' ? t.nl : t.en;
};
const hasTerms = (text) => [...Object.values(TERMS), ...Object.values(TERMS_AUTO)].some(t => String(text || '').includes(t));

function _reset() { perChat.clear(); globalLookups = []; holds.clear(); }

module.exports = {
  checkCard, currentCard, recheckForBooking, releaseHold, termsText, hasTerms, hashOf, autoRedeemEnabled,
  PER_CHAT_CARDS, PER_CHAT_LOOKUPS, GLOBAL_LOOKUPS_PER_HOUR, CHECK_VALID_MS, _reset,
};
