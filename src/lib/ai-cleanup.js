/**
 * Studio Ultimate optional AI cleanup pass.
 *
 * Round-trips a docmodel through a chat-completion provider so the model can
 * fix typos, merge fragmented paragraphs, and promote shouty short lines to
 * headings. The model MUST return JSON with the same docmodel shape; anything
 * else falls back to the original document with a warning.
 *
 * Safety properties:
 *   - The cleaned doc is re-validated through `validateDocument`.
 *   - If the cleaned doc's serialized text length is < 80% of the original,
 *     we treat it as "model dropped content" and fall back to the original.
 *   - Any thrown error is caught and surfaced as `{ doc: original, warning }`.
 *     This function NEVER rejects.
 *
 * The `sendChat(messages, opts)` callback abstracts away how we talk to the
 * provider: in the content script it wraps `chrome.runtime.sendMessage`
 * with `action: 'ai_chat'`; in tests it can be a stub.
 */

import { validateDocument } from './docmodel.js';

export const DEFAULT_SYSTEM_PROMPT = [
  'You are a careful copy editor working on a transcript captured from an AI chat assistant.',
  'You will receive a JSON document model and must return a CORRECTED JSON document model with the SAME shape.',
  '',
  'Document model shape:',
  '  { "blocks": [Block, ...] }',
  '  Block.type: "heading" | "paragraph" | "bulletList" | "codeBlock" | "quote" | "table" | "horizontalRule" | "image" | "mathBlock"',
  '  Run shape: { "text": string, "bold"?: boolean, "italic"?: boolean, "underline"?: boolean, "strike"?: boolean, "code"?: boolean, "link"?: string, "subscript"?: boolean, "superscript"?: boolean, "math"?: boolean }',
  '',
  'Rules you MUST follow:',
  '  1. Return ONLY the JSON object. No prose. No markdown fences. No commentary.',
  '  2. Do NOT invent any new factual content. Do not add information that was not in the input.',
  '  3. Do NOT drop content. Every input block must be represented in the output (possibly merged with an adjacent block, but never silently removed).',
  '  4. Allowed edits: fix obvious typos and grammatical errors; merge fragmented paragraphs that were broken by streaming; promote a clearly heading-like short line to a heading when context makes it obvious.',
  '  5. Preserve the original block order.',
  '  6. Preserve all hyperlinks (Run.link), code blocks (Block.codeBlock), tables, lists, math blocks, and images verbatim.',
  '  7. Output must validate as a docmodel: every Block has a string "type", every Run has a string "text".',
].join('\n');

const FENCE_RE = /^\s*```(?:json|JSON)?\s*\n([\s\S]*?)\n\s*```\s*$/;

/**
 * @param {object} args
 * @param {{blocks: Array}} args.doc                       Original docmodel.
 * @param {(messages: Array, opts: object) => Promise<{content: string}>} args.sendChat
 * @param {AbortSignal} [args.signal]
 * @param {object} [args.settings]                         settings.postProcess.{systemPrompt, temperature, maxOutputTokens}
 * @returns {Promise<{ doc: object, warning?: string }>}
 */
export async function aiCleanup({ doc, sendChat, signal, settings } = {}) {
  if (!doc || !Array.isArray(doc.blocks)) {
    return { doc: { blocks: [] }, warning: 'invalid input doc' };
  }
  if (typeof sendChat !== 'function') {
    return { doc, warning: 'sendChat is not callable' };
  }

  const postProcess = (settings && settings.postProcess) || {};
  const systemPrompt = (typeof postProcess.systemPrompt === 'string' && postProcess.systemPrompt.trim())
    ? postProcess.systemPrompt
    : DEFAULT_SYSTEM_PROMPT;
  const temperature = Number.isFinite(Number(postProcess.temperature)) ? Number(postProcess.temperature) : 0.2;
  const maxTokens = Number.isFinite(Number(postProcess.maxOutputTokens)) ? Number(postProcess.maxOutputTokens) : 8000;

  let originalJson;
  try {
    originalJson = JSON.stringify(doc);
  } catch (err) {
    return { doc, warning: `serialize failed: ${err?.message || err}` };
  }
  const originalLen = textLengthOf(doc);

  const messages = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: [
        'Edit the following document model per the rules above and return ONLY the corrected JSON object.',
        '',
        '<<<JSON',
        originalJson,
        'JSON>>>',
      ].join('\n'),
    },
  ];

  let response;
  try {
    response = await sendChat(messages, { temperature, maxTokens, signal });
  } catch (err) {
    return { doc, warning: `chat failed: ${err?.message || err}` };
  }

  const raw = response && typeof response.content === 'string' ? response.content : '';
  if (!raw.trim()) {
    return { doc, warning: 'empty model response' };
  }

  const stripped = stripFences(raw);
  let parsed;
  try {
    parsed = JSON.parse(stripped);
  } catch (err) {
    return { doc, warning: `model output is not JSON: ${err?.message || err}` };
  }

  try {
    validateDocument(parsed);
  } catch (err) {
    return { doc, warning: `model output failed validation: ${err?.message || err}` };
  }

  const newLen = textLengthOf(parsed);
  if (originalLen > 0 && newLen < originalLen * 0.8) {
    return {
      doc,
      warning: `model dropped content (orig=${originalLen}, new=${newLen})`,
    };
  }

  return { doc: parsed };
}

// ---- helpers -------------------------------------------------------------

function stripFences(text) {
  const m = String(text || '').match(FENCE_RE);
  if (m) return m[1].trim();
  return String(text || '').trim();
}

function textLengthOf(doc) {
  let total = 0;
  for (const block of doc.blocks || []) {
    total += blockTextLen(block);
  }
  return total;
}

function blockTextLen(block) {
  if (!block || typeof block !== 'object') return 0;
  switch (block.type) {
    case 'heading':
    case 'paragraph':
      return runsLen(block.runs);
    case 'bulletList':
      return (block.items || []).reduce((acc, item) => {
        const r = runsLen(item.runs);
        const sub = item.sublist ? blockTextLen(item.sublist) : 0;
        return acc + r + sub;
      }, 0);
    case 'codeBlock':
      return (block.text || '').length;
    case 'quote':
      return (block.blocks || []).reduce((acc, b) => acc + blockTextLen(b), 0);
    case 'table':
      return (block.rows || []).reduce(
        (acc, row) => acc + row.reduce((a, c) => a + runsLen(c?.runs), 0),
        0,
      );
    case 'mathBlock':
      return (block.tex || '').length;
    case 'image':
      return (block.alt || '').length;
    case 'horizontalRule':
      return 0;
    default:
      return 0;
  }
}

function runsLen(runs) {
  if (!Array.isArray(runs)) return 0;
  let n = 0;
  for (const r of runs) if (r && typeof r.text === 'string') n += r.text.length;
  return n;
}

export const __test__ = { stripFences, textLengthOf };
