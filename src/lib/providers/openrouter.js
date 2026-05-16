/**
 * OpenRouter chat provider.
 *
 * OpenRouter is an aggregator that exposes an OpenAI-compatible Chat
 * Completions endpoint at https://openrouter.ai/api/v1/chat/completions.
 * It requires `HTTP-Referer` and an `X-Title` header so OpenRouter can
 * attribute traffic to this extension.
 *
 * The `chrome.runtime.id` reference is intentionally evaluated per request
 * (inside `buildHeaders`) so this module can be imported under Node for the
 * smoke test, where `chrome` is undefined; the fallback is a stable
 * sentinel string.
 */

import { BaseProvider } from './base.js';

export class OpenRouterProvider extends BaseProvider {
  constructor(config = {}) {
    super(config);
    this.name = 'openrouter';
    this.endpoint = config.endpoint || 'https://openrouter.ai/api/v1/chat/completions';
  }

  buildHeaders(key, extras = {}) {
    let referer = 'studio-ultimate';
    try {
      if (typeof chrome !== 'undefined' && chrome?.runtime?.id) {
        referer = `chrome-extension://${chrome.runtime.id}`;
      }
    } catch (_) {
      // chrome undefined under Node; keep fallback
    }
    return {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': referer,
      'X-Title': 'Studio Ultimate',
      ...extras,
    };
  }
}
