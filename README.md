# Studio Ultimate v6.0.0 — Multi-format Export

Production-grade exporter for **Google AI Studio** and **Gemini** responses.
The extension injects export actions into the response three-dot menu. From
there you can export to:

| Format        | Where the work happens     | Notes                                                    |
|---------------|----------------------------|----------------------------------------------------------|
| Google Docs   | Drive API + Docs API       | Native Google Doc, T/B/R = 0.5 in, L = 0.7 in margins.   |
| Word `.docx`  | Local OOXML builder        | Fully offline. Real Word document with styles & numbering.|
| Markdown `.md`| Local serializer           | GitHub-flavored, GFM tables, fenced code, nested lists.  |
| HTML `.html`  | Local builder              | Print-ready styles, preserved fidelity.                  |
| PNG snapshot  | html2canvas                | Clean white surface, embedded Comfortaa.                 |

## What is new in v6.0

- **Native DOCX export.** A new client-side OOXML pipeline (`lib/zip.js` +
  `lib/docx.js`) walks the same semantic HTML tree we send to Google Docs and
  emits a real `word/document.xml`, `word/styles.xml`, `word/numbering.xml`,
  relationships, content types, and a valid PKZip 2.0 archive. Headings, bold,
  italic, underline, strikethrough, code, hyperlinks, six levels of bullet and
  numbered lists, tables with header rows and grid sizing, blockquotes, code
  blocks, horizontal rules, and inline images (data URLs) all round-trip into
  Microsoft Word, Google Docs, LibreOffice, and Pages.
- **Markdown export.** The semantic tree gets serialized back into Markdown,
  with proper escaping, GFM table alignment, fenced code blocks (preserving the
  detected language), and nested ordered/unordered lists.
- **Standalone HTML export.** The Google-Docs-ready HTML is downloaded as a
  `.html` file with `@page` margins so it prints cleanly out of any browser.
- **Refactored content pipeline.** `buildSemanticExportRoot()` is the single
  source of truth for every exporter, so all formats stay in lock-step.
- **Recent exports panel.** The popup now shows the last 25 exports with
  format, title, size, time, and a one-click open link for Google Docs.
- **Polished popup.** Supported-formats card, refreshed gradient, history list,
  and clear/refresh actions.

## Files

```
Export/
├── manifest.json          # MV3 manifest, registers lib/* and content.js
├── background.js          # Service worker: OAuth + Drive + history store
├── content.js             # Menu injection + semantic pipeline + exporters
├── popup.html / popup.js  # Settings UI, account status, export history
├── html2canvas.min.js     # Bundled, used by the PNG path
└── lib/
    ├── zip.js             # CRC32 + CompressionStream PKZip writer
    └── docx.js            # Semantic HTML → OOXML DOCX builder
```

## OAuth model

Web OAuth via `chrome.identity.launchWebAuthFlow` with implicit
`response_type=token`. We deliberately avoid `manifest.oauth2` /
`chrome.identity.getAuthToken()` so existing Google Cloud Web Application
clients keep working. Cached tokens use a 2-minute skew and silent
`prompt=none` renewal. See `OAUTH_SETUP.md`.

## Older release notes

- v5.3 — semantic rich docs formatting, leading whitespace cleanup, margins.
- v5.0 — Android Web OAuth compatibility, Comfortaa typography.
- v4.4 — stable menu injection, robust response detection.
