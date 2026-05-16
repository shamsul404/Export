/**
 * Studio Ultimate Options page entry point.
 *
 * Owns the full configuration UI (provider tabs, models, keys, rotation,
 * AI cleanup defaults, diagnostics). Pure DOM, no framework.
 */

import {
  $, $$, debounce, escapeHtml,
  readSettings, writeSettings, resetSettings, sendMessage,
} from '../lib/ui-settings.js';
import { DEFAULT_SYSTEM_PROMPT } from '../lib/ai-cleanup.js';

const PROVIDERS = ['openrouter', 'groq'];
const PROVIDER_PREFIX = { openrouter: 'or', groq: 'gq' };
const PROVIDER_LABEL = { openrouter: 'OpenRouter', groq: 'Groq' };

const SAVE_DEBOUNCE_MS = 250;

// In-memory state for the page. The masked settings view from background is
// rendered into the DOM, but the keys typed by the user are tracked locally
// in `state.providers[name].pendingKeys[id].value` so we can submit them on
// save without requiring the masked value to round-trip.
const state = {
  settings: null,
  providers: {
    openrouter: { rows: [] },
    groq: { rows: [] },
  },
};

// Each "row" stores both UI state and the local plaintext typed by the user
// (if any).
function makeKeyRow({ id, label, mask, plaintext }) {
  return {
    id: id || newId(),
    label: label || 'main',
    mask: mask || '',
    plaintext: typeof plaintext === 'string' ? plaintext : '',
    isNew: !id,
  };
}

function makeModelRow({ id, name, label }) {
  return {
    id: id || newId(),
    name: name || '',
    label: label || '',
  };
}

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// ---- Toast ---------------------------------------------------------------

const toastEl = () => $('#toast');
let toastTimer = null;

function showToast(message, kind = 'ok') {
  const el = toastEl();
  if (!el) return;
  el.textContent = message;
  el.classList.remove('ok', 'err', 'show');
  el.classList.add(kind === 'err' ? 'err' : 'ok');
  // force reflow so the transition triggers if called twice quickly
  void el.offsetWidth;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, 2000);
}

// ---- Tab switching -------------------------------------------------------

function activateTab(tabName) {
  const tabs = $$('.tab');
  for (const tab of tabs) {
    const matches = tab.dataset.tab === tabName;
    tab.setAttribute('aria-selected', matches ? 'true' : 'false');
  }
  for (const panel of $$('[data-panel]')) {
    const matches = panel.dataset.panel === tabName;
    if (matches) panel.removeAttribute('hidden');
    else panel.setAttribute('hidden', '');
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('studioActiveTab', tabName);
    }
  } catch (_) { /* ignore */ }
}

function restoreActiveTab() {
  let preferred = 'openrouter';
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('studioActiveTab');
      if (saved && ['openrouter', 'groq', 'defaults'].includes(saved)) preferred = saved;
    }
  } catch (_) { /* ignore */ }
  activateTab(preferred);
}

function bindTabs() {
  for (const tab of $$('.tab')) {
    tab.addEventListener('click', () => activateTab(tab.dataset.tab));
  }
}

// ---- Provider state seeding ---------------------------------------------

function seedProviderState(settings) {
  for (const name of PROVIDERS) {
    const ps = (settings.providers && settings.providers[name]) || { models: [], keys: [] };
    state.providers[name].rows = []; // model rows are rendered fresh from settings on each render
    state.providers[name].models = (ps.models || []).map((m) => makeModelRow(m));
    state.providers[name].keys = (ps.keys || []).map((k) => makeKeyRow({
      id: k.id,
      label: k.label,
      mask: k.value, // already a masked string from getSettingsForUi
    }));
    state.providers[name].enabled = !!ps.enabled;
    state.providers[name].hasAnyKey = !!(settings.hasAnyKey && settings.hasAnyKey[name]);
  }
}

// ---- Render: provider models --------------------------------------------

function renderModels(providerName) {
  const container = $(`#${PROVIDER_PREFIX[providerName]}-models`);
  if (!container) return;
  container.innerHTML = '';
  const models = state.providers[providerName].models;
  if (!models.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No models yet. Click "Add model" to add one.';
    container.appendChild(empty);
    return;
  }
  models.forEach((m, idx) => {
    const row = document.createElement('div');
    row.className = 'list-row';
    row.dataset.modelId = m.id;

    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.setAttribute('aria-hidden', 'true');
    handle.textContent = '\u2630';
    row.appendChild(handle);

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = m.name;
    nameInput.placeholder = providerName === 'groq' ? 'llama-3.3-70b-versatile' : 'openai/gpt-4o-mini';
    nameInput.setAttribute('aria-label', `Model name for ${PROVIDER_LABEL[providerName]}`);
    nameInput.addEventListener('input', () => {
      m.name = nameInput.value;
      scheduleSaveModels(providerName);
    });
    row.appendChild(nameInput);

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.value = m.label || '';
    labelInput.placeholder = 'optional label';
    labelInput.setAttribute('aria-label', `Optional label for model ${m.name || ''}`);
    labelInput.addEventListener('input', () => {
      m.label = labelInput.value;
      scheduleSaveModels(providerName);
    });
    row.appendChild(labelInput);

    const controls = document.createElement('div');
    controls.style.display = 'flex';
    controls.style.gap = '4px';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'btn icon';
    upBtn.textContent = '\u2191';
    upBtn.setAttribute('aria-label', 'Move model up');
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => {
      moveModel(providerName, idx, idx - 1);
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'btn icon';
    downBtn.textContent = '\u2193';
    downBtn.setAttribute('aria-label', 'Move model down');
    downBtn.disabled = idx === models.length - 1;
    downBtn.addEventListener('click', () => {
      moveModel(providerName, idx, idx + 1);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn icon danger';
    delBtn.textContent = 'Delete';
    delBtn.setAttribute('aria-label', `Delete model ${m.name || ''}`);
    delBtn.addEventListener('click', () => {
      state.providers[providerName].models.splice(idx, 1);
      renderModels(providerName);
      scheduleSaveModels(providerName);
    });

    controls.appendChild(upBtn);
    controls.appendChild(downBtn);
    controls.appendChild(delBtn);
    row.appendChild(controls);

    container.appendChild(row);
  });
}

function moveModel(providerName, from, to) {
  const arr = state.providers[providerName].models;
  if (to < 0 || to >= arr.length) return;
  const [item] = arr.splice(from, 1);
  arr.splice(to, 0, item);
  renderModels(providerName);
  scheduleSaveModels(providerName);
}

const debouncedSaveModels = {
  openrouter: debounce(() => saveModels('openrouter'), SAVE_DEBOUNCE_MS),
  groq: debounce(() => saveModels('groq'), SAVE_DEBOUNCE_MS),
};
function scheduleSaveModels(providerName) {
  debouncedSaveModels[providerName]();
}

async function saveModels(providerName) {
  try {
    const models = state.providers[providerName].models
      .map((m) => ({ id: m.id, name: m.name.trim(), label: m.label }))
      .filter((m) => m.name);
    await writeSettings({
      providers: { [providerName]: { models } },
    });
  } catch (err) {
    showToast(`Save failed: ${err.message || err}`, 'err');
  }
}

// ---- Render: provider keys ----------------------------------------------

function renderKeys(providerName) {
  const container = $(`#${PROVIDER_PREFIX[providerName]}-keys`);
  if (!container) return;
  container.innerHTML = '';
  const keys = state.providers[providerName].keys;
  if (!keys.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No API keys yet. Click "Add API key" to add one.';
    container.appendChild(empty);
    return;
  }
  keys.forEach((k, idx) => {
    const row = document.createElement('div');
    row.className = 'list-row keys-row';
    row.dataset.keyId = k.id;

    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.setAttribute('aria-hidden', 'true');
    handle.textContent = '\u2630';
    row.appendChild(handle);

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.value = k.label || '';
    labelInput.placeholder = 'main';
    labelInput.setAttribute('aria-label', `Key label for ${PROVIDER_LABEL[providerName]}`);
    labelInput.addEventListener('input', () => {
      k.label = labelInput.value;
      scheduleSaveKeys(providerName);
    });
    row.appendChild(labelInput);

    const valueInput = document.createElement('input');
    valueInput.type = 'password';
    valueInput.value = k.plaintext || '';
    valueInput.placeholder = k.mask
      ? `${k.mask} (saved; type to replace)`
      : (providerName === 'groq' ? 'gsk_...' : 'sk-or-...');
    valueInput.setAttribute('aria-label', `API key value for ${PROVIDER_LABEL[providerName]} (${k.label || 'main'})`);
    valueInput.autocomplete = 'off';
    valueInput.spellcheck = false;
    valueInput.addEventListener('input', () => {
      k.plaintext = valueInput.value;
      scheduleSaveKeys(providerName);
    });
    row.appendChild(valueInput);

    const showBtn = document.createElement('button');
    showBtn.type = 'button';
    showBtn.className = 'btn icon';
    showBtn.textContent = 'Show';
    showBtn.setAttribute('aria-label', 'Press and hold to show key');
    const reveal = () => { if (valueInput.value) valueInput.type = 'text'; };
    const hide = () => { valueInput.type = 'password'; };
    showBtn.addEventListener('pointerdown', reveal);
    showBtn.addEventListener('pointerup', hide);
    showBtn.addEventListener('pointerleave', hide);
    showBtn.addEventListener('blur', hide);
    valueInput.addEventListener('blur', hide);
    row.appendChild(showBtn);

    const testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'btn icon';
    testBtn.textContent = 'Test';
    testBtn.setAttribute('aria-label', `Test ${PROVIDER_LABEL[providerName]} key ${k.label || ''}`);
    testBtn.addEventListener('click', () => testKey(providerName, k.id, testBtn));
    row.appendChild(testBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn icon danger';
    delBtn.textContent = 'Delete';
    delBtn.setAttribute('aria-label', `Delete key ${k.label || ''}`);
    delBtn.addEventListener('click', () => {
      state.providers[providerName].keys.splice(idx, 1);
      renderKeys(providerName);
      scheduleSaveKeys(providerName);
    });
    row.appendChild(delBtn);

    container.appendChild(row);
  });
}

const debouncedSaveKeys = {
  openrouter: debounce(() => saveKeys('openrouter'), SAVE_DEBOUNCE_MS),
  groq: debounce(() => saveKeys('groq'), SAVE_DEBOUNCE_MS),
};
function scheduleSaveKeys(providerName) {
  debouncedSaveKeys[providerName]();
}

function buildKeysPatch(providerName) {
  const out = [];
  for (const k of state.providers[providerName].keys) {
    const label = (k.label || 'main').trim() || 'main';
    if (k.plaintext) {
      // user typed something: send plaintext, let storage obfuscate.
      out.push({ id: k.isNew ? undefined : k.id, label, value: k.plaintext });
    } else if (!k.isNew && k.id) {
      // unchanged saved key: omit value to preserve the existing obf entry
      out.push({ id: k.id, label });
    }
    // brand-new key with no value typed yet: skip (don't persist a blank).
  }
  return out;
}

async function saveKeys(providerName) {
  try {
    const keys = buildKeysPatch(providerName);
    const updated = await writeSettings({
      providers: { [providerName]: { keys } },
    });
    // After save, refresh the masks in our state so the next render shows the
    // correct mask. Keep typed plaintext cleared (so the user knows it's saved).
    const ps = updated.providers[providerName] || { keys: [] };
    const next = (ps.keys || []).map((k) => makeKeyRow({
      id: k.id,
      label: k.label,
      mask: k.value,
      plaintext: '',
    }));
    state.providers[providerName].keys = next;
    state.providers[providerName].hasAnyKey = !!(updated.hasAnyKey && updated.hasAnyKey[providerName]);
    renderKeys(providerName);
  } catch (err) {
    showToast(`Save failed: ${err.message || err}`, 'err');
  }
}

// ---- Provider toggle -----------------------------------------------------

function bindProviderToggles() {
  for (const name of PROVIDERS) {
    const toggle = $(`#${PROVIDER_PREFIX[name]}-enabled`);
    if (!toggle) continue;
    toggle.addEventListener('change', async () => {
      state.providers[name].enabled = toggle.checked;
      try {
        await writeSettings({ providers: { [name]: { enabled: toggle.checked } } });
      } catch (err) {
        showToast(`Save failed: ${err.message || err}`, 'err');
      }
    });
  }
}

function renderProviderToggles() {
  for (const name of PROVIDERS) {
    const toggle = $(`#${PROVIDER_PREFIX[name]}-enabled`);
    if (!toggle) continue;
    toggle.checked = !!state.providers[name].enabled;
  }
}

// ---- Add model / add key buttons ----------------------------------------

function bindAddButtons() {
  for (const btn of $$('[data-add-model]')) {
    const provider = btn.dataset.addModel;
    btn.addEventListener('click', () => {
      state.providers[provider].models.push(makeModelRow({ name: '' }));
      renderModels(provider);
    });
  }
  for (const btn of $$('[data-add-key]')) {
    const provider = btn.dataset.addKey;
    btn.addEventListener('click', () => {
      state.providers[provider].keys.push(makeKeyRow({ label: 'main' }));
      renderKeys(provider);
    });
  }
}

// ---- Test key -----------------------------------------------------------

async function testKey(providerName, keyId, btn) {
  const models = state.providers[providerName].models.filter((m) => m.name && m.name.trim());
  const resultEl = $(`#${PROVIDER_PREFIX[providerName]}-test-results`);
  if (!models.length) {
    if (resultEl) {
      resultEl.innerHTML = '';
      const span = document.createElement('span');
      span.className = 'err';
      span.textContent = 'Add a model first.';
      resultEl.appendChild(span);
    }
    return;
  }
  const model = models[0].name.trim();
  if (resultEl) {
    resultEl.textContent = `Testing ${PROVIDER_LABEL[providerName]} (${model})...`;
  }
  if (btn) {
    btn.disabled = true;
    btn.dataset.previousLabel = btn.textContent;
    btn.textContent = '...';
  }
  try {
    // Make sure any unsaved key is persisted first.
    await saveKeys(providerName);
    const response = await sendMessage({
      action: 'ai_test_provider',
      provider: providerName,
      model,
      keyId,
    });
    if (!response) throw new Error('no response');
    if (response.success) {
      if (resultEl) {
        resultEl.innerHTML = '';
        const ok = document.createElement('span');
        ok.className = 'ok';
        ok.textContent = `OK ${PROVIDER_LABEL[providerName]} (${model}) - ${response.latencyMs}ms`;
        resultEl.appendChild(ok);
      }
    } else {
      const detail = response.status ? `HTTP ${response.status}` : '';
      const message = response.error || 'failed';
      if (resultEl) {
        resultEl.innerHTML = '';
        const err = document.createElement('span');
        err.className = 'err';
        err.textContent = `Failed${detail ? ` (${detail})` : ''}: ${message}`;
        resultEl.appendChild(err);
      }
    }
  } catch (err) {
    if (resultEl) {
      resultEl.innerHTML = '';
      const errEl = document.createElement('span');
      errEl.className = 'err';
      errEl.textContent = `Failed: ${err.message || err}`;
      resultEl.appendChild(errEl);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = btn.dataset.previousLabel || 'Test';
      delete btn.dataset.previousLabel;
    }
  }
}

// ---- Defaults & rotation panel -------------------------------------------

function renderDefaultsPanel() {
  const settings = state.settings || {};
  const defaultProvider = settings.defaultProvider || 'openrouter';
  for (const radio of $$('input[name="defaultProvider"]')) {
    radio.checked = radio.value === defaultProvider;
  }
  const exportFormat = settings.exportFormat || 'docx';
  for (const radio of $$('input[name="exportFormat"]')) {
    radio.checked = radio.value === exportFormat;
  }

  const pp = settings.postProcess || {};
  const ppEnabled = $('#pp-enabled');
  if (ppEnabled) ppEnabled.checked = !!pp.enabled;

  const promptEl = $('#pp-systemPrompt');
  if (promptEl) {
    promptEl.placeholder = DEFAULT_SYSTEM_PROMPT;
    promptEl.value = (typeof pp.systemPrompt === 'string') ? pp.systemPrompt : '';
  }

  setSlider('pp-temperature', Number.isFinite(Number(pp.temperature)) ? Number(pp.temperature) : 0.2,
    (n) => n.toFixed(2));
  setSlider('pp-maxOutputTokens', Number.isFinite(Number(pp.maxOutputTokens)) ? Number(pp.maxOutputTokens) : 8000,
    (n) => `${Math.round(n)}`);

  const rot = settings.rotation || {};
  setSlider('rot-cooldownMs', Number.isFinite(Number(rot.cooldownMs)) ? Number(rot.cooldownMs) : 60000,
    (n) => `${Math.round(n / 1000)}s`);
  setSlider('rot-maxRetriesPerCall', Number.isFinite(Number(rot.maxRetriesPerCall)) ? Number(rot.maxRetriesPerCall) : 4,
    (n) => `${Math.round(n)}`);

  const strategySel = $('#rot-strategy');
  if (strategySel) strategySel.value = rot.strategy === 'fail_over' ? 'fail_over' : 'round_robin';
}

function setSlider(id, value, formatter) {
  const slider = $(`#${id}`);
  const readout = $(`#${id}-readout`);
  if (slider) slider.value = String(value);
  if (readout) readout.textContent = formatter(Number(slider ? slider.value : value));
}

const debouncedSaveDefaults = debounce(saveDefaults, SAVE_DEBOUNCE_MS);

function bindDefaultsPanel() {
  for (const radio of $$('input[name="defaultProvider"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) debouncedSaveDefaults();
    });
  }
  for (const radio of $$('input[name="exportFormat"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) debouncedSaveDefaults();
    });
  }

  const ppEnabled = $('#pp-enabled');
  if (ppEnabled) ppEnabled.addEventListener('change', () => debouncedSaveDefaults());

  const promptEl = $('#pp-systemPrompt');
  if (promptEl) promptEl.addEventListener('input', () => debouncedSaveDefaults());

  bindSlider('pp-temperature', (n) => n.toFixed(2));
  bindSlider('pp-maxOutputTokens', (n) => `${Math.round(n)}`);
  bindSlider('rot-cooldownMs', (n) => `${Math.round(n / 1000)}s`);
  bindSlider('rot-maxRetriesPerCall', (n) => `${Math.round(n)}`);

  const strategySel = $('#rot-strategy');
  if (strategySel) strategySel.addEventListener('change', () => debouncedSaveDefaults());
}

function bindSlider(id, formatter) {
  const slider = $(`#${id}`);
  const readout = $(`#${id}-readout`);
  if (!slider) return;
  slider.addEventListener('input', () => {
    if (readout) readout.textContent = formatter(Number(slider.value));
    debouncedSaveDefaults();
  });
}

async function saveDefaults() {
  try {
    const patch = collectDefaultsPatch();
    await writeSettings(patch);
  } catch (err) {
    showToast(`Save failed: ${err.message || err}`, 'err');
  }
}

function collectDefaultsPatch() {
  const defaultProviderEl = $$('input[name="defaultProvider"]').find((r) => r.checked);
  const exportFormatEl = $$('input[name="exportFormat"]').find((r) => r.checked);
  const ppEnabled = $('#pp-enabled');
  const promptEl = $('#pp-systemPrompt');
  const tempEl = $('#pp-temperature');
  const maxTokEl = $('#pp-maxOutputTokens');
  const cdEl = $('#rot-cooldownMs');
  const retriesEl = $('#rot-maxRetriesPerCall');
  const strategySel = $('#rot-strategy');

  return {
    defaultProvider: defaultProviderEl ? defaultProviderEl.value : 'openrouter',
    exportFormat: exportFormatEl ? exportFormatEl.value : 'docx',
    postProcess: {
      enabled: !!(ppEnabled && ppEnabled.checked),
      systemPrompt: promptEl ? promptEl.value : '',
      temperature: tempEl ? Number(tempEl.value) : 0.2,
      maxOutputTokens: maxTokEl ? Number(maxTokEl.value) : 8000,
    },
    rotation: {
      cooldownMs: cdEl ? Number(cdEl.value) : 60000,
      maxRetriesPerCall: retriesEl ? Number(retriesEl.value) : 4,
      strategy: strategySel ? strategySel.value : 'round_robin',
    },
  };
}

// ---- Save / Reset bar ---------------------------------------------------

function bindSaveBar() {
  const saveBtn = $('#saveBtn');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      try {
        const patch = collectDefaultsPatch();
        // Also persist any pending model + key edits so Save is comprehensive.
        for (const name of PROVIDERS) {
          patch.providers = patch.providers || {};
          patch.providers[name] = {
            enabled: !!state.providers[name].enabled,
            models: state.providers[name].models
              .map((m) => ({ id: m.id, name: m.name.trim(), label: m.label }))
              .filter((m) => m.name),
            keys: buildKeysPatch(name),
          };
        }
        const updated = await writeSettings(patch);
        applySettings(updated);
        showToast('Settings saved');
      } catch (err) {
        showToast(`Save failed: ${err.message || err}`, 'err');
      }
    });
  }
  const resetBtn = $('#resetBtn');
  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      const ok = typeof window !== 'undefined' && window.confirm
        ? window.confirm('Reset all AI settings? This clears every saved provider, model, and API key.')
        : true;
      if (!ok) return;
      try {
        const updated = await resetSettings();
        applySettings(updated);
        showToast('AI settings reset');
      } catch (err) {
        showToast(`Reset failed: ${err.message || err}`, 'err');
      }
    });
  }
}

// ---- Diagnostics --------------------------------------------------------

async function renderDiagnostics() {
  try {
    const response = await sendMessage({ action: 'diagnostics' });
    if (!response) return;
    const setText = (id, val) => {
      const el = $(`#${id}`);
      if (!el) return;
      el.textContent = val || '—';
      if (val) el.title = val;
    };
    setText('diagExtensionId', response.extensionId);
    setText('diagRedirect', response.redirectUrl);
    setText('diagClientId', response.clientId);
    setText('diagScopes', Array.isArray(response.scopes) ? response.scopes.join(' ') : '');
  } catch (_) {
    // Diagnostics are non-critical; ignore failures.
  }
}

function bindDiagnosticsCopy() {
  const btn = $('#diagCopyBtn');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const target = $('#diagRedirect');
    const value = target ? target.textContent : '';
    if (!value || value === '—') {
      showToast('No redirect URI available', 'err');
      return;
    }
    try {
      await copyText(value);
      showToast('Redirect URI copied');
    } catch (err) {
      showToast(`Copy failed: ${err.message || err}`, 'err');
    }
  });
}

async function copyText(value) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  const ok = document.execCommand('copy');
  textarea.remove();
  if (!ok) throw new Error('clipboard not available');
}

// ---- Apply settings to all panels ---------------------------------------

function applySettings(settings) {
  state.settings = settings;
  seedProviderState(settings);
  renderProviderToggles();
  for (const name of PROVIDERS) {
    renderModels(name);
    renderKeys(name);
  }
  renderDefaultsPanel();
}

// ---- Boot ----------------------------------------------------------------

function setVersion() {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest) {
      const manifest = chrome.runtime.getManifest();
      const el = $('#versionText');
      if (el) el.textContent = `v${manifest.version}`;
    }
  } catch (_) { /* ignore */ }
}

async function boot() {
  setVersion();
  bindTabs();
  bindProviderToggles();
  bindAddButtons();
  bindDefaultsPanel();
  bindSaveBar();
  bindDiagnosticsCopy();
  restoreActiveTab();
  try {
    const settings = await readSettings();
    applySettings(settings);
  } catch (err) {
    showToast(`Could not load settings: ${err.message || err}`, 'err');
  }
  renderDiagnostics();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
}

// Mark referenced helpers as used to keep esbuild happy when minification
// drops them (defensive; not strictly needed at format=iife).
export { applySettings, escapeHtml };
