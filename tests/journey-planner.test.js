const { planItineraries, blockMinutes } = require('../src/services/journey-planner.service');

const DAY = '2026-12-01';
const slot = (sessionTypeId, hhmm, staffId = 1) => ({ sessionTypeId, dateTime: `${DAY}T${hhmm}:00`, staffId, staffName: 'Staff' });
const SAUNA_FLOAT = [{ sessionTypeId: 98, label: 'Infrared Sauna' }, { sessionTypeId: 58, label: 'Float' }];

describe('planItineraries', () => {
  test('gap of exactly 15 and exactly 45 minutes is accepted', () => {
    // Small IR sauna occupies 30 minutes: 10:00 → 10:30.
    const r15 = planItineraries(SAUNA_FLOAT, [[slot(98, '10:00')], [slot(58, '10:45')]]);
    const r45 = planItineraries(SAUNA_FLOAT, [[slot(98, '10:00')], [slot(58, '11:15')]]);
    expect(r15).toHaveLength(1);
    expect(r15[0].gaps).toEqual([15]);
    expect(r45).toHaveLength(1);
    expect(r45[0].gaps).toEqual([45]);
  });

  test('gap of 14 or 46 minutes is rejected', () => {
    expect(planItineraries(SAUNA_FLOAT, [[slot(98, '10:00')], [slot(58, '10:44')]])).toEqual([]);
    expect(planItineraries(SAUNA_FLOAT, [[slot(98, '10:00')], [slot(58, '11:16')]])).toEqual([]);
  });

  test('steps keep the configured order', () => {
    // A float before the sauna would "fit" in reverse, but the order is fixed.
    const r = planItineraries(SAUNA_FLOAT, [[slot(98, '12:00')], [slot(58, '10:00')]]);
    expect(r).toEqual([]);
  });

  test('a step with no slots gives no itineraries', () => {
    expect(planItineraries(SAUNA_FLOAT, [[slot(98, '10:00')], []])).toEqual([]);
  });

  test('at most 3 itineraries, one per first-step start, spread over the day', () => {
    const starts = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00'];
    const floats = ['09:45', '10:45', '11:45', '12:45', '13:45', '14:45'];
    const r = planItineraries(SAUNA_FLOAT, [starts.map(t => slot(98, t)), floats.map(t => slot(58, t))]);
    expect(r.map(i => i.steps[0].dateTime.slice(11, 16))).toEqual(['09:00', '12:00', '14:00']);
  });

  test('per first-step start the smallest total gap wins', () => {
    const r = planItineraries(SAUNA_FLOAT, [[slot(98, '10:00')], [slot(58, '11:15'), slot(58, '10:50')]]);
    expect(r).toHaveLength(1);
    expect(r[0].steps[1].dateTime).toBe(`${DAY}T10:50:00`);
    expect(r[0].totalGap).toBe(20);
  });

  test('itinerary id and steps carry what booking needs', () => {
    const [it] = planItineraries(SAUNA_FLOAT, [[slot(98, '10:00', 7)], [slot(58, '10:45', 8)]]);
    expect(it.id).toBe('jrn_1000_1045');
    expect(it.steps[0]).toEqual({ sessionTypeId: 98, dateTime: `${DAY}T10:00:00`, staffId: 7, staffName: 'Staff', label: 'Infrared Sauna' });
  });

  test('three steps chain their gaps', () => {
    const steps = [{ sessionTypeId: 71, label: 'Oxygen' }, { sessionTypeId: 64, label: 'Red Light' }, { sessionTypeId: 37, label: 'Lymphatic' }];
    // Oxygen 30' block 35 → 10:35; red light 10:50 (gap 15), block 20 → 11:10; massage 11:40 (gap 30)
    const r = planItineraries(steps, [[slot(71, '10:00')], [slot(64, '10:50')], [slot(37, '11:40')]]);
    expect(r).toHaveLength(1);
    expect(r[0].gaps).toEqual([15, 30]);
  });
});

describe('blockMinutes', () => {
  test('pay-first step uses the room block, room steps the booking block', () => {
    expect(blockMinutes(37)).toBe(85);
    expect(blockMinutes(58)).toBe(85);
    expect(blockMinutes(98)).toBe(30);
  });
});

describe('journeys config', () => {
  const load = (mutate) => {
    let mod;
    jest.isolateModules(() => {
      mod = require('../src/config/journeys');
      mutate && mutate(mod.JOURNEYS);
    });
    return mod;
  };

  test('nothing is offered before the launch date', () => {
    const cfg = load();
    expect(cfg.activeJourneys(new Date('2026-12-01T10:00:00'))).toEqual([]);
    expect(cfg.getJourney('recover', 'full', { now: new Date('2026-12-14T23:00:00') })).toBeNull();
  });

  test('journeys are offered from launchFrom', () => {
    const cfg = load(js => js.forEach(j => { j.launchFrom = '2026-12-10'; }));
    expect(cfg.activeJourneys(new Date('2026-12-09T23:00:00'))).toEqual([]);
    expect(cfg.activeJourneys(new Date('2026-12-10T08:00:00')).map(j => j.name)).toEqual(['RECOVER', 'RECOVER Short', 'RADIANCE', 'RADIANCE Short']);
  });

  test('price = regular prices minus 10% (team, 1 Dec 2026)', () => {
    const cfg = load(js => js.forEach(j => { j.launchFrom = '2026-01-01'; }));
    const price = (id, v) => cfg.getJourney(id, v).priceCents;
    expect(price('recover', 'full')).toBe(14850);   // 50 + 35 + 80 = 165
    expect(price('recover', 'short')).toBe(10350);  // 35 + 80 = 115
    expect(price('radiance', 'full')).toBe(20250);  // 50 + 45 + 130 = 225
    expect(price('radiance', 'short')).toBe(11700); // 50 + 45 + 35 = 130
  });

  test('the guest chooses lying or seated Oxygen Hydroxy 30 min', () => {
    const cfg = load(js => js.forEach(j => { j.launchFrom = '2026-01-01'; }));
    expect(cfg.getJourney('radiance', 'full', { oxygen: 'seated' }).steps[0].sessionTypeId).toBe(92);
    expect(cfg.getJourney('radiance', 'full', { oxygen: 'lying' }).steps[0].sessionTypeId).toBe(71);
    expect(cfg.getJourney('radiance', 'full').needsOxygen).toBe(true);
    expect(cfg.getJourney('recover', 'short').needsOxygen).toBe(false);
  });

  test('the infrared sauna is the large one for one person (€35)', () => {
    const cfg = load(js => js.forEach(j => { j.launchFrom = '2026-01-01'; }));
    expect(cfg.getJourney('recover', 'short').steps[0].sessionTypeId).toBe(65);
  });

  test('gap limits are 15 and 45 minutes', () => {
    const cfg = load();
    expect(cfg.MIN_GAP_MINUTES).toBe(15);
    expect(cfg.MAX_GAP_MINUTES).toBe(45);
  });
});
