// Femke (16 Dec 2026): in the dashboard a journey looked like three unrelated
// single treatments. Each step row now carries its journey's name and total,
// and the list can be filtered to journeys or single treatments.

const express = require('express');
const request = require('supertest');

jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/whatsapp.service', () => ({}));
jest.mock('../src/services/mindbody.service', () => ({}));
jest.mock('../src/services/payment.service', () => ({ PRICE_MAP: {} }));
jest.mock('../src/services/translation.service', () => ({ translate: jest.fn() }));
jest.mock('../src/services/journey.service', () => ({
  journeyName: (j) => `${String(j.journey_id).toUpperCase()}${j.variant === 'short' ? ' Short' : ''}`,
}));
const mockQuery = jest.fn();
jest.mock('../src/data/database', () => ({ query: (...a) => mockQuery(...a) }));

const routes = require('../src/routes/dashboard.routes');

const TOKEN = 'test-token';
process.env.DASHBOARD_API_TOKEN = TOKEN;
const app = express();
app.use(express.json());
app.use('/api/dashboard', routes);
const get = (path) => request(app).get(`/api/dashboard${path}`).set('Authorization', `Bearer ${TOKEN}`);

const step = { id: 1, service_name: 'Float', amount_cents: 7200, journey_booking_id: 9, journey_id: 'recover', journey_variant: 'full', journey_price_cents: 14850 };
const single = { id: 2, service_name: 'Infrared Sauna', amount_cents: 3500, journey_booking_id: null, journey_id: null };

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockImplementation(async (sql) => (/COUNT/.test(sql) ? { rows: [{ total: '2' }] } : { rows: [step, single] }));
});

test('a journey step carries the journey name and total; a single treatment does not', async () => {
  const res = await get('/bookings');
  expect(res.status).toBe(200);
  const [a, b] = res.body.bookings;
  expect(a.journey_name).toBe('RECOVER');
  expect(a.journey_price_cents).toBe(14850);
  expect(b.journey_name).toBeNull();
  expect(mockQuery.mock.calls[0][0]).toMatch(/LEFT JOIN journey_bookings j ON j.id = b.journey_booking_id/);
});

test('kind=journey and kind=single filter in both the list and the count', async () => {
  await get('/bookings?kind=journey');
  expect(mockQuery.mock.calls[0][0]).toMatch(/b\.journey_booking_id IS NOT NULL/);
  expect(mockQuery.mock.calls[1][0]).toMatch(/b\.journey_booking_id IS NOT NULL/);
  mockQuery.mockClear();
  await get('/bookings?kind=single');
  expect(mockQuery.mock.calls[0][0]).toMatch(/b\.journey_booking_id IS NULL/);
  expect(mockQuery.mock.calls[1][0]).toMatch(/b\.journey_booking_id IS NULL/);
});

test('an unknown kind is ignored, never put into the SQL', async () => {
  await get("/bookings?kind=x'; DROP TABLE booking_events;--");
  expect(mockQuery.mock.calls[0][0]).not.toMatch(/DROP|journey_booking_id IS/);
});

test('search, status and dates stay parameterised, numbered in order', async () => {
  await get('/bookings?from=2026-12-01&status=paid&search=ann&limit=10&offset=20');
  const [sql, params] = mockQuery.mock.calls[0];
  expect(sql).toMatch(/b\.created_at >= \$1 AND b\.status = \$2 AND \(b\.customer_name ILIKE \$3 OR b\.service_name ILIKE \$3 OR b\.phone ILIKE \$3\)/);
  expect(sql).toMatch(/LIMIT \$4 OFFSET \$5/);
  expect(params).toEqual(['2026-12-01', 'paid', '%ann%', 10, 20]);
  expect(mockQuery.mock.calls[1][1]).toEqual(['2026-12-01', 'paid', '%ann%']);
});
