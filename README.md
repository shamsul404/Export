# Studio Ultimate v5.3.0 — Semantic Rich Docs Formatting Hotfix

Keeps the v4.4/v5.0 Android Web OAuth model intact while improving Google Docs export fidelity.

## Fixes in v5.3
- Converts computed bold/italic/underline/strikethrough into semantic HTML tags for Google Docs import.
- Removes accidental white/background highlights from exported normal text.
- Keeps body text, tables, and flowchart blocks left-aligned by default. Markdown table alignment markers are still respected when explicitly present.
- Keeps compact fit-width tables and heading size hierarchy.


## v5.3 spacing and margins
- Compact Google Docs line spacing and empty-line spacing.
- Adds HTML @page margin fallback.
- Adds Google Docs API margin update after creation: T/B/R = 0.5 in, L = 0.7 in.

## v5.3 margin and leading whitespace hotfix

- Corrects margins to Left = 0.7 in, Right/Top/Bottom = 0.5 in.
- Removes leading exported whitespace, tab-like indentation, and first-page blank spacer blocks before the first real content.
- Applies compact vertical whitespace cleanup before sending HTML to Google Docs.
