# Export DOCX

Export the page you are reading to a high-fidelity `.docx` file with one click. Optional AI cleanup runs through your own [OpenRouter](https://openrouter.ai/keys) or [xAI Grok](https://x.ai/api) key, sent only to the provider you choose, never to us.

- Manifest V3 browser extension (Chrome primary, Firefox via cross-build).
- Built with [wxt](https://wxt.dev), TypeScript strict mode, vitest, ESLint, and Prettier.
- Privacy-first: no telemetry, no remote code, no third-party scripts. Your API key never leaves `chrome.storage.local` except to call the provider you configured.

## Features

- **High-fidelity DOCX**. Headings (H1-H6), paragraphs with bold / italic / underline / strike / inline-code / hyperlinks, ordered and unordered lists with nesting, fenced code blocks, blockquotes, simple grid tables, embedded images, and horizontal rules.
- **Four presets**. Article, Report (with numbered headings and centered page numbers), Transcript (fixed-width body), and Code Doc (Inter body + Fira Code monospace).
- **Selection-only export**. Tick a checkbox to capture just the highlighted text; falls back to the full page when there is no selection.
- **Optional AI enhancement**. Cleanup, restructure, summarize, formal rewrite, or concise rewrite, all running through your own OpenRouter or Grok key.
- **Cancellable**. The popup's Cancel button aborts the in-flight extraction or AI call cleanly.
- **Privacy-first**. No telemetry. API keys are stored only in `chrome.storage.local` and never logged.

## Install

### From source (load unpacked)

```sh
nvm use         # picks up .nvmrc (Node 22)
npm install
npm run build   # produces .output/chrome-mv3/
```

Then in Chrome:

1. Open `chrome://extensions`.
2. Toggle **Developer mode** on (top right).
3. Click **Load unpacked** and select `.output/chrome-mv3/`.

For Firefox: `npm run build:firefox` and load `.output/firefox-mv3/manifest.json` from `about:debugging`.

A signed Chrome Web Store release is planned; until then, load unpacked.

## Configure

The AI layer is **off by default**. To enable it:

1. Click the extension icon and choose **Settings** (or right-click the toolbar icon).
2. Pick your provider (OpenRouter or xAI Grok).
3. Paste an API key. Click **Refresh models**, pick a model, or type a model id directly.
4. Optionally adjust mode, max input characters, temperature, and a custom system prompt.
5. Click **Save settings**. A "Settings saved" toast confirms persistence.

Settings live in `chrome.storage.local`. Nothing is sent anywhere except when you click Export with AI enabled.

## Usage

1. Navigate to any article or page you want to keep.
2. Click the **Export DOCX** toolbar icon to open the popup.
3. Choose a preset, optionally tick **Export selection only**, and (if a provider is configured) **Enhance with AI**.
4. Click **Export this page**. Status updates run through `Extracting → Enhancing → Building DOCX → Downloading`. A save-as dialog opens with a date-stamped filename.
5. Click **Cancel** during a long AI call to abort the request.

If a page cannot be read (browser-internal pages, empty body, or a chrome:// URL), the popup surfaces a clear error and the service worker stays alive.

## AI Providers

| Provider | Endpoint | Notes |
| -------- | -------- | ----- |
| OpenRouter | `https://openrouter.ai/api/v1` | OpenAI-compatible. Get keys at [openrouter.ai/keys](https://openrouter.ai/keys). The extension sends `HTTP-Referer: chrome-extension://<id>` and `X-Title: Export DOCX` so OpenRouter's rate-limit dashboard groups requests cleanly. |
| xAI Grok | `https://api.x.ai/v1` | OpenAI-compatible. Get keys at [x.ai/api](https://x.ai/api). The extension uses `grok-2-latest` as a fallback model id when `/models` is unreachable. |

The five modes:

- **Cleanup** preserves length and meaning, normalizes heading levels, fixes obvious scrape artifacts.
- **Restructure** adds a 2-3 sentence executive summary at the top and reorganizes content into a clean H1/H2/H3 hierarchy.
- **Summarize** produces a faithful summary at roughly 30% length, preserving citations as inline links.
- **Rewrite-formal** changes tone for business-style reports while preserving facts and links.
- **Rewrite-concise** trims to roughly 60% length without losing key points.

## Privacy and Security

- **Local storage only.** API keys live in `chrome.storage.local`. They are never synced, never logged, and never embedded in build artifacts.
- **HTTPS only.** AI requests go only to `https://openrouter.ai/api/v1` and `https://api.x.ai/v1`. No other hosts are contacted.
- **No telemetry.** The extension collects no analytics, error reports, or usage metrics.
- **Never logged.** API keys never appear in `console.*` calls or thrown `Error` messages. Provider clients redact the configured key from upstream error bodies before raising. Unit tests enforce this discipline.
- **Strict CSP.** Manifest V3 with `script-src 'self'`, `object-src 'self'`, no `eval`, no remote code.
- **Minimal permissions.** Each manifest entry gates a single browser API: `activeTab` (read the active tab's URL on user click), `storage` (read/write `chrome.storage.local` for settings), `scripting` (inject the content script into cold tabs), `downloads` (save the generated DOCX). `host_permissions: ['<all_urls>']` lets the content script read the DOM of whichever page the user is already viewing.

> **Memory ceiling.** The base64 download path holds the DOCX bytes, an intermediate binary string, the base64 string, and the resulting `data:` URL in memory at the same time. Peak transient memory is roughly 3-4x the final DOCX size. Documents up to about 25 MB export comfortably; very large multi-image pages may exceed the service worker's budget. See the *Resource Limits* section in [SECURITY.md](./SECURITY.md).

See [SECURITY.md](./SECURITY.md) for the full security policy and reporting process.

## Development

```sh
npm install
npm run dev          # wxt dev (requires a display; not for headless sandboxes)
npm run typecheck    # tsc --noEmit
npm run lint         # eslint flat config
npm test             # vitest run
npm test -- --coverage
npm run build        # produces .output/chrome-mv3/
npm run build:firefox
npm run zip          # produces .output/<browser>-mv3.zip
```

> **Node 22 only.** Node 24 segfaults during `wxt build` in some environments. Run `nvm use` (or any Node 22.x binary) before invoking the scripts above. The `.nvmrc` is committed to keep CI and contributors aligned.

### Project layout

- `entrypoints/` - wxt entrypoints: `background.ts` (service worker), `content.ts` (Readability extraction), `popup/` (export trigger + AI toggle), `options/` (settings UI).
- `src/lib/`
  - `ai/` - provider abstraction, OpenRouter/Grok clients, factory, prompts, markdown serializer, DOM-free `markdownToBlocks` adapter (parses model replies in the service worker), pipeline.
  - `docx/` - the `buildDocx` function and an injectable image fetcher.
  - `extraction/` - `extractReadable` (Readability + DOMPurify) and `htmlToBlocks` (HTML to `StructuredBlock[]`).
  - `storage/settings.ts` - typed wrapper around `chrome.storage.local` with deep-merge defaults.
  - `types.ts` - shared types: `ExtractedContent`, `StructuredBlock`, `Settings`, `ExportRequest`, `ExportResult`, etc.
- `tests/` - vitest tests mirroring `src/lib/`.
- `public/icon/` - extension icons (referenced from `wxt.config.ts`).
- `.github/workflows/ci.yml` - typecheck, lint, test, build, zip on every push and PR.

The path alias `@/*` resolves to `src/*` in TypeScript, vitest, and wxt's bundler.

## Architecture

```
+----------------+   EXPORT(tabId, preset)   +-------------------+
|     Popup      | ------------------------> |    Background     |
|  (popup/main)  | <------ ExportResult ---- |  (service worker) |
+----------------+                           +---------+---------+
                                                       |
                                                       | EXTRACT (chrome.tabs.sendMessage)
                                                       v
                                             +-----------------+
                                             | Content script  |
                                             | Readability +   |
                                             | DOMPurify +     |
                                             | htmlToBlocks    |
                                             +--------+--------+
                                                      |
                                                      | StructuredBlock[]
                                                      v
                                             +--------+--------+
                                             |  AI pipeline    |
                                             |  (OpenRouter /  |
                                             |   xAI Grok)     |
                                             +--------+--------+
                                                      |
                                                      | StructuredBlock[]
                                                      v
                                             +--------+--------+
                                             |  buildDocx +    |
                                             |  image fetcher  |
                                             +--------+--------+
                                                      |
                                                      | Uint8Array (DOCX bytes)
                                                      v
                                             +--------+--------+
                                             | chrome.downloads|
                                             |  data: URL      |
                                             +-----------------+
```

The AI pipeline is a no-op when AI is disabled, no provider is selected, or no API key is set. In that case `enhanceContent` returns the original blocks unchanged and the export proceeds straight to `buildDocx`.

## Troubleshooting

- **"This page cannot be exported (browser-internal or extension page)."** The active tab is a `chrome://`, `chrome-extension://`, or `about:` URL. Switch to a regular page.
- **"No readable content found on this page."** The page body is empty after sanitization (rare; usually a single-page-app that hasn't rendered yet). Wait a moment and try again, or pick the **Selection only** option after highlighting something.
- **"Authentication failed. Check the API key."** The provider rejected the key. Re-paste it in Settings and click **Refresh models** to verify.
- **"Rate limit hit."** The provider is throttling. Wait a minute and retry, or switch models.
- **Cancelled mid-export.** Click **Export this page** again. The previous AbortController has already torn down.

## Contributing

Pull requests are welcome. Before opening one, please:

1. Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` locally and make sure they pass.
2. Add or update tests for the change. AI clients in particular must keep the "no API key in error messages or logs" invariant covered.
3. Update `CHANGELOG.md` under the unreleased section if your change is user-visible.
4. Keep commits focused. Small, reviewable diffs are preferred over giant ones.

CI runs the same checks on every push and pull request.

## License

[MIT](./LICENSE).
