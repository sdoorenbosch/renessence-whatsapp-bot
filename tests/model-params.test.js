// Model switch to gpt-6.1-terra (docs/model-test-2026-12-03.md). gpt-4o is
// shut down on 14 Jan 2027. The gpt-6 models refuse `max_tokens` and only
// accept function tools with reasoning_effort "none" — the wrong parameters
// are a 400 on every guest message, so they are pinned here.

const mockCreate = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockCreate } } })));
jest.mock('stripe', () => jest.fn().mockImplementation(() => ({
  checkout: { sessions: { create: jest.fn(), expire: jest.fn(), retrieve: jest.fn() } },
  webhooks: { constructEvent: jest.fn() },
})));
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/whatsapp.service', () => ({
  sendText: jest.fn().mockResolvedValue({}), sendButtons: jest.fn().mockResolvedValue({}),
  sendList: jest.fn().mockResolvedValue({}), sendCTAButton: jest.fn().mockResolvedValue({}), sendImage: jest.fn().mockResolvedValue({}),
}));
jest.mock('../src/services/outage-alert.service', () => ({
  recordAgentFailure: jest.fn(), recordAgentSuccess: jest.fn().mockResolvedValue(), holdingMessage: () => 'hold', HOLDING_TEXTS: [],
}));
jest.mock('../src/data/database', () => ({
  getMessagesByPhone: jest.fn().mockResolvedValue([]),
  loadConversationState: jest.fn().mockResolvedValue(null),
  saveConversationState: jest.fn().mockResolvedValue(),
  logMessage: jest.fn(),
  getPayFirstRowsForPhone: jest.fn().mockResolvedValue([]),
  getBookingEventById: jest.fn().mockResolvedValue(null),
  markConversationEscalated: jest.fn(),
  setConversationLanguage: jest.fn().mockResolvedValue(),
}));
jest.mock('../src/agents/tool-implementations', () => ({
  ...jest.requireActual('../src/agents/tool-implementations'),
  executeRespond: jest.fn().mockResolvedValue(),
}));

const config = require('../src/config');
const conversations = require('../src/services/conversation.service');
const agent = require('../src/agents/renessence.agent');
const { tokenParams, isLegacyModel, DEFAULT_AGENT_MODEL, SMALL_MODEL } = require('../src/config/model-params');

const PHONE = '31600000002';
const respond = { id: 'r', type: 'function', function: { name: 'respond', arguments: JSON.stringify({ message: 'ok', ui_type: 'none' }) } };

async function agentRequest() {
  conversations.clear(PHONE);
  mockCreate.mockReset();
  mockCreate.mockResolvedValueOnce({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [respond] } }] });
  await agent.run(PHONE, 'Gina', 'Hi');
  return mockCreate.mock.calls[0][0];
}

describe('agent model and parameters', () => {
  const saved = config.OPENAI_MODEL;
  afterEach(() => { config.OPENAI_MODEL = saved; });

  test('the default agent model is gpt-6.1-terra', () => {
    expect(DEFAULT_AGENT_MODEL).toBe('gpt-6.1-terra');
    if (!process.env.OPENAI_MODEL) expect(config.OPENAI_MODEL).toBe('gpt-6.1-terra');
  });

  test('gpt-6.1-terra: max_completion_tokens, reasoning_effort none, tools required, no max_tokens', async () => {
    config.OPENAI_MODEL = 'gpt-6.1-terra';
    const req = await agentRequest();
    expect(req.model).toBe('gpt-6.1-terra');
    expect(req.tool_choice).toBe('required');
    expect(Array.isArray(req.tools) && req.tools.length).toBeTruthy();
    expect(req.max_completion_tokens).toBe(1024);
    expect(req.reasoning_effort).toBe('none');
    expect(req).not.toHaveProperty('max_tokens');
  });

  test('an OPENAI_MODEL override back to gpt-4o keeps the old parameters', async () => {
    config.OPENAI_MODEL = 'gpt-4o';
    const req = await agentRequest();
    expect(req.model).toBe('gpt-4o');
    expect(req.max_tokens).toBe(1024);
    expect(req).not.toHaveProperty('max_completion_tokens');
    expect(req).not.toHaveProperty('reasoning_effort');
  });
});

describe('outage heartbeat', () => {
  test('pings the small gpt-6 model with room for an answer (1 token is a 400 there)', async () => {
    mockCreate.mockReset();
    mockCreate.mockResolvedValueOnce({ choices: [{ message: { content: 'pong' } }] });
    await agent.pingModel();
    const req = mockCreate.mock.calls[0][0];
    expect(req.model).toBe(SMALL_MODEL);
    expect(req.max_completion_tokens).toBeGreaterThanOrEqual(16);
    expect(req.reasoning_effort).toBe('none');
    expect(req).not.toHaveProperty('max_tokens');
  });
});

describe('tokenParams', () => {
  test.each(['gpt-4o', 'gpt-4o-mini', 'gpt-4o-2024-11-20', 'gpt-4.1', 'gpt-4.1-mini'])('%s keeps max_tokens', (m) => {
    expect(isLegacyModel(m)).toBe(true);
    expect(tokenParams(m, 100)).toEqual({ max_tokens: 100 });
  });
  test.each(['gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.4-mini'])('%s gets max_completion_tokens + reasoning_effort none', (m) => {
    expect(isLegacyModel(m)).toBe(false);
    expect(tokenParams(m, 100)).toEqual({ max_completion_tokens: 100, reasoning_effort: 'none' });
  });
});
