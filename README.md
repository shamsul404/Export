# Studio Ultimate v6.0

Export AI Studio and Gemini conversations to **real .docx**, **Google Docs**, or **PNG**, with optional AI cleanup powered by **OpenRouter** or **Groq** and multi-key rotation built in.

## What's new in v6

- **Real DOCX export.** A new `Export as DOCX` button writes a true Office Open XML file (no HTML-to-Word kludge). Headings, lists with proper numbering, tables with per-cell alignment, code blocks, blockquotes, hyperlinks, math blocks, horizontal rules, and inline images are preserved.
- **AI cleanup pass (optional).** Before serializing the DOCX, an internal document model can be round-tripped through OpenRouter or Groq for typo fixes, paragraph merging, and obvious heading promotion. The model is told to never invent facts and never drop content; if it tries, the original document is used instead.
- **Multi-provider AI router.** OpenRouter (`https://openrouter.ai`) and Groq (`https://api.groq.com`) are supported out of the box. The router rotates through saved models and rotates through saved API keys, applying a cooldown and honoring `Retry-After` on rate-limit responses.
- **Existing flows untouched.** `Export to Google Docs` and `Save response as PNG` work exactly as before. The same OAuth flow described in [OAUTH_SETUP.md](./OAUTH_SETUP.md) is still used for Google Docs.

## Quick start

1. Run `npm install`, then `npm run build`. The packaged extension lives at the repo root (`manifest.json`, `popup.html`, `icon.png`, `html2canvas.min.js`) plus the build outputs in `dist/`.
2. In Chrome, open `chrome://extensions`, enable Developer mode, click **Load unpacked**, and pick the repo root.
3. Open AI Studio or Gemini, generate a response, and open the response menu (the three-dot button on the assistant message). Three new items appear:
   - **Export to Google Docs** (unchanged from v5)
   - **Save response as PNG** (unchanged from v5)
   - **Export as DOCX** (new in v6)

## Configuration walkthrough

DOCX export works without any AI configuration. The steps below are only needed if you want the optional AI cleanup pass.

1. Click the extension icon in the Chrome toolbar to open the popup.
2. Click **Open settings** to reveal provider configuration.
3. For each provider you want to use (OpenRouter and/or Groq):
   - Add one or more **models** by pasting the provider's model identifier strings (e.g. `llama-3.3-70b-versatile` for Groq, or any OpenRouter slug like `openai/gpt-4o-mini`).
   - Add one or more **API keys**. Keys are stored in `chrome.storage.local` with light XOR+base64 obfuscation (anti-shoulder-surfing only; not real encryption) and never leave the browser except as `Authorization: Bearer` headers to the configured endpoint.
4. Set the **default provider** and toggle **Enable AI cleanup before DOCX export**.
5. Save. The next time you click `Export as DOCX`, a `Cleaning with AI...` toast appears between `Building DOCX...` and `Saving...`.

If a key returns HTTP 429, the router puts that key on cooldown and rotates to the next configured key for the same model. If every key for a provider is on cooldown, the router rotates through your other configured models.

## What DOCX preserves

| Source feature                       | DOCX output                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `H1`-`H6`                            | Word heading styles with matching outline levels.                           |
| `B`/`STRONG`, `I`/`EM`, `U`, `S`     | Bold, italic, underline, strikethrough on individual runs.                  |
| `A` links                            | `ExternalHyperlink` runs styled blue + underline.                           |
| `UL`/`OL`                            | Real Word numbering (bullets at three glyph levels; ordered alternates 1, a, i). |
| Nested lists                         | Up to 6 levels with proper indent.                                          |
| `TABLE` with `data-studio-align`     | Real `<w:tbl>` with per-cell alignment and 1pt borders.                     |
| `THEAD`                              | First-row bold + `tableHeader: true`.                                       |
| `PRE` (with `data-language`)         | Single-cell shaded table with `Cascadia Mono`/`Consolas` 9pt code.          |
| `BLOCKQUOTE`                         | Indented paragraphs with a left border.                                     |
| `HR`                                 | Empty paragraph with a bottom border.                                       |
| `IMG`                                | `ImageRun` (PNG/JPG/GIF/BMP) embedded into the file. Falls back to `[image: alt]` italic text if the fetch fails. Data URIs over 2 MB are skipped.                                                  |
| `.studio-math-block`                 | Monospace paragraph framed by top + bottom 0.75pt borders.                  |

The page is set to US Letter (8.5 x 11 in) with the same 0.5in/0.5in/0.5in/0.7in margins (top/right/bottom/left) used by the Google Docs export.

## Manual verification checklist for packagers

After `npm run build && npm run check && npm run package`, load the extension and verify:

1. The popup opens and lists OpenRouter and Groq sections.
2. AI Studio (https://aistudio.google.com) and Gemini (https://gemini.google.com) both show all three menu buttons on a generated response.
3. Click `Export as DOCX` on a response that contains a heading, a code fence, a numbered list, a table, and a blockquote.
4. Open the downloaded file in:
   - **Microsoft Word** (desktop or Word Online): heading sizes match; lists are numbered correctly; the table renders with the same alignment per cell; the code block is rendered as monospace inside a shaded box; hyperlinks are clickable.
   - **Google Docs** (File -> Open -> Upload): same checks. Google Docs sometimes re-flows borders slightly but content order is preserved.
   - **LibreOffice Writer**: as above. Confirms the file is OOXML-compliant rather than Word-specific.
5. Disable AI cleanup, click `Export as DOCX` again, and confirm the file still downloads (no AI keys required for DOCX export).
6. Click `Export to Google Docs` to confirm the v5 OAuth flow still works.
7. Click `Save response as PNG` to confirm html2canvas-based PNG export still works.

## Build / development

```bash
npm install         # fetch esbuild, docx, jszip into node_modules
npm run build       # bundle src/ into dist/{background,content,popup}.js
npm run check       # node --check + smoke tests (router rotation + DOCX writer)
npm run package     # produce studio-ultimate-<version>.zip for distribution
npm run watch       # rebuild on save during development
```

Source layout:

```
src/
  background/index.js     Service worker (OAuth, AI router wiring, message handlers)
  content/index.js        Content script (DOM extraction, button injection, exports)
  popup/index.js          Popup UI (auth + AI settings)
  lib/
    docmodel.js           Document AST (factories + validator)
    dom-to-docmodel.js    DOM Element -> docmodel walker
    docx-writer.js        docmodel -> .docx via the `docx` npm package
    ai-cleanup.js         Optional AI editor pass with safety guardrails
    storage.js            chrome.storage.local wrapper + key obfuscation
    logger.js             Leveled console logger that scrubs API keys
    providers/
      base.js             ProviderError + shared helpers
      openrouter.js       https://openrouter.ai/api/v1/chat/completions
      groq.js             https://api.groq.com/openai/v1/chat/completions
      router.js           Multi-model + multi-key rotation with cooldowns
      README.md           Provider docs and Groq-vs-Grok disambiguation
    __smoke__/
      router.smoke.mjs    Node smoke for AiRouter rotation logic
      docx.smoke.mjs      Node smoke for the docmodel + DOCX writer
scripts/
  build.mjs               esbuild driver
  check.mjs               static + smoke checks
  package.mjs             zips the loadable extension
```

The `docx` npm package is browser-compatible and is bundled into `dist/content.js` (so DOCX export runs entirely in the content script with no service-worker round trip). This makes the content bundle larger, which is expected.

## Notes

- **Groq vs Grok.** Studio Ultimate integrates with **Groq Inc.** (the LPU fast-inference provider at `https://api.groq.com`). It does *not* integrate with **Grok** (xAI's chat model at `https://api.x.ai`). See [src/lib/providers/README.md](./src/lib/providers/README.md) for the full distinction.
- **API keys are local.** Keys are stored in `chrome.storage.local` (not synced) under `studioAiSettings`, with XOR+base64 obfuscation. They are sent only to the provider endpoint you configured, only when you trigger an AI cleanup. The popup never sees plaintext keys; the content script never sees keys at all.
- **Manifest V3.** No `eval` or `new Function` is used in any source file. The bundled `setimmediate` polyfill (a transitive dependency of `xml-js` via `docx`) contains a defensive `new Function(string)` branch that is only reachable when `setImmediate` is called with a string; the docx writer never does this. The MV3 CSP enforces this at runtime regardless.

## Configuration

The popup is intentionally compact and only shows live provider status (Ready / Needs key / Needs model / Disabled / Not configured), the default export format toggle (DOCX / Docs / PNG), and an AI cleanup switch. All heavy configuration lives on the dedicated Options page.

To open the Options page:

1. Click the Studio Ultimate icon in the Chrome toolbar.
2. Click **Open settings** in the popup. (You can also right-click the toolbar icon and choose **Options**, or visit `chrome://extensions`, find Studio Ultimate, and click **Details -> Extension options**.)

### Add a Groq model and key

1. In the Options page, click the **Groq** tab.
2. Make sure **Enabled** is on.
3. Click **+ Add model** and type `llama-3.3-70b-versatile`. Optional: add a friendly label.
4. Click **+ Add API key**, set the label to `main`, and paste your key (it should start with `gsk_...`).
5. Click **Save** at the bottom of the page.
6. Reload the Options page (`Ctrl+R`). The key field is now empty and shows the masked form (e.g. `gsk_...mnop`) as a placeholder. The plaintext value is never re-rendered to the DOM.
7. Click the per-key **Test** button to confirm the key works. The aria-live result area shows either round-trip latency in milliseconds or a clear error string (HTTP 401 / HTTP 429 / network error).

### Add an OpenRouter model and key (optional)

1. Click the **OpenRouter** tab.
2. Add models such as `openai/gpt-4o-mini`, `anthropic/claude-3-5-haiku`, etc.
3. Add a key (it should start with `sk-or-...`).
4. Click **Save**.

### Defaults & Rotation

1. Click the **Defaults & Rotation** tab.
2. Choose your **Default provider** (OpenRouter or Groq).
3. Choose your **Default export format** (DOCX is selected by default; Google Docs and PNG are available too).
4. Toggle **AI cleanup before export** if you want the optional cleanup pass.
5. Tweak the **Temperature**, **Max output tokens**, **Per-key cooldown after 429**, **Max retries per call**, and **Rotation strategy** (`round_robin` spreads usage; `fail_over` stays on the first key until it errors).
6. Click **Save**.

### Reset

The **Reset all AI settings** button (bottom of the Options page) clears every saved provider, model, and API key after a confirmation dialog. Use this if you want to start over.

### Reminder

DOCX export, Google Docs export, and PNG export all work without any AI configuration. The Options page is only required if you want the optional AI cleanup pass before DOCX export.
