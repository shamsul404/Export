/**
 * Studio Ultimate DOM -> docmodel converter.
 *
 * Walks a sanitized DOM tree (the output of `prepareHtmlForDocs`'s sanitizing
 * pipeline, re-parsed into a real Element) and produces a
 * `{ blocks: [...] }` document compatible with `docmodel.js` and
 * `docx-writer.js`.
 *
 * The walker is deliberately conservative: anything it does not recognize at
 * a paragraph level is rolled into the surrounding paragraph as inline runs.
 * This module only runs in the content script (where DOM APIs are available);
 * the docx writer is the only piece that runs both in the content script and
 * in Node for the smoke test.
 */

import {
  heading,
  paragraph,
  bulletList,
  codeBlock,
  quote,
  table,
  horizontalRule,
  image,
  mathBlock,
  text as runText,
  mergeAdjacentRuns,
} from './docmodel.js';

const MAX_DATA_URI_BYTES = 2 * 1024 * 1024; // 2 MB

// ---- public entry --------------------------------------------------------

/**
 * Convert a root Element into a docmodel.
 *
 * @param {Element|null} rootElement
 * @returns {{ blocks: Array }}
 */
export function htmlElementToDocModel(rootElement) {
  if (!rootElement || rootElement.nodeType !== 1 /* ELEMENT_NODE */) {
    return { blocks: [] };
  }

  const baseHref = resolveBaseHref();
  const blocks = [];
  for (const child of Array.from(rootElement.childNodes)) {
    appendBlocksFromNode(child, blocks, baseHref);
  }
  return { blocks };
}

// ---- block walker --------------------------------------------------------

function appendBlocksFromNode(node, blocks, baseHref) {
  if (!node) return;

  if (node.nodeType === 3 /* TEXT_NODE */) {
    const value = node.nodeValue || '';
    if (!value.trim()) return;
    const runs = mergeAdjacentRuns([runText(collapseWhitespace(value))]);
    if (runs.length) blocks.push(paragraph(runs));
    return;
  }

  if (node.nodeType !== 1 /* ELEMENT_NODE */) return;

  const tag = (node.tagName || '').toUpperCase();

  // Heading 1..6
  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag.slice(1));
    const runs = mergeAdjacentRuns(extractInlineRuns(node, baseHref));
    if (runs.length) blocks.push(heading(level, runs));
    return;
  }

  if (tag === 'P') {
    const runs = mergeAdjacentRuns(extractInlineRuns(node, baseHref));
    if (runs.length || hasInlineMeaningfulContent(node)) {
      blocks.push(paragraph(runs));
    }
    return;
  }

  if (tag === 'UL' || tag === 'OL') {
    const list = listFromElement(node, baseHref);
    if (list.items.length) blocks.push(list);
    return;
  }

  if (tag === 'TABLE') {
    const t = tableFromElement(node, baseHref);
    if (t) blocks.push(t);
    return;
  }

  if (tag === 'PRE') {
    blocks.push(codeBlockFromElement(node));
    return;
  }

  if (tag === 'BLOCKQUOTE') {
    const inner = [];
    for (const child of Array.from(node.childNodes)) {
      appendBlocksFromNode(child, inner, baseHref);
    }
    blocks.push(quote(inner));
    return;
  }

  if (tag === 'HR') {
    blocks.push(horizontalRule());
    return;
  }

  if (tag === 'IMG') {
    const img = imageFromElement(node, baseHref);
    if (img) blocks.push(img);
    return;
  }

  // Math blocks: any element with class "studio-math-block"
  if (hasClass(node, 'studio-math-block')) {
    const tex = (node.textContent || '').trim();
    blocks.push(mathBlock(tex));
    return;
  }

  // Treat <DIV>/<SECTION>/<ARTICLE>/<MAIN>/<HEADER>/<FOOTER> as transparent
  // wrappers: descend into them and let their children become blocks.
  if (TRANSPARENT_BLOCK_TAGS.has(tag)) {
    if (hasOnlyInlineContent(node)) {
      const runs = mergeAdjacentRuns(extractInlineRuns(node, baseHref));
      if (runs.length) blocks.push(paragraph(runs));
      return;
    }
    for (const child of Array.from(node.childNodes)) {
      appendBlocksFromNode(child, blocks, baseHref);
    }
    return;
  }

  // BR as a top-level orphan: ignore (handled inline elsewhere).
  if (tag === 'BR') return;

  // Anything else inline at block level: roll into a paragraph.
  if (isInlineTag(tag) || hasOnlyInlineContent(node)) {
    const runs = mergeAdjacentRuns(extractInlineRuns(node, baseHref));
    if (runs.length) blocks.push(paragraph(runs));
    return;
  }

  // Fallback: descend.
  for (const child of Array.from(node.childNodes)) {
    appendBlocksFromNode(child, blocks, baseHref);
  }
}

const TRANSPARENT_BLOCK_TAGS = new Set([
  'DIV',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'HEADER',
  'FOOTER',
  'NAV',
  'ASIDE',
]);

const INLINE_TAGS = new Set([
  'A',
  'ABBR',
  'B',
  'BR',
  'CODE',
  'DEL',
  'EM',
  'I',
  'MARK',
  'S',
  'SMALL',
  'SPAN',
  'STRIKE',
  'STRONG',
  'SUB',
  'SUP',
  'U',
  'TIME',
  'VAR',
  'KBD',
  'SAMP',
]);

function isInlineTag(tag) {
  return INLINE_TAGS.has(tag);
}

function hasOnlyInlineContent(el) {
  for (const child of Array.from(el.childNodes || [])) {
    if (child.nodeType === 3) continue;
    if (child.nodeType !== 1) continue;
    const tag = (child.tagName || '').toUpperCase();
    if (!INLINE_TAGS.has(tag)) return false;
  }
  return true;
}

function hasInlineMeaningfulContent(el) {
  return Boolean(el.querySelector?.('img,br'));
}

// ---- inline runs ---------------------------------------------------------

function extractInlineRuns(rootElement, baseHref) {
  const runs = [];
  walkInline(rootElement, rootElement, runs, baseHref);
  return runs;
}

function walkInline(node, root, out, baseHref) {
  if (!node) return;
  if (node.nodeType === 3 /* TEXT_NODE */) {
    const value = node.nodeValue || '';
    if (!value) return;
    const collapsed = collapseWhitespace(value);
    if (!collapsed) return;
    const marks = collectMarksFromAncestors(node.parentElement, root, baseHref);
    out.push(runText(collapsed, marks));
    return;
  }
  if (node.nodeType !== 1) return;

  const tag = (node.tagName || '').toUpperCase();
  if (tag === 'BR') {
    // Soft line break: encode as a run carrying a literal \n. The docx writer
    // splits paragraph runs on \n into separate TextRuns with `break: 1`.
    const marks = collectMarksFromAncestors(node.parentElement, root, baseHref);
    out.push(runText('\n', marks));
    return;
  }

  if (tag === 'IMG') {
    // Inline images are dropped from inline runs (paragraph-level images
    // are handled by the block walker). If we encounter one inline, fall
    // back to alt text so the surrounding sentence is still readable.
    const alt = node.getAttribute('alt') || '';
    if (alt) {
      const marks = collectMarksFromAncestors(node.parentElement, root, baseHref);
      out.push(runText(`[image: ${alt}]`, { ...marks, italic: true }));
    }
    return;
  }

  for (const child of Array.from(node.childNodes)) {
    walkInline(child, root, out, baseHref);
  }
}

function collectMarksFromAncestors(startElement, root, baseHref) {
  const marks = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    code: false,
    subscript: false,
    superscript: false,
    math: false,
    link: '',
  };
  for (let el = startElement; el && el.nodeType === 1; el = el.parentElement) {
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'STRONG' || tag === 'B' || el.dataset?.studioBold === 'true') marks.bold = true;
    if (tag === 'EM' || tag === 'I' || el.dataset?.studioItalic === 'true') marks.italic = true;
    if (tag === 'U' || el.dataset?.studioUnderline === 'true') marks.underline = true;
    if (
      tag === 'S'
      || tag === 'STRIKE'
      || tag === 'DEL'
      || el.dataset?.studioStrike === 'true'
    ) {
      marks.strike = true;
    }
    if (tag === 'CODE') marks.code = true;
    if (tag === 'SUB') marks.subscript = true;
    if (tag === 'SUP') marks.superscript = true;
    if (tag === 'A') {
      const href = el.getAttribute('href');
      if (href && !marks.link) marks.link = absolutizeHref(href, baseHref);
    }
    if (hasClass(el, 'studio-inline-math')) marks.math = true;

    if (el === root) break;
    if (root && !root.contains(el)) break;
  }
  return marks;
}

function hasClass(el, cls) {
  if (!el || !el.classList) return false;
  return el.classList.contains(cls);
}

function collapseWhitespace(value) {
  // Preserve a single space at boundaries so adjacent runs do not glue into
  // one word, but collapse runs of whitespace inside.
  return String(value || '').replace(/[\t\r\f\v]+/g, ' ').replace(/ {2,}/g, ' ');
}

// ---- list ----------------------------------------------------------------

function listFromElement(listEl, baseHref) {
  const ordered = (listEl.tagName || '').toUpperCase() === 'OL';
  const startAttr = listEl.getAttribute('start');
  const startNumber = startAttr && /^\d+$/.test(startAttr) ? Number(startAttr) : undefined;

  const items = [];
  for (const child of Array.from(listEl.children || [])) {
    if ((child.tagName || '').toUpperCase() !== 'LI') continue;
    items.push(listItemFromElement(child, baseHref));
  }
  return bulletList({ items, ordered, startNumber });
}

function listItemFromElement(liEl, baseHref) {
  // Walk children: collect inline runs first, attach a sublist if we see
  // a UL/OL child.
  const inlineRoot = liEl.cloneNode(false);
  let sublist = null;
  for (const child of Array.from(liEl.childNodes)) {
    if (child.nodeType === 1) {
      const tag = (child.tagName || '').toUpperCase();
      if (tag === 'UL' || tag === 'OL') {
        if (!sublist) sublist = listFromElement(child, baseHref);
        continue;
      }
    }
    inlineRoot.appendChild(child.cloneNode(true));
  }
  const runs = mergeAdjacentRuns(extractInlineRuns(inlineRoot, baseHref));
  const out = { runs };
  if (sublist && sublist.items.length) out.sublist = sublist;
  return out;
}

// ---- table ---------------------------------------------------------------

function tableFromElement(tableEl, baseHref) {
  const rows = [];
  let header = false;
  let alignments = null;

  const tracked = new Set();
  const rowEls = Array.from(tableEl.querySelectorAll('tr'));
  for (const tr of rowEls) {
    if (tracked.has(tr)) continue;
    tracked.add(tr);

    const cellEls = Array.from(tr.children || []).filter((c) => {
      const t = (c.tagName || '').toUpperCase();
      return t === 'TD' || t === 'TH';
    });
    const cells = cellEls.map((cell) => {
      const runs = mergeAdjacentRuns(extractInlineRuns(cell, baseHref));
      const align = (cell.dataset?.studioAlign || '').toLowerCase();
      const out = { runs };
      if (align === 'left' || align === 'center' || align === 'right' || align === 'justify') {
        out.alignment = align;
      }
      return out;
    });
    rows.push(cells);

    if (!header && tr.parentElement && (tr.parentElement.tagName || '').toUpperCase() === 'THEAD') {
      header = true;
    }
    if (!alignments && cells.some((c) => c.alignment)) {
      alignments = cells.map((c) => c.alignment || 'left');
    }
  }

  if (!rows.length) return null;
  return table({ rows, alignments: alignments || undefined, header });
}

// ---- code block ----------------------------------------------------------

function codeBlockFromElement(preEl) {
  const lang = (preEl.getAttribute('data-language') || '').trim();
  // innerText collapses repeated whitespace to single newlines; textContent
  // preserves the raw text. Prefer textContent to keep code formatting.
  const text = (preEl.textContent || '').replace(/\u00a0/g, ' ');
  return codeBlock(text, lang);
}

// ---- image ---------------------------------------------------------------

function imageFromElement(imgEl, baseHref) {
  const rawSrc = imgEl.getAttribute('src') || '';
  if (!rawSrc) return null;
  const src = absolutizeHref(rawSrc, baseHref);
  if (src.startsWith('data:')) {
    const approxBytes = approxDataUriBytes(src);
    if (approxBytes > MAX_DATA_URI_BYTES) return null;
  }
  const alt = imgEl.getAttribute('alt') || '';
  const widthAttr = imgEl.getAttribute('width');
  const heightAttr = imgEl.getAttribute('height');
  const widthPx = widthAttr && /^\d+$/.test(widthAttr) ? Number(widthAttr) : undefined;
  const heightPx = heightAttr && /^\d+$/.test(heightAttr) ? Number(heightAttr) : undefined;
  return image({ src, alt, widthPx, heightPx });
}

function approxDataUriBytes(dataUri) {
  const comma = dataUri.indexOf(',');
  if (comma < 0) return 0;
  const payload = dataUri.slice(comma + 1);
  // Base64 expands 3 bytes -> 4 chars; estimate accordingly. Non-base64 data
  // URIs we treat as their literal length.
  if (/;base64/i.test(dataUri.slice(0, comma))) return Math.floor(payload.length * 0.75);
  return payload.length;
}

// ---- href helpers --------------------------------------------------------

function resolveBaseHref() {
  try {
    if (typeof location !== 'undefined' && location?.href) return location.href;
  } catch (_) {
    // fall through
  }
  return 'about:blank';
}

function absolutizeHref(href, baseHref) {
  try {
    return new URL(href, baseHref).toString();
  } catch (_) {
    return href;
  }
}

export const __test__ = { collapseWhitespace, absolutizeHref };
