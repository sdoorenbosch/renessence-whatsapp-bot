/**
 * Journeys after the link — payment, expiry, cancellation (Nov 2026).
 *
 * book_journey (tool-implementations.js) books the room steps in Mindbody as
 * unpaid, holds a therapist step as a pay-first row and mints ONE Stripe
 * session. From then on the journey_bookings row is the truth and every move
 * is a compare-and-swap on it, so the webhook, the sweep and a cancel can
 * race without double work:
 *
 *   awaiting_payment ─paid─▶ paying ─▶ paid | paid_unbooked
 *          └──expired / sweep──▶ expired   (all steps released together)
 *
 * The pay-first rules hold here too: money taken without every step booked
 * always logs an error, sets "Needs reply" and emails the team; an unclear
 * Mindbody outcome is settled by reading Mindbody, never by booking again.
 */
const db = require('../data/database');
const paymentService = require('./payment.service');
const mindbodyService = require('./mindbody.service');
const emailService = require('./email.service');
const conversationService = require('./conversation.service');
const payFirst = require('./pay-first.service');
const { isPayFirst } = require('../config/pay-first');
const logger = require('../utils/logger');

const isWeb = (phone) => String(phone || '').startsWith('web_');
const eur = (cents) => (Number(cents) / 100).toFixed(Number(cents) % 100 === 0 ? 0 : 2);
const time = (dt) => String(dt).slice(11, 16);
const JOURNEY_NAMES = { recover: 'RECOVER', radiance: 'RADIANCE' };

function journeyName(j) {
  const base = JOURNEY_NAMES[j.journey_id] || String(j.journey_id || '').toUpperCase();
  return j.variant === 'short' ? `${base} Short` : base;
}

function scheduleLines(steps) {
  return (steps || []).map(s => `${time(s.dateTime)} ${s.label}`).join('\n');
}

const T = {
  confirmed: (lang, j, massagePending) => (lang === 'nl'
    ? `Je combinatiebehandeling ${journeyName(j)} op ${payFirst.whenLabel(j.steps[0].dateTime, 'nl').replace(/ om \d\d:\d\d$/, '')} is betaald en geboekt ✨\n\n${scheduleLines(j.steps)}\n\nKom op tijd voor je eerste behandeling; tussen de behandelingen kun je ontspannen in de lounge.${massagePending ? '\n\nDe bevestiging van je massage volgt apart.' : ''}`
    : `Your ${journeyName(j)} combination on ${payFirst.whenLabel(j.steps[0].dateTime, 'en').replace(/ at \d\d:\d\d$/, '')} is paid and booked ✨\n\n${scheduleLines(j.steps)}\n\nPlease arrive on time for your first treatment; between treatments you can relax in the lounge.${massagePending ? '\n\nThe confirmation of your massage follows separately.' : ''}`),
  released: (lang, j) => (lang === 'nl'
    ? `Je combinatiebehandeling ${journeyName(j)} op ${payFirst.whenLabel(j.steps[0].dateTime, 'nl')} is vrijgegeven, omdat de betaling niet op tijd binnen was. Er is niets afgeschreven. Wil je opnieuw boeken? Laat het me weten.`
    : `Your ${journeyName(j)} combination on ${payFirst.whenLabel(j.steps[0].dateTime, 'en')} has been released because the payment did not come through in time. Nothing was charged. Would you like to book again? Just let me know.`),
  paidUnbooked: (lang, j) => (lang === 'nl'
    ? `We hebben je betaling voor de combinatiebehandeling ${journeyName(j)} ontvangen, maar konden niet alles automatisch vastleggen. Ons team neemt zo snel mogelijk contact met je op — je hoeft niets opnieuw te betalen.`
    : `We received your payment for the ${journeyName(j)} combination, but could not secure everything automatically. Our team will contact you as soon as possible — you will never be asked to pay again.`),
};

async function send(phone, text) {
  if (isWeb(phone)) return;
  await payFirst.sendGuestMessage(phone, text);
}

function teamAlert(j, subject, details) {
  db.markConversationEscalated(j.phone, subject.slice(0, 120));
  emailService.sendEscalationEmail({
    customerName: j.customer_name || 'Unknown',
    customerPhone: j.phone,
    customerEmail: null,
    message: `${subject}\n\nJourney: ${journeyName(j)} (id ${j.id}) — €${eur(j.price_cents)}\n${scheduleLines(j.steps)}\n${details || ''}`,
  }).catch(err => logger.error('Journey team email failed:', err.message));
}

async function findJourney(session) {
  const j = await db.getJourneyBySession(session.id);
  if (j) return j;
  if (session.metadata?.journey === 'true' && session.metadata?.journey_booking_id) {
    return db.getJourneyBooking(session.metadata.journey_booking_id);
  }
  return null;
}

/** Stripe says paid. Returns { httpStatus, handled } like payFirst.handlePaid. */
async function handlePaid(session) {
  let j;
  try { j = await findJourney(session); } catch (_) { return { httpStatus: 500, handled: true }; }
  if (!j) return { httpStatus: 200, handled: session.metadata?.journey === 'true' };
  if (session.payment_status && !['paid', 'no_payment_required'].includes(session.payment_status)) {
    db.logError('journey_completed_unpaid', `Journey session ${session.id} completed with payment_status '${session.payment_status}'. Check it in Stripe.`, '', JSON.stringify({ journeyId: j.id }));
    return { httpStatus: 200, handled: true };
  }
  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || null;

  const claim = await db.updateJourneyIfStatus(j.id, ['awaiting_payment'], { status: 'paying', paidAt: new Date().toISOString() });
  if (claim === null) return { httpStatus: 500, handled: true };
  if (claim === false) {
    const now = await db.getJourneyBooking(j.id);
    if (now && ['expired', 'failed', 'cancelled'].includes(now.status)) {
      // Money for a journey whose times were already released (or that the
      // guest cancelled): never silent, never re-booked by itself — the team
      // rebooks or refunds.
      const moved = await db.updateJourneyIfStatus(j.id, ['expired', 'failed', 'cancelled'], { status: 'paid_unbooked', paidAt: new Date().toISOString() });
      if (moved) {
        db.logError('journey_paid_unbooked', `€${eur(j.price_cents)} paid for journey ${j.id} (${j.phone}) after it was released. Rebook in Mindbody or refund in Stripe.`, '', JSON.stringify({ journeyId: j.id, sessionId: session.id, paymentIntent }));
        teamAlert(j, `ACTION — €${eur(j.price_cents)} PAID for a released journey: rebook or refund`,
          `${paymentIntent ? `Stripe payment: https://dashboard.stripe.com/payments/${paymentIntent}\n` : ''}The guest paid after the payment window closed and the times were released. Book the steps again in Mindbody (note "✅ PAID online") or refund in Stripe.`);
        await send(j.phone, T.paidUnbooked(j.lang, j));
      }
    }
    return { httpStatus: 200, handled: true }; // already paying/paid: a duplicate event
  }

  const rows = await db.getJourneyStepRows(j.id);
  if (!rows.length) {
    // Steps unreadable (DB hiccup): never "paid and booked" on a guess.
    await needsReview(j, 'the journey steps could not be read after payment');
    return { httpStatus: 200, handled: true };
  }
  const paidOn = new Date().toISOString().slice(0, 10);
  for (const r of rows.filter(x => !x.pay_first)) {
    await db.updateBookingEventIfStatus(r.id, ['pending'], { status: 'paid', paidAt: new Date().toISOString(), stripeSessionId: session.id, stripePaymentIntent: paymentIntent });
    if (r.mindbody_appointment_id) {
      mindbodyService.updateAppointmentNotes?.(r.mindbody_appointment_id, `📱 WhatsApp Bot | ✅ PAID online — journey ${journeyName(j)} €${eur(j.price_cents)} (Stripe, ${paidOn})`)
        ?.catch?.(err => logger.warn(`Journey ${j.id}: notes update failed for ${r.mindbody_appointment_id}:`, err.message));
    }
  }

  let outcome = 'paid';
  const therapist = rows.find(x => x.pay_first);
  if (therapist) {
    // The massage's own confirmation is folded into the journey's one message.
    await db.mergePayFirst(therapist.id, { journeyConfirmPending: true });
    const claimed = await db.claimPayFirst(therapist.id, session.id, { paymentIntent, amountCents: therapist.amount_cents, paymentMethod: session.payment_method_types?.[0] || null });
    outcome = claimed === true ? await payFirst.finalize(therapist.id) : 'not_claimed';
    if (outcome !== 'paid') await db.mergePayFirst(therapist.id, { journeyConfirmPending: false });
    if (outcome === 'not_claimed') {
      db.logError('journey_massage_unclaimed', `Journey ${j.id} is paid but its massage row ${therapist.id} could not be claimed. Check and book it by hand.`, '', JSON.stringify({ journeyId: j.id }));
      teamAlert(j, `ACTION — journey paid, massage NOT booked: book it by hand`, `Massage row ${therapist.id} could not be claimed after payment.`);
    }
  }

  if (outcome === 'paid_unbooked') {
    // settlePaidUnbooked already alerted the team and told the guest.
    await db.updateJourneyIfStatus(j.id, ['paying'], { status: 'paid_unbooked' });
    return { httpStatus: 200, handled: true };
  }
  await db.updateJourneyIfStatus(j.id, ['paying'], { status: 'paid' });
  await send(j.phone, T.confirmed(j.lang, j, outcome !== 'paid' && !!therapist));
  // Not awaited: Mindbody can take up to 30 s and Stripe must get its answer.
  module.exports.recordMindbodySale(j.id)
    .catch(err => logger.error(`Journey ${j.id}: recording the Mindbody sale failed:`, err.message));
  return { httpStatus: 200, handled: true };
}

/**
 * Put the online payment of a paid journey in Mindbody as one sale, so the
 * desk can close the invoice (Paula, 21 Dec 2026: the journey showed "PAID
 * online" in the notes, but the invoice could not be closed). Off until
 * MINDBODY_ONLINE_PAYMENT_METHOD_ID names the site's custom payment method
 * for online payments.
 *
 * Only when everything is certain: every step booked and paid, the client
 * known, each step's 1x pricing option found at our regular price and the
 * shares adding up to what the guest paid. Anything else is left to the desk
 * (the note already says PAID online), never guessed. A sale is attempted at
 * most once; an unclear answer goes to the team instead of a second try.
 * Returns what happened, for the tests and the log.
 */
async function recordMindbodySale(journeyId) {
  const methodId = Number(process.env.MINDBODY_ONLINE_PAYMENT_METHOD_ID) || null;
  if (!methodId) return 'off';
  const j = await db.getJourneyBooking(journeyId);
  if (!j || j.status !== 'paid' || j.mindbody_sale) return 'skipped';
  const manual = (why) => {
    db.logError('journey_sale_manual', `Journey ${j.id} (${journeyName(j)}) is paid online but its sale was not put in Mindbody: ${why}. Close the invoice by hand with the online payment method (€${eur(j.price_cents)}).`, '', JSON.stringify({ journeyId: j.id }));
    return 'manual';
  };
  if (!j.mindbody_client_id) return manual('the Mindbody client is not known');
  const rows = (await db.getJourneyStepRows(j.id)).filter(r => r.status !== 'cancelled');
  if (!rows.length || rows.some(r => r.status !== 'paid' || !r.mindbody_appointment_id || !r.session_type_id)) {
    return manual('not every step is booked and paid');
  }
  if (rows.reduce((sum, r) => sum + Number(r.amount_cents || 0), 0) !== Number(j.price_cents)) {
    return manual('the step amounts do not add up to the journey price');
  }
  const prices = paymentService.PRICE_MAP || {};
  const items = [];
  for (const r of rows) {
    const regular = Number(prices[r.session_type_id]) || 0;
    const discountCents = regular - Number(r.amount_cents);
    if (!regular || discountCents < 0) return manual(`no regular price for ${r.service_name}`);
    let pricingOptionId = null;
    try { pricingOptionId = await mindbodyService.findSinglePricingOption(r.session_type_id, regular); } catch (_) { /* below */ }
    if (!pricingOptionId) return manual(`no single pricing option at €${eur(regular)} for ${r.service_name}`);
    items.push({ pricingOptionId, appointmentId: r.mindbody_appointment_id, discountCents });
  }

  if (await db.claimJourneySale(j.id) !== true) return 'skipped';
  try {
    const saleId = await mindbodyService.recordOnlinePayment({ clientId: j.mindbody_client_id, items, amountCents: Number(j.price_cents), paymentMethodId: methodId });
    await db.setJourneySale(j.id, saleId);
    logger.info(`Journey ${j.id}: online payment recorded in Mindbody as sale ${saleId}`);
    return 'recorded';
  } catch (err) {
    const detail = err.response?.data?.Error?.Message || err.message;
    if (err.code === 'SALE_OUTCOME_UNKNOWN') {
      await db.setJourneySale(j.id, 'unknown');
      db.logError('journey_sale_unknown', `Journey ${j.id}: Mindbody did not answer clearly when recording the online payment (${detail}). Check the client's sales in Mindbody before closing the invoice — it may already be there.`, '', JSON.stringify({ journeyId: j.id }));
      teamAlert(j, 'CHECK — journey payment may or may not be in Mindbody',
        `The online payment (€${eur(j.price_cents)}) was sent to Mindbody, but Mindbody did not answer clearly. Look at the client's sales: if the sale is there, nothing to do; if not, close the invoice by hand with the online payment method. Do not record it twice.`);
      return 'unknown';
    }
    await db.setJourneySale(j.id, 'failed');
    db.logError('journey_sale_failed', `Journey ${j.id}: Mindbody refused the online payment sale (${detail}). Close the invoice by hand with the online payment method (€${eur(j.price_cents)}).`, '', JSON.stringify({ journeyId: j.id }));
    return 'failed';
  }
}

/** Money in, outcome unclear: the team looks at it. Once per journey (compare-and-swap). */
async function needsReview(j, why) {
  const moved = await db.updateJourneyIfStatus(j.id, ['paying'], { status: 'needs_review' });
  if (moved !== true) return;
  db.logError('journey_needs_review', `Journey ${j.id} (${j.phone}) is PAID but ${why}. Check Mindbody and the guest.`, '', JSON.stringify({ journeyId: j.id }));
  teamAlert(j, `ACTION — journey PAID, check it: ${why}`, 'Check every step in Mindbody, book what is missing (note "✅ PAID online") or refund, and tell the guest.');
}

/**
 * A journey left in 'paying' (restart mid-payment): finish it from what its
 * massage row says, or hand it to the team — a paid guest never hears nothing.
 */
async function settleStuckPaying(j) {
  const rows = await db.getJourneyStepRows(j.id);
  if (!rows.length) return needsReview(j, 'its steps could not be read');
  const massage = rows.find(r => r.pay_first);
  if (!massage || massage.status === 'paid') {
    if (massage) await db.mergePayFirst(massage.id, { journeyConfirmPending: false });
    if (await db.updateJourneyIfStatus(j.id, ['paying'], { status: 'paid' }) === true) await send(j.phone, T.confirmed(j.lang, j, false));
    return;
  }
  if (massage.status === 'paid_unbooked') {
    await db.updateJourneyIfStatus(j.id, ['paying'], { status: 'paid_unbooked' });
    return;
  }
  await needsReview(j, `its massage was not booked (row ${massage.id} is '${massage.status}')`);
}

/** Release every step of an unpaid journey at once. true when this call released it. */
async function releaseJourney(j, reason) {
  const ok = await db.updateJourneyIfStatus(j.id, ['awaiting_payment', 'booking_rooms'], { status: 'expired', cancelledAt: new Date().toISOString(), cancelReason: reason });
  if (ok !== true) return false;
  const rows = await db.getJourneyStepRows(j.id);
  for (const r of rows) {
    if (r.pay_first) {
      await db.updateBookingEventIfStatus(r.id, ['awaiting_payment'], { status: 'expired', cancelledAt: new Date().toISOString(), cancelReason: reason });
      continue;
    }
    if (r.mindbody_appointment_id && ['pending', 'payment_sent'].includes(r.status)) {
      try {
        await mindbodyService.cancelAppointment(r.mindbody_appointment_id);
      } catch (err) {
        if (!mindbodyService.isBenignCancelError?.(err)) {
          db.logError('journey_release_failed', `Could not release appointment ${r.mindbody_appointment_id} of unpaid journey ${j.id} (${j.phone}). CANCEL IT IN MINDBODY.`, '', JSON.stringify({ journeyId: j.id, error: err.message }));
        }
      }
      await db.updateBookingEvent(r.id, { status: 'expired', cancelledAt: new Date().toISOString(), cancelReason: reason });
    }
  }
  const pending = conversationService.get(j.phone)?.payFirstLinkPending;
  if (pending && Number(pending.journeyId) === Number(j.id)) conversationService.update(j.phone, { payFirstLinkPending: null });
  if (reason === 'unpaid_timeout' && !(await db.isHumanHandling(j.phone))) await send(j.phone, T.released(j.lang, j));
  return true;
}

async function handleExpired(session) {
  let j;
  try { j = await findJourney(session); } catch (_) { return { httpStatus: 500, handled: true }; }
  if (!j) return { httpStatus: 200, handled: session.metadata?.journey === 'true' };
  await releaseJourney(j, 'unpaid_timeout');
  return { httpStatus: 200, handled: true };
}

/** Cron safety net (expire-bookings): missed webhooks and crashed bookings. */
async function sweep() {
  const minutes = Math.max(31, parseInt(process.env.PAYMENT_TIMEOUT_MINUTES || '31', 10)) + 5;
  const stale = await db.getStaleJourneys(minutes);
  for (const j of stale) {
    try {
      if (j.status === 'booking_rooms') { await releaseJourney(j, 'never_billed'); continue; }
      if (j.status === 'paying') { await settleStuckPaying(j); continue; }
      const d = await paymentService.getSessionDetails(j.stripe_session_id);
      if (!d) continue; // Stripe unknown — next run
      if (d.status === 'complete' && ['paid', 'no_payment_required'].includes(d.paymentStatus)) {
        db.logError('journey_webhook_missed', `Journey ${j.id} (${j.phone}) was paid but no webhook arrived — settled by the sweep.`, '', JSON.stringify({ journeyId: j.id }));
        await handlePaid({ id: j.stripe_session_id, payment_status: d.paymentStatus, payment_intent: d.paymentIntent, metadata: { journey: 'true' } });
      } else if (d.status === 'expired') {
        await releaseJourney(j, 'unpaid_timeout');
      }
    } catch (err) {
      logger.error(`Journey sweep failed for ${j.id}:`, err.message);
    }
  }
}

/**
 * cancel_appointments: any step's id means the whole journey. Returns the ids
 * to cancel (every live step added) and, per id, its journey and start time —
 * the 24-hour rule is per treatment (team, 1 Dec 2026), the refund one request.
 */
// Unpaid journeys can only be cancelled as a whole (nothing is paid yet, and
// the open link is for the full price). A PAID journey is cancelled per
// treatment (team meeting, 3 Dec 2026): only the treatments the guest names.
const UNPAID = ['awaiting_payment', 'booking_rooms'];

/**
 * cancel_appointments' journey view of the ids. Unpaid journey: one step's id
 * brings every step of THIS sender's journey. Paid journey: the ids stay as
 * they are; we only learn each step's start (for the 24-hour rule per step).
 */
async function expandCancellation(appointmentIds, phone = null) {
  const ids = [...(appointmentIds || [])];
  const asInput = (a) => (typeof ids[0] === 'number' ? Number(a) : String(a));
  const byApt = new Map();
  const startByApt = new Map();
  const list = [];
  for (const id of appointmentIds || []) {
    let j = null;
    try { j = await db.getJourneyByAppointmentId(id); } catch (_) { j = null; }
    // Only the sender's own journey: never pull in someone else's steps.
    if (!j || (phone && String(j.phone) !== String(phone))) continue;
    if (!list.some(x => x.id === j.id)) list.push(j);
    byApt.set(String(id), j);
    const whole = UNPAID.includes(j.status);
    for (const r of await db.getJourneyStepRows(j.id)) {
      if (!r.mindbody_appointment_id || ['cancelled', 'expired'].includes(r.status)) continue;
      const a = String(r.mindbody_appointment_id);
      const step = (j.steps || []).find(st => Number(st.sessionTypeId) === Number(r.session_type_id));
      if (step) startByApt.set(a, step.dateTime);
      if (!whole) continue;
      byApt.set(a, j);
      if (!ids.some(x => String(x) === a)) ids.push(asInput(a));
    }
  }
  return { appointmentIds: ids, journeyFor: (id) => byApt.get(String(id)) || null, startFor: (id) => startByApt.get(String(id)) || null, journeys: list };
}

/**
 * Before cancelling steps of a PAID journey: settle who has its Mindbody sale.
 * No sale yet: claimed as 'manual', so none can start for a step that is about
 * to go. Being recorded right now: busy, nothing may be cancelled yet (after 5
 * minutes it was cut off by a restart and counts as unclear). Already recorded
 * or unclear: returned per journey, because Mindbody can give a cancelled step
 * back as an unused session, and the guest must not get credit on top of it.
 */
async function claimSaleForCancel(journeys) {
  const sales = new Map(); // journey id → sale id, 'unknown' or 'recording'
  for (const j of (journeys || []).filter(x => x.status === 'paid')) {
    const claimed = await db.claimJourneySale(j.id, 'manual');
    if (claimed === true) continue;
    const now = claimed === null ? null : await db.getJourneyBooking(j.id);
    if (!now) return { busy: true, sales };
    const sale = now.mindbody_sale;
    if (sale === 'recording' && Date.now() - new Date(now.paid_at).getTime() < 5 * 60000) return { busy: true, sales };
    if (!['manual', 'failed'].includes(sale)) sales.set(j.id, sale);
  }
  return { busy: false, sales };
}

/**
 * Before the Mindbody cancels: an UNPAID journey is cancelled and its link is
 * closed so it can't be paid. Paid journeys are settled afterwards
 * (settleAfterCancel), because there only some steps may go.
 */
async function closeAfterCancel(journeys) {
  for (const j of journeys || []) {
    const wasOpen = await db.updateJourneyIfStatus(j.id, UNPAID, { status: 'cancelled', cancelledAt: new Date().toISOString(), cancelReason: 'customer' });
    if (wasOpen !== true) continue;
    if (j.stripe_session_id) {
      paymentService.expireSession?.(j.stripe_session_id)?.catch?.(err => logger.warn(`Journey ${j.id}: closing the link failed:`, err.message));
    }
    for (const r of await db.getJourneyStepRows(j.id)) {
      if (r.pay_first) await db.updateBookingEventIfStatus(r.id, ['awaiting_payment'], { status: 'expired', cancelledAt: new Date().toISOString(), cancelReason: 'customer' });
    }
    const pending = conversationService.get(j.phone)?.payFirstLinkPending;
    if (pending && Number(pending.journeyId) === Number(j.id)) conversationService.update(j.phone, { payFirstLinkPending: null });
  }
}

/**
 * After the Mindbody cancels: a paid journey with no treatment left is cancelled.
 * Only from 'paid': paid_unbooked / needs_review are already with the team and
 * must stay visible as such.
 */
async function settleAfterCancel(journeys, cancelledIds) {
  const gone = new Set((cancelledIds || []).map(String));
  for (const j of journeys || []) {
    if (UNPAID.includes(j.status)) continue;
    let rows;
    try { rows = await db.getJourneyStepRows(j.id); } catch (_) { continue; }
    const left = rows.filter(r => r.mindbody_appointment_id && !['cancelled', 'expired'].includes(r.status) && !gone.has(String(r.mindbody_appointment_id)));
    if (!left.length) await db.updateJourneyIfStatus(j.id, ['paid'], { status: 'cancelled', cancelledAt: new Date().toISOString(), cancelReason: 'customer' });
  }
}

module.exports = { handlePaid, recordMindbodySale, handleExpired, releaseJourney, sweep, expandCancellation, claimSaleForCancel, closeAfterCancel, settleAfterCancel, journeyName, T };
