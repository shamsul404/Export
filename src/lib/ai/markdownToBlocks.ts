/**
 * DOM-free Markdown -> StructuredBlock[] adapter.
 *
 * The AI pipeline runs inside the MV3 service worker, where there is no
 * `document`. We cannot route the model's reply through `marked.parse(...)`
 * + `htmlToBlocks`, because `htmlToBlocks` requires a `Document`. Instead,
 * we use `marked.lexer` to obtain a token tree directly and walk it into
 * the same `StructuredBlock[]` IR the rest of the pipeline already speaks.
 *
 * Coverage targets the same block shapes that `serialize.ts` emits when we
 * send blocks *to* the model: headings, paragraphs (with bold/italic/strike/
 * code/link runs), lists (ordered + unordered, with nesting), fenced code,
 * blockquotes, tables, images, and horizontal rules. Anything the lexer
 * surfaces that we do not recognize collapses into a paragraph of plain
 * text so we never lose the model's output.
 */

import { marked, type Token, type Tokens } from 'marked';

import type { Run, StructuredBlock } from '@/lib/types';

/**
 * Lexer options passed explicitly on every parse so the adapter does not
 * depend on import order or any prior `marked.setOptions` call elsewhere
 * in the codebase. We want GFM (tables, strikethrough) but not the
 * `breaks: true` mode, which would treat single newlines as `<br>` and
 * mangle paragraph reflow on the round-trip.
 */
const LEXER_OPTIONS = { gfm: true, breaks: false } as const;

/** Convert a markdown string into structured blocks without touching the DOM. */
export function markdownToBlocks(markdown: string): StructuredBlock[] {
  const tokens = marked.lexer(markdown, LEXER_OPTIONS);
  return markdownTokensToBlocks(tokens as Token[]);
}

/** Convert an already-lexed token list into structured blocks. */
export function markdownTokensToBlocks(tokens: Token[]): StructuredBlock[] {
  const out: StructuredBlock[] = [];
  for (const token of tokens) {
    appendToken(token, out);
  }
  return out;
}

function appendToken(token: Token, out: StructuredBlock[]): void {
  switch (token.type) {
    case 'space':
    case 'def':
      return;
    case 'heading': {
      const t = token as Tokens.Heading;
      const level = clampHeadingLevel(t.depth);
      const text = inlineText(t.tokens ?? []).trim();
      if (text) out.push({ type: 'heading', level, text });
      return;
    }
    case 'paragraph': {
      const t = token as Tokens.Paragraph;
      // If the paragraph is just an image (optionally surrounded by
      // whitespace text tokens), emit an `image` block so the DOCX builder
      // can fetch and embed the bytes. Without this, `markdownToBlocks`
      // would lower the image to italic alt text and the AI round-trip
      // would silently drop every embedded picture.
      const imageOnly = soleImageToken(t.tokens ?? []);
      if (imageOnly) {
        out.push({
          type: 'image',
          src: imageOnly.href,
          alt: imageOnly.text || '',
        });
        return;
      }
      const runs = inlineRuns(t.tokens ?? []);
      if (runs.length > 0) out.push({ type: 'paragraph', runs });
      return;
    }
    case 'image': {
      // Top-level image token (rare but possible if the lexer surfaces one
      // outside a paragraph wrapper).
      const t = token as Tokens.Image;
      out.push({ type: 'image', src: t.href, alt: t.text || '' });
      return;
    }
    case 'text': {
      const t = token as Tokens.Text;
      // Top-level `text` tokens are emitted by the lexer for stray inline
      // content outside a paragraph. Treat them as a one-line paragraph.
      const runs = t.tokens ? inlineRuns(t.tokens) : [{ text: t.text }];
      if (runs.length > 0) out.push({ type: 'paragraph', runs });
      return;
    }
    case 'code': {
      const t = token as Tokens.Code;
      out.push({ type: 'code', lang: t.lang || undefined, code: t.text });
      return;
    }
    case 'blockquote': {
      const t = token as Tokens.Blockquote;
      const blocks = markdownTokensToBlocks(t.tokens ?? []);
      out.push({ type: 'quote', blocks });
      return;
    }
    case 'list': {
      out.push(buildList(token as Tokens.List));
      return;
    }
    case 'hr':
      out.push({ type: 'hr' });
      return;
    case 'table': {
      const t = token as Tokens.Table;
      const rows: Run[][][] = [];
      const headerRow: Run[][] = t.header.map((cell) =>
        applyToRuns(inlineRuns(cell.tokens ?? []), { bold: true }),
      );
      rows.push(headerRow);
      for (const row of t.rows) {
        rows.push(row.map((cell) => inlineRuns(cell.tokens ?? [])));
      }
      out.push({ type: 'table', rows });
      return;
    }
    case 'html': {
      // Strip tags and emit any remaining text as a paragraph; we cannot
      // render arbitrary HTML in the worker, but losing the content silently
      // would be worse than degrading to plain text.
      const t = token as Tokens.HTML | Tokens.Tag;
      const text = stripTags(t.text).trim();
      if (text) out.push({ type: 'paragraph', runs: [{ text }] });
      return;
    }
    default: {
      // Unknown token kinds: try to recover any visible text.
      const generic = token as Tokens.Generic;
      if (generic.tokens && generic.tokens.length > 0) {
        const runs = inlineRuns(generic.tokens);
        if (runs.length > 0) out.push({ type: 'paragraph', runs });
        return;
      }
      const text = typeof generic.text === 'string' ? generic.text.trim() : '';
      if (text) out.push({ type: 'paragraph', runs: [{ text }] });
    }
  }
}

function buildList(list: Tokens.List): StructuredBlock {
  const items: StructuredBlock[][] = list.items.map((item) => buildListItem(item));
  return { type: 'list', ordered: list.ordered, items };
}

function buildListItem(item: Tokens.ListItem): StructuredBlock[] {
  const blocks: StructuredBlock[] = [];
  let pending: Run[] = [];
  const flush = (): void => {
    if (pending.length > 0) {
      blocks.push({ type: 'paragraph', runs: pending });
      pending = [];
    }
  };
  for (const child of item.tokens ?? []) {
    if (child.type === 'text') {
      const t = child as Tokens.Text;
      if (t.tokens) {
        pending.push(...inlineRuns(t.tokens));
      } else if (t.text) {
        pending.push({ text: t.text });
      }
      continue;
    }
    if (child.type === 'paragraph') {
      flush();
      const t = child as Tokens.Paragraph;
      const runs = inlineRuns(t.tokens ?? []);
      if (runs.length > 0) blocks.push({ type: 'paragraph', runs });
      continue;
    }
    if (child.type === 'list') {
      flush();
      blocks.push(buildList(child as Tokens.List));
      continue;
    }
    if (child.type === 'code') {
      flush();
      const t = child as Tokens.Code;
      blocks.push({ type: 'code', lang: t.lang || undefined, code: t.text });
      continue;
    }
    if (child.type === 'blockquote') {
      flush();
      const t = child as Tokens.Blockquote;
      blocks.push({ type: 'quote', blocks: markdownTokensToBlocks(t.tokens ?? []) });
      continue;
    }
    // Fall through: anything else collapses into the pending run buffer.
    const generic = child as Tokens.Generic;
    if (generic.tokens) {
      pending.push(...inlineRuns(generic.tokens));
    } else if (typeof generic.text === 'string') {
      pending.push({ text: generic.text });
    }
  }
  flush();
  if (blocks.length === 0) blocks.push({ type: 'paragraph', runs: [] });
  return blocks;
}

function inlineRuns(tokens: Token[], base: Partial<Run> = {}): Run[] {
  const runs: Run[] = [];
  for (const token of tokens) {
    runs.push(...runsForInline(token, base));
  }
  return mergeRuns(runs);
}

function inlineText(tokens: Token[]): string {
  return inlineRuns(tokens)
    .map((r) => r.text)
    .join('');
}

function runsForInline(token: Token, base: Partial<Run>): Run[] {
  switch (token.type) {
    case 'text':
    case 'escape': {
      const t = token as Tokens.Text;
      // Some inline `text` tokens carry nested tokens (e.g. inside a list
      // item). Walk them so we don't lose formatting.
      if (t.tokens) return inlineRuns(t.tokens, base);
      return runFromText(t.text, base);
    }
    case 'strong': {
      const t = token as Tokens.Strong;
      return inlineRuns(t.tokens ?? [], { ...base, bold: true });
    }
    case 'em': {
      const t = token as Tokens.Em;
      return inlineRuns(t.tokens ?? [], { ...base, italic: true });
    }
    case 'del': {
      const t = token as Tokens.Del;
      return inlineRuns(t.tokens ?? [], { ...base, strike: true });
    }
    case 'codespan': {
      const t = token as Tokens.Codespan;
      return runFromText(t.text, { ...base, code: true });
    }
    case 'link': {
      const t = token as Tokens.Link;
      const inner = t.tokens && t.tokens.length > 0 ? t.tokens : null;
      const child = inner ? inlineRuns(inner, { ...base, link: t.href }) : runFromText(t.text, { ...base, link: t.href });
      return child;
    }
    case 'image': {
      // Inline image inside a paragraph: render alt text in italics so the
      // user can see what was meant to be there.
      const t = token as Tokens.Image;
      const alt = t.text || '';
      if (!alt) return [];
      return runFromText(alt, { ...base, italic: true });
    }
    case 'br':
      return runFromText('\n', base);
    case 'html': {
      const t = token as Tokens.HTML | Tokens.Tag;
      const text = stripTags(t.text);
      return runFromText(text, base);
    }
    default: {
      const generic = token as Tokens.Generic;
      if (generic.tokens) return inlineRuns(generic.tokens, base);
      if (typeof generic.text === 'string') return runFromText(generic.text, base);
      return [];
    }
  }
}

function runFromText(text: string, base: Partial<Run>): Run[] {
  if (!text) return [];
  return [{ ...base, text }];
}

function applyToRuns(runs: Run[], extra: Partial<Run>): Run[] {
  return runs.map((r) => ({ ...r, ...extra }));
}

function clampHeadingLevel(depth: number): 1 | 2 | 3 | 4 | 5 | 6 {
  const d = Math.max(1, Math.min(6, Math.floor(depth)));
  return d as 1 | 2 | 3 | 4 | 5 | 6;
}

/**
 * If `tokens` consists of exactly one `image` token (with any number of
 * surrounding whitespace-only text tokens), return it. Otherwise return
 * null. Used to detect "paragraph wraps a single image" so the adapter can
 * emit an `image` block instead of italic alt text.
 */
function soleImageToken(tokens: Token[]): Tokens.Image | null {
  let image: Tokens.Image | null = null;
  for (const tok of tokens) {
    if (tok.type === 'image') {
      if (image) return null;
      image = tok as Tokens.Image;
      continue;
    }
    if (tok.type === 'text' || tok.type === 'escape') {
      const text = (tok as Tokens.Text).text ?? '';
      if (text.trim() === '') continue;
      return null;
    }
    return null;
  }
  return image;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, '');
}

/** Merge adjacent runs with identical formatting to keep the doc compact. */
function mergeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.bold === run.bold &&
      prev.italic === run.italic &&
      prev.underline === run.underline &&
      prev.strike === run.strike &&
      prev.code === run.code &&
      prev.link === run.link
    ) {
      prev.text += run.text;
    } else {
      out.push({ ...run });
    }
  }
  return out;
}
