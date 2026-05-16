# Studio Ultimate AI provider layer

This directory implements the chat-completion abstraction used by the
background service worker for transcript cleanup and other AI-assisted
features.

## Supported providers

| Module                | Provider              | Endpoint                                                | Notes                                              |
| --------------------- | --------------------- | ------------------------------------------------------- | -------------------------------------------------- |
| `openrouter.js`       | OpenRouter            | `https://openrouter.ai/api/v1/chat/completions`         | Requires `HTTP-Referer` and `X-Title` headers.     |
| `groq.js`             | Groq Inc. (LPU)       | `https://api.groq.com/openai/v1/chat/completions`       | OpenAI-compatible. Honors `Retry-After` on 429.    |

### Groq vs Grok

These are **two different products** and Studio Ultimate intentionally
targets only the first:

- **Groq** (`https://api.groq.com`) is **Groq Inc.**, a fast-inference
  hardware company that runs open-weight models (Llama, Mixtral, Gemma)
  on their LPU accelerators. They expose an OpenAI-compatible REST API.
  This extension uses Groq.
- **Grok** (`https://api.x.ai`) is **xAI's chat model**, a separate
  product from a separate company. Studio Ultimate does **not** integrate
  with Grok. Do not add `api.x.ai` references; the verification step in
  FEAT-002 explicitly greps the bundle and fails the build if it appears.

If a user pastes an `xai-` key into the popup, it will simply 401 against
Groq's endpoint; that is expected behavior, not a bug to fix here.

## Rotation algorithm

`router.js` implements a simple round-robin scheduler. State is kept
in-memory on the singleton router instance owned by the service worker:

- `lastModelIdxByProvider[provider]`: index of the last model that
  produced a successful response.
- `lastKeyIdxByProvider[provider]`: index of the last key that produced
  a successful response.
- `cooldowns: Map<"provider:keyId", expiryMs>`: keys that recently
  rate-limited are skipped until the timestamp passes.

For each call to `router.chat(messages, opts)`:

1. Resolve the provider (`opts.provider` or `settings.defaultProvider`).
2. Build the model order starting at `lastModelIdx + 1` (mod N), wrapping
   so every model is tried at most once per call. If `opts.model` is
   provided, only that model is used (still rotating keys).
3. For each model, build the key order starting at `lastKeyIdx + 1`,
   skipping keys whose cooldown has not expired.
4. POST to the provider endpoint. On 2xx, advance both pointers to the
   indices of the successful (model, key) and return the parsed content.
5. On a rate-limit response (HTTP 429/408/503 or a body matching
   `rate_limit_exceeded` / `insufficient_quota` / `overloaded_error` /
   `model_decommissioned`), set the cooldown for that key to
   `now + max(rotation.cooldownMs, Retry-After)` and continue.
6. On any other error, throw `ProviderError` immediately (do not silently
   eat configuration / auth failures).
7. After exhausting all candidates, or after `rotation.maxRetriesPerCall`
   attempts, throw `AllProvidersFailedError` carrying an `attempts`
   array with `{ provider, model, keyId, status, message }` for each
   failed attempt.

## Error taxonomy

- **`ProviderError`** (`base.js`): a single HTTP request failed.
  - `retryable: true` for rate limits and network errors. The router
    rotates keys.
  - `retryable: false` for everything else (auth, model not found,
    malformed request). The router surfaces this immediately so the
    user can fix their config.
  - Carries `provider`, `model`, `status`, `body`, and (when relevant)
    `retryAfterMs`.
- **`AllProvidersFailedError`** (`router.js`): every (model, key)
  combination either rate-limited or the retry budget was exhausted.
  Carries an `attempts` array for the popup to render.

## Adding a new provider

1. Create `src/lib/providers/<name>.js` exporting a class that extends
   `BaseProvider`. Override `name`, `endpoint`, and `buildHeaders(key)`.
   If the wire format is OpenAI-compatible, you usually do not need to
   override `buildRequest` or `parseResponse`.
2. If the provider needs special quota-string detection beyond the
   defaults in `BaseProvider.isRateLimit`, override that method (or
   raise a PR adding the new pattern to the shared regex).
3. Wire the provider into `src/background/index.js` by adding it to the
   `providers` map passed to `new AiRouter(...)`.
4. Update `src/lib/storage.js` so the new provider has a default entry
   in `defaultSettings().providers` and is allowed by `ALLOWED_PROVIDERS`.
5. Update `manifest.json` `host_permissions` so MV3 will let the service
   worker reach the new endpoint.
6. Add a smoke test case in `src/lib/__smoke__/router.smoke.mjs`.
