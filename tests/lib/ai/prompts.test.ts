import { describe, expect, it } from 'vitest';

import { systemPromptForMode } from '@/lib/ai/prompts';
import type { AIMode } from '@/lib/types';

const ALL_MODES: AIMode[] = [
  'cleanup',
  'restructure',
  'summarize',
  'rewrite-formal',
  'rewrite-concise',
];

describe('systemPromptForMode', () => {
  it.each(ALL_MODES)('returns a non-empty prompt for %s', (mode) => {
    const out = systemPromptForMode(mode);
    expect(out.length).toBeGreaterThan(50);
    expect(out).toMatch(/markdown/i);
  });

  it('appends the custom suffix when provided', () => {
    const base = systemPromptForMode('cleanup');
    const customized = systemPromptForMode('cleanup', 'Always output in Spanish.');
    expect(customized.startsWith(base)).toBe(true);
    expect(customized).toContain('Always output in Spanish.');
    expect(customized).toMatch(/Additional instructions:/);
  });

  it('ignores empty custom suffixes', () => {
    expect(systemPromptForMode('cleanup', '   ')).toBe(systemPromptForMode('cleanup'));
  });
});
