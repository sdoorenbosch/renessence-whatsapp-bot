/**
 * Treatments the team adds in the dashboard ("Bot content" → Treatments →
 * Add treatment), stored as the settings section `added_treatments`.
 *
 * Until Dec 2026 every new treatment was a code change in ten places (price,
 * rooms, start times, payment model, menu, prompt) — the three new facials
 * and Stress & Muscle Release for Men waited on a developer while they were
 * already on the website. The built-in treatments below stay in code; an
 * added one is any other Mindbody session type.
 */

const { DEFAULT_PRICES } = require('./prices');
const { TREATMENTS, MENU_ROWS } = require('./treatments');

// Session types the code already knows (bookable, legacy or discontinued):
// the dashboard can't add these a second time.
const BUILT_IN_IDS = new Set([
  ...Object.keys(DEFAULT_PRICES).map(Number),
  ...TREATMENTS.flatMap(t => t.ids),
]);

const MENU_PLACES = ['group', 'row', 'massages', 'facials'];
const PAYMENTS = ['first', 'desk'];
const TIMES = ['therapist', 'fixed'];

// Rows the built-in lists already use (WhatsApp shows at most 10 per list).
const BUILT_IN_ROWS = { first: MENU_ROWS.length, massages: 6, facials: 4 };
const WHATSAPP_MAX_ROWS = 10;

const DEFAULT_GROUP_NAME = 'Beauty';

const DEFAULT_ADDED_TREATMENTS = { items: [] };

/** The session ids that are live in the first list's rows, counted the way WhatsApp shows them. */
function menuUse(items) {
  const live = items.filter(i => i.live && !i.paused);
  const groups = new Set(live.filter(i => i.menu === 'group').map(i => i.groupName));
  return {
    first: BUILT_IN_ROWS.first + live.filter(i => i.menu === 'row').length + groups.size,
    massages: BUILT_IN_ROWS.massages + live.filter(i => i.menu === 'massages').length,
    facials: BUILT_IN_ROWS.facials + live.filter(i => i.menu === 'facials').length,
    groups: Object.fromEntries([...groups].map(g => [g, live.filter(i => i.menu === 'group' && i.groupName === g).length])),
  };
}

module.exports = {
  BUILT_IN_IDS,
  MENU_PLACES,
  PAYMENTS,
  TIMES,
  BUILT_IN_ROWS,
  WHATSAPP_MAX_ROWS,
  DEFAULT_GROUP_NAME,
  DEFAULT_ADDED_TREATMENTS,
  menuUse,
};
