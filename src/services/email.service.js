const axios = require('axios');
const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
// The team inbox is set in the dashboard ("Bot content" → Behaviour); ops alerts keep their env address.
const settings = require('./settings.service');

// H3: prevent HTML injection from customer-supplied data
// Melanie, 23 Nov 2026: the day in a forwarded request is the model's wording
// ("Saturday 25 November" for a Wednesday). When code found something to check
// in it, the note goes into the email as a row of its own (tool-implementations.js,
// dateCheckNote); without a note the emails are exactly as they were.
const dateCheckRow = (dateNote) => (dateNote
  ? `<tr><td style="padding:8px; font-weight:bold; vertical-align:top;">Date check</td><td style="padding:8px; background:#FFF8E1;">⚠️ ${escapeHtml(dateNote)}</td></tr>`
  : '');

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const TENANT_ID = process.env.MS_TENANT_ID;
const CLIENT_ID = process.env.MS_CLIENT_ID;
const CLIENT_SECRET = process.env.MS_CLIENT_SECRET;
const SENDER_EMAIL = process.env.MS_SENDER_EMAIL || 'bookings@renessence.com';

let accessToken = null;
let tokenExpiry = null;

async function getAccessToken() {
  if (accessToken && tokenExpiry && Date.now() < tokenExpiry) {
    return accessToken;
  }

  // M9: retry token acquisition once on transient failure
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await axios.post(
        `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`,
        new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          scope: 'https://graph.microsoft.com/.default',
        }),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 }
      );
      accessToken = res.data.access_token;
      tokenExpiry = Date.now() + (res.data.expires_in - 60) * 1000;
      return accessToken;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        logger.warn(`MS Graph token attempt ${attempt} failed, retrying:`, err.message);
        await new Promise(r => setTimeout(r, 1000));
      }
    }
  }
  throw lastErr;
}

async function sendMail({ to, subject, html, text, attachments }) {
  if (!TENANT_ID || !CLIENT_ID || !CLIENT_SECRET) {
    logger.warn('Microsoft Graph not configured. Set MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET in env.');
    return { sent: false };
  }

  const token = await getAccessToken();

  const message = {
    subject,
    body: { contentType: 'HTML', content: html },
    toRecipients: [{ emailAddress: { address: to } }],
  };

  if (attachments && attachments.length > 0) {
    message.attachments = attachments;
  }

  await axios.post(
    `https://graph.microsoft.com/v1.0/users/${SENDER_EMAIL}/sendMail`,
    { message, saveToSentItems: true },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    }
  );
}

/**
 * Send escalation email to the team
 */
async function sendEscalationEmail({ customerName, customerPhone, customerEmail, message, conversationHistory, dateNote }) {
  const toEmail = settings.teamInbox();

  const subject = `WhatsApp Escalation - ${escapeHtml(customerName || customerPhone)}`;
  const html = `
    <h2>Customer needs help</h2>
    <table style="border-collapse:collapse; font-family:Arial,sans-serif;">
      <tr><td style="padding:8px; font-weight:bold;">Name:</td><td style="padding:8px;">${escapeHtml(customerName || 'Unknown')}</td></tr>
      <tr><td style="padding:8px; font-weight:bold;">Phone (WhatsApp):</td><td style="padding:8px;"><a href="https://wa.me/${escapeHtml(customerPhone)}">+${escapeHtml(customerPhone)}</a></td></tr>
      ${customerEmail ? `<tr><td style="padding:8px; font-weight:bold;">Email:</td><td style="padding:8px;"><a href="mailto:${escapeHtml(customerEmail)}">${escapeHtml(customerEmail)}</a></td></tr>` : ''}
      <tr><td style="padding:8px; font-weight:bold;">Message:</td><td style="padding:8px;">${escapeHtml(message || 'Requested human assistance')}</td></tr>${dateCheckRow(dateNote)}
    </table>
    ${conversationHistory ? `<h3>Recent conversation</h3><pre style="background:#f5f5f5; padding:12px; border-radius:4px;">${escapeHtml(conversationHistory)}</pre>` : ''}
    <p style="color:#888; font-size:12px;">Sent by Renessence WhatsApp Bot</p>
  `;

  try {
    await sendMail({ to: toEmail, subject, html });
    logger.info('Escalation email sent to', toEmail);
    return { sent: true };
  } catch (err) {
    logger.error('Failed to send escalation email:', err.message, err.response?.data);
    logger.info('ESCALATION (email failed):', JSON.stringify({ customerName, customerPhone, message }));
    return { sent: false, error: err.message };
  }
}

/**
 * Send booking confirmation email to the customer
 */
async function sendBookingConfirmationEmail({ customerEmail, customerName, serviceName, date, time }) {
  if (!customerEmail) return { sent: false };

  const brandRed = '#C43E3E';
  const subject = `Renessence Appointment Is Booked for ${date} at ${time}`;

  // Inline logo as base64
  let logoAttachment = null;
  try {
    const logoPath = path.join(__dirname, '../../public/logo.png');
    const logoData = fs.readFileSync(logoPath).toString('base64');
    logoAttachment = {
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: 'logo.png',
      contentType: 'image/png',
      contentBytes: logoData,
      contentId: 'renessence-logo',
      isInline: true,
    };
  } catch (e) {
    logger.warn('Could not load logo for email:', e.message);
  }

  const html = `
    <div style="font-family:'Helvetica Neue',Helvetica,Arial,sans-serif; max-width:600px; margin:0 auto; background:#ffffff;">
      <!-- Header -->
      <div style="padding:40px 30px; text-align:center; border-bottom:3px solid ${brandRed};">
        ${logoAttachment ? `<img src="cid:renessence-logo" alt="Renessence" style="height:60px; width:auto;" />` : '<strong style="font-size:22px;">Renessence</strong>'}
      </div>

      <!-- Body -->
      <div style="padding:40px 30px;">
        <p style="color:#555; font-size:15px; line-height:1.6;">Dear ${customerName || 'Guest'},</p>
        <p style="color:#555; font-size:15px; line-height:1.6;">We look forward to seeing you at Renessence!</p>
        <p style="color:#555; font-size:15px; line-height:1.6;">This confirms your journey at <strong>${time}</strong> on <strong>${date}</strong> for a <strong>${serviceName}</strong>.</p>

        <div style="margin:24px 0;"></div>

        <h3 style="color:#2c2c2c; font-weight:500; font-size:17px; margin-top:32px;">Arrival and preparation:</h3>
        <p style="color:#555; font-size:14px; line-height:1.6;">We kindly advise arriving 5 minutes early to settle in comfortably. Please note that your arrival time <strong>includes preparation time</strong>.</p>
        <p style="color:#555; font-size:14px; line-height:1.6;">At Renessence we will provide bathrobes and towels. You are welcome to bring your water bottle and slippers, or purchase them at reception.</p>

        <p style="color:#555; font-size:14px; line-height:1.6; margin-top:24px;">Cancelling or rescheduling is free of charge up to 24 hours before your appointment. Within 24 hours, and for no-shows, 100% of the session fee is charged.</p>

        <p style="color:#555; font-size:14px; line-height:1.6; margin-top:24px;">We look forward to welcoming you soon!</p>

        <p style="color:#555; font-size:14px; line-height:1.6; margin-top:24px;">Warmly,<br/>The Renessence Team</p>
        <p style="color:#555; font-size:14px; line-height:1.6;">
          Web: <a href="https://renessence.com" style="color:${brandRed}; text-decoration:none;">https://renessence.com</a><br/>
          Address: <a href="https://maps.google.com/?q=George+Gershwinlaan+520+Amsterdam" style="color:${brandRed}; text-decoration:none;">520 George Gershwinlaan 1082 MT Amsterdam NH</a>
        </p>
      </div>

      <!-- Footer -->
      <div style="background:#faf8f6; padding:24px 30px; text-align:center; border-top:1px solid #eee;">
        <p style="color:#bbb; margin:0; font-size:11px;">Renessence &middot; 520 George Gershwinlaan &middot; 1082 MT Amsterdam NH</p>
      </div>
    </div>
  `;

  try {
    await sendMail({
      to: customerEmail,
      subject,
      html,
      attachments: logoAttachment ? [logoAttachment] : undefined,
    });
    logger.info('Booking confirmation email sent to', customerEmail);
    return { sent: true };
  } catch (err) {
    logger.error('Failed to send booking confirmation email:', err.message, err.response?.data);
    return { sent: false, error: err.message };
  }
}

/**
 * Notify welcome team that a booking was cancelled via WhatsApp bot
 */
async function sendCancellationNotificationEmail({ customerName, customerPhone, serviceName, dateTime, isWithin24h, isReschedule, statusNote, dateNote }) {
  const toEmail = settings.teamInbox();
  const subject = `Cancellation — ${escapeHtml(customerName || customerPhone)} — ${escapeHtml(serviceName || 'Unknown treatment')}`;
  const withinLabel = isWithin24h ? ' (within 24h — no refund per policy)' : ' (outside 24h)';
  const typeLabel = isReschedule ? 'Reschedule (old appointment cancelled)' : `Cancellation${withinLabel}`;
  const noteBanner = statusNote
    ? `<div style="background:#FFF8E1; border:1px solid #E0A800; border-radius:6px; padding:10px 12px; margin-bottom:14px; color:#7A5C00;">⚠️ ${escapeHtml(statusNote)}</div>`
    : '';
  const html = `
    <div style="font-family:Arial,sans-serif; max-width:600px; margin:0 auto;">
      <h2 style="color:#C43E3E;">Appointment Cancelled via WhatsApp Bot</h2>
      ${noteBanner}
      <table style="border-collapse:collapse; width:100%;">
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Customer</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(customerName || 'Unknown')}</td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Phone (WhatsApp)</td><td style="padding:8px; border-bottom:1px solid #eee;"><a href="https://wa.me/${escapeHtml(customerPhone)}">+${escapeHtml(customerPhone)}</a></td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Service</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(serviceName || 'Unknown')}</td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Date / Time</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(dateTime || 'Unknown')}</td></tr>
        <tr><td style="padding:8px; font-weight:bold;">Type</td><td style="padding:8px;">${escapeHtml(typeLabel)}</td></tr>${dateCheckRow(dateNote)}
      </table>
      <p style="color:#888; font-size:12px; margin-top:24px;">Sent automatically by Renessence WhatsApp Bot</p>
    </div>
  `;
  try {
    await sendMail({ to: toEmail, subject, html });
    logger.info('Cancellation notification sent to', toEmail);
    return { sent: true };
  } catch (err) {
    logger.error('Failed to send cancellation notification email:', err.message);
    return { sent: false, error: err.message };
  }
}

/**
 * Notify finance team of a refund needed after a paid booking is cancelled
 */
async function sendRefundNotificationEmail({ customerName, customerPhone, serviceName, dateTime, amountCents }) {
  const toEmail = 'finance@renessence.com';
  const amountFormatted = amountCents ? `€${(amountCents / 100).toFixed(2)}` : 'unknown';
  const subject = `Refund Request — ${escapeHtml(customerName || customerPhone)} — ${escapeHtml(serviceName)}`;
  const html = `
    <div style="font-family:Arial,sans-serif; max-width:600px; margin:0 auto;">
      <h2 style="color:#C43E3E;">Refund Request</h2>
      <p>A paid booking has been cancelled via WhatsApp. Please process the refund.</p>
      <table style="border-collapse:collapse; width:100%;">
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Customer</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(customerName || 'Unknown')}</td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Phone (WhatsApp)</td><td style="padding:8px; border-bottom:1px solid #eee;"><a href="https://wa.me/${escapeHtml(customerPhone)}">+${escapeHtml(customerPhone)}</a></td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Service</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(serviceName)}</td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Date / Time</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(dateTime)}</td></tr>
        <tr><td style="padding:8px; font-weight:bold;">Amount paid</td><td style="padding:8px;">${escapeHtml(amountFormatted)}</td></tr>
      </table>
      <p style="color:#888; font-size:12px; margin-top:24px;">Sent automatically by Renessence WhatsApp Bot</p>
    </div>
  `;
  try {
    await sendMail({ to: toEmail, subject, html });
    logger.info('Refund notification sent to', toEmail);
    return { sent: true };
  } catch (err) {
    logger.error('Failed to send refund notification email:', err.message);
    return { sent: false, error: err.message };
  }
}

/**
 * Forward a gift-card booking request to the welcome team. The bot cannot
 * redeem gift cards (that needs Mindbody POS), so it collects the details and
 * the team makes the booking by hand.
 */
async function sendGiftCardRequestEmail({ customerName, customerPhone, customerEmail, giftCardNumber, treatment, preferredDay, oldSystem, dateNote }) {
  const toEmail = settings.teamInbox();
  const subject = oldSystem
    ? `OLD Gift Card — Manual Transfer Needed — ${escapeHtml(customerName || customerPhone)}`
    : `Gift Card Booking Request — ${escapeHtml(customerName || customerPhone)}`;
  const banner = oldSystem
    ? `<div style="background:#FDECEA; border:1px solid #C43E3E; border-radius:6px; padding:12px 14px; margin-bottom:16px;">
         <strong style="color:#C43E3E;">⚠️ OLD-SYSTEM GIFT CARD</strong><br/>
         This number is from the pre-migration gift-card list, so it will error on online payment. Please transfer it to the customer's new/working number and contact them to confirm the booking.
       </div>`
    : '';
  const intro = oldSystem
    ? '<p>A customer tried to use an OLD gift-card number. It needs a manual transfer to their new number before they can book.</p>'
    : '<p>A customer would like to book using a gift card. Please arrange the booking and redeem the gift card in Mindbody.</p>';
  const html = `
    <div style="font-family:Arial,sans-serif; max-width:600px; margin:0 auto;">
      <h2 style="color:#C43E3E;">${oldSystem ? 'Old Gift Card — Manual Transfer (via WhatsApp Bot)' : 'Gift Card Booking Request (via WhatsApp Bot)'}</h2>
      ${banner}
      ${intro}
      <table style="border-collapse:collapse; width:100%;">
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Customer</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(customerName || 'Unknown')}</td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Phone (WhatsApp)</td><td style="padding:8px; border-bottom:1px solid #eee;"><a href="https://wa.me/${escapeHtml(customerPhone)}">+${escapeHtml(customerPhone)}</a></td></tr>
        ${customerEmail ? `<tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Email</td><td style="padding:8px; border-bottom:1px solid #eee;"><a href="mailto:${escapeHtml(customerEmail)}">${escapeHtml(customerEmail)}</a></td></tr>` : ''}
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Gift card number</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(giftCardNumber)}</td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Treatment</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(treatment)}</td></tr>
        <tr><td style="padding:8px; font-weight:bold;">Preferred day / time</td><td style="padding:8px;">${escapeHtml(preferredDay)}</td></tr>${dateCheckRow(dateNote)}
      </table>
      <p style="color:#888; font-size:12px; margin-top:24px;">Sent automatically by Renessence WhatsApp Bot</p>
    </div>
  `;
  try {
    await sendMail({ to: toEmail, subject, html });
    logger.info('Gift card request forwarded to', toEmail);
    return { sent: true };
  } catch (err) {
    logger.error('Failed to send gift card request email:', err.message);
    logger.info('GIFT CARD REQUEST (email failed):', JSON.stringify({ customerName, customerPhone, giftCardNumber, treatment, preferredDay }));
    return { sent: false, error: err.message };
  }
}

/**
 * Forward a reschedule request to the welcome team. The bot no longer reschedules
 * itself; it collects the desired new date + treatment + email and the team
 * arranges the move in Mindbody.
 */
async function sendRescheduleRequestEmail({ customerName, customerPhone, customerEmail, newDate, treatment, currentAppointment, dateNote }) {
  const toEmail = settings.teamInbox();
  const subject = `Reschedule Request — ${escapeHtml(customerName || customerPhone)}`;
  const html = `
    <div style="font-family:Arial,sans-serif; max-width:600px; margin:0 auto;">
      <h2 style="color:#C43E3E;">Reschedule Request (via WhatsApp Bot)</h2>
      <p>A customer would like to reschedule an appointment. Please arrange the new time and confirm it with them.</p>
      <table style="border-collapse:collapse; width:100%;">
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Customer</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(customerName || 'Unknown')}</td></tr>
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Phone (WhatsApp)</td><td style="padding:8px; border-bottom:1px solid #eee;"><a href="https://wa.me/${escapeHtml(customerPhone)}">+${escapeHtml(customerPhone)}</a></td></tr>
        ${customerEmail ? `<tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Email</td><td style="padding:8px; border-bottom:1px solid #eee;"><a href="mailto:${escapeHtml(customerEmail)}">${escapeHtml(customerEmail)}</a></td></tr>` : ''}
        ${currentAppointment ? `<tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Current appointment</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(currentAppointment)}</td></tr>` : ''}
        <tr><td style="padding:8px; font-weight:bold; border-bottom:1px solid #eee;">Treatment</td><td style="padding:8px; border-bottom:1px solid #eee;">${escapeHtml(treatment)}</td></tr>
        <tr><td style="padding:8px; font-weight:bold;">Desired new date/time</td><td style="padding:8px;">${escapeHtml(newDate)}</td></tr>${dateCheckRow(dateNote)}
      </table>
      <p style="color:#888; font-size:12px; margin-top:24px;">Sent automatically by Renessence WhatsApp Bot</p>
    </div>
  `;
  try {
    await sendMail({ to: toEmail, subject, html });
    logger.info('Reschedule request forwarded to', toEmail);
    return { sent: true };
  } catch (err) {
    logger.error('Failed to send reschedule request email:', err.message);
    logger.info('RESCHEDULE REQUEST (email failed):', JSON.stringify({ customerName, customerPhone, newDate, treatment }));
    return { sent: false, error: err.message };
  }
}

/**
 * A released unpaid booking that Mindbody recorded as a No Show — the team must
 * change it to a normal cancellation so the therapist is not paid for it.
 */
async function sendReleasedNoShowEmail({ appointmentId, customerName, customerPhone, serviceName, appointmentDate, reason }) {
  const toEmail = settings.teamInbox();
  // booking_events stores the Amsterdam wall-clock time in a UTC column, so
  // read it back as-is rather than converting time zones.
  let when = '';
  try { when = appointmentDate ? new Date(appointmentDate).toISOString().slice(0, 16).replace('T', ' ') : ''; } catch (_) { /* leave empty */ }
  const who = customerName || (customerPhone ? `+${customerPhone}` : 'customer');
  const subject = `⚠️ Unpaid bot booking released — shows as NO SHOW in Mindbody — ${escapeHtml(who)} — ${escapeHtml(serviceName || 'treatment')}${when ? ` ${when}` : ''}`;
  const html = `
    <h2 style="color:#C43E3E;">Please correct this appointment in Mindbody</h2>
    <p>The WhatsApp bot released this booking because it was <b>never paid</b> (${escapeHtml(reason || 'payment not completed in time')}). Mindbody recorded the release as a <b>No Show</b>. The customer did not pay and the slot is free again — but as a no-show it may be counted for the therapist.</p>
    <p><b>Action:</b> open the appointment in Mindbody and change it to a normal cancellation (no charge, no therapist payment).</p>
    <table style="border-collapse:collapse; font-family:Arial,sans-serif;">
      <tr><td style="padding:6px 8px; font-weight:bold;">Customer</td><td style="padding:6px 8px;">${escapeHtml(customerName || 'Unknown')}${customerPhone ? ` (+${escapeHtml(customerPhone)})` : ''}</td></tr>
      <tr><td style="padding:6px 8px; font-weight:bold;">Treatment</td><td style="padding:6px 8px;">${escapeHtml(serviceName || 'Unknown')}</td></tr>
      <tr><td style="padding:6px 8px; font-weight:bold;">Appointment</td><td style="padding:6px 8px;">${escapeHtml(when || 'unknown')}</td></tr>
      <tr><td style="padding:6px 8px; font-weight:bold;">Mindbody appointment ID</td><td style="padding:6px 8px;">${escapeHtml(String(appointmentId))}</td></tr>
    </table>
    <p style="color:#888; font-size:12px;">Sent by Renessence WhatsApp Bot</p>`;
  try {
    await sendMail({ to: toEmail, subject, html });
    logger.info('Released-no-show email sent to', toEmail, 'for apt', appointmentId);
    return { sent: true };
  } catch (err) {
    logger.error('Released-no-show email error:', err.message);
    return { sent: false, error: err.message };
  }
}

/**
 * Operational alert (bot down / recovered). Goes to OPS_ALERT_EMAIL when set
 * (e.g. the owner), otherwise to the team's escalation address, so an outage
 * is never only visible in the server logs again.
 */
async function sendOpsAlertEmail({ subject, html }) {
  const toEmail = process.env.OPS_ALERT_EMAIL || process.env.ESCALATION_EMAIL || 'welcome@renessence.com';
  try {
    await sendMail({ to: toEmail, subject, html });
    logger.info(`Ops alert email sent to ${toEmail}: ${subject}`);
    return { sent: true };
  } catch (err) {
    logger.error('Ops alert email error:', err.message);
    throw err;
  }
}

/**
 * The bot booked an appointment that the guest pays with a gift card. The
 * balance was checked, but nothing is redeemed yet: the desk redeems it at the
 * visit — and also on a no-show or a cancellation inside 24 hours (team
 * decision, Dec 2026: the guest agreed to that before tapping Confirm).
 */
// redeemed: 'yes' (the bot took it off the card in Mindbody, saleId set),
// 'unknown' (Mindbody gave no clear answer — check before redeeming), or
// anything else (nothing redeemed: the desk redeems at the visit, as before).
async function sendGiftCardBookedEmail({ customerName, customerPhone, giftCardNumber, serviceName, dateTime, amountCents, redeemed = 'no', saleId = null }) {
  const toEmail = settings.teamInbox();
  const euros = `€${((Number(amountCents) || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;
  const who = escapeHtml(customerName || customerPhone);
  let subject;
  let intro;
  if (redeemed === 'yes') {
    subject = `Gift card booking — already paid ${euros} — ${who}`;
    intro = `The bot booked this appointment and <strong>already redeemed ${escapeHtml(euros)} from the gift card in Mindbody</strong> (sale ${escapeHtml(String(saleId))}). Nothing to redeem at the desk. If the guest cancels more than 24 hours ahead, you will get a separate request to return it as account credit (after checking the guest owns the card); a no-show or a later cancel keeps the payment.`;
  } else if (redeemed === 'unknown') {
    subject = `CHECK gift card payment ${euros} — ${who}`;
    intro = `The bot booked this appointment and tried to redeem ${escapeHtml(euros)} from the gift card, but <strong>Mindbody gave no clear answer</strong>. Please check the client's sales in Mindbody: if there is no gift-card sale for this appointment, redeem ${escapeHtml(euros)} at the visit (also on a no-show or a cancel inside 24 hours). Do not redeem twice.`;
  } else {
    subject = `Gift card booking — redeem ${euros} — ${who}`;
    intro = `The bot booked this appointment to be paid with a gift card. The balance was checked, but <strong>nothing has been redeemed yet</strong>. Please redeem ${escapeHtml(euros)} from the gift card at the visit — and also if the guest does not show up or cancels inside 24 hours. The guest agreed to this before confirming. The number is also in the appointment note in Mindbody.`;
  }
  const row = (k, v, last = false) => `<tr><td style="padding:8px; font-weight:bold;${last ? '' : ' border-bottom:1px solid #eee;'}">${k}</td><td style="padding:8px;${last ? '' : ' border-bottom:1px solid #eee;'}">${v}</td></tr>`;
  const html = `
    <div style="font-family:Arial,sans-serif; max-width:600px; margin:0 auto;">
      <h2 style="color:#C43E3E;">Gift card booking (via WhatsApp Bot)</h2>
      <p>${intro}</p>
      <table style="border-collapse:collapse; width:100%;">
        ${row('Customer', escapeHtml(customerName || 'Unknown'))}
        ${row('Phone', escapeHtml(customerPhone))}
        ${row('Gift card number', escapeHtml(giftCardNumber))}
        ${row('Treatment', escapeHtml(serviceName))}
        ${row('Date / time', escapeHtml(dateTime))}
        ${row(redeemed === 'yes' ? 'Amount redeemed' : 'Amount to redeem', escapeHtml(euros), true)}
      </table>
      <p style="color:#888; font-size:12px; margin-top:24px;">Sent automatically by Renessence WhatsApp Bot</p>
    </div>
  `;
  await sendMail({ to: toEmail, subject, html });
  logger.info('Gift card booking sent to', toEmail);
}

module.exports = { sendOpsAlertEmail, sendReleasedNoShowEmail, sendEscalationEmail, sendBookingConfirmationEmail, sendRefundNotificationEmail, sendCancellationNotificationEmail, sendGiftCardRequestEmail, sendGiftCardBookedEmail, sendRescheduleRequestEmail };
