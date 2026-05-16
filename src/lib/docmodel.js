/**
 * Studio Ultimate document model (AST).
 *
 * A small tagged-union shape that sits between the sanitized DOM produced by
 * the existing `prepareHtmlForDocs` pipeline and the docx serializer in
 * `docx-writer.js`. Keeping a model in the middle lets us:
 *
 *   - Run an optional AI cleanup pass on a stable JSON shape.
 *   - Validate input before handing it to the docx writer.
 *   - Add new serializers later (HTML, Markdown) without touching the
 *     extraction code.
 *
 * Block types (each carries a `type` discriminator):
 *   heading          { type, level, runs }
 *   paragraph        { type, runs, style? }
 *   bulletList       { type, ordered, startNumber?, items: [{ runs, sublist? }] }
 *   codeBlock        { type, language, text }
 *   quote            { type, blocks }
 *   table            { type, rows, alignments?, header? }
 *   horizontalRule   { type }
 *   image            { type, src, alt, widthPx?, heightPx? }
 *   mathBlock        { type, tex }
 *
 * Run shape:
 *   { text, bold?, italic?, underline?, strike?, code?, link?, subscript?, superscript?, math? }
 */

// ---- block factories -----------------------------------------------------

export function heading(level, runs) {
  const lvl = Math.max(1, Math.min(6, Math.round(Number(level) || 1)));
  return { type: 'heading', level: lvl, runs: normalizeRunList(runs) };
}

export function paragraph(runs, opts = {}) {
  const block = { type: 'paragraph', runs: normalizeRunList(runs) };
  if (opts && typeof opts.style === 'string' && opts.style) block.style = opts.style;
  return block;
}

export function bulletList({ items, ordered = false, startNumber } = {}) {
  const safeItems = Array.isArray(items) ? items.map(normalizeListItem).filter(Boolean) : [];
  const block = {
    type: 'bulletList',
    ordered: Boolean(ordered),
    items: safeItems,
  };
  if (Number.isFinite(Number(startNumber))) {
    block.startNumber = Math.max(1, Math.floor(Number(startNumber)));
  }
  return block;
}

export function codeBlock(text, lang) {
  return {
    type: 'codeBlock',
    language: typeof lang === 'string' && lang ? lang : '',
    text: String(text == null ? '' : text),
  };
}

export function quote(blocks) {
  return {
    type: 'quote',
    blocks: Array.isArray(blocks) ? blocks.filter(isBlockLike) : [],
  };
}

export function table({ rows, alignments, header } = {}) {
  const safeRows = Array.isArray(rows)
    ? rows.map((row) => (Array.isArray(row) ? row.map(normalizeCell) : []))
    : [];
  const out = { type: 'table', rows: safeRows, header: Boolean(header) };
  if (Array.isArray(alignments)) {
    out.alignments = alignments.map((a) => normalizeAlignment(a));
  }
  return out;
}

export function horizontalRule() {
  return { type: 'horizontalRule' };
}

export function image({ src, alt = '', widthPx, heightPx } = {}) {
  const out = {
    type: 'image',
    src: typeof src === 'string' ? src : '',
    alt: typeof alt === 'string' ? alt : '',
  };
  if (Number.isFinite(Number(widthPx))) out.widthPx = Math.max(1, Math.round(Number(widthPx)));
  if (Number.isFinite(Number(heightPx))) out.heightPx = Math.max(1, Math.round(Number(heightPx)));
  return out;
}

export function mathBlock(tex) {
  return { type: 'mathBlock', tex: String(tex == null ? '' : tex) };
}

// ---- run factory ---------------------------------------------------------

const RUN_MARK_KEYS = ['bold', 'italic', 'underline', 'strike', 'code', 'subscript', 'superscript', 'math'];

export function text(str, marks = {}) {
  const run = { text: String(str == null ? '' : str) };
  if (marks && typeof marks === 'object') {
    for (const key of RUN_MARK_KEYS) {
      if (marks[key]) run[key] = true;
    }
    if (typeof marks.link === 'string' && marks.link) run.link = marks.link;
  }
  return run;
}

// ---- normalization helpers -----------------------------------------------

function normalizeAlignment(value) {
  const v = String(value || '').toLowerCase();
  if (v === 'center' || v === 'right' || v === 'justify') return v;
  return 'left';
}

function normalizeRunList(runs) {
  if (!Array.isArray(runs)) return [];
  const out = [];
  for (const r of runs) {
    if (!r || typeof r !== 'object') continue;
    if (typeof r.text !== 'string') continue;
    out.push(r);
  }
  return out;
}

function normalizeCell(cell) {
  if (!cell || typeof cell !== 'object') return { runs: [] };
  const runs = normalizeRunList(cell.runs);
  const out = { runs };
  if (typeof cell.alignment === 'string') {
    out.alignment = normalizeAlignment(cell.alignment);
  }
  return out;
}

function normalizeListItem(item) {
  if (!item || typeof item !== 'object') return null;
  const out = { runs: normalizeRunList(item.runs) };
  if (item.sublist && isBlockLike(item.sublist) && item.sublist.type === 'bulletList') {
    out.sublist = item.sublist;
  }
  return out;
}

function isBlockLike(b) {
  return b && typeof b === 'object' && typeof b.type === 'string';
}

// ---- merging -------------------------------------------------------------

const MERGEABLE_MARKS = new Set(RUN_MARK_KEYS.concat(['link']));

function runsHaveSameMarks(a, b) {
  for (const key of MERGEABLE_MARKS) {
    if (Boolean(a[key]) !== Boolean(b[key])) return false;
    if (key === 'link') {
      if ((a.link || '') !== (b.link || '')) return false;
    }
  }
  return true;
}

/**
 * Merge adjacent runs with identical marks into a single run with concatenated
 * text. Returns a new array; input is not mutated.
 */
export function mergeAdjacentRuns(runs) {
  if (!Array.isArray(runs)) return [];
  const out = [];
  for (const r of runs) {
    if (!r || typeof r.text !== 'string') continue;
    const last = out[out.length - 1];
    if (last && runsHaveSameMarks(last, r)) {
      last.text = last.text + r.text;
      continue;
    }
    out.push({ ...r });
  }
  return out;
}

// ---- validation ----------------------------------------------------------

const KNOWN_BLOCK_TYPES = new Set([
  'heading',
  'paragraph',
  'bulletList',
  'codeBlock',
  'quote',
  'table',
  'horizontalRule',
  'image',
  'mathBlock',
]);

function fail(path, message) {
  throw new Error(`validateDocument: ${path}: ${message}`);
}

function validateRun(run, path) {
  if (!run || typeof run !== 'object') fail(path, 'run must be an object');
  if (typeof run.text !== 'string') fail(path, 'run.text must be a string');
  for (const key of RUN_MARK_KEYS) {
    if (key in run && typeof run[key] !== 'boolean') {
      fail(`${path}.${key}`, 'mark must be boolean');
    }
  }
  if ('link' in run && run.link != null && typeof run.link !== 'string') {
    fail(`${path}.link`, 'link must be a string');
  }
}

function validateRuns(runs, path) {
  if (!Array.isArray(runs)) fail(path, 'runs must be an array');
  runs.forEach((r, i) => validateRun(r, `${path}[${i}]`));
}

function validateBlock(block, path) {
  if (!block || typeof block !== 'object') fail(path, 'block must be an object');
  if (typeof block.type !== 'string') fail(path, 'block.type must be a string');
  if (!KNOWN_BLOCK_TYPES.has(block.type)) fail(path, `unknown block type: ${block.type}`);

  switch (block.type) {
    case 'heading': {
      const lvl = Number(block.level);
      if (!Number.isInteger(lvl) || lvl < 1 || lvl > 6) {
        fail(`${path}.level`, 'heading.level must be integer 1..6');
      }
      validateRuns(block.runs, `${path}.runs`);
      break;
    }
    case 'paragraph':
      validateRuns(block.runs, `${path}.runs`);
      break;
    case 'bulletList': {
      if (typeof block.ordered !== 'boolean') fail(`${path}.ordered`, 'must be boolean');
      if (!Array.isArray(block.items)) fail(`${path}.items`, 'must be an array');
      block.items.forEach((item, i) => {
        const ip = `${path}.items[${i}]`;
        if (!item || typeof item !== 'object') fail(ip, 'item must be an object');
        validateRuns(item.runs, `${ip}.runs`);
        if (item.sublist != null) {
          if (item.sublist.type !== 'bulletList') {
            fail(`${ip}.sublist`, 'sublist must be a bulletList block');
          }
          validateBlock(item.sublist, `${ip}.sublist`);
        }
      });
      break;
    }
    case 'codeBlock':
      if (typeof block.text !== 'string') fail(`${path}.text`, 'must be a string');
      if (block.language != null && typeof block.language !== 'string') {
        fail(`${path}.language`, 'must be a string');
      }
      break;
    case 'quote':
      if (!Array.isArray(block.blocks)) fail(`${path}.blocks`, 'must be an array');
      block.blocks.forEach((b, i) => validateBlock(b, `${path}.blocks[${i}]`));
      break;
    case 'table': {
      if (!Array.isArray(block.rows)) fail(`${path}.rows`, 'must be an array');
      block.rows.forEach((row, ri) => {
        if (!Array.isArray(row)) fail(`${path}.rows[${ri}]`, 'must be an array');
        row.forEach((cell, ci) => {
          const cp = `${path}.rows[${ri}][${ci}]`;
          if (!cell || typeof cell !== 'object') fail(cp, 'cell must be an object');
          validateRuns(cell.runs, `${cp}.runs`);
          if (cell.alignment != null && typeof cell.alignment !== 'string') {
            fail(`${cp}.alignment`, 'must be a string');
          }
        });
      });
      break;
    }
    case 'horizontalRule':
      break;
    case 'image':
      if (typeof block.src !== 'string') fail(`${path}.src`, 'must be a string');
      if (block.alt != null && typeof block.alt !== 'string') {
        fail(`${path}.alt`, 'must be a string');
      }
      break;
    case 'mathBlock':
      if (typeof block.tex !== 'string') fail(`${path}.tex`, 'must be a string');
      break;
    default:
      fail(path, `unhandled type: ${block.type}`);
  }
}

/**
 * Recursively validates a document `{ blocks: [...] }`. Returns true on
 * success, otherwise throws an Error describing the offending path.
 */
export function validateDocument(doc) {
  if (!doc || typeof doc !== 'object') {
    throw new Error('validateDocument: doc must be an object');
  }
  if (!Array.isArray(doc.blocks)) {
    throw new Error('validateDocument: doc.blocks must be an array');
  }
  doc.blocks.forEach((b, i) => validateBlock(b, `doc.blocks[${i}]`));
  return true;
}

export const __test__ = { runsHaveSameMarks, normalizeAlignment };
