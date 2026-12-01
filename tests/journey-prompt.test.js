// Journeys in the prompt and the menu only once a journey is actually offered
// (it has a price and its launch day has come), and button taps decode to
// what find_journey_times / book_journey need.

jest.mock('../src/services/dynamic-catalog.service', () => jest.requireActual('../src/services/dynamic-catalog.service'));

const { decodeInput } = require('../src/agents/input-decoder');

function load(launchFrom) {
  let mod;
  jest.isolateModules(() => {
    const journeys = require('../src/config/journeys');
    for (const j of journeys.JOURNEYS) j.launchFrom = launchFrom;
    mod = require('../src/agents/system-prompt');
  });
  return mod.buildSystemPrompt('31600000001', 'Sanne');
}

const menuRows = (prompt) => {
  const start = prompt.indexOf('"list_sections": [', prompt.indexOf('Which treatment are you looking for?'));
  const end = prompt.indexOf('If the customer returns to the menu later', start);
  return (prompt.slice(start, end).match(/"id":"[^"]+"/g) || []);
};

test('no active journey → no Journeys section and no menu row', () => {
  const prompt = load(null);
  expect(prompt).not.toMatch(/## Journeys/);
  expect(prompt).not.toMatch(/svc_journeys/);
});

test('active journeys → section and menu row, menu stays within 10 rows', () => {
  const prompt = load('2026-01-01');
  expect(prompt).toMatch(/## Journeys/);
  expect(prompt).toMatch(/find_journey_times/);
  expect(prompt).toMatch(/RECOVER — id "recover", variant "full".*€148\.50 \(regular €165\)/);
  expect(prompt).toMatch(/RADIANCE Short/);
  expect(prompt).toMatch(/RECONNECT/);
  expect(prompt).toMatch(/LYING or SEATED/);
  expect(prompt).toMatch(/gift card/i);
  expect(prompt).toMatch(/never combined with any other discount/);
  expect(prompt).not.toMatch(/DEEP RESET|TOGETHER/);
  const rows = menuRows(prompt);
  expect(rows).toContain('"id":"svc_journeys"');
  expect(rows.length).toBeLessThanOrEqual(10);
});

test('journeys section sits before ## Session', () => {
  const prompt = load('2026-01-01');
  expect(prompt.indexOf('## Journeys')).toBeLessThan(prompt.lastIndexOf('## Session'));
});

test('journey choice tap decodes to the journey and variant', () => {
  expect(decodeInput({ id: 'journey_recover_full', title: 'RECOVER' })).toBe('RECOVER [journey_id=recover variant=full]');
  expect(decodeInput({ id: 'journey_radiance_short', title: 'RADIANCE (short)' })).toBe('RADIANCE (short) [journey_id=radiance variant=short]');
});

test('itinerary tap decodes to its id', () => {
  expect(decodeInput(null, { id: 'jrn_radiance_full_seated_20261204_1000_1050_1140', title: '10:00 – 12:40' })).toBe('10:00 – 12:40 [itinerary_id=jrn_radiance_full_seated_20261204_1000_1050_1140]');
});

test('the menu row tap asks for the journeys list', () => {
  expect(decodeInput(null, { id: 'svc_journeys', title: 'Journeys' })).toMatch(/Journeys \[show the journeys list\]/);
});
