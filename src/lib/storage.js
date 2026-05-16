/**
 * Studio Ultimate settings storage.
 *
 * One canonical chrome.storage.local key, `studioAiSettings`, holds the entire
 * settings object. This module is the only place that reads/writes that key.
 *
 * API key obfuscation is anti-shoulder-surfing only. We XOR the bytes against
 * a fixed string and base64 the result so a casual observer poking at
 * chrome.storage.local in DevTools does not see the literal key. Anyone with
 * access to the extension's source code can trivially reverse it. This is
 * NOT real encryption.
 */

const SETTINGS_KEY = 'studioAiSettings';
const OBFUSCATION_SECRET = 'studio-ultimate-v6';

const DEFAULT_POST_PROCESS_PROMPT =
  'You are an editor cleaning up a transcript or note. Preserve the speaker\'s meaning and structure. Fix obvious typos and dictation artifacts. Do not add new information. Return clean Markdown.';

function defaultSettings() {
  return {
    providers: {
      openrouter: { enabled: true, models: [], keys: [] },
      groq: { enabled: true, models: [], keys: [] },
    },
    defaultProvider: 'openrouter',
    rotation: {
      strategy: 'round_robin',
      cooldownMs: 60_000,
      maxRetriesPerCall: 4,
    },
    postProcess: {
      enabled: false,
      systemPrompt: DEFAULT_POST_PROCESS_PROMPT,
      temperature: 0.2,
      maxOutputTokens: 8000,
    },
    exportFormat: 'docx',
  };
}

// ---- obfuscation ---------------------------------------------------------

function utf8Encode(str) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
  // Service worker / browser always has TextEncoder; this branch keeps Node test ergonomics.
  const bytes = [];
  for (let i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i) & 0xff);
  return Uint8Array.from(bytes);
}

function utf8Decode(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function bytesToBase64(bytes) {
  if (typeof btoa === 'function') {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  // Node fallback (smoke test only)
  return Buffer.from(bytes).toString('base64');
}

function base64ToBytes(b64) {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/**
 * XOR each byte of `plain` with rotating bytes of OBFUSCATION_SECRET, then
 * base64 the result. Anti-shoulder-surfing only; NOT real encryption.
 */
export function obfuscate(plain) {
  if (plain == null) return '';
  const data = utf8Encode(String(plain));
  const key = utf8Encode(OBFUSCATION_SECRET);
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ key[i % key.length];
  }
  return bytesToBase64(out);
}

/** Inverse of obfuscate. */
export function deobfuscate(stored) {
  if (!stored) return '';
  let bytes;
  try {
    bytes = base64ToBytes(String(stored));
  } catch (_) {
    return '';
  }
  const key = utf8Encode(OBFUSCATION_SECRET);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i] ^ key[i % key.length];
  }
  return utf8Decode(out);
}

/**
 * Display mask for an API key. Returns `<first3>...<last4>` or `'***'` if
 * the input is too short to safely show any characters.
 */
export function maskKey(plain) {
  const s = String(plain || '');
  if (s.length < 8) return '***';
  return `${s.slice(0, 3)}...${s.slice(-4)}`;
}

// ---- low-level storage ---------------------------------------------------

function getRawStorage() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([SETTINGS_KEY], (result) => {
        resolve((result && result[SETTINGS_KEY]) || null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

function setRawStorage(value) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set({ [SETTINGS_KEY]: value }, () => resolve());
    } catch (_) {
      resolve();
    }
  });
}

// ---- merging / validation ------------------------------------------------

function isPlainObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

const ALLOWED_TOP_LEVEL = new Set([
  'providers',
  'defaultProvider',
  'rotation',
  'postProcess',
  'exportFormat',
]);

const ALLOWED_PROVIDERS = new Set(['openrouter', 'groq']);
const ALLOWED_PROVIDER_FIELDS = new Set(['enabled', 'models', 'keys']);
const ALLOWED_ROTATION_FIELDS = new Set(['strategy', 'cooldownMs', 'maxRetriesPerCall']);
const ALLOWED_POSTPROCESS_FIELDS = new Set([
  'enabled',
  'systemPrompt',
  'temperature',
  'maxOutputTokens',
]);

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback: not used in extension runtime; only for Node smoke environments.
  return 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function ensureModelShape(model) {
  if (!isPlainObject(model)) return null;
  const id = typeof model.id === 'string' && model.id ? model.id : newId();
  const name = typeof model.name === 'string' ? model.name.trim() : '';
  if (!name) return null;
  const out = { id, name };
  if (typeof model.label === 'string') out.label = model.label;
  return out;
}

/**
 * Normalize a key entry into the canonical `{id, label, value, _obf:true}`
 * stored shape.
 *
 * If `value` is plaintext (no _obf flag), obfuscate it. If the entry already
 * came from storage with `value` already obfuscated and marked `_obf:true`,
 * leave it as-is. If the entry has no `value` field at all, return null so
 * the caller (mergeProvider) can decide whether to preserve an existing entry
 * by id.
 */
function ensureKeyShape(key) {
  if (!isPlainObject(key)) return null;
  const id = typeof key.id === 'string' && key.id ? key.id : newId();
  const label = typeof key.label === 'string' && key.label ? key.label : 'main';
  const rawValue = key.value;
  if (typeof rawValue !== 'string' || !rawValue) return null;
  const value = key._obf ? rawValue : obfuscate(rawValue);
  return { id, label, value, _obf: true };
}

/**
 * Merge a patch onto an existing provider record.
 *
 * Special handling for the `keys` array: the options UI shows masked keys
 * and only sends back the plaintext `value` for keys the user actually
 * retyped. For unchanged keys it sends `{id, label}` with `value` omitted.
 * In that case we look up the existing key by id and preserve its
 * obfuscated value verbatim (including its `_obf:true` flag), only
 * updating the `label` from the patch. This lets the UI round-trip the
 * full keys list without forcing the user to retype every value to keep it.
 */
function mergeProvider(existing, patch) {
  const base = existing || { enabled: true, models: [], keys: [] };
  const out = { ...base };
  const existingKeys = Array.isArray(base.keys) ? base.keys : [];
  for (const [k, v] of Object.entries(patch)) {
    if (!ALLOWED_PROVIDER_FIELDS.has(k)) continue;
    if (k === 'models') {
      if (!Array.isArray(v)) continue;
      out.models = v.map(ensureModelShape).filter(Boolean);
    } else if (k === 'keys') {
      if (!Array.isArray(v)) continue;
      const merged = [];
      for (const entry of v) {
        if (!isPlainObject(entry)) continue;
        const hasValue = typeof entry.value === 'string' && entry.value.length > 0;
        if (hasValue) {
          const shaped = ensureKeyShape(entry);
          if (shaped) merged.push(shaped);
          continue;
        }
        // No new value supplied. Preserve existing entry by id if we can.
        if (typeof entry.id === 'string' && entry.id) {
          const prior = existingKeys.find((e) => e && e.id === entry.id);
          if (prior && typeof prior.value === 'string' && prior.value) {
            const label = typeof entry.label === 'string' && entry.label ? entry.label : prior.label;
            merged.push({ id: prior.id, label, value: prior.value, _obf: true });
          }
        }
        // Otherwise drop this entry (no id, no value).
      }
      out.keys = merged;
    } else if (k === 'enabled') {
      out.enabled = Boolean(v);
    }
  }
  if (!Array.isArray(out.models)) out.models = [];
  if (!Array.isArray(out.keys)) out.keys = [];
  return out;
}

function mergeRotation(existing, patch) {
  const base = existing || defaultSettings().rotation;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (!ALLOWED_ROTATION_FIELDS.has(k)) continue;
    if (k === 'cooldownMs' || k === 'maxRetriesPerCall') {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) out[k] = n;
    } else if (k === 'strategy' && typeof v === 'string') {
      out.strategy = v;
    }
  }
  return out;
}

function mergePostProcess(existing, patch) {
  const base = existing || defaultSettings().postProcess;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (!ALLOWED_POSTPROCESS_FIELDS.has(k)) continue;
    if (k === 'enabled') out.enabled = Boolean(v);
    else if (k === 'systemPrompt' && typeof v === 'string') out.systemPrompt = v;
    else if (k === 'temperature') {
      const n = Number(v);
      if (Number.isFinite(n)) out.temperature = n;
    } else if (k === 'maxOutputTokens') {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) out.maxOutputTokens = Math.floor(n);
    }
  }
  return out;
}

function deepMerge(current, patch) {
  const merged = { ...defaultSettings(), ...current };
  if (!isPlainObject(patch)) return merged;

  for (const [k, v] of Object.entries(patch)) {
    if (!ALLOWED_TOP_LEVEL.has(k)) continue; // ignore prototype pollution / unknown fields
    if (k === 'providers') {
      if (!isPlainObject(v)) continue;
      merged.providers = { ...merged.providers };
      for (const [pName, pPatch] of Object.entries(v)) {
        if (!ALLOWED_PROVIDERS.has(pName)) continue;
        if (!isPlainObject(pPatch)) continue;
        merged.providers[pName] = mergeProvider(merged.providers[pName], pPatch);
      }
    } else if (k === 'rotation') {
      if (isPlainObject(v)) merged.rotation = mergeRotation(merged.rotation, v);
    } else if (k === 'postProcess') {
      if (isPlainObject(v)) merged.postProcess = mergePostProcess(merged.postProcess, v);
    } else if (k === 'defaultProvider') {
      if (typeof v === 'string' && ALLOWED_PROVIDERS.has(v)) merged.defaultProvider = v;
    } else if (k === 'exportFormat') {
      if (typeof v === 'string') merged.exportFormat = v;
    }
  }
  return merged;
}

// ---- public API ----------------------------------------------------------

/**
 * Returns the full settings object (with key.value strings still obfuscated).
 * Use `getDecodedKeys` to get plaintext keys for outbound HTTP requests, and
 * `getSettingsForUi` to send a masked view to the popup.
 */
export async function getSettings() {
  const stored = await getRawStorage();
  return deepMerge(stored || {}, {});
}

/**
 * Deep-merges `patch` into stored settings and persists the result. Any key
 * `value` that is not already flagged `_obf:true` is obfuscated before writing.
 */
export async function setSettings(patch) {
  const current = (await getRawStorage()) || {};
  const merged = deepMerge(current, patch || {});
  await setRawStorage(merged);
  return merged;
}

/**
 * UI-safe view: keys are masked (no plaintext, no obfuscated blob), and we
 * include `hasAnyKey` flags so the popup can render state without leaking
 * key contents.
 */
export async function getSettingsForUi() {
  const settings = await getSettings();
  const result = {
    ...settings,
    providers: {},
    hasAnyKey: { openrouter: false, groq: false },
  };
  for (const [pName, p] of Object.entries(settings.providers || {})) {
    const maskedKeys = (p.keys || []).map((k) => ({
      id: k.id,
      label: k.label,
      value: maskKey(deobfuscate(k.value)),
    }));
    result.providers[pName] = {
      enabled: !!p.enabled,
      models: (p.models || []).map((m) => ({ ...m })),
      keys: maskedKeys,
    };
    if (pName === 'openrouter' || pName === 'groq') {
      result.hasAnyKey[pName] = maskedKeys.length > 0;
    }
  }
  return result;
}

/**
 * Returns the keys array for a given provider with each `value` deobfuscated
 * (plaintext). Background-only; never send the result to popup or content.
 */
export async function getDecodedKeys(provider) {
  const settings = await getSettings();
  const p = settings.providers?.[provider];
  if (!p || !Array.isArray(p.keys)) return [];
  return p.keys.map((k) => ({
    id: k.id,
    label: k.label,
    value: deobfuscate(k.value),
  }));
}

export const __internals__ = {
  SETTINGS_KEY,
  defaultSettings,
  deepMerge,
};
