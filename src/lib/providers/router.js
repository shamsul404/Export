/**
 * AiRouter: round-robin across saved models, rotate keys on rate-limit.
 *
 * Construction parameters:
 *   - getSettings: async () => settings object with PLAINTEXT keys (i.e.
 *     the background-internal version that has already deobfuscated
 *     storage values). The router never sees obfuscated blobs.
 *   - providers:   { openrouter: OpenRouterProvider, groq: GroqProvider }
 *   - logger:      object with debug/info/warn/error
 *   - fetchImpl:   optional fetch shim (used by the smoke test)
 *
 * Per-instance state:
 *   - lastModelIdxByProvider: { providerName: lastSuccessIdx }
 *   - lastKeyIdxByProvider:   { providerName: lastSuccessIdx }
 *   - cooldowns: Map<`${providerName}:${keyId}`, msTimestamp>
 *
 * `chat(messages, opts)` walks (model, key) candidates in round-robin order,
 * skipping keys that are still on cooldown. Rate-limit responses extend the
 * key's cooldown; non-rate-limit errors throw immediately. If every candidate
 * fails (or maxRetriesPerCall is hit), the router throws
 * AllProvidersFailedError with a per-attempt log.
 */

import { BaseProvider, ProviderError } from './base.js';

export class AllProvidersFailedError extends Error {
  constructor(attempts) {
    super(
      `All provider attempts failed (${attempts.length}). Last status: ${
        attempts[attempts.length - 1]?.status ?? 'n/a'
      }`,
    );
    this.name = 'AllProvidersFailedError';
    this.attempts = attempts;
  }
}

export function prependSystem(messages, systemText) {
  if (!systemText) return Array.isArray(messages) ? messages.slice() : [];
  const list = Array.isArray(messages) ? messages.slice() : [];
  if (list.length && list[0]?.role === 'system') {
    list[0] = { role: 'system', content: systemText };
    return list;
  }
  return [{ role: 'system', content: systemText }, ...list];
}

function rotated(arr, startIdx) {
  const n = arr.length;
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr[(startIdx + i) % n]);
  return out;
}

export class AiRouter {
  constructor({ getSettings, providers, logger, fetchImpl } = {}) {
    if (typeof getSettings !== 'function') {
      throw new Error('AiRouter: getSettings is required');
    }
    if (!providers || typeof providers !== 'object') {
      throw new Error('AiRouter: providers map is required');
    }
    this.getSettings = getSettings;
    this.providers = providers;
    this.logger = logger || { debug() {}, info() {}, warn() {}, error() {} };
    this.fetchImpl = fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.lastModelIdxByProvider = {};
    this.lastKeyIdxByProvider = {};
    this.cooldowns = new Map();
  }

  _cooldownKey(provider, keyId) {
    return `${provider}:${keyId}`;
  }

  _onCooldown(provider, keyId, now) {
    const until = this.cooldowns.get(this._cooldownKey(provider, keyId));
    return Boolean(until && until > now);
  }

  _setCooldown(provider, keyId, untilMs) {
    this.cooldowns.set(this._cooldownKey(provider, keyId), untilMs);
  }

  async _attempt({ provider, providerImpl, model, keyEntry, messages, options, signal }) {
    if (!this.fetchImpl) {
      throw new Error('AiRouter: no fetch implementation available');
    }
    const headers = providerImpl.buildHeaders(keyEntry.value);
    const body = providerImpl.buildRequest(model, messages, options);
    const started = Date.now();
    let response;
    try {
      response = await this.fetchImpl(providerImpl.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (networkErr) {
      // Treat fetch-level failures as retryable so we rotate to the next key.
      throw new ProviderError({
        provider,
        model,
        status: 0,
        retryable: true,
        body: null,
        message: `Network error: ${networkErr?.message || String(networkErr)}`,
      });
    }

    const latencyMs = Date.now() - started;
    const status = response.status;
    const text = await response.text().catch(() => '');
    let json = null;
    if (text) {
      try { json = JSON.parse(text); } catch (_) { json = null; }
    }

    if (response.ok) {
      const parsed = providerImpl.parseResponse(json || {});
      return {
        content: parsed.content,
        usage: parsed.usage,
        provider,
        model,
        keyId: keyEntry.id,
        latencyMs,
      };
    }

    const isRate = BaseProvider.isRateLimit(status, json || text);
    const retryAfterMs = BaseProvider.parseRetryAfter(response.headers);
    const message = (json && (json.error?.message || json.error || json.message)) || text || `HTTP ${status}`;

    throw new ProviderError({
      provider,
      model,
      status,
      retryable: isRate,
      body: json || text,
      message: typeof message === 'string' ? message : JSON.stringify(message),
      // attach retryAfterMs on the error so the router can read it without re-fetching
      // (extra props are allowed on Error subclasses).
      ...({ retryAfterMs }),
    });
  }

  /**
   * Single-key probe used by 'ai_test_provider'. Bypasses round-robin: caller
   * supplies the exact provider, model, and one-element keys array.
   */
  async pingProviderWithKey({ provider, model, keyEntry, messages, options = {}, signal }) {
    const providerImpl = this.providers[provider];
    if (!providerImpl) throw new Error(`Unknown provider: ${provider}`);
    return this._attempt({ provider, providerImpl, model, keyEntry, messages, options, signal });
  }

  async chat(messages, opts = {}) {
    const settings = await this.getSettings();
    const provider = opts.provider || settings.defaultProvider || 'openrouter';
    const providerImpl = this.providers[provider];
    if (!providerImpl) {
      throw new Error(`Unknown provider: ${provider}`);
    }
    const providerSettings = settings.providers?.[provider];
    if (!providerSettings) {
      throw new Error(`No settings configured for provider: ${provider}`);
    }
    if (providerSettings.enabled === false) {
      throw new Error(`Provider disabled: ${provider}`);
    }
    const keys = Array.isArray(providerSettings.keys) ? providerSettings.keys : [];
    if (keys.length === 0) {
      throw new Error(`No API keys configured for provider: ${provider}`);
    }

    let models = Array.isArray(providerSettings.models) ? providerSettings.models : [];
    if (opts.model) {
      // Caller pinned a specific model: only try that one (still rotates keys).
      models = [{ id: 'pinned', name: opts.model }];
    } else if (models.length === 0) {
      throw new Error(`No models configured for provider: ${provider}`);
    }

    const finalMessages = prependSystem(messages, opts.system);
    const callOpts = {
      stream: false,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
    };

    const rotation = settings.rotation || { cooldownMs: 60_000, maxRetriesPerCall: 4 };
    const cooldownMs = Number(rotation.cooldownMs) || 60_000;
    const maxRetries = Number(rotation.maxRetriesPerCall) || 4;

    const lastModelIdx = this.lastModelIdxByProvider[provider];
    const modelStart = Number.isInteger(lastModelIdx) ? (lastModelIdx + 1) % models.length : 0;
    const modelOrder = rotated(models, modelStart);

    const lastKeyIdx = this.lastKeyIdxByProvider[provider];
    const keyStart = Number.isInteger(lastKeyIdx) ? (lastKeyIdx + 1) % keys.length : 0;

    const attempts = [];

    for (let mi = 0; mi < modelOrder.length; mi++) {
      const modelEntry = modelOrder[mi];
      const modelName = modelEntry?.name;
      if (!modelName) continue;
      const keyOrder = rotated(keys, keyStart);

      for (let ki = 0; ki < keyOrder.length; ki++) {
        if (attempts.length >= maxRetries) {
          throw new AllProvidersFailedError(attempts);
        }
        const keyEntry = keyOrder[ki];
        if (!keyEntry?.value) continue;
        const now = Date.now();
        if (this._onCooldown(provider, keyEntry.id, now)) {
          continue;
        }

        try {
          const result = await this._attempt({
            provider,
            providerImpl,
            model: modelName,
            keyEntry,
            messages: finalMessages,
            options: callOpts,
            signal: opts.signal,
          });

          // Advance rotation pointers based on the absolute index of the success.
          const absModelIdx = (modelStart + mi) % models.length;
          const absKeyIdx = (keyStart + ki) % keys.length;
          this.lastModelIdxByProvider[provider] = absModelIdx;
          this.lastKeyIdxByProvider[provider] = absKeyIdx;

          this.logger.info('chat success', {
            provider,
            model: modelName,
            keyId: keyEntry.id,
            latencyMs: result.latencyMs,
          });
          return result;
        } catch (err) {
          const status = err?.status ?? 0;
          const message = err?.message || String(err);
          attempts.push({ provider, model: modelName, keyId: keyEntry.id, status, message });

          if (err instanceof ProviderError && err.retryable) {
            const retryAfterMs = err.retryAfterMs || 0;
            const cooldownUntil = Date.now() + Math.max(cooldownMs, retryAfterMs);
            this._setCooldown(provider, keyEntry.id, cooldownUntil);
            this.logger.warn('rate limit; cooling key', {
              provider,
              model: modelName,
              keyId: keyEntry.id,
              status,
              retryAfterMs,
            });
            continue;
          }

          // Non-retryable: surface immediately with attempt history attached.
          if (err instanceof ProviderError) {
            err.attempts = attempts;
            throw err;
          }
          throw err;
        }
      }
    }

    throw new AllProvidersFailedError(attempts);
  }
}
