(() => {
  // src/lib/storage.js
  var SETTINGS_KEY = "studioAiSettings";
  var OBFUSCATION_SECRET = "studio-ultimate-v6";
  var DEFAULT_POST_PROCESS_PROMPT = "You are an editor cleaning up a transcript or note. Preserve the speaker's meaning and structure. Fix obvious typos and dictation artifacts. Do not add new information. Return clean Markdown.";
  function defaultSettings() {
    return {
      providers: {
        openrouter: { enabled: true, models: [], keys: [] },
        groq: { enabled: true, models: [], keys: [] }
      },
      defaultProvider: "openrouter",
      rotation: {
        strategy: "round_robin",
        cooldownMs: 6e4,
        maxRetriesPerCall: 4
      },
      postProcess: {
        enabled: false,
        systemPrompt: DEFAULT_POST_PROCESS_PROMPT,
        temperature: 0.2,
        maxOutputTokens: 8e3
      },
      exportFormat: "docx"
    };
  }
  function utf8Encode(str) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str);
    const bytes = [];
    for (let i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i) & 255);
    return Uint8Array.from(bytes);
  }
  function utf8Decode(bytes) {
    if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(bytes);
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }
  function bytesToBase64(bytes) {
    if (typeof btoa === "function") {
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }
    return Buffer.from(bytes).toString("base64");
  }
  function base64ToBytes(b64) {
    if (typeof atob === "function") {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  function obfuscate(plain) {
    if (plain == null) return "";
    const data = utf8Encode(String(plain));
    const key = utf8Encode(OBFUSCATION_SECRET);
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) {
      out[i] = data[i] ^ key[i % key.length];
    }
    return bytesToBase64(out);
  }
  function deobfuscate(stored) {
    if (!stored) return "";
    let bytes;
    try {
      bytes = base64ToBytes(String(stored));
    } catch (_) {
      return "";
    }
    const key = utf8Encode(OBFUSCATION_SECRET);
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      out[i] = bytes[i] ^ key[i % key.length];
    }
    return utf8Decode(out);
  }
  function maskKey(plain) {
    const s = String(plain || "");
    if (s.length < 8) return "***";
    return `${s.slice(0, 3)}...${s.slice(-4)}`;
  }
  function getRawStorage() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([SETTINGS_KEY], (result) => {
          resolve(result && result[SETTINGS_KEY] || null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }
  function setRawStorage(value) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [SETTINGS_KEY]: value }, () => resolve());
      } catch (_) {
        resolve();
      }
    });
  }
  function isPlainObject(v) {
    return v != null && typeof v === "object" && !Array.isArray(v);
  }
  var ALLOWED_TOP_LEVEL = /* @__PURE__ */ new Set([
    "providers",
    "defaultProvider",
    "rotation",
    "postProcess",
    "exportFormat"
  ]);
  var ALLOWED_PROVIDERS = /* @__PURE__ */ new Set(["openrouter", "groq"]);
  var ALLOWED_PROVIDER_FIELDS = /* @__PURE__ */ new Set(["enabled", "models", "keys"]);
  var ALLOWED_ROTATION_FIELDS = /* @__PURE__ */ new Set(["strategy", "cooldownMs", "maxRetriesPerCall"]);
  var ALLOWED_POSTPROCESS_FIELDS = /* @__PURE__ */ new Set([
    "enabled",
    "systemPrompt",
    "temperature",
    "maxOutputTokens"
  ]);
  function newId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
  function ensureModelShape(model) {
    if (!isPlainObject(model)) return null;
    const id = typeof model.id === "string" && model.id ? model.id : newId();
    const name = typeof model.name === "string" ? model.name.trim() : "";
    if (!name) return null;
    const out = { id, name };
    if (typeof model.label === "string") out.label = model.label;
    return out;
  }
  function ensureKeyShape(key) {
    if (!isPlainObject(key)) return null;
    const id = typeof key.id === "string" && key.id ? key.id : newId();
    const label = typeof key.label === "string" && key.label ? key.label : "main";
    const rawValue = key.value;
    if (typeof rawValue !== "string" || !rawValue) return null;
    const value = key._obf ? rawValue : obfuscate(rawValue);
    return { id, label, value, _obf: true };
  }
  function mergeProvider(existing, patch) {
    const base = existing || { enabled: true, models: [], keys: [] };
    const out = { ...base };
    const existingKeys = Array.isArray(base.keys) ? base.keys : [];
    for (const [k, v] of Object.entries(patch)) {
      if (!ALLOWED_PROVIDER_FIELDS.has(k)) continue;
      if (k === "models") {
        if (!Array.isArray(v)) continue;
        out.models = v.map(ensureModelShape).filter(Boolean);
      } else if (k === "keys") {
        if (!Array.isArray(v)) continue;
        const merged = [];
        for (const entry of v) {
          if (!isPlainObject(entry)) continue;
          const hasValue = typeof entry.value === "string" && entry.value.length > 0;
          if (hasValue) {
            const shaped = ensureKeyShape(entry);
            if (shaped) merged.push(shaped);
            continue;
          }
          if (typeof entry.id === "string" && entry.id) {
            const prior = existingKeys.find((e) => e && e.id === entry.id);
            if (prior && typeof prior.value === "string" && prior.value) {
              const label = typeof entry.label === "string" && entry.label ? entry.label : prior.label;
              merged.push({ id: prior.id, label, value: prior.value, _obf: true });
            }
          }
        }
        out.keys = merged;
      } else if (k === "enabled") {
        out.enabled = Boolean(v);
      }
    }
    if (!Array.isArray(out.models)) out.models = [];
    if (!Array.isArray(out.keys)) out.keys = [];
    return out;
  }
  function mergeRotation(existing, patch) {
    const base = existing || defaultSettings().rotation;
    const out = { ...base };
    for (const [k, v] of Object.entries(patch)) {
      if (!ALLOWED_ROTATION_FIELDS.has(k)) continue;
      if (k === "cooldownMs" || k === "maxRetriesPerCall") {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) out[k] = n;
      } else if (k === "strategy" && typeof v === "string") {
        out.strategy = v;
      }
    }
    return out;
  }
  function mergePostProcess(existing, patch) {
    const base = existing || defaultSettings().postProcess;
    const out = { ...base };
    for (const [k, v] of Object.entries(patch)) {
      if (!ALLOWED_POSTPROCESS_FIELDS.has(k)) continue;
      if (k === "enabled") out.enabled = Boolean(v);
      else if (k === "systemPrompt" && typeof v === "string") out.systemPrompt = v;
      else if (k === "temperature") {
        const n = Number(v);
        if (Number.isFinite(n)) out.temperature = n;
      } else if (k === "maxOutputTokens") {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) out.maxOutputTokens = Math.floor(n);
      }
    }
    return out;
  }
  function deepMerge(current, patch) {
    const merged = { ...defaultSettings(), ...current };
    if (!isPlainObject(patch)) return merged;
    for (const [k, v] of Object.entries(patch)) {
      if (!ALLOWED_TOP_LEVEL.has(k)) continue;
      if (k === "providers") {
        if (!isPlainObject(v)) continue;
        merged.providers = { ...merged.providers };
        for (const [pName, pPatch] of Object.entries(v)) {
          if (!ALLOWED_PROVIDERS.has(pName)) continue;
          if (!isPlainObject(pPatch)) continue;
          merged.providers[pName] = mergeProvider(merged.providers[pName], pPatch);
        }
      } else if (k === "rotation") {
        if (isPlainObject(v)) merged.rotation = mergeRotation(merged.rotation, v);
      } else if (k === "postProcess") {
        if (isPlainObject(v)) merged.postProcess = mergePostProcess(merged.postProcess, v);
      } else if (k === "defaultProvider") {
        if (typeof v === "string" && ALLOWED_PROVIDERS.has(v)) merged.defaultProvider = v;
      } else if (k === "exportFormat") {
        if (typeof v === "string") merged.exportFormat = v;
      }
    }
    return merged;
  }
  async function getSettings() {
    const stored = await getRawStorage();
    return deepMerge(stored || {}, {});
  }
  async function setSettings(patch) {
    const current = await getRawStorage() || {};
    const merged = deepMerge(current, patch || {});
    await setRawStorage(merged);
    return merged;
  }
  async function getSettingsForUi() {
    const settings = await getSettings();
    const result = {
      ...settings,
      providers: {},
      hasAnyKey: { openrouter: false, groq: false }
    };
    for (const [pName, p] of Object.entries(settings.providers || {})) {
      const maskedKeys = (p.keys || []).map((k) => ({
        id: k.id,
        label: k.label,
        value: maskKey(deobfuscate(k.value))
      }));
      result.providers[pName] = {
        enabled: !!p.enabled,
        models: (p.models || []).map((m) => ({ ...m })),
        keys: maskedKeys
      };
      if (pName === "openrouter" || pName === "groq") {
        result.hasAnyKey[pName] = maskedKeys.length > 0;
      }
    }
    return result;
  }
  async function getDecodedKeys(provider) {
    const settings = await getSettings();
    const p = settings.providers?.[provider];
    if (!p || !Array.isArray(p.keys)) return [];
    return p.keys.map((k) => ({
      id: k.id,
      label: k.label,
      value: deobfuscate(k.value)
    }));
  }

  // src/lib/logger.js
  var LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
  var SECRET_RE = /apiKey|authorization|^key$|secret/i;
  function resolveLevel() {
    try {
      if (typeof process !== "undefined" && process?.env?.STUDIO_LOG_LEVEL) {
        const v = String(process.env.STUDIO_LOG_LEVEL).toLowerCase();
        if (LEVELS[v] != null) return v;
      }
    } catch (_) {
    }
    return "warn";
  }
  function redactValue(value, depth = 0) {
    if (value == null) return value;
    if (typeof value !== "object") return value;
    if (depth > 4) return value;
    if (Array.isArray(value)) {
      return value.map((v) => redactValue(v, depth + 1));
    }
    const proto = Object.getPrototypeOf(value);
    if (proto && proto !== Object.prototype) return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_RE.test(k)) {
        out[k] = "[redacted]";
      } else if (v && typeof v === "object") {
        out[k] = redactValue(v, depth + 1);
      } else {
        out[k] = v;
      }
    }
    return out;
  }
  function redactArgs(args) {
    return args.map((a) => redactValue(a));
  }
  function createLogger(scope) {
    const level = resolveLevel();
    const threshold = LEVELS[level] ?? LEVELS.warn;
    const prefix = `[Studio Ultimate${scope ? ":" + scope : ""}]`;
    function emit(method, lvl, args) {
      if (LEVELS[lvl] < threshold) return;
      const safe = redactArgs(args);
      (console[method] || console.log).call(console, prefix, ...safe);
    }
    return {
      debug: (...args) => emit("debug", "debug", args),
      info: (...args) => emit("info", "info", args),
      warn: (...args) => emit("warn", "warn", args),
      error: (...args) => emit("error", "error", args)
    };
  }

  // src/lib/providers/base.js
  var RATE_LIMIT_BODY_RE = /rate_limit_exceeded|insufficient_quota|overloaded_error|model_decommissioned/i;
  var RATE_LIMIT_STATUSES = /* @__PURE__ */ new Set([408, 429, 503]);
  var BaseProvider = class {
    constructor(config = {}) {
      this.config = config;
      this.name = config.name || "base";
      this.endpoint = config.endpoint || "";
    }
    /**
     * Build the JSON body for a chat completion call. Subclasses can override
     * to add provider-specific fields.
     */
    buildRequest(model, messages, options = {}) {
      const body = {
        model,
        messages,
        stream: Boolean(options.stream)
      };
      if (options.temperature != null) body.temperature = options.temperature;
      if (options.maxTokens != null) body.max_tokens = options.maxTokens;
      return body;
    }
    /** Default OpenAI-compatible response shape. */
    parseResponse(json) {
      const choice = json?.choices?.[0];
      const content = choice?.message?.content ?? "";
      return {
        content: typeof content === "string" ? content : String(content || ""),
        usage: json?.usage || null,
        raw: json
      };
    }
    /**
     * Read an SSE stream of `data: {json}\n\n` events and call `onDelta` for
     * each chunk's content. Returns the aggregated content string. The router
     * does not currently use streaming, but providers expose it for future
     * features.
     */
    async parseStream(reader, onDelta) {
      if (!reader) return "";
      const decoder = new TextDecoder();
      let buffer = "";
      let aggregate = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\n\n/);
        buffer = events.pop() || "";
        for (const evt of events) {
          const lines = evt.split("\n");
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            let json;
            try {
              json = JSON.parse(payload);
            } catch (_) {
              continue;
            }
            const delta = json?.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta) {
              aggregate += delta;
              if (typeof onDelta === "function") {
                try {
                  onDelta(delta, json);
                } catch (_) {
                }
              }
            }
          }
        }
      }
      return aggregate;
    }
    /** Subclasses override. The base implementation returns Content-Type only. */
    buildHeaders(_key, extras = {}) {
      return { "Content-Type": "application/json", ...extras };
    }
    /**
     * Returns true if the (status, body) pair indicates a transient quota
     * problem that should trigger key rotation rather than fail the whole call.
     */
    static isRateLimit(status, body) {
      if (RATE_LIMIT_STATUSES.has(Number(status))) return true;
      if (!body) return false;
      let text = "";
      if (typeof body === "string") {
        text = body;
      } else if (typeof body === "object") {
        try {
          text = JSON.stringify(body);
        } catch (_) {
          text = "";
        }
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
      if (typeof headers.get === "function") {
        raw = headers.get("Retry-After") || headers.get("retry-after");
      } else if (typeof headers === "object") {
        raw = headers["Retry-After"] || headers["retry-after"];
      }
      if (!raw) return 0;
      const asNumber = Number(raw);
      if (Number.isFinite(asNumber) && asNumber >= 0) {
        return Math.floor(asNumber * 1e3);
      }
      const asDate = Date.parse(raw);
      if (!Number.isNaN(asDate)) {
        const delta = asDate - Date.now();
        return delta > 0 ? delta : 0;
      }
      return 0;
    }
  };
  var ProviderError = class extends Error {
    constructor({ provider, model, status, retryable, body, message }) {
      super(message || `Provider ${provider || "?"} returned status ${status ?? "?"}`);
      this.name = "ProviderError";
      this.provider = provider;
      this.model = model;
      this.status = status;
      this.retryable = Boolean(retryable);
      this.body = body;
    }
  };

  // src/lib/providers/openrouter.js
  var OpenRouterProvider = class extends BaseProvider {
    constructor(config = {}) {
      super(config);
      this.name = "openrouter";
      this.endpoint = config.endpoint || "https://openrouter.ai/api/v1/chat/completions";
    }
    buildHeaders(key, extras = {}) {
      let referer = "studio-ultimate";
      try {
        if (typeof chrome !== "undefined" && chrome?.runtime?.id) {
          referer = `chrome-extension://${chrome.runtime.id}`;
        }
      } catch (_) {
      }
      return {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "HTTP-Referer": referer,
        "X-Title": "Studio Ultimate",
        ...extras
      };
    }
  };

  // src/lib/providers/groq.js
  var GroqProvider = class extends BaseProvider {
    constructor(config = {}) {
      super(config);
      this.name = "groq";
      this.endpoint = config.endpoint || "https://api.groq.com/openai/v1/chat/completions";
    }
    buildHeaders(key, extras = {}) {
      return {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...extras
      };
    }
  };

  // src/lib/providers/router.js
  var AllProvidersFailedError = class extends Error {
    constructor(attempts) {
      super(
        `All provider attempts failed (${attempts.length}). Last status: ${attempts[attempts.length - 1]?.status ?? "n/a"}`
      );
      this.name = "AllProvidersFailedError";
      this.attempts = attempts;
    }
  };
  function prependSystem(messages, systemText) {
    if (!systemText) return Array.isArray(messages) ? messages.slice() : [];
    const list = Array.isArray(messages) ? messages.slice() : [];
    if (list.length && list[0]?.role === "system") {
      list[0] = { role: "system", content: systemText };
      return list;
    }
    return [{ role: "system", content: systemText }, ...list];
  }
  function rotated(arr, startIdx) {
    const n = arr.length;
    const out = [];
    for (let i = 0; i < n; i++) out.push(arr[(startIdx + i) % n]);
    return out;
  }
  var AiRouter = class {
    constructor({ getSettings: getSettings2, providers, logger, fetchImpl } = {}) {
      if (typeof getSettings2 !== "function") {
        throw new Error("AiRouter: getSettings is required");
      }
      if (!providers || typeof providers !== "object") {
        throw new Error("AiRouter: providers map is required");
      }
      this.getSettings = getSettings2;
      this.providers = providers;
      this.logger = logger || { debug() {
      }, info() {
      }, warn() {
      }, error() {
      } };
      this.fetchImpl = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
      this.lastModelIdxByProvider = {};
      this.lastKeyIdxByProvider = {};
      this.cooldowns = /* @__PURE__ */ new Map();
    }
    _cooldownKey(provider, keyId) {
      return `${provider}:${keyId}`;
    }
    _onCooldown(provider, keyId, now2) {
      const until = this.cooldowns.get(this._cooldownKey(provider, keyId));
      return Boolean(until && until > now2);
    }
    _setCooldown(provider, keyId, untilMs) {
      this.cooldowns.set(this._cooldownKey(provider, keyId), untilMs);
    }
    async _attempt({ provider, providerImpl, model, keyEntry, messages, options, signal }) {
      if (!this.fetchImpl) {
        throw new Error("AiRouter: no fetch implementation available");
      }
      const headers = providerImpl.buildHeaders(keyEntry.value);
      const body = providerImpl.buildRequest(model, messages, options);
      const started = Date.now();
      let response;
      try {
        response = await this.fetchImpl(providerImpl.endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal
        });
      } catch (networkErr) {
        throw new ProviderError({
          provider,
          model,
          status: 0,
          retryable: true,
          body: null,
          message: `Network error: ${networkErr?.message || String(networkErr)}`
        });
      }
      const latencyMs = Date.now() - started;
      const status = response.status;
      const text = await response.text().catch(() => "");
      let json = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch (_) {
          json = null;
        }
      }
      if (response.ok) {
        const parsed = providerImpl.parseResponse(json || {});
        return {
          content: parsed.content,
          usage: parsed.usage,
          provider,
          model,
          keyId: keyEntry.id,
          latencyMs
        };
      }
      const isRate = BaseProvider.isRateLimit(status, json || text);
      const retryAfterMs = BaseProvider.parseRetryAfter(response.headers);
      const message = json && (json.error?.message || json.error || json.message) || text || `HTTP ${status}`;
      throw new ProviderError({
        provider,
        model,
        status,
        retryable: isRate,
        body: json || text,
        message: typeof message === "string" ? message : JSON.stringify(message),
        // attach retryAfterMs on the error so the router can read it without re-fetching
        // (extra props are allowed on Error subclasses).
        ...{ retryAfterMs }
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
      const provider = opts.provider || settings.defaultProvider || "openrouter";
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
        models = [{ id: "pinned", name: opts.model }];
      } else if (models.length === 0) {
        throw new Error(`No models configured for provider: ${provider}`);
      }
      const finalMessages = prependSystem(messages, opts.system);
      const callOpts = {
        stream: false,
        temperature: opts.temperature,
        maxTokens: opts.maxTokens
      };
      const rotation = settings.rotation || { cooldownMs: 6e4, maxRetriesPerCall: 4 };
      const cooldownMs = Number(rotation.cooldownMs) || 6e4;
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
          const now2 = Date.now();
          if (this._onCooldown(provider, keyEntry.id, now2)) {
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
              signal: opts.signal
            });
            const absModelIdx = (modelStart + mi) % models.length;
            const absKeyIdx = (keyStart + ki) % keys.length;
            this.lastModelIdxByProvider[provider] = absModelIdx;
            this.lastKeyIdxByProvider[provider] = absKeyIdx;
            this.logger.info("chat success", {
              provider,
              model: modelName,
              keyId: keyEntry.id,
              latencyMs: result.latencyMs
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
              this.logger.warn("rate limit; cooling key", {
                provider,
                model: modelName,
                keyId: keyEntry.id,
                status,
                retryAfterMs
              });
              continue;
            }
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
  };

  // src/background/index.js
  var log = createLogger("background");
  async function getDecodedSettings() {
    const stored = await getSettings();
    return {
      ...stored,
      providers: {
        ...stored.providers,
        openrouter: {
          ...stored.providers.openrouter,
          keys: await getDecodedKeys("openrouter")
        },
        groq: {
          ...stored.providers.groq,
          keys: await getDecodedKeys("groq")
        }
      }
    };
  }
  var router = new AiRouter({
    getSettings: getDecodedSettings,
    providers: {
      openrouter: new OpenRouterProvider(),
      groq: new GroqProvider()
    },
    logger: log
  });
  var PING_MESSAGES = [
    { role: "user", content: "reply with the single word: ok" }
  ];
  async function handleAiSettingsGet(sendResponse) {
    try {
      const view = await getSettingsForUi();
      sendResponse({ success: true, settings: view });
    } catch (error) {
      log.error("ai_settings_get failed", error);
      sendResponse({ success: false, error: error.message || String(error) });
    }
  }
  async function handleAiSettingsSet(patch, sendResponse) {
    try {
      await setSettings(patch || {});
      const view = await getSettingsForUi();
      sendResponse({ success: true, settings: view });
    } catch (error) {
      log.error("ai_settings_set failed", error);
      sendResponse({ success: false, error: error.message || String(error) });
    }
  }
  async function handleAiSettingsReset(sendResponse) {
    try {
      await chrome.storage.local.remove("studioAiSettings");
      const view = await getSettingsForUi();
      sendResponse({ success: true, settings: view });
    } catch (error) {
      log.error("ai_settings_reset failed", error);
      sendResponse({ success: false, error: error.message || String(error) });
    }
  }
  async function handleAiTestProvider(request, sendResponse) {
    const { provider, model, keyId } = request || {};
    try {
      if (!provider) throw new Error("provider is required");
      if (!model) throw new Error("model is required");
      if (keyId) {
        const keys = await getDecodedKeys(provider);
        const keyEntry = keys.find((k) => k.id === keyId);
        if (!keyEntry) throw new Error(`Key not found: ${keyId}`);
        const started = Date.now();
        const result2 = await router.pingProviderWithKey({
          provider,
          model,
          keyEntry,
          messages: PING_MESSAGES,
          options: { temperature: 0, maxTokens: 16 }
        });
        sendResponse({
          success: true,
          latencyMs: result2.latencyMs ?? Date.now() - started,
          content: result2.content,
          usedKeyId: result2.keyId
        });
        return;
      }
      const result = await router.chat(PING_MESSAGES, {
        provider,
        model,
        temperature: 0,
        maxTokens: 16
      });
      sendResponse({
        success: true,
        latencyMs: result.latencyMs,
        content: result.content,
        usedKeyId: result.keyId
      });
    } catch (error) {
      const payload = { success: false, error: error.message || String(error) };
      if (error instanceof ProviderError) payload.status = error.status;
      log.error("ai_test_provider failed", { provider, model, error: payload.error });
      sendResponse(payload);
    }
  }
  async function handleAiChat(request, sendResponse) {
    try {
      const { messages, provider, model, system, temperature, maxTokens } = request || {};
      if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error("messages must be a non-empty array");
      }
      const result = await router.chat(messages, {
        provider,
        model,
        system,
        temperature,
        maxTokens
      });
      sendResponse({
        success: true,
        content: result.content,
        provider: result.provider,
        model: result.model,
        keyId: result.keyId,
        usage: result.usage
      });
    } catch (error) {
      const payload = { success: false, error: error.message || String(error) };
      if (error instanceof AllProvidersFailedError) {
        payload.attempts = error.attempts;
      } else if (error instanceof ProviderError) {
        payload.status = error.status;
      }
      log.error("ai_chat failed", payload);
      sendResponse(payload);
    }
  }
  var CLIENT_ID = "1072970531114-hnkaodl5dgi4t7lb7gqiqg750do7e3ja.apps.googleusercontent.com";
  var SCOPES = ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/documents"];
  var EXTENSION_ID = chrome.runtime.id;
  var REDIRECT_URL = chrome.identity.getRedirectURL();
  var LEGACY_REDIRECT_URL_FROM_V3_README = "https://aimdkbjplgmcmbgiaogbcblikpmblndh.chromiumapp.org/";
  var STABLE_REDIRECT_URL = "https://dpfgfidmepemombkcloinehjljbgaplm.chromiumapp.org/";
  var REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
  var DRIVE_UPLOAD_ENDPOINT = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink";
  var DOCS_BATCH_UPDATE_ENDPOINT = (documentId) => `https://docs.googleapis.com/v1/documents/${documentId}:batchUpdate`;
  var DOC_MARGIN_POINTS = { top: 36, right: 36, bottom: 36, left: 50.4 };
  var AUTH_KEY = "studioUltimateAuth";
  var TOKEN_EXPIRY_SKEW_MS = 2 * 60 * 1e3;
  var DEFAULT_TOKEN_LIFETIME_SECONDS = 3600;
  function storageGet(keys) {
    return chrome.storage.local.get(keys);
  }
  function storageSet(value) {
    return chrome.storage.local.set(value);
  }
  function storageRemove(keys) {
    return chrome.storage.local.remove(keys);
  }
  function now() {
    return Date.now();
  }
  function runtimeErrorMessage(prefix = "Extension error") {
    return chrome.runtime.lastError ? `${prefix}: ${chrome.runtime.lastError.message}` : null;
  }
  function oauthSetupHint(extra = "") {
    const lines = [
      extra,
      "Google rejected the OAuth redirect URI. Add the exact redirect URI below to the same Web Application OAuth client that matches this client ID.",
      `Client ID: ${CLIENT_ID}`,
      `Current extension ID: ${EXTENSION_ID}`,
      `Authorized redirect URI to add: ${REDIRECT_URL}`,
      `Stable build redirect URI should be: ${STABLE_REDIRECT_URL}`,
      `Old v3 README redirect URI was: ${LEGACY_REDIRECT_URL_FROM_V3_README}`,
      "Use the popup Copy OAuth redirect URI button; do not type it manually."
    ].filter(Boolean);
    return lines.join("\n");
  }
  function hasRequiredScopes(auth) {
    const granted = new Set(auth?.scopes || []);
    return SCOPES.every((scope) => granted.has(scope));
  }
  function isAccessTokenFresh(auth) {
    return Boolean(
      auth?.accessToken && auth?.accessTokenExpiry && auth.accessTokenExpiry - TOKEN_EXPIRY_SKEW_MS > now() && hasRequiredScopes(auth)
    );
  }
  async function readAuth() {
    const result = await storageGet([AUTH_KEY, "access_token", "token_expiry"]);
    if (!result[AUTH_KEY] && result.access_token) {
      const migrated = {
        provider: "implicit",
        accessToken: result.access_token,
        accessTokenExpiry: result.token_expiry || 0,
        scopes: SCOPES,
        updatedAt: now(),
        silentRenewAvailable: true
      };
      await saveAuth(migrated);
      await storageRemove(["access_token", "token_expiry"]);
      return migrated;
    }
    return result[AUTH_KEY] || null;
  }
  async function saveAuth(authPatch) {
    const current = (await storageGet([AUTH_KEY]))[AUTH_KEY] || {};
    const merged = { ...current, ...authPatch, updatedAt: now() };
    await storageSet({ [AUTH_KEY]: merged });
    return merged;
  }
  async function clearStoredAuth() {
    await storageRemove([AUTH_KEY, "access_token", "token_expiry", "refresh_token"]);
  }
  function getProfileUserInfo(accountStatus = "ANY") {
    return new Promise((resolve) => {
      if (!chrome.identity?.getProfileUserInfo) {
        resolve({ email: "", id: "" });
        return;
      }
      try {
        chrome.identity.getProfileUserInfo({ accountStatus }, (info) => {
          if (chrome.runtime.lastError) {
            resolve({ email: "", id: "" });
            return;
          }
          resolve(info || { email: "", id: "" });
        });
      } catch (_) {
        resolve({ email: "", id: "" });
      }
    });
  }
  function launchWebAuthFlow(url, interactive = true) {
    return new Promise((resolve, reject) => {
      if (!chrome.identity?.launchWebAuthFlow) {
        reject(new Error("chrome.identity.launchWebAuthFlow is not available in this browser."));
        return;
      }
      chrome.identity.launchWebAuthFlow({ url, interactive }, (responseUrl) => {
        const err = runtimeErrorMessage("Web OAuth failed");
        if (err) {
          reject(new Error(oauthSetupHint(err)));
          return;
        }
        if (!responseUrl) {
          reject(new Error("Authorization was cancelled or returned no redirect URL."));
          return;
        }
        resolve(responseUrl);
      });
    });
  }
  function parseOAuthRedirect(responseUrl) {
    const url = new URL(responseUrl);
    const queryParams = new URLSearchParams(url.search);
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
    const params = new URLSearchParams([...queryParams.entries(), ...hashParams.entries()]);
    const error = params.get("error");
    if (error) {
      const description = params.get("error_description") || `OAuth error: ${error}`;
      throw new Error(oauthSetupHint(description));
    }
    return params;
  }
  function buildImplicitAuthUrl({ prompt = null, loginHint = "" } = {}) {
    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", REDIRECT_URL);
    authUrl.searchParams.set("response_type", "token");
    authUrl.searchParams.set("scope", SCOPES.join(" "));
    authUrl.searchParams.set("include_granted_scopes", "true");
    if (prompt) authUrl.searchParams.set("prompt", prompt);
    if (loginHint) authUrl.searchParams.set("login_hint", loginHint);
    return authUrl.toString();
  }
  async function acquireImplicitToken({ interactive = true, prompt = null } = {}) {
    const existing = await readAuth();
    const authUrl = buildImplicitAuthUrl({ prompt, loginHint: existing?.email || "" });
    const responseUrl = await launchWebAuthFlow(authUrl, interactive);
    const params = parseOAuthRedirect(responseUrl);
    const accessToken = params.get("access_token");
    if (!accessToken) throw new Error("OAuth redirect did not contain an access token.");
    const expiresIn = Number(params.get("expires_in") || DEFAULT_TOKEN_LIFETIME_SECONDS);
    const scope = params.get("scope");
    const profile = await getProfileUserInfo("ANY");
    const auth = await saveAuth({
      provider: "implicit",
      accessToken,
      accessTokenExpiry: now() + expiresIn * 1e3,
      tokenType: params.get("token_type") || "Bearer",
      scopes: scope ? scope.split(/\s+/).filter(Boolean) : SCOPES,
      email: profile.email || existing?.email || "",
      accountId: profile.id || existing?.accountId || "",
      silentRenewAvailable: true
    });
    return auth.accessToken;
  }
  async function refreshImplicitToken({ interactive = false } = {}) {
    try {
      return await acquireImplicitToken({ interactive: false, prompt: "none" });
    } catch (silentError) {
      await saveAuth({ accessToken: null, accessTokenExpiry: 0 });
      if (!interactive) throw silentError;
      return acquireImplicitToken({ interactive: true, prompt: null });
    }
  }
  async function getAccessToken({ interactive = true, forceRefresh = false, selectAccount = false } = {}) {
    const auth = await readAuth();
    if (!forceRefresh && isAccessTokenFresh(auth)) return auth.accessToken;
    if (auth?.provider === "implicit") {
      return refreshImplicitToken({ interactive });
    }
    if (!interactive) {
      return acquireImplicitToken({ interactive: false, prompt: "none" });
    }
    return acquireImplicitToken({ interactive: true, prompt: selectAccount ? "select_account" : null });
  }
  async function authorizedFetch(url, options = {}, { interactive = true, retry = true } = {}) {
    let token = await getAccessToken({ interactive });
    let response = await fetch(url, {
      ...options,
      headers: {
        ...options.headers || {},
        Authorization: `Bearer ${token}`
      }
    });
    if (response.status !== 401 || !retry) return response;
    token = await getAccessToken({ interactive, forceRefresh: true });
    return fetch(url, {
      ...options,
      headers: {
        ...options.headers || {},
        Authorization: `Bearer ${token}`
      }
    });
  }
  function normalizeHtmlDocument(htmlContent) {
    const trimmed = String(htmlContent || "").trim();
    if (!trimmed) throw new Error("No HTML content received for export.");
    if (/<!doctype html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) {
      return trimmed;
    }
    return `<!doctype html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Studio Ultimate Export</title>
</head>
<body>${trimmed}</body>
</html>`;
  }
  function generateTitle(html) {
    let text = String(html || "").replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<script[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
    text = text.slice(0, 72).replace(/[\\/:*?"<>|#{}%~&]/g, "").trim();
    const date = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    return text ? `${text} \u2014 ${date}` : `Studio Ultimate Export \u2014 ${date}`;
  }
  async function applyGoogleDocMargins(documentId) {
    if (!documentId) return;
    const body = JSON.stringify({
      requests: [
        {
          updateDocumentStyle: {
            documentStyle: {
              marginTop: { magnitude: DOC_MARGIN_POINTS.top, unit: "PT" },
              marginRight: { magnitude: DOC_MARGIN_POINTS.right, unit: "PT" },
              marginBottom: { magnitude: DOC_MARGIN_POINTS.bottom, unit: "PT" },
              marginLeft: { magnitude: DOC_MARGIN_POINTS.left, unit: "PT" }
            },
            fields: "marginTop,marginRight,marginBottom,marginLeft"
          }
        }
      ]
    });
    const response = await authorizedFetch(DOCS_BATCH_UPDATE_ENDPOINT(documentId), {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body
    }, { interactive: true, retry: true });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Document margin update failed (${response.status}): ${text || response.statusText}`);
    }
  }
  async function handleHtmlDocCreation(htmlContent, sendResponse) {
    try {
      const fullHtml = normalizeHtmlDocument(htmlContent);
      const metadata = {
        name: generateTitle(fullHtml),
        mimeType: "application/vnd.google-apps.document"
      };
      const boundary = `studio_ultimate_${crypto.randomUUID().replace(/-/g, "")}`;
      const body = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(metadata),
        `--${boundary}`,
        "Content-Type: text/html; charset=UTF-8",
        "",
        fullHtml,
        `--${boundary}--`,
        ""
      ].join("\r\n");
      const response = await authorizedFetch(DRIVE_UPLOAD_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body
      }, { interactive: true, retry: true });
      const text = await response.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch (_) {
        data = { raw: text };
      }
      if (!response.ok) {
        const message = data?.error?.message || data.error_description || data.error || text || `HTTP ${response.status}`;
        throw new Error(`Drive upload failed (${response.status}): ${message}`);
      }
      let marginWarning = "";
      try {
        await applyGoogleDocMargins(data.id);
      } catch (marginError) {
        console.warn("[Studio Ultimate] Margin update warning:", marginError);
        marginWarning = marginError.message || String(marginError);
      }
      const docUrl = data.webViewLink || `https://docs.google.com/document/d/${data.id}/edit`;
      sendResponse({ success: true, url: docUrl, id: data.id, name: data.name, warning: marginWarning });
    } catch (error) {
      console.error("[Studio Ultimate] Export failed:", error);
      sendResponse({ success: false, error: error.message || String(error) });
    }
  }
  async function getAuthStatus(sendResponse) {
    try {
      const auth = await readAuth();
      const profile = await getProfileUserInfo("ANY");
      const hasLiveAccess = isAccessTokenFresh(auth);
      const canSilentRenew = auth?.provider === "implicit";
      sendResponse({
        authenticated: Boolean(hasLiveAccess || canSilentRenew),
        provider: auth?.provider || "none",
        email: auth?.email || profile.email || "",
        accountId: auth?.accountId || profile.id || "",
        accessTokenExpiresAt: auth?.accessTokenExpiry || null,
        refreshAvailable: false,
        silentRenewAvailable: canSilentRenew,
        scopes: auth?.scopes || [],
        extensionId: EXTENSION_ID,
        redirectUrl: REDIRECT_URL,
        legacyRedirectUrl: LEGACY_REDIRECT_URL_FROM_V3_README,
        expectedStableRedirectUrl: STABLE_REDIRECT_URL,
        clientId: CLIENT_ID
      });
    } catch (error) {
      sendResponse({ authenticated: false, provider: "none", error: error.message });
    }
  }
  async function signOut(sendResponse) {
    try {
      const auth = await readAuth();
      const token = auth?.accessToken;
      if (token) {
        await fetch(`${REVOKE_ENDPOINT}?token=${encodeURIComponent(token)}`, { method: "POST" }).catch(() => null);
      }
      await clearStoredAuth();
      sendResponse({ success: true });
    } catch (error) {
      await clearStoredAuth();
      sendResponse({ success: false, error: error.message || "Local auth cleared, but remote revoke may have failed." });
    }
  }
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request?.action) return false;
    if (request.action === "create_doc_html") {
      handleHtmlDocCreation(request.html, sendResponse);
      return true;
    }
    if (request.action === "get_auth_status") {
      getAuthStatus(sendResponse);
      return true;
    }
    if (request.action === "sign_in") {
      getAccessToken({ interactive: true, selectAccount: false }).then(() => getAuthStatus(sendResponse)).catch((error) => sendResponse({ success: false, authenticated: false, error: error.message || oauthSetupHint("Authorization failed.") }));
      return true;
    }
    if (request.action === "reconnect") {
      clearStoredAuth().then(() => getAccessToken({ interactive: true, selectAccount: true })).then(() => getAuthStatus(sendResponse)).catch((error) => sendResponse({ success: false, authenticated: false, error: error.message || oauthSetupHint("Authorization failed.") }));
      return true;
    }
    if (request.action === "sign_out") {
      signOut(sendResponse);
      return true;
    }
    if (request.action === "diagnostics") {
      readAuth().then((auth) => sendResponse({
        extensionId: EXTENSION_ID,
        redirectUrl: REDIRECT_URL,
        legacyRedirectUrl: LEGACY_REDIRECT_URL_FROM_V3_README,
        expectedStableRedirectUrl: STABLE_REDIRECT_URL,
        clientId: CLIENT_ID,
        scopes: SCOPES,
        auth: auth ? {
          provider: auth.provider,
          email: auth.email,
          accessTokenExpiresAt: auth.accessTokenExpiry,
          refreshAvailable: false,
          silentRenewAvailable: auth.provider === "implicit",
          scopes: auth.scopes
        } : null
      }));
      return true;
    }
    if (request.action === "ai_settings_get") {
      handleAiSettingsGet(sendResponse);
      return true;
    }
    if (request.action === "ai_settings_set") {
      handleAiSettingsSet(request.patch, sendResponse);
      return true;
    }
    if (request.action === "ai_settings_reset") {
      handleAiSettingsReset(sendResponse);
      return true;
    }
    if (request.action === "ai_test_provider") {
      handleAiTestProvider(request, sendResponse);
      return true;
    }
    if (request.action === "ai_chat") {
      handleAiChat(request, sendResponse);
      return true;
    }
    return false;
  });
})();
