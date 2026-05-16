import { describe, expect, it } from 'vitest';

import { getProvider } from '@/lib/ai/factory';
import { GrokClient } from '@/lib/ai/grok';
import { OpenRouterClient } from '@/lib/ai/openrouter';
import { DEFAULT_SETTINGS, type Settings } from '@/lib/types';

function settings(overrides: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

describe('getProvider', () => {
  it('returns null when provider is none', () => {
    expect(getProvider(settings())).toBeNull();
  });

  it('returns null when key is missing', () => {
    expect(
      getProvider(settings({ provider: 'openrouter', apiKeys: {} })),
    ).toBeNull();
    expect(getProvider(settings({ provider: 'grok', apiKeys: {} }))).toBeNull();
  });

  it('returns an OpenRouterClient when provider=openrouter and key set', () => {
    const provider = getProvider(
      settings({ provider: 'openrouter', apiKeys: { openrouter: 'sk-1' } }),
    );
    expect(provider).toBeInstanceOf(OpenRouterClient);
    expect(provider?.id).toBe('openrouter');
  });

  it('returns a GrokClient when provider=grok and key set', () => {
    const provider = getProvider(
      settings({ provider: 'grok', apiKeys: { grok: 'xai-1' } }),
    );
    expect(provider).toBeInstanceOf(GrokClient);
    expect(provider?.id).toBe('grok');
  });
});
