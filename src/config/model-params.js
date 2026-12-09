/**
 * Request parameters that differ per OpenAI model family (model test, 3 Dec
 * 2026 — docs/model-test-2026-12-03.md).
 *
 * gpt-4o / gpt-4o-mini / gpt-4.1 are shut down by OpenAI on 14 January 2027.
 * Their successors (gpt-6 / gpt-6.1 family) are reasoning models on Chat
 * Completions:
 *  - they refuse `max_tokens` — the limit is `max_completion_tokens`;
 *  - function tools only work with `reasoning_effort: "none"` (anything else
 *    is a 400 that would take the whole bot down).
 * The older family keeps its old parameters, so switching OPENAI_MODEL back
 * to gpt-4o still works until its shutdown.
 */

// The booking agent. Overridable with OPENAI_MODEL.
const DEFAULT_AGENT_MODEL = 'gpt-6.1-terra';
// Cheap model for the outage heartbeat and dashboard translations
// (OpenAI's named replacement for gpt-4o-mini).
const SMALL_MODEL = 'gpt-6-luna';

const isLegacyModel = (model) => /^gpt-4(o|\.1)(\b|-)/.test(String(model || ''));

/** The token limit (and reasoning setting) for `model`, as request fields. */
function tokenParams(model, maxTokens) {
  if (isLegacyModel(model)) return { max_tokens: maxTokens };
  return { max_completion_tokens: maxTokens, reasoning_effort: 'none' };
}

module.exports = { DEFAULT_AGENT_MODEL, SMALL_MODEL, isLegacyModel, tokenParams };
