// Paying with a gift card through Mindbody (Dec 2026): a payment call is never
// retried on an unclear answer (a second try could take the amount off the
// card twice), and only the single-session pricing option at our exact price
// is ever bought — never the 3-pack or the €0 ClassPass option.

const mockApi = { get: jest.fn(), post: jest.fn() };
jest.mock('axios', () => ({ create: () => mockApi }));

const mb = require('../src/services/mindbody.service');

beforeEach(() => {
  mockApi.get.mockReset();
  mockApi.post.mockReset();
  mockApi.post.mockImplementation(async (path) => (path === '/usertoken/issue' ? { data: { AccessToken: 't' } } : { data: {} }));
});

test('picks the 1x pricing option at our price', async () => {
  mockApi.get.mockResolvedValue({ data: { Services: [
    { Id: 100550, Count: 3, Price: 350 },
    { Id: 100767, Count: 1, Price: 0 },
    { Id: 100037, Count: 1, Price: 130 },
  ] } });
  expect(await mb.findSinglePricingOption(31, 13000)).toBe('100037');
  expect(await mb.findSinglePricingOption(32, 9900)).toBe(null);
});

test('a 500 on checkout is not retried and is reported as an unknown outcome', async () => {
  const err = Object.assign(new Error('500'), { response: { status: 500 } });
  mockApi.post.mockImplementation(async (path) => {
    if (path === '/usertoken/issue') return { data: { AccessToken: 't' } };
    throw err;
  });
  await expect(mb.payAppointmentWithGiftCard({ clientId: 7, appointmentId: 5501, pricingOptionId: '100037', amountCents: 13000, cardNumber: '123' }))
    .rejects.toMatchObject({ code: 'SALE_OUTCOME_UNKNOWN' });
  expect(mockApi.post.mock.calls.filter(c => c[0] === '/sale/checkoutshoppingcart')).toHaveLength(1);
});

test('sends the card, the amount in euros and the appointment, and returns the sale id', async () => {
  mockApi.post.mockImplementation(async (path) => (path === '/usertoken/issue' ? { data: { AccessToken: 't' } } : { data: { ShoppingCart: { SaleId: 22800 } } }));
  const saleId = await mb.payAppointmentWithGiftCard({ clientId: 7, appointmentId: 5501, pricingOptionId: '100037', amountCents: 13000, cardNumber: '123' });
  expect(saleId).toBe('22800');
  const body = mockApi.post.mock.calls.find(c => c[0] === '/sale/checkoutshoppingcart')[1];
  expect(body.Test).toBe(false);
  expect(body.Items[0]).toEqual({ Item: { Type: 'Service', Metadata: { Id: 100037 } }, Quantity: 1, AppointmentIds: [5501] });
  expect(body.Payments).toEqual([{ Type: 'GiftCard', Metadata: { Amount: 130, CardNumber: '123' } }]);
});

test('a refused card (400) keeps its own error, not "unknown"', async () => {
  const err = Object.assign(new Error('400'), { response: { status: 400, data: { Error: { Message: 'Gift Card does not exist.' } } } });
  mockApi.post.mockImplementation(async (path) => { if (path === '/usertoken/issue') return { data: { AccessToken: 't' } }; throw err; });
  await expect(mb.payAppointmentWithGiftCard({ clientId: 7, appointmentId: 1, pricingOptionId: '1', amountCents: 100, cardNumber: 'x' }))
    .rejects.not.toMatchObject({ code: 'SALE_OUTCOME_UNKNOWN' });
});
