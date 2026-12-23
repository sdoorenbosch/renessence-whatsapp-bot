// In-memory booking_events + journey_bookings for the journey tests. Use as
//   jest.mock('../src/data/database', () => require('./helpers/journey-db'));
// and reset with db.__reset() in beforeEach.

const rows = new Map();     // booking_events
const journeys = new Map(); // journey_bookings
let nextId = 500;
let nextJourneyId = 900;
const camel = (k) => k.replace(/([A-Z])/g, '_$1').toLowerCase();
const copy = (r) => (r ? JSON.parse(JSON.stringify(r)) : null);
const now = () => new Date().toISOString();

const db = {
  __rows: rows,
  __journeys: journeys,
  __reset() { rows.clear(); journeys.clear(); nextId = 500; nextJourneyId = 900; },

  insertPayFirstRow: jest.fn(async (r) => {
    const id = ++nextId;
    rows.set(id, { id, phone: r.phone, customer_name: r.customerName, session_type_id: r.sessionTypeId, service_name: r.serviceName, staff_name: r.staffName, status: 'awaiting_payment', amount_cents: r.amountCents, appointment_date: r.appointmentDate, pay_first: copy(r.payFirst), stripe_session_id: null, journey_booking_id: r.journeyBookingId || null, mindbody_appointment_id: null, created_at: now() });
    return id;
  }),
  logBookingEvent: jest.fn(async (r) => {
    const id = ++nextId;
    rows.set(id, { id, phone: r.phone, customer_name: r.customerName, session_type_id: r.sessionTypeId, service_name: r.serviceName, status: r.status, amount_cents: r.amountCents, appointment_date: r.appointmentDate, mindbody_appointment_id: r.mindbodyAppointmentId || null, journey_booking_id: r.journeyBookingId || null, pay_first: null, stripe_session_id: null, created_at: now() });
    return id;
  }),
  updateBookingEvent: jest.fn(async (id, updates) => {
    const r = rows.get(Number(id));
    if (r) for (const [k, v] of Object.entries(updates)) r[camel(k)] = v;
  }),
  updateBookingEventIfStatus: jest.fn(async (id, allowed, updates, sid) => {
    const r = rows.get(Number(id));
    if (!r || !allowed.includes(r.status)) return false;
    if (sid && r.stripe_session_id !== sid) return false;
    for (const [k, v] of Object.entries(updates)) r[camel(k)] = v;
    return true;
  }),
  getBookingEventById: jest.fn(async (id) => copy(rows.get(Number(id)))),
  getPayFirstRowsForPhone: jest.fn(async (phone) => [...rows.values()].filter(r => r.phone === phone && r.pay_first && ['awaiting_payment', 'booking', 'paid', 'paid_unbooked'].includes(r.status)).reverse().map(copy)),
  getActivePayFirstHolds: jest.fn(async (phone) => [...rows.values()].filter(r => r.phone !== phone && r.pay_first && ['awaiting_payment', 'booking'].includes(r.status)).map(copy)),
  getPayFirstRowBySession: jest.fn(async (sid) => copy([...rows.values()].reverse().find(x => x.stripe_session_id === sid))),
  claimPayFirst: jest.fn(async (id, sid, money) => {
    const r = rows.get(Number(id));
    if (!r || r.stripe_session_id !== sid || !['awaiting_payment', 'expired'].includes(r.status)) return false;
    Object.assign(r, { status: 'booking', paid_at: now(), stripe_payment_intent: money.paymentIntent, amount_cents: money.amountCents ?? r.amount_cents });
    return true;
  }),
  mergePayFirst: jest.fn(async (id, patch) => { const r = rows.get(Number(id)); if (r) r.pay_first = { ...r.pay_first, ...patch }; return true; }),
  getPayFirstRowsForSweep: jest.fn(async () => [...rows.values()].filter(r => r.pay_first && ['awaiting_payment', 'booking', 'paid_unbooked'].includes(r.status)).map(copy)),
  getBookingEventByPaymentIntent: jest.fn(async (pi) => copy([...rows.values()].find(x => x.stripe_payment_intent === pi))),
  getPaidBookingByAppointmentId: jest.fn(async (apt) => copy([...rows.values()].find(x => Number(x.mindbody_appointment_id) === Number(apt) && x.status === 'paid'))),

  insertJourneyBooking: jest.fn(async (j) => {
    const id = ++nextJourneyId;
    journeys.set(id, { id, phone: j.phone, customer_name: j.customerName, journey_id: j.journeyId, variant: j.variant, price_cents: j.priceCents, status: 'booking_rooms', stripe_session_id: null, steps: copy(j.steps), lang: j.lang, created_at: now(), paid_at: null, cancelled_at: null, cancel_reason: null, mindbody_client_id: j.clientId ? String(j.clientId) : null, mindbody_sale: null });
    return id;
  }),
  getJourneyBooking: jest.fn(async (id) => copy(journeys.get(Number(id)))),
  claimJourneySale: jest.fn(async (id, value = 'recording') => {
    const j = journeys.get(Number(id));
    if (!j || j.mindbody_sale) return false;
    j.mindbody_sale = value;
    return true;
  }),
  setJourneySale: jest.fn(async (id, value) => { const j = journeys.get(Number(id)); if (j) j.mindbody_sale = String(value); return true; }),
  getJourneyBySession: jest.fn(async (sid) => copy([...journeys.values()].find(j => j.stripe_session_id === sid))),
  updateJourneyIfStatus: jest.fn(async (id, allowed, updates) => {
    const j = journeys.get(Number(id));
    if (!j || !allowed.includes(j.status)) return false;
    for (const [k, v] of Object.entries(updates)) j[camel(k)] = v;
    return true;
  }),
  getJourneyStepRows: jest.fn(async (jid) => [...rows.values()].filter(r => Number(r.journey_booking_id) === Number(jid)).sort((a, b) => String(a.appointment_date).localeCompare(String(b.appointment_date))).map(copy)),
  getJourneyByAppointmentId: jest.fn(async (apt) => {
    const r = [...rows.values()].find(x => Number(x.mindbody_appointment_id) === Number(apt) && x.journey_booking_id);
    return r ? copy(journeys.get(Number(r.journey_booking_id))) : null;
  }),
  getStaleJourneys: jest.fn(async () => [...journeys.values()].filter(j => ['awaiting_payment', 'booking_rooms', 'paying'].includes(j.status)).map(copy)),

  logError: jest.fn().mockResolvedValue(true),
  markConversationEscalated: jest.fn(),
  logMessage: jest.fn(),
  isHumanHandling: jest.fn().mockResolvedValue(false),
  getLastInboundMessageAt: jest.fn().mockResolvedValue(null),
  getOpenJourneyForDay: jest.fn().mockResolvedValue({ count: 0, totalCents: 0 }),
  getRecentBooking: jest.fn().mockResolvedValue(null),
  saveConversationState: jest.fn().mockResolvedValue(),
  setConversationLanguage: jest.fn().mockResolvedValue(),
  hasRecentTeamNotification: jest.fn().mockResolvedValue(false),
  logEscalation: jest.fn(),
  getStoredContact: jest.fn().mockResolvedValue(null),
  query: jest.fn().mockResolvedValue({ rows: [] }),
};

module.exports = db;
db.getOpenJourneysForPhone = jest.fn(async (phone) => [...journeys.values()].filter(j => j.phone === phone && ['booking_rooms', 'awaiting_payment', 'paying'].includes(j.status)).map(copy));
