// recordOnlinePayment (Paula, 21 Dec 2026): the shape of the one sale that
// puts a journey's online payment in Mindbody, and that a sale is never sent
// twice when Mindbody's answer is unclear.

const mockApi = { post: jest.fn(), get: jest.fn() };
jest.mock('axios', () => ({ create: () => mockApi }));
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const mb = require('../src/services/mindbody.service');

const salePosts = () => mockApi.post.mock.calls.filter(c => c[0] === '/sale/checkoutshoppingcart');
const ARGS = {
  clientId: 7, amountCents: 14850, paymentMethodId: 25,
  items: [{ pricingOptionId: '101', appointmentId: 7001, discountCents: 550 }, { pricingOptionId: '102', appointmentId: 7002, discountCents: 0 }],
};

function script(outcome) {
  mockApi.post.mockImplementation(async (url) => {
    if (url === '/usertoken/issue') return { data: { AccessToken: 'tok' } };
    if (outcome instanceof Error) throw outcome;
    return { data: outcome };
  });
}

beforeEach(() => { mockApi.post.mockReset(); mockApi.get.mockReset(); });

test('one sale: each appointment its 1x option and discount, paid with the custom online method', async () => {
  script({ ShoppingCart: { SaleId: 555 } });
  await expect(mb.recordOnlinePayment(ARGS)).resolves.toBe('555');
  expect(salePosts()).toHaveLength(1);
  const body = salePosts()[0][1];
  expect(body).toMatchObject({ ClientId: '7', Test: false, InStore: true, SendEmail: false });
  expect(body.Items).toEqual([
    { Item: { Type: 'Service', Metadata: { Id: 101 } }, Quantity: 1, AppointmentIds: [7001], DiscountAmount: 5.5 },
    { Item: { Type: 'Service', Metadata: { Id: 102 } }, Quantity: 1, AppointmentIds: [7002] },
  ]);
  expect(body.Payments).toEqual([{ Type: 'Custom', Metadata: { Id: 25, Amount: 148.5 } }]);
});

test('a 500 or timeout → SALE_OUTCOME_UNKNOWN, and no second sale', async () => {
  script(Object.assign(new Error('Request failed with status code 502'), { response: { status: 502, data: {} } }));
  await expect(mb.recordOnlinePayment(ARGS)).rejects.toMatchObject({ code: 'SALE_OUTCOME_UNKNOWN' });
  expect(salePosts()).toHaveLength(1);
});

test('a refusal (400) is a clear failure, not unknown', async () => {
  script(Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: { Error: { Message: 'Invalid' } } } }));
  const err = await mb.recordOnlinePayment(ARGS).catch(e => e);
  expect(err.code).not.toBe('SALE_OUTCOME_UNKNOWN');
  expect(salePosts()).toHaveLength(1);
});

test('an answer without a sale id counts as unknown', async () => {
  script({ ShoppingCart: {} });
  await expect(mb.recordOnlinePayment(ARGS)).rejects.toMatchObject({ code: 'SALE_OUTCOME_UNKNOWN' });
});
