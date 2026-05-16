/**
 * Groq chat provider.
 *
 * Groq Inc. (https://groq.com) runs an OpenAI-compatible Chat Completions
 * endpoint at https://api.groq.com/openai/v1/chat/completions, served from
 * their LPU fast-inference hardware. See providers/README.md for the
 * disambiguation between this provider and other similarly-named products
 * that this extension does not target.
 *
 * Suggested seed model strings (the user adds the actual ones via the
 * popup; we do not hardcode them into storage):
 *   - 'llama-3.3-70b-versatile'
 *   - 'llama-3.1-8b-instant'
 *   - 'mixtral-8x7b-32768'
 *   - 'gemma2-9b-it'
 *
 * Quota detection: Groq returns HTTP 429 plus a `Retry-After` header (seconds)
 * when a key is rate-limited. The router calls BaseProvider.parseRetryAfter
 * to honor that header when computing the cooldown for the offending key.
 */

import { BaseProvider } from './base.js';

export class GroqProvider extends BaseProvider {
  constructor(config = {}) {
    super(config);
    this.name = 'groq';
    this.endpoint = config.endpoint || 'https://api.groq.com/openai/v1/chat/completions';
  }

  buildHeaders(key, extras = {}) {
    return {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...extras,
    };
  }
}
