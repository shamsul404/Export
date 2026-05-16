import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, EXPORT_PRESETS, AI_MODES } from '@/lib/types';

/**
 * Bootstrap-level checks that catch broken module wiring across the
 * extension. These are deliberately cheap (no fixtures, no async work) and
 * exist to surface a clear failure when a refactor breaks the public surface
 * the popup, options, and background all depend on.
 */
describe('bootstrap', () => {
  it('exposes the canonical export presets', () => {
    expect(EXPORT_PRESETS).toContain('article');
    expect(EXPORT_PRESETS).toContain('report');
    expect(EXPORT_PRESETS).toContain('transcript');
    expect(EXPORT_PRESETS).toContain('code-doc');
  });

  it('exposes the AI mode set used by prompts and the options UI', () => {
    expect(AI_MODES).toContain('cleanup');
    expect(AI_MODES).toContain('restructure');
    expect(AI_MODES).toContain('summarize');
    expect(AI_MODES).toContain('rewrite-formal');
    expect(AI_MODES).toContain('rewrite-concise');
  });

  it('ships defaults that disable AI and keep telemetry off', () => {
    expect(DEFAULT_SETTINGS.provider).toBe('none');
    expect(DEFAULT_SETTINGS.ai.enabled).toBe(false);
    expect(DEFAULT_SETTINGS.telemetry).toBe(false);
    expect(DEFAULT_SETTINGS.apiKeys).toEqual({});
  });
});
