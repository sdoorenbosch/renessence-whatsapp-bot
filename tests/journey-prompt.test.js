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
  expect(prompt).not.toMatch(/## Combination treatments/);
  expect(prompt).not.toMatch(/svc_journeys/);
});

test('active journeys → section and menu row, menu stays within 10 rows', () => {
  const prompt = load('2026-01-01');
  expect(prompt).toMatch(/## Combination treatments/);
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
  expect(prompt.indexOf('## Combination treatments')).toBeLessThan(prompt.lastIndexOf('## Session'));
});

test('journey choice tap decodes to the journey and variant', () => {
  expect(decodeInput({ id: 'journey_recover_full', title: 'RECOVER' })).toMatch(/^RECOVER \[journey_id=recover variant=full;.*ASK THE DAY/);
  expect(decodeInput({ id: 'journey_radiance_short', title: 'RADIANCE (short)' })).toMatch(/^RADIANCE \(short\) \[journey_id=radiance variant=short;/);
});

test('itinerary tap decodes to its id', () => {
  expect(decodeInput(null, { id: 'jrn_radiance_full_seated_20261204_1000_1050_1140', title: '10:00 – 12:40' })).toBe('10:00 – 12:40 [itinerary_id=jrn_radiance_full_seated_20261204_1000_1050_1140]');
});

test('the menu row tap asks for the combinations list', () => {
  expect(decodeInput(null, { id: 'svc_journeys', title: 'Combination treatments' })).toMatch(/\[show the combination treatments list\]/);
});

// Team meeting 3 Dec 2026.
test('the bot calls them combination treatments, not journeys', () => {
  const prompt = load('2026-01-01');
  expect(prompt).toMatch(/combinatiebehandelingen/);
  expect(prompt).toMatch(/never "journey"/);
  expect(prompt).toMatch(/"title":"Combination treatments"|title: 'Combination treatments'|Combination treatments/);
});

test('every treatment pick → choice: just this treatment or a combination (Sam, 3 Dec 2026)', () => {
  const prompt = load('2026-01-01');
  expect(prompt).toMatch(/right after EVERY treatment pick/);
  expect(prompt).toMatch(/"id":"combi_skip","title":"Just <treatment>"/);
  expect(prompt).toMatch(/"id":"combi_more","title":"Combination"/);
  expect(prompt).toMatch(/Alleen <behandeling>/);
  expect(prompt).toMatch(/adding another treatment to a booking in progress/);
  expect(decodeInput({ id: 'combi_more', title: 'Ja' })).toMatch(/show the combination treatments list/);
  expect(decodeInput({ id: 'combi_skip', title: 'Nee, ga door' })).toMatch(/just this treatment: continue/);
});

test('2 people: collect treatments and time for the team, offer the Finnish Sauna for two', () => {
  const prompt = load('2026-01-01');
  expect(prompt).toMatch(/preferred time/);
  expect(prompt).toMatch(/Finnish Sauna for two as something you CAN book/);
});

test('paid combinations: cancel per treatment, credit instead of refund', () => {
  const prompt = load('2026-01-01');
  expect(prompt).toMatch(/cancel single treatments/);
  expect(prompt).toMatch(/credit on their account/);
  expect(prompt).toMatch(/Never promise a refund/);
});

test('live from 15 December 2026, not before', () => {
  const cfg = jest.requireActual('../src/config/journeys');
  expect(cfg.activeJourneys(new Date('2026-12-14T23:30:00'))).toHaveLength(0);
  expect(cfg.activeJourneys(new Date('2026-12-15T00:30:00')).map(j => j.name)).toEqual(['RECOVER', 'RECOVER Short', 'RADIANCE', 'RADIANCE Short']);
});

test("the bot asks the day before searching (Sam's test, 3 Dec 2026)", () => {
  const prompt = load('2026-01-01');
  expect(prompt).toMatch(/ALWAYS ask which day before searching/);
  expect(prompt).toMatch(/Never assume today/);
});
