# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-05-16

### Added
- End-to-end DOCX export pipeline: content script extraction with Mozilla Readability + DOMPurify, structured-block parser, and a `docx` builder that produces a high-fidelity Word document.
- Four export presets (Article, Report, Transcript, Code Doc) with distinct typography, page geometry, and footer behavior.
- Inline image embedding from the service worker with a configurable timeout, format auto-detection, and italic-alt-text fallback.
- Selection-only export mode with transparent fallback to the full page when no selection exists.
- AI enhancement layer with five modes (Cleanup, Restructure, Summarize, Rewrite-formal, Rewrite-concise) and pluggable provider clients for OpenRouter and xAI Grok (both OpenAI-compatible chat completions endpoints).
- Pipeline serializes blocks to GFM markdown, truncates with a labeled marker when over the configured `maxInputChars`, calls the provider, parses the response back through `marked.lexer` + a DOM-free `markdownTokensToBlocks` adapter, and surfaces a result note such as `AI: openrouter / openai/gpt-4o (cleanup)`. The adapter runs entirely without `globalThis.document` so the parse step is safe to call from the MV3 service worker.
- Real options page: provider radio, password-masked API key inputs with show/hide toggle, model dropdowns populated by `Refresh models`, manual model override, default preset, AI mode, max input chars, temperature slider, custom system prompt, validation, and a saved-toast.
- Popup gains an `Enhance with AI` checkbox (visible only when a provider is configured) and a `Cancel` button that aborts the in-flight export via `AbortController` plumbed through the background.
- Background service worker tracks AbortController per tab, emits `extracting` / `enhancing` / `building` / `downloading` progress events, and surfaces `cancelled` cleanly when the popup aborts.
- Typed AI errors (`auth`, `rate_limit`, `aborted`, `network`, `bad_response`) and a `redact()` helper for log-safe debugging. Provider clients redact the API key from upstream error bodies before throwing.
- GitHub Actions CI workflow (`.github/workflows/ci.yml`) running typecheck, lint, vitest with coverage, build, and zip on every push and pull request, with `chrome-mv3`, the zip artifact, and the coverage report uploaded.
- `LICENSE` (MIT, "Export DOCX contributors", 2025), `SECURITY.md`, and an expanded production-grade `README.md`.

[0.1.0]: https://example.com/releases/0.1.0
