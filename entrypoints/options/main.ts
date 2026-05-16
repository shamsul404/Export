import { GrokClient } from '@/lib/ai/grok';
import { OpenRouterClient } from '@/lib/ai/openrouter';
import { AIError, type AIModelInfo, type AIProvider } from '@/lib/ai/provider';
import { getSettings, setSettings } from '@/lib/storage/settings';
import {
  AI_MODES,
  EXPORT_PRESETS,
  type AIMode,
  type AIProviderId,
  type AIProviderSelection,
  type ExportPreset,
  type Settings,
} from '@/lib/types';

let snapshot: Settings | null = null;
const modelLists: Record<AIProviderId, AIModelInfo[]> = {
  openrouter: [],
  grok: [],
};

function $(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function input<T extends HTMLElement = HTMLInputElement>(id: string): T | null {
  const el = $(id);
  return el as T | null;
}

function radioValue(name: string): string | null {
  const checked = document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`);
  return checked?.value ?? null;
}

function setRadio(name: string, value: string): void {
  const target = document.querySelector<HTMLInputElement>(
    `input[name="${name}"][value="${value}"]`,
  );
  if (target) target.checked = true;
}

function setProviderSectionsVisibility(provider: AIProviderSelection): void {
  for (const id of ['openrouter', 'grok'] as const) {
    const section = document.querySelector<HTMLElement>(`[data-provider-section="${id}"]`);
    if (section) section.hidden = provider !== id;
  }
}

function applySettings(settings: Settings): void {
  setRadio('provider', settings.provider);
  setProviderSectionsVisibility(settings.provider);
  setRadio('defaultPreset', settings.defaultPreset);
  setRadio('aiMode', settings.ai.mode);

  const orKey = input<HTMLInputElement>('openrouter-key');
  if (orKey) orKey.value = settings.apiKeys.openrouter ?? '';
  const grokKey = input<HTMLInputElement>('grok-key');
  if (grokKey) grokKey.value = settings.apiKeys.grok ?? '';

  const orModelOverride = input<HTMLInputElement>('openrouter-model-override');
  if (orModelOverride) orModelOverride.value = settings.models.openrouter;
  const grokModelOverride = input<HTMLInputElement>('grok-model-override');
  if (grokModelOverride) grokModelOverride.value = settings.models.grok;

  const aiEnabled = input<HTMLInputElement>('ai-enabled');
  if (aiEnabled) aiEnabled.checked = settings.ai.enabled;

  const aiMax = input<HTMLInputElement>('ai-max-input');
  if (aiMax) aiMax.value = String(settings.ai.maxInputChars);

  const aiTemp = input<HTMLInputElement>('ai-temp');
  if (aiTemp) {
    aiTemp.value = String(settings.ai.temperature);
    syncTempOutput(settings.ai.temperature);
  }

  const aiCustom = input<HTMLTextAreaElement>('ai-custom-prompt');
  if (aiCustom) aiCustom.value = settings.ai.customSystemPrompt ?? '';
}

function syncTempOutput(value: number): void {
  const out = $('ai-temp-output');
  if (out) out.textContent = value.toFixed(2);
}

function bindToggles(): void {
  for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('.options__toggle'))) {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.toggleFor;
      if (!targetId) return;
      const target = input<HTMLInputElement>(targetId);
      if (!target) return;
      const showing = target.type === 'text';
      target.type = showing ? 'password' : 'text';
      btn.textContent = showing ? 'Show' : 'Hide';
      btn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    });
  }
}

function bindProviderRadios(): void {
  for (const radio of Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="provider"]'),
  )) {
    radio.addEventListener('change', () => {
      const value = radioValue('provider') as AIProviderSelection | null;
      if (value) setProviderSectionsVisibility(value);
    });
  }
}

function bindTempSlider(): void {
  const aiTemp = input<HTMLInputElement>('ai-temp');
  if (!aiTemp) return;
  aiTemp.addEventListener('input', () => {
    const value = Number(aiTemp.value);
    if (Number.isFinite(value)) syncTempOutput(value);
  });
}

function setStatus(provider: AIProviderId, message: string, kind: 'info' | 'error' | 'success'): void {
  const el = document.querySelector<HTMLElement>(`[data-status-for="${provider}"]`);
  if (!el) return;
  el.textContent = message;
  el.dataset.kind = kind;
}

function clearStatus(provider: AIProviderId): void {
  const el = document.querySelector<HTMLElement>(`[data-status-for="${provider}"]`);
  if (!el) return;
  el.textContent = '';
  delete el.dataset.kind;
}

function makeProviderForRefresh(id: AIProviderId, key: string): AIProvider | null {
  if (!key) return null;
  if (id === 'openrouter') return new OpenRouterClient({ apiKey: key });
  return new GrokClient({ apiKey: key });
}

async function refreshModels(provider: AIProviderId): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>(
    `[data-refresh-for="${provider}"]`,
  );
  const keyInput = input<HTMLInputElement>(`${provider}-key`);
  const select = input<HTMLSelectElement>(`${provider}-model`);
  if (!keyInput || !select) return;
  const key = keyInput.value.trim();
  if (!key) {
    setStatus(provider, 'Enter an API key first.', 'error');
    return;
  }
  if (button) button.disabled = true;
  setStatus(provider, 'Loading models…', 'info');
  try {
    const client = makeProviderForRefresh(provider, key);
    if (!client) {
      setStatus(provider, 'Could not initialize provider.', 'error');
      return;
    }
    const models = await client.listModels();
    modelLists[provider] = models;
    populateModelSelect(provider, models);
    setStatus(provider, `Loaded ${models.length} model${models.length === 1 ? '' : 's'}.`, 'success');
  } catch (err) {
    if (err instanceof AIError) {
      setStatus(provider, friendlyAiError(err), 'error');
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus(provider, msg, 'error');
    }
  } finally {
    if (button) button.disabled = false;
  }
}

function friendlyAiError(err: AIError): string {
  switch (err.kind) {
    case 'auth':
      return 'Authentication failed. Check the API key.';
    case 'rate_limit':
      return 'Rate limit hit. Wait a moment and try again.';
    case 'aborted':
      return 'Request was cancelled.';
    case 'network':
      return 'Network error reaching the provider.';
    case 'bad_response':
      return err.message;
  }
}

function populateModelSelect(provider: AIProviderId, models: AIModelInfo[]): void {
  const select = input<HTMLSelectElement>(`${provider}-model`);
  if (!select) return;
  select.innerHTML = '';
  if (models.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No models found';
    select.appendChild(opt);
    return;
  }
  for (const model of models) {
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = model.name;
    select.appendChild(opt);
  }
  // Pre-select the model already saved in settings, if it's present in the list.
  const current = snapshot?.models[provider];
  if (current && models.some((m) => m.id === current)) {
    select.value = current;
  }
}

function bindRefreshButtons(): void {
  for (const btn of Array.from(
    document.querySelectorAll<HTMLButtonElement>('.options__refresh'),
  )) {
    const provider = btn.dataset.refreshFor as AIProviderId | undefined;
    if (!provider) continue;
    btn.addEventListener('click', () => {
      void refreshModels(provider);
    });
  }
}

function setKeyError(provider: AIProviderId, message: string | null): void {
  const errEl = document.getElementById(`${provider}-key-error`);
  if (!errEl) return;
  if (!message) {
    errEl.textContent = '';
    errEl.hidden = true;
    return;
  }
  errEl.textContent = message;
  errEl.hidden = false;
}

function readForm(): { ok: true; settings: Parameters<typeof setSettings>[0] } | { ok: false; error: string } {
  const provider = (radioValue('provider') ?? 'none') as AIProviderSelection;
  const defaultPreset = (radioValue('defaultPreset') ?? 'article') as ExportPreset;
  if (!(EXPORT_PRESETS as readonly string[]).includes(defaultPreset)) {
    return { ok: false, error: 'Invalid preset.' };
  }
  const aiMode = (radioValue('aiMode') ?? 'cleanup') as AIMode;
  if (!(AI_MODES as readonly string[]).includes(aiMode)) {
    return { ok: false, error: 'Invalid AI mode.' };
  }

  const orKey = input<HTMLInputElement>('openrouter-key')?.value.trim() ?? '';
  const grokKey = input<HTMLInputElement>('grok-key')?.value.trim() ?? '';

  // Validate: a key is required when the provider is selected.
  setKeyError('openrouter', null);
  setKeyError('grok', null);
  if (provider === 'openrouter' && !orKey) {
    setKeyError('openrouter', 'An OpenRouter API key is required when this provider is selected.');
    return { ok: false, error: 'API key required.' };
  }
  if (provider === 'grok' && !grokKey) {
    setKeyError('grok', 'An xAI Grok API key is required when this provider is selected.');
    return { ok: false, error: 'API key required.' };
  }

  const orModel =
    input<HTMLInputElement>('openrouter-model-override')?.value.trim() ||
    input<HTMLSelectElement>('openrouter-model')?.value ||
    '';
  const grokModel =
    input<HTMLInputElement>('grok-model-override')?.value.trim() ||
    input<HTMLSelectElement>('grok-model')?.value ||
    snapshot?.models.grok ||
    'grok-2-latest';

  const aiEnabled = input<HTMLInputElement>('ai-enabled')?.checked ?? false;
  const aiMaxRaw = input<HTMLInputElement>('ai-max-input')?.value ?? '';
  const aiMax = Number(aiMaxRaw);
  const aiTempRaw = input<HTMLInputElement>('ai-temp')?.value ?? '';
  const aiTemp = Number(aiTempRaw);
  const aiCustom = input<HTMLTextAreaElement>('ai-custom-prompt')?.value ?? '';

  return {
    ok: true,
    settings: {
      provider,
      // Send the literal empty string when a field is cleared so that
      // `mergeSettings` writes through the removal. Sending `undefined`
      // would be treated as "no change" and the previously stored key
      // would persist.
      apiKeys: {
        openrouter: orKey,
        grok: grokKey,
      },
      models: {
        openrouter: orModel,
        grok: grokModel || 'grok-2-latest',
      },
      defaultPreset,
      ai: {
        enabled: aiEnabled,
        mode: aiMode,
        maxInputChars: Number.isFinite(aiMax) ? aiMax : 12000,
        temperature: Number.isFinite(aiTemp) ? aiTemp : 0.3,
        customSystemPrompt: aiCustom.trim() ? aiCustom : undefined,
      },
    },
  };
}

function showToast(message: string, kind: 'success' | 'error'): void {
  const toast = $('save-toast');
  if (!toast) return;
  toast.textContent = message;
  toast.dataset.kind = kind;
  if (kind === 'success') {
    setTimeout(() => {
      if (toast.textContent === message) {
        toast.textContent = '';
        delete toast.dataset.kind;
      }
    }, 2500);
  }
}

async function handleSubmit(event: Event): Promise<void> {
  event.preventDefault();
  const result = readForm();
  if (!result.ok) {
    showToast(result.error, 'error');
    return;
  }
  try {
    snapshot = await setSettings(result.settings);
    // Re-apply so the dropdowns and radios reflect canonical values.
    applySettings(snapshot);
    showToast('Settings saved', 'success');
    clearStatus('openrouter');
    clearStatus('grok');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showToast(`Save failed: ${message}`, 'error');
  }
}

async function init(): Promise<void> {
  bindToggles();
  bindProviderRadios();
  bindTempSlider();
  bindRefreshButtons();

  try {
    snapshot = await getSettings();
    applySettings(snapshot);
    // Seed dropdowns with the persisted model id so the user sees something
    // before they hit "Refresh models".
    seedSelectFromModel('openrouter', snapshot.models.openrouter);
    seedSelectFromModel('grok', snapshot.models.grok);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showToast(`Failed to load settings: ${message}`, 'error');
  }

  const form = $('settings-form');
  if (form) form.addEventListener('submit', (e) => void handleSubmit(e));

  const title = $('options-title');
  if (title) title.focus({ preventScroll: true });
}

function seedSelectFromModel(provider: AIProviderId, modelId: string): void {
  if (!modelId) return;
  const select = input<HTMLSelectElement>(`${provider}-model`);
  if (!select) return;
  if (select.options.length === 0) {
    const opt = document.createElement('option');
    opt.value = modelId;
    opt.textContent = modelId;
    select.appendChild(opt);
    select.value = modelId;
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void init());
} else {
  void init();
}

export {};
