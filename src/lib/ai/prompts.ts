/**
 * System prompts per AI mode.
 *
 * Kept in a separate module so the pipeline stays focused on orchestration
 * and the prompts can be tweaked / unit-tested independently.
 */

import type { AIMode } from '@/lib/types';

const COMMON_INSTRUCTIONS = [
  'You receive a Markdown document extracted from a web page.',
  'You output GFM Markdown only. Do not wrap the document in code fences.',
  'Preserve all hyperlinks. Preserve code blocks verbatim, including their language hints.',
  'Do not invent facts, citations, or quotations.',
  'Do not include preamble, sign-offs, or commentary outside the document body.',
].join(' ');

const MODE_PROMPTS: Record<AIMode, string> = {
  cleanup: [
    COMMON_INSTRUCTIONS,
    'Fix obvious OCR or scrape artifacts (broken hyphenation, stray nav text, duplicated headings).',
    'Normalize heading levels so the document has a single H1 followed by a logical hierarchy.',
    'Preserve the original meaning, tone, and length.',
  ].join(' '),
  restructure: [
    COMMON_INSTRUCTIONS,
    'Reorganize the content into a clean H1 / H2 / H3 hierarchy.',
    'Begin with a 2-3 sentence executive summary under the original title.',
    'Group related paragraphs under thematic subheadings; remove duplicate or repetitive material.',
    'Preserve all factual content and citations.',
  ].join(' '),
  summarize: [
    COMMON_INSTRUCTIONS,
    'Produce a faithful summary of approximately 30% of the original length.',
    'Lead with a single H1 (the original title) and a 1-2 sentence overview.',
    'Use H2 sections for the main themes. Preserve the most important hyperlinks as inline citations.',
  ].join(' '),
  'rewrite-formal': [
    COMMON_INSTRUCTIONS,
    'Rewrite in a formal, professional register suitable for a business report.',
    'Replace contractions, slang, and casual asides with neutral phrasing.',
    'Preserve all facts, figures, and links; do not change section structure.',
  ].join(' '),
  'rewrite-concise': [
    COMMON_INSTRUCTIONS,
    'Rewrite the document to be roughly 60% of its current length without losing key facts.',
    'Tighten sentences, remove filler, and merge redundant paragraphs.',
    'Preserve all hyperlinks, code blocks, and section structure.',
  ].join(' '),
};

export function systemPromptForMode(mode: AIMode, customSuffix?: string): string {
  const base = MODE_PROMPTS[mode];
  const trimmed = customSuffix?.trim();
  if (trimmed) return `${base}\n\nAdditional instructions:\n${trimmed}`;
  return base;
}
