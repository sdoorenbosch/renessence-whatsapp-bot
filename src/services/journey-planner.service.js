/**
 * Journey planner — turns per-step availability into complete schedules.
 *
 * Pure on purpose: the model once computed "previous start + duration" times
 * that did not exist, so for journeys the code alone decides which sequences
 * fit. A step only follows the previous one when the wait between the end of
 * the previous step's room block and the next journey time is within
 * MIN/MAX_GAP_MINUTES.
 */
const { BOOKING_BLOCK_MINUTES, SERVICE_DURATIONS } = require('../config/slot-times');
const { isPayFirst, roomBlockMinutes } = require('../config/pay-first');
const { MIN_GAP_MINUTES, MAX_GAP_MINUTES } = require('../config/journeys');

const naiveMs = (dt) => new Date(String(dt)).getTime(); // naive Amsterdam-local
const MIN = 60000;

/** Minutes a step occupies from its booked journey time. */
function blockMinutes(sessionTypeId) {
  const id = Number(sessionTypeId);
  if (isPayFirst(id)) return roomBlockMinutes(id);
  return BOOKING_BLOCK_MINUTES[id] || SERVICE_DURATIONS[id] || 60;
}

function search(steps, slotsByStep, i, chosen, gaps, out) {
  if (i === steps.length) {
    out.push({ chosen: [...chosen], gaps: [...gaps] });
    return;
  }
  const prev = chosen[i - 1];
  const prevEnd = prev ? naiveMs(prev.dateTime) + blockMinutes(prev.sessionTypeId) * MIN : null;
  for (const s of slotsByStep[i] || []) {
    let gap = null;
    if (prev) {
      gap = Math.round((naiveMs(s.dateTime) - prevEnd) / MIN);
      if (gap < MIN_GAP_MINUTES || gap > MAX_GAP_MINUTES) continue;
    }
    chosen.push(s);
    if (gap !== null) gaps.push(gap);
    search(steps, slotsByStep, i + 1, chosen, gaps, out);
    chosen.pop();
    if (gap !== null) gaps.pop();
  }
}

/**
 * Complete schedules, at most `max`: one per first-step start (the one with
 * the least total waiting), spread over the day so the guest gets a real
 * choice instead of three starts ten minutes apart.
 */
function planItineraries(steps, slotsByStep, { max = 3 } = {}) {
  if (!steps.length || steps.some((_, i) => !(slotsByStep[i] || []).length)) return [];
  const found = [];
  search(steps, slotsByStep, 0, [], [], found);

  const bestByStart = new Map();
  for (const f of found) {
    const key = String(f.chosen[0].dateTime).slice(0, 16);
    const total = f.gaps.reduce((a, b) => a + b, 0);
    const cur = bestByStart.get(key);
    if (!cur || total < cur.totalGap) bestByStart.set(key, { ...f, totalGap: total });
  }
  const sorted = [...bestByStart.values()].sort((a, b) => naiveMs(a.chosen[0].dateTime) - naiveMs(b.chosen[0].dateTime));

  let picked = sorted;
  if (sorted.length > max) {
    const idx = new Set();
    for (let k = 0; k < max; k++) idx.add(Math.round((k * (sorted.length - 1)) / (max - 1 || 1)));
    picked = [...idx].sort((a, b) => a - b).map(k => sorted[k]);
  }

  return picked.map(p => ({
    id: 'jrn_' + p.chosen.map(s => String(s.dateTime).slice(11, 16).replace(':', '')).join('_'),
    steps: p.chosen.map((s, i) => ({
      sessionTypeId: Number(s.sessionTypeId),
      dateTime: s.dateTime,
      staffId: s.staffId,
      staffName: s.staffName,
      label: steps[i].label,
    })),
    gaps: p.gaps,
    totalGap: p.totalGap,
  }));
}

module.exports = { blockMinutes, planItineraries };
