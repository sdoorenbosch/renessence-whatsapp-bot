/**
 * Puts the treatments the team added in the dashboard (settings section
 * `added_treatments`, see config/added-treatments.js) into the maps the
 * booking code reads, so an added treatment is priced, roomed, timed and paid
 * exactly like a built-in one:
 *
 *   PRICE_MAP, PAY_ONLINE_SERVICES            (payment.service)
 *   SERVICE_NAMES                              (config/prices)
 *   RESOURCE_MAP                               (mindbody.service)
 *   SERVICE_SLOT_TIMES, SERVICE_DURATIONS,
 *   BOOKING_BLOCK_MINUTES, FIXED_GRID_SERVICES (config/slot-times)
 *   PAY_FIRST_SERVICES + names, ROOM_BLOCK_MINUTES (config/pay-first)
 *
 * Drafts are registered too, so the dashboard's check can run the bot's own
 * availability code on them; settings.pausedTreatment() keeps guests from
 * seeing or booking a draft. A treatment taken out of the list is removed from
 * every map again. Runs on every settings change (a save, the minute reload,
 * a scheduled change switching on) — before the catalog rebuilds, because
 * dynamic-catalog.service requires this module first.
 */

const settings = require('./settings.service');
const logger = require('../utils/logger');
const payment = require('./payment.service');
const mindbody = require('./mindbody.service');
const slotTimes = require('../config/slot-times');
const payFirst = require('../config/pay-first');
const { SERVICE_NAMES } = require('../config/prices');

// Therapist treatments use the same hourly grid as the massages and facials:
// a therapist's narrow window (free from 12:50) still offers its own start.
const THERAPIST_GRID = slotTimes.generateSlotTimes('09:00', '20:00', 60);

const applied = new Map(); // id → JSON of the item as last registered

function unregister(id) {
  delete payment.PRICE_MAP[id];
  payment.PAY_ONLINE_SERVICES.delete(id);
  delete SERVICE_NAMES[id];
  if (mindbody.RESOURCE_MAP) delete mindbody.RESOURCE_MAP[id];
  delete slotTimes.SERVICE_SLOT_TIMES[id];
  delete slotTimes.SERVICE_DURATIONS[id];
  delete slotTimes.BOOKING_BLOCK_MINUTES[id];
  slotTimes.FIXED_GRID_SERVICES.delete(id);
  payFirst.PAY_FIRST_SERVICES.delete(id);
  delete payFirst.PAY_FIRST_SERVICE_NAMES[id];
  delete payFirst.ROOM_BLOCK_MINUTES[id];
}

function register(item) {
  const { id } = item;
  unregister(id);
  payment.PRICE_MAP[id] = item.priceCents;
  SERVICE_NAMES[id] = item.name;
  if (mindbody.RESOURCE_MAP) mindbody.RESOURCE_MAP[id] = [...item.rooms];
  slotTimes.SERVICE_DURATIONS[id] = item.minutes;
  slotTimes.BOOKING_BLOCK_MINUTES[id] = item.blockMinutes;
  if (item.times === 'fixed') {
    slotTimes.SERVICE_SLOT_TIMES[id] = [...item.fixedTimes];
    slotTimes.FIXED_GRID_SERVICES.add(id);
  } else {
    slotTimes.SERVICE_SLOT_TIMES[id] = [...THERAPIST_GRID];
  }
  if (item.payment === 'first') {
    // Charging money is opt-in (payment.service): only "pay online first"
    // puts a treatment in these sets.
    payment.PAY_ONLINE_SERVICES.add(id);
    payFirst.PAY_FIRST_SERVICES.add(id);
    payFirst.PAY_FIRST_SERVICE_NAMES[id] = item.name;
    payFirst.ROOM_BLOCK_MINUTES[id] = item.blockMinutes;
  }
}

function apply() {
  const items = settings.get('added_treatments').items;
  const now = new Set(items.map(i => i.id));
  for (const id of [...applied.keys()]) {
    if (!now.has(id)) { unregister(id); applied.delete(id); }
  }
  for (const item of items) {
    const key = JSON.stringify(item);
    if (applied.get(item.id) === key) continue;
    register(item);
    applied.set(item.id, key);
  }
}

settings.onChange(() => {
  try { apply(); } catch (err) { logger.error('Added treatments: applying failed:', err.message); }
});

/** The added treatments guests can see and book right now. */
function liveItems(now = new Date()) {
  return settings.get('added_treatments', now).items.filter(i => i.live && !i.paused);
}

// --- the dashboard's "Add treatment" wizard -------------------------------

const CANDIDATES_TTL_MS = 10 * 60 * 1000;
const HISTORY_DAYS = 30;
let candidatesCache = null;
let candidatesLoading = null;

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const stripHtml = (t) => String(t || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/**
 * Mindbody session types the bot doesn't offer yet, with what the wizard
 * prefills: length, price (the pricing option with the same name), the
 * therapists and rooms Mindbody booked it with in the last 30 days.
 * Takes ~10 s (Mindbody's appointments are slow), so it is cached and two
 * requests at once share one load.
 */
function candidates({ fresh = false } = {}) {
  if (!fresh && candidatesCache && Date.now() - candidatesCache.at < CANDIDATES_TTL_MS) return Promise.resolve(candidatesCache.result);
  if (!candidatesLoading) candidatesLoading = loadCandidates().finally(() => { candidatesLoading = null; });
  return candidatesLoading;
}

async function loadCandidates() {
  const { BUILT_IN_IDS } = require('../config/added-treatments');
  const added = new Map(settings.get('added_treatments').items.map(i => [i.id, i]));
  const now = new Date();
  const [types, prices, appts, resources] = await Promise.all([
    mindbody.getAllSessionTypes(),
    mindbody.getPricingOptions().catch(() => []),
    mindbody.getAppointmentsBetween(ymd(new Date(now.getTime() - HISTORY_DAYS * 86400000)), ymd(now)).catch(() => []),
    mindbody.getResources().catch(() => null),
  ]);
  const allRooms = (Array.isArray(resources) ? resources : resources?.Resources || [])
    .filter(r => r && Number.isInteger(r.Id) && r.Name)
    .map(r => ({ id: r.Id, name: String(r.Name) }));
  const roomNames = Object.fromEntries(allRooms.map(r => [r.id, r.name]));
  const priceByName = new Map();
  for (const p of prices) {
    const price = Number(p.OnlinePrice || p.Price);
    if (p.Name && price > 0 && !priceByName.has(norm(p.Name))) priceByName.set(norm(p.Name), price);
  }
  const list = [];
  for (const t of types) {
    const id = Number(t.Id);
    if (!Number.isInteger(id) || BUILT_IN_IDS.has(id) || t.Active === false) continue;
    // Classes run on the class schedule; this wizard adds appointments only.
    if (t.Type && !/appointment/i.test(String(t.Type))) continue;
    const mine = appts.filter(a => Number(a.SessionTypeId) === id);
    const staff = {};
    const rooms = {};
    for (const a of mine) {
      const who = [a.Staff?.FirstName, a.Staff?.LastName].filter(Boolean).join(' ') || (a.StaffId ? `Staff ${a.StaffId}` : null);
      if (who) staff[who] = (staff[who] || 0) + 1;
      for (const r of a.Resources || []) rooms[r.Id] = { id: r.Id, name: r.Name || roomNames[r.Id] || `Room ${r.Id}`, count: (rooms[r.Id]?.count || 0) + 1 };
    }
    const lengths = mine.map(a => (new Date(a.EndDateTime) - new Date(a.StartDateTime)) / 60000).filter(n => n > 0);
    const blockMinutes = Number(t.DefaultTimeLength) || (lengths.length ? Math.max(...lengths) : null);
    const price = priceByName.get(norm(t.Name)) || [...priceByName].find(([n]) => n.startsWith(norm(t.Name)))?.[1] || null;
    list.push({
      id,
      name: String(t.Name || `Session type ${id}`),
      programId: t.ProgramId ?? null,
      blockMinutes,
      priceEuros: price,
      description: stripHtml(t.OnlineDescription || t.Description).slice(0, 1500),
      bookedRecently: mine.length,
      historyDays: HISTORY_DAYS,
      staff: Object.entries(staff).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
      rooms: Object.values(rooms).sort((a, b) => b.count - a.count),
      added: added.has(id) ? { live: added.get(id).live, paused: added.get(id).paused } : null,
    });
  }
  list.sort((a, b) => b.bookedRecently - a.bookedRecently || a.name.localeCompare(b.name));
  const result = { candidates: list, rooms: allRooms };
  candidatesCache = { at: Date.now(), result };
  return result;
}

let checkQueue = Promise.resolve();

/**
 * Runs the bot's own availability check on one treatment (a saved one or an
 * unsaved draft from the wizard) for the next 14 days. Books nothing, sends
 * nothing, charges nothing. A draft is registered for the length of the check
 * only, and guests can't check or book it meanwhile (settings.draftsBeingChecked).
 */
function check(rawItem) {
  const run = checkQueue.then(() => runCheck(rawItem));
  checkQueue = run.catch(() => {});
  return run;
}

async function runCheck(rawItem) {
  const others = settings.get('added_treatments').items.filter(i => i.id !== Number(rawItem?.id));
  const checked = settings.validate('added_treatments', { items: [...others, { ...rawItem, live: false }] });
  if (checked.error) return { ok: false, problems: [checked.error] };
  const item = checked.value.items.find(i => i.id === Number(rawItem.id));
  const { toolCheckAvailability } = require('../agents/tool-implementations');
  const conversationService = require('./conversation.service');
  const from = `dashboard_check_${item.id}`;
  const today = new Date();
  const start = ymd(today);
  const end = ymd(new Date(today.getTime() + 13 * 86400000));
  settings.draftsBeingChecked.set(item.id, item);
  register(item);
  let result;
  try {
    result = await toolCheckAvailability(from, { session_type_ids: [item.id], start_date: start, end_date: end }, { draftId: item.id });
  } finally {
    // Back to what is saved: the saved version, or nothing.
    const saved = settings.get('added_treatments').items.find(i => i.id === item.id);
    if (saved) register(saved); else unregister(item.id);
    if (!saved) applied.delete(item.id); else applied.set(item.id, JSON.stringify(saved));
    settings.draftsBeingChecked.delete(item.id);
    conversationService.clear(from);
  }
  const problems = [];
  const warnings = [];
  if (result?.error === 'availability_check_failed') problems.push('Mindbody did not answer. Try again in a minute.');
  const slots = result?.slots || [];
  const total = result?.total_available ?? slots.length;
  if (!result?.error && total === 0) problems.push(`Mindbody has no free time for this treatment in the next 14 days${item.days.length ? ' on the chosen days' : ''}. Check that therapists have it in their schedule in Mindbody.`);
  if (!item.rooms.length) warnings.push('No rooms chosen: Mindbody picks the room itself, and the bot can\'t keep two guests out of the same room.');
  if (item.payment === 'first' && !item.rooms.length) problems.push('Pay-first treatments need at least one room, so the bot can hold it while the guest pays.');
  return {
    ok: problems.length === 0,
    problems,
    warnings,
    checkedFrom: start,
    checkedUntil: end,
    totalSlots: total,
    staff: (result?.staff || []).map(s => (typeof s === 'string' ? s : s?.name)).filter(Boolean),
    examples: slots.slice(0, 10).map(s => ({ dateTime: s.dateTime, label: `${s.dateLabel} ${s.timeLabel}`, staff: s.staffName || null })),
    menuLine: `${item.name} — €${item.priceCents / 100} · ${item.minutes} min${item.note ? ` · ${item.note}` : ''}`.slice(0, 120),
  };
}

module.exports = { apply, liveItems, candidates, check, THERAPIST_GRID };
