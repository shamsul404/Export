import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  activeApiKey,
  activeModel,
  clearSettings,
  getSettings,
  redact,
  setSettings,
} from '@/lib/storage/settings';
import { DEFAULT_SETTINGS } from '@/lib/types';

type StoredMap = Record<string, unknown>;

function installFakeStorage(initial: StoredMap = {}): StoredMap {
  const store: StoredMap = { ...initial };
  (globalThis as unknown as { chrome?: unknown }).chrome = {
    storage: {
      local: {
        async get(keys: string | string[] | null): Promise<StoredMap> {
          if (keys == null) return { ...store };
          if (typeof keys === 'string') {
            return keys in store ? { [keys]: store[keys] } : {};
          }
          const out: StoredMap = {};
          for (const k of keys) {
            if (k in store) out[k] = store[k];
          }
          return out;
        },
        async set(items: StoredMap): Promise<void> {
          for (const [k, v] of Object.entries(items)) store[k] = v;
        },
      },
    },
  };
  return store;
}

function uninstallFakeStorage(): void {
  delete (globalThis as unknown as { chrome?: unknown }).chrome;
}

describe('settings storage', () => {
  beforeEach(() => {
    installFakeStorage();
  });
  afterEach(() => {
    uninstallFakeStorage();
  });

  it('returns defaults when storage is empty', async () => {
    const settings = await getSettings();
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });

  it('returns defaults when chrome.storage.local is unavailable', async () => {
    uninstallFakeStorage();
    const settings = await getSettings();
    expect(settings).toEqual(DEFAULT_SETTINGS);
    installFakeStorage();
  });

  it('merges a partial setSettings on top of defaults', async () => {
    const out = await setSettings({
      provider: 'openrouter',
      apiKeys: { openrouter: 'sk-1' },
      models: { openrouter: 'openai/gpt-4o' },
      ai: { enabled: true },
    });
    expect(out.provider).toBe('openrouter');
    expect(out.apiKeys.openrouter).toBe('sk-1');
    expect(out.models.openrouter).toBe('openai/gpt-4o');
    expect(out.ai.enabled).toBe(true);
    // Untouched fields keep defaults.
    expect(out.defaultPreset).toBe('article');
    expect(out.ai.mode).toBe('cleanup');
    // Stored value persists across reads.
    const reread = await getSettings();
    expect(reread.apiKeys.openrouter).toBe('sk-1');
  });

  it('rejects invalid enum values, falling back to defaults', async () => {
    const out = await setSettings({
      provider: 'evil' as never,
      defaultPreset: 'bogus' as never,
      ai: { mode: 'lol' as never },
    });
    expect(out.provider).toBe('none');
    expect(out.defaultPreset).toBe('article');
    expect(out.ai.mode).toBe('cleanup');
  });

  it('clamps temperature and maxInputChars into the documented range', async () => {
    const out = await setSettings({
      ai: { temperature: 5, maxInputChars: 9999999 },
    });
    expect(out.ai.temperature).toBeLessThanOrEqual(1.5);
    expect(out.ai.maxInputChars).toBeLessThanOrEqual(200000);
    const out2 = await setSettings({ ai: { temperature: -2, maxInputChars: 0 } });
    expect(out2.ai.temperature).toBeGreaterThanOrEqual(0);
    expect(out2.ai.maxInputChars).toBeGreaterThanOrEqual(500);
  });

  it('clearSettings restores defaults', async () => {
    await setSettings({ provider: 'grok', apiKeys: { grok: 'k' } });
    await clearSettings();
    const after = await getSettings();
    expect(after).toEqual(DEFAULT_SETTINGS);
  });

  it('activeApiKey and activeModel resolve the configured provider', async () => {
    const settings = await setSettings({
      provider: 'grok',
      apiKeys: { grok: 'xai-secret' },
      models: { grok: 'grok-2-latest' },
    });
    expect(activeApiKey(settings)).toBe('xai-secret');
    expect(activeModel(settings)).toBe('grok-2-latest');
    const off = await setSettings({ provider: 'none' });
    expect(activeApiKey(off)).toBeUndefined();
    expect(activeModel(off)).toBe('');
  });

  it('clears a stored API key when the partial sends an empty string', async () => {
    // Save a key, then send an empty string and confirm the stored key is
    // removed. This is the path the options UI takes when the user clears
    // the masked input field.
    await setSettings({
      provider: 'openrouter',
      apiKeys: { openrouter: 'sk-old' },
    });
    const cleared = await setSettings({ apiKeys: { openrouter: '' } });
    expect(cleared.apiKeys.openrouter).toBeUndefined();
    const reread = await getSettings();
    expect(reread.apiKeys.openrouter).toBeUndefined();
  });

  it('clears a key when the partial sends whitespace only', async () => {
    await setSettings({
      provider: 'grok',
      apiKeys: { grok: 'xai-old' },
    });
    const cleared = await setSettings({ apiKeys: { grok: '   ' } });
    expect(cleared.apiKeys.grok).toBeUndefined();
  });

  it('preserves a stored key when the partial omits the apiKeys entry', async () => {
    await setSettings({
      provider: 'openrouter',
      apiKeys: { openrouter: 'sk-keep' },
    });
    const after = await setSettings({ ai: { enabled: true } });
    expect(after.apiKeys.openrouter).toBe('sk-keep');
  });
});

describe('redact', () => {
  it('replaces every occurrence of the key with a fixed mask', () => {
    expect(redact('Bearer sk-secret\nresponse: sk-secret', 'sk-secret')).toBe(
      'Bearer ***\nresponse: ***',
    );
  });

  it('does not leak the key into output even when input contains it', () => {
    const out = redact('hello sk-leak world sk-leak', 'sk-leak');
    expect(out).not.toContain('sk-leak');
  });

  it('returns the input unchanged when no key is provided', () => {
    expect(redact('hello', undefined)).toBe('hello');
    expect(redact('hello', '')).toBe('hello');
  });
});
