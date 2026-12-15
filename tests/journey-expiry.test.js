// A journey's steps are released together by journey.service — the per-row
// safety nets (stale unpaid, unpaid-started) and the cart's €150 day total
// must never pick them up one by one.

const mockQuery = jest.fn().mockResolvedValue({ rows: [{ count: 0, total_cents: 0 }], rowCount: 0 });
jest.mock('pg', () => ({ Pool: jest.fn().mockImplementation(() => ({ query: mockQuery, on: jest.fn(), connect: jest.fn() })) }));
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const db = require('../src/data/database');

const lastSql = () => String(mockQuery.mock.calls.at(-1)[0]);

beforeEach(() => mockQuery.mockClear());

test.each([
  ['getStaleUnpaidBookings', () => db.getStaleUnpaidBookings(36)],
  ['getUnpaidStartedBookings', () => db.getUnpaidStartedBookings(36)],
  ['getOpenJourneyForDay', () => db.getOpenJourneyForDay('31600000000', '2026-12-03')],
])('%s skips journey steps', async (_name, call) => {
  await call();
  expect(lastSql()).toMatch(/journey_booking_id IS NULL/);
});

test('stale journeys are read from journey_bookings', async () => {
  await db.getStaleJourneys(36);
  expect(lastSql()).toMatch(/FROM journey_bookings/);
  expect(lastSql()).toMatch(/'awaiting_payment', 'booking_rooms', 'paying'/);
});

test('journey updates only touch known columns (D1: no column names from input)', async () => {
  expect(await db.updateJourneyIfStatus(1, ['awaiting_payment'], { 'status = NULL; --': 'x' })).toBeNull();
  expect(mockQuery).not.toHaveBeenCalled();
});
