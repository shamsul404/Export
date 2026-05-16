/**
 * Base class for OpenAI-compatible chat providers used by Studio Ultimate.
 *
 * Concrete providers (openrouter.js, groq.js) override `name`, `endpoint`,
 * and `buildHeaders(key)`. `buildRequest` and `parseResponse` follow the
 * OpenAI Chat Completions shape, which both supported providers implement.
 */

const RATE_LIMIT_BODY_RE =
  /rate_limit_exceeded|insufficient_quota|overloaded_error|model_decommissioned/i;

const RATE_LIMIT_STATUSES = new Set([408, 429, 503]);

export class BaseProvider {
  constructor(config = {}) {
    this.config = config;
    this.name = config.name || 'base';
    this.endpoint = config.endpoint || '';
  }

  /**
   * Build the JSON body for a chat completion call. Subclasses can override
   * to add provider-specific fields.
   */
  buildRequest(model, messages, options = {}) {
    const body = {
      model,
      messages,
      stream: Boolean(options.stream),
    };
    if (options.temperature != null) body.temperature = options.temperature;
    if (options.maxTokens != null) body.max_tokens = options.maxTokens;
    return body;
  }

  /** Default OpenAI-compatible response shape. */
  parseResponse(json) {
    const choice = json?.choices?.[0];
    const content = choice?.message?.content ?? '';
    return {
      content: typeof content === 'string' ? content : String(content || ''),
      usage: json?.usage || null,
      raw: json,
    };
  }

  /**
   * Read an SSE stream of `data: {json}\n\n` events and call `onDelta` for
   * each chunk's content. Returns the aggregated content string. The router
   * does not currently use streaming, but providers expose it for future
   * features.
   */
  async parseStream(reader, onDelta) {
    if (!reader) return '';
    const decoder = new TextDecoder();
    let buffer = '';
    let aggregate = '';
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\n\n/);
      buffer = events.pop() || '';
      for (const evt of events) {
        const lines = evt.split('\n');
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let json;
          try { json = JSON.parse(payload); } catch (_) { continue; }
          const delta = json?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            aggregate += delta;
            if (typeof onDelta === 'function') {
              try { onDelta(delta, json); } catch (_) { /* ignore */ }
            }
          }
        }
      }
    }
    return aggregate;
  }

  /** Subclasses override. The base implementation returns Content-Type only. */
  buildHeaders(_key, extras = {}) {
    return { 'Content-Type': 'application/json', ...extras };
  }

  /**
   * Returns true if the (status, body) pair indicates a transient quota
   * problem that should trigger key rotation rather than fail the whole call.
   */
  static isRateLimit(status, body) {
    if (RATE_LIMIT_STATUSES.has(Number(status))) return true;
    if (!body) return false;
    let text = '';
    if (typeof body === 'string') {
      text = body;
    } else if (typeof body === 'object') {
      try { text = JSON.stringify(body); } catch (_) { text = ''; }
    }
    return RATE_LIMIT_BODY_RE.test(text);
  }

  /**
   * Parses a Retry-After header value. Accepts integer seconds or HTTP-date.
   * Returns milliseconds. Returns 0 when the header is missing/invalid.
   */
  static parseRetryAfter(headers) {
    if (!headers) return 0;
    let raw = null;
    if (typeof headers.get === 'function') {
      raw = headers.get('Retry-After') || headers.get('retry-after');
    } else if (typeof headers === 'object') {
      raw = headers['Retry-After'] || headers['retry-after'];
    }
    if (!raw) return 0;
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber) && asNumber >= 0) {
      return Math.floor(asNumber * 1000);
    }
    const asDate = Date.parse(raw);
    if (!Number.isNaN(asDate)) {
      const delta = asDate - Date.now();
      return delta > 0 ? delta : 0;
    }
    return 0;
  }
}

/**
 * Error thrown when a provider HTTP call fails. The router uses `retryable`
 * to decide whether to rotate to the next key/model or surface the error.
 */
export class ProviderError extends Error {
  constructor({ provider, model, status, retryable, body, message }) {
    super(message || `Provider ${provider || '?'} returned status ${status ?? '?'}`);
    this.name = 'ProviderError';
    this.provider = provider;
    this.model = model;
    this.status = status;
    this.retryable = Boolean(retryable);
    this.body = body;
  }
}
