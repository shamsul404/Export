# Export DOCX

A Manifest V3 browser extension that exports the current web page to a high-fidelity `.docx` file. Built with [wxt](https://wxt.dev) + TypeScript.

## Install (load unpacked)

1. Build the extension with Node 22:

   ```sh
   nvm use         # picks up .nvmrc (Node 22)
   npm install
   npm run build
   ```

2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the freshly built `.output/chrome-mv3/` directory.

For Firefox, run `npm run build:firefox` and load `.output/firefox-mv3/manifest.json` from `about:debugging`.

## Usage

1. Navigate to any article or page you want to keep.
2. Click the **Export DOCX** toolbar icon to open the popup.
3. Pick a **preset** (see below) and, optionally, tick **Export selection only** to capture just the highlighted text.
4. Click **Export this page**. The popup walks you through `Extracting → Building DOCX → Downloading`, then a save-as dialog appears with a date-stamped filename.

If the page cannot be read (browser-internal pages, empty body), the popup surfaces a clear error and the service worker stays alive.

## Presets

| Preset       | Body font       | Spacing | Notes                                                       |
| ------------ | --------------- | ------- | ----------------------------------------------------------- |
| Article      | Calibri 11pt    | 1.15    | Clean, default style for blogs and longform articles.       |
| Report       | Cambria 11pt    | 1.5     | Numbered headings and centered page numbers in the footer.  |
| Transcript   | Consolas 10pt   | Single  | Fixed-width body for interview / meeting transcripts.       |
| Code Doc     | Inter 11pt body, Fira Code 10pt code | 1.15 | Wider margins and centered page numbers for technical docs. |

The DOCX always opens with the article title as a Heading 1, a metadata line (byline, site, capture date), and the source URL as a clickable hyperlink. Inline images are fetched and embedded; images that fail to download fall back to italic alt text. Tables, ordered/unordered lists (with nesting), code blocks, and blockquotes are preserved.

## Privacy (no data leaves your machine)

This release does **not** call any AI service. Page extraction runs in the content script, the structured representation is built in the background service worker, and the resulting `.docx` is saved by the browser's downloads API. Nothing is sent to a remote server.

AI-assisted polishing arrives in the next feature; when it ships, network calls will be opt-in and routed only to user-configured providers, with API keys stored in `chrome.storage.local`.

## Development

```sh
npm run dev          # wxt dev (requires a display)
npm run typecheck    # tsc --noEmit
npm run lint         # eslint flat config
npm test             # vitest run
npm run build        # produces .output/chrome-mv3/
npm run build:firefox
```

The project layout follows the planner's conventions:

- `entrypoints/` - wxt entrypoints (background service worker, content script, popup, options).
- `src/lib/` - reusable modules (`docx/`, `extraction/`, `types.ts`).
- `tests/` - vitest tests mirroring `src/lib/` paths.
- `public/icon/` - extension icons (referenced by `wxt.config.ts`).

The path alias `@/*` resolves to `src/*` in TypeScript, vitest, and wxt's bundler.
