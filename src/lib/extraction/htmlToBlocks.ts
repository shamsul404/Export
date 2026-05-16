import type { Run, StructuredBlock } from '@/lib/types';

/**
 * Convert a sanitized HTML fragment into a sequence of StructuredBlock
 * objects suitable for the DOCX builder.
 *
 * The parser is intentionally tiny and pure-DOM. It works in the content
 * script (real DOM) and in tests (jsdom). It does not attempt to be a
 * fully-faithful renderer; unknown elements collapse to plain paragraphs.
 */
export function htmlToBlocks(html: string, doc?: Document): StructuredBlock[] {
  const ownerDoc = doc ?? globalThis.document;
  if (!ownerDoc) {
    throw new Error('htmlToBlocks requires a Document (jsdom or browser)');
  }
  const container = ownerDoc.createElement('div');
  container.innerHTML = html;
  return parseChildren(container);
}

function parseChildren(parent: Element): StructuredBlock[] {
  const blocks: StructuredBlock[] = [];
  for (const node of Array.from(parent.childNodes)) {
    appendNode(node, blocks);
  }
  return blocks;
}

function appendNode(node: Node, out: StructuredBlock[]): void {
  if (node.nodeType === 3 /* TEXT_NODE */) {
    const text = node.textContent ?? '';
    if (text.trim()) {
      out.push({ type: 'paragraph', runs: [{ text: text.replace(/\s+/g, ' ') }] });
    }
    return;
  }
  if (node.nodeType !== 1 /* ELEMENT_NODE */) return;

  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  switch (tag) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const level = Number(tag.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6;
      const text = (el.textContent ?? '').trim();
      if (text) out.push({ type: 'heading', level, text });
      return;
    }
    case 'p': {
      const runs = collectRuns(el);
      if (runs.length > 0) out.push({ type: 'paragraph', runs });
      return;
    }
    case 'br': {
      out.push({ type: 'paragraph', runs: [{ text: '' }] });
      return;
    }
    case 'hr': {
      out.push({ type: 'hr' });
      return;
    }
    case 'pre': {
      out.push(parsePre(el));
      return;
    }
    case 'code': {
      // A bare <code> outside a <pre> is treated as inline; if it appears as
      // a block child it becomes a single-line code block.
      const text = el.textContent ?? '';
      out.push({ type: 'code', code: text, lang: detectLang(el) });
      return;
    }
    case 'blockquote': {
      const inner = parseChildren(el);
      out.push({ type: 'quote', blocks: inner });
      return;
    }
    case 'ul':
    case 'ol': {
      out.push(parseList(el, tag === 'ol'));
      return;
    }
    case 'table': {
      const tableBlock = parseTable(el);
      if (tableBlock) out.push(tableBlock);
      return;
    }
    case 'img': {
      out.push(parseImg(el));
      return;
    }
    case 'figure': {
      // Common pattern: <figure><img/><figcaption/></figure>. Pull the image
      // out and treat the caption as its own paragraph.
      for (const child of Array.from(el.childNodes)) {
        appendNode(child, out);
      }
      return;
    }
    case 'figcaption': {
      const runs = collectRuns(el);
      if (runs.length > 0) {
        out.push({ type: 'paragraph', runs: runs.map((r) => ({ ...r, italic: true })) });
      }
      return;
    }
    case 'div':
    case 'section':
    case 'article':
    case 'main':
    case 'header':
    case 'footer':
    case 'aside':
    case 'nav': {
      // Treat structural containers transparently.
      for (const child of Array.from(el.childNodes)) {
        appendNode(child, out);
      }
      return;
    }
    default: {
      // Inline-ish element at block position: collapse to paragraph.
      const runs = collectRuns(el);
      if (runs.length > 0) out.push({ type: 'paragraph', runs });
      return;
    }
  }
}

function parsePre(pre: Element): StructuredBlock {
  // <pre><code class="language-x">...</code></pre> is the common shape.
  const codeEl = pre.querySelector('code');
  const target = codeEl ?? pre;
  return {
    type: 'code',
    lang: detectLang(target),
    code: target.textContent ?? '',
  };
}

function detectLang(el: Element): string | undefined {
  const cls = el.getAttribute('class') ?? '';
  const m = cls.match(/(?:^|\s)language-([\w+-]+)/);
  return m?.[1];
}

function parseList(el: Element, ordered: boolean): StructuredBlock {
  const items: StructuredBlock[][] = [];
  for (const li of Array.from(el.children)) {
    if (li.tagName.toLowerCase() !== 'li') continue;
    items.push(parseListItem(li));
  }
  return { type: 'list', ordered, items };
}

function parseListItem(li: Element): StructuredBlock[] {
  const blocks: StructuredBlock[] = [];
  // Split list-item children into a leading run sequence (text + inline
  // elements) and any block-level children (nested lists, paragraphs, etc.).
  let pendingRuns: Run[] = [];
  const flush = (): void => {
    if (pendingRuns.length > 0) {
      blocks.push({ type: 'paragraph', runs: pendingRuns });
      pendingRuns = [];
    }
  };
  for (const child of Array.from(li.childNodes)) {
    if (child.nodeType === 3 /* TEXT */) {
      const text = child.textContent ?? '';
      if (text.trim()) pendingRuns.push({ text: text.replace(/\s+/g, ' ') });
      continue;
    }
    if (child.nodeType !== 1) continue;
    const ce = child as Element;
    const tag = ce.tagName.toLowerCase();
    if (tag === 'ul' || tag === 'ol' || tag === 'p' || tag === 'pre' || tag === 'blockquote') {
      flush();
      appendNode(ce, blocks);
    } else {
      pendingRuns.push(...collectRunsFromNode(ce, {}));
    }
  }
  flush();
  if (blocks.length === 0) blocks.push({ type: 'paragraph', runs: [] });
  return blocks;
}

function parseTable(el: Element): StructuredBlock | null {
  const rows: Run[][][] = [];
  // Walk thead/tbody/tfoot transparently; collect <tr> children.
  const trList: Element[] = [];
  const collectTr = (parent: Element): void => {
    for (const child of Array.from(parent.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'tr') trList.push(child);
      else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') collectTr(child);
    }
  };
  collectTr(el);
  for (const tr of trList) {
    const cells: Run[][] = [];
    for (const cell of Array.from(tr.children)) {
      const tag = cell.tagName.toLowerCase();
      if (tag !== 'td' && tag !== 'th') continue;
      cells.push(collectRuns(cell, tag === 'th' ? { bold: true } : {}));
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return null;
  return { type: 'table', rows };
}

function parseImg(el: Element): StructuredBlock {
  const src = el.getAttribute('src') ?? '';
  const alt = el.getAttribute('alt') ?? undefined;
  const widthAttr = el.getAttribute('width');
  const heightAttr = el.getAttribute('height');
  const width = widthAttr ? Number(widthAttr) || undefined : undefined;
  const height = heightAttr ? Number(heightAttr) || undefined : undefined;
  return { type: 'image', src, alt, width, height };
}

/** Collect inline runs from an element, applying inherited formatting. */
function collectRuns(el: Element, base: Partial<Run> = {}): Run[] {
  const runs: Run[] = [];
  for (const child of Array.from(el.childNodes)) {
    runs.push(...collectRunsFromNode(child, base));
  }
  return mergeRuns(runs);
}

function collectRunsFromNode(node: Node, base: Partial<Run>): Run[] {
  if (node.nodeType === 3 /* TEXT */) {
    const text = node.textContent ?? '';
    if (!text) return [];
    return [{ ...base, text: text.replace(/\s+/g, ' ') }];
  }
  if (node.nodeType !== 1) return [];

  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  const next: Partial<Run> = { ...base };

  switch (tag) {
    case 'strong':
    case 'b':
      next.bold = true;
      break;
    case 'em':
    case 'i':
      next.italic = true;
      break;
    case 'u':
      next.underline = true;
      break;
    case 's':
    case 'strike':
    case 'del':
      next.strike = true;
      break;
    case 'code':
      next.code = true;
      break;
    case 'a': {
      const href = el.getAttribute('href');
      if (href) next.link = href;
      break;
    }
    case 'br':
      return [{ ...base, text: '\n' }];
    case 'img': {
      // Inline images: emit alt text as a run; the block-level <img> handler
      // takes care of standalone images.
      const alt = el.getAttribute('alt');
      if (alt) return [{ ...base, italic: true, text: alt }];
      return [];
    }
    default:
      // Treat span/div/etc. transparently.
      break;
  }

  const runs: Run[] = [];
  for (const child of Array.from(el.childNodes)) {
    runs.push(...collectRunsFromNode(child, next));
  }
  return runs;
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
