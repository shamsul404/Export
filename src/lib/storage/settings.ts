/**
 * Typed wrapper around `chrome.storage.local` for the extension's settings.
 *
 * Defaults are merged in on every read so older installs (which were on the
 * placeholder `{ defaultPreset }` shape from FEAT-002) continue to work
 * without a migration. API keys are persisted in plain text inside the
 * browser's local storage; they are never logged anywhere by the extension.
 */

import {
  AI_MODES,
  DEFAULT_SETTINGS,
  EXPORT_PRESETS,
  type AIMode,
  type AIProviderSelection,
  type ExportPreset,
  type Settings,
} from '@/lib/types';

const STORAGE_KEY = 'settings';

/**
 * Minimal shape of `chrome.storage.local` we depend on. Defined here so the
 * module can be unit-tested without pulling in `@types/chrome` semantics.
 */
type StorageArea = {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

function getStorageArea(): StorageArea | null {
  // Service-worker / popup / options contexts all expose `chrome.storage.local`.
  // Tests stub `globalThis.chrome` directly.
  const area = (globalThis as unknown as { chrome?: { storage?: { local?: StorageArea } } })
    .chrome?.storage?.local;
  return area ?? null;
}

/**
 * Read the persisted settings, merging defaults so partial / legacy stored
 * objects always produce a fully-populated `Settings`. When storage is
 * unavailable (e.g. inside a unit test that didn't stub it) the defaults are
 * returned unchanged.
 */
export async function getSettings(): Promise<Settings> {
  const area = getStorageArea();
  if (!area) return cloneDefaults();
  let raw: unknown;
  try {
    const result = await area.get(STORAGE_KEY);
    raw = result?.[STORAGE_KEY];
  } catch {
    return cloneDefaults();
  }
  return mergeWithDefaults(raw);
}

/**
 * Persist a partial settings update. Reads the current settings, merges the
 * partial on top, and writes the result back. The full merged object is
 * returned so callers can update local UI state without an extra read.
 */
export async function setSettings(partial: DeepPartial<Settings>): Promise<Settings> {
  const current = await getSettings();
  const next = mergeSettings(current, partial);
  const area = getStorageArea();
  if (area) {
    await area.set({ [STORAGE_KEY]: next });
  }
  return next;
}

/** Reset settings to defaults. Useful for tests and a future "Reset" button. */
export async function clearSettings(): Promise<void> {
  const area = getStorageArea();
  if (!area) return;
  await area.set({ [STORAGE_KEY]: cloneDefaults() });
}

/**
 * Replace any occurrence of `key` in `value` with a fixed mask string.
 *
 * This is the only sanctioned way to include API-key-adjacent strings in a
 * debug log. The mask is short and deterministic so log diffs stay readable.
 */
export function redact(value: string, key: string | undefined): string {
  if (!key) return value;
  if (!value.includes(key)) return value;
  return value.split(key).join('***');
}

/** Resolve the active provider's API key, or undefined when not configured. */
export function activeApiKey(settings: Settings): string | undefined {
  if (settings.provider === 'openrouter') return settings.apiKeys.openrouter;
  if (settings.provider === 'grok') return settings.apiKeys.grok;
  return undefined;
}

/** Resolve the model name for the active provider. */
export function activeModel(settings: Settings): string {
  if (settings.provider === 'openrouter') return settings.models.openrouter;
  if (settings.provider === 'grok') return settings.models.grok;
  return '';
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

function cloneDefaults(): Settings {
  return mergeSettings(DEFAULT_SETTINGS, {});
}

function mergeWithDefaults(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object') return cloneDefaults();
  return mergeSettings(DEFAULT_SETTINGS, raw as DeepPartial<Settings>);
}

function mergeSettings(base: Settings, partial: DeepPartial<Settings>): Settings {
  const out: Settings = {
    provider: pickProvider(partial.provider) ?? base.provider,
    apiKeys: {
      openrouter: mergeApiKey(partial.apiKeys?.openrouter, base.apiKeys.openrouter),
      grok: mergeApiKey(partial.apiKeys?.grok, base.apiKeys.grok),
    },
    models: {
      openrouter:
        typeof partial.models?.openrouter === 'string'
          ? partial.models.openrouter
          : base.models.openrouter,
      grok:
        typeof partial.models?.grok === 'string' && partial.models.grok.trim()
          ? partial.models.grok
          : base.models.grok,
    },
    defaultPreset: pickPreset(partial.defaultPreset) ?? base.defaultPreset,
    ai: {
      enabled:
        typeof partial.ai?.enabled === 'boolean' ? partial.ai.enabled : base.ai.enabled,
      mode: pickMode(partial.ai?.mode) ?? base.ai.mode,
      maxInputChars: clampInt(partial.ai?.maxInputChars, base.ai.maxInputChars, 500, 200000),
      temperature: clampFloat(partial.ai?.temperature, base.ai.temperature, 0, 1.5),
      customSystemPrompt:
        typeof partial.ai?.customSystemPrompt === 'string'
          ? partial.ai.customSystemPrompt
          : base.ai.customSystemPrompt,
    },
    telemetry: false,
  };
  return out;
}

function pickProvider(value: unknown): AIProviderSelection | null {
  if (value === 'none' || value === 'openrouter' || value === 'grok') return value;
  return null;
}

function pickPreset(value: unknown): ExportPreset | null {
  if (typeof value !== 'string') return null;
  return (EXPORT_PRESETS as readonly string[]).includes(value) ? (value as ExportPreset) : null;
}

function pickMode(value: unknown): AIMode | null {
  if (typeof value !== 'string') return null;
  return (AI_MODES as readonly string[]).includes(value) ? (value as AIMode) : null;
}

/**
 * Merge an incoming API-key value with the previously stored value.
 *
 * The options UI explicitly sends `''` when the user clears a key field, so
 * an empty (or whitespace-only) string is treated as "remove this key" and
 * writes `undefined` into the merged result. `undefined` itself means
 * "leave the existing value untouched", which lets callers update other
 * settings without touching the keys.
 */
function mergeApiKey(incoming: unknown, current: string | undefined): string | undefined {
  if (incoming === undefined) return current;
  if (typeof incoming !== 'string') return current;
  const trimmed = incoming.trim();
  return trimmed ? incoming : undefined;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

function clampFloat(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, n));
}
