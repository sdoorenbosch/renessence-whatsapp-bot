// Account credit through Mindbody (Dec 2026): paid with the team's custom
// payment method, never Cash, and never retried on an unclear answer (a retry
// could add the credit twice).

const mockApi = { get: jest.fn(), post: jest.fn() };
jest.mock('axios', () => ({ create: () => mockApi }));
const mb = require('../src/services/mindbody.service');

beforeEach(() => mockApi.post.mockReset());

test('sends a Custom payment with the method id and the amount in euros', async () => {
  mockApi.post.mockImplementation(async (path) => (path === '/usertoken/issue' ? { data: { AccessToken: 't' } } : { data: { AmountPaid: 40.5 } }));
  await mb.addAccountCredit({ clientId: 100555, amountCents: 4050, paymentMethodId: '17' });
  const body = mockApi.post.mock.calls.find(c => c[0] === '/sale/purchaseaccountcredit')[1];
  expect(body).toMatchObject({ ClientId: '100555', Test: false, PaymentInfo: { Type: 'Custom', Metadata: { Amount: 40.5, Id: 17 } } });
});

test('a 503 is not retried and is reported as an unknown outcome', async () => {
  mockApi.post.mockImplementation(async (path) => {
    if (path === '/usertoken/issue') return { data: { AccessToken: 't' } };
    throw Object.assign(new Error('503'), { response: { status: 503 } });
  });
  await expect(mb.addAccountCredit({ clientId: 1, amountCents: 100, paymentMethodId: '17' })).rejects.toMatchObject({ code: 'CREDIT_OUTCOME_UNKNOWN' });
  expect(mockApi.post.mock.calls.filter(c => c[0] === '/sale/purchaseaccountcredit')).toHaveLength(1);
});
