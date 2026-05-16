import { activeApiKey, activeModel, getSettings } from '@/lib/storage/settings';
import {
  EXPORT_PRESETS,
  type ExportPreset,
  type ExportProgress,
  type ExportRequest,
  type ExportResult,
  type Settings,
} from '@/lib/types';

let currentSettings: Settings | null = null;
let activeTabId: number | null = null;

function setStatus(message: string, kind: 'info' | 'error' | 'success' = 'info'): void {
  const status = document.getElementById('status');
  if (!status) return;
  status.textContent = message;
  status.dataset.kind = kind;
}

function openOptions(event: Event): void {
  event.preventDefault();
  if (typeof chrome !== 'undefined' && chrome.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  }
}

function selectedPreset(): ExportPreset {
  const checked = document.querySelector<HTMLInputElement>('input[name="preset"]:checked');
  const value = checked?.value ?? 'article';
  return (EXPORT_PRESETS as readonly string[]).includes(value)
    ? (value as ExportPreset)
    : 'article';
}

function selectionOnly(): boolean {
  const cb = document.getElementById('selection-only');
  return cb instanceof HTMLInputElement ? cb.checked : false;
}

function aiEnabledByUser(): boolean {
  const cb = document.getElementById('use-ai');
  return cb instanceof HTMLInputElement ? cb.checked : false;
}

async function getActiveTabId(): Promise<number | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  return typeof tab?.id === 'number' ? tab.id : null;
}

function progressMessage(stage: ExportProgress['stage']): string {
  switch (stage) {
    case 'extracting':
      return 'Extracting page content…';
    case 'enhancing':
      return 'Enhancing with AI…';
    case 'building':
      return 'Building DOCX…';
    case 'downloading':
      return 'Downloading…';
  }
}

function listenForProgress(): () => void {
  const handler = (message: unknown): void => {
    if (
      message &&
      typeof message === 'object' &&
      'type' in message &&
      (message as { type: string }).type === 'EXPORT_PROGRESS'
    ) {
      const m = message as ExportProgress;
      setStatus(progressMessage(m.stage));
    }
  };
  chrome.runtime.onMessage.addListener(handler);
  return () => chrome.runtime.onMessage.removeListener(handler);
}

function applySettingsToUi(settings: Settings): void {
  // Default preset.
  const preset = settings.defaultPreset;
  const radio = document.querySelector<HTMLInputElement>(
    `input[name="preset"][value="${preset}"]`,
  );
  if (radio) radio.checked = true;

  // AI toggle visibility + initial value.
  const aiRow = document.getElementById('ai-toggle-row');
  const aiInfo = document.getElementById('ai-info');
  const aiCheckbox = document.getElementById('use-ai');
  const providerConfigured =
    settings.provider !== 'none' && Boolean(activeApiKey(settings)) && Boolean(activeModel(settings));

  if (aiRow) aiRow.hidden = !providerConfigured;
  if (aiInfo) aiInfo.hidden = !providerConfigured;
  if (aiCheckbox instanceof HTMLInputElement) {
    aiCheckbox.checked = providerConfigured && settings.ai.enabled;
  }
  if (aiInfo && providerConfigured) {
    aiInfo.textContent = `Provider: ${settings.provider} · Model: ${activeModel(settings)} · Mode: ${settings.ai.mode}`;
  }
}

function setBusy(busy: boolean): void {
  const exportBtn = document.getElementById('export-btn');
  const cancelBtn = document.getElementById('cancel-btn');
  if (exportBtn instanceof HTMLButtonElement) exportBtn.disabled = busy;
  if (cancelBtn instanceof HTMLButtonElement) cancelBtn.disabled = !busy;
}

async function runExport(): Promise<void> {
  setBusy(true);
  setStatus('Preparing…');
  const stopProgress = listenForProgress();
  try {
    if (activeTabId == null) activeTabId = await getActiveTabId();
    if (activeTabId == null) {
      setStatus('No active tab.', 'error');
      return;
    }
    const request: ExportRequest = {
      type: 'EXPORT',
      tabId: activeTabId,
      preset: selectedPreset(),
      selectionOnly: selectionOnly(),
      useAI: aiEnabledByUser(),
    };
    const result: ExportResult = await chrome.runtime.sendMessage(request);
    if (!result || result.ok === false) {
      const msg = result && result.ok === false ? result.error : 'Export failed.';
      const friendly = friendlyExportError(msg);
      setStatus(friendly, 'error');
      return;
    }
    const sizeKb = (result.byteLength / 1024).toFixed(1);
    const note = result.selectionFellBack
      ? ' (no selection found, exported full page)'
      : '';
    const aiNote = result.aiNote ? ` · ${result.aiNote}` : '';
    setStatus(`Saved ${result.filename} (${sizeKb} KB)${note}${aiNote}`, 'success');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setStatus(`Export failed: ${message}`, 'error');
  } finally {
    stopProgress();
    setBusy(false);
  }
}

function requestAbort(): void {
  if (activeTabId == null) return;
  try {
    chrome.runtime.sendMessage({ type: 'ABORT', tabId: activeTabId });
  } catch {
    /* background may already have responded */
  }
}

function friendlyExportError(error: string): string {
  if (error === 'cancelled') return 'Export cancelled.';
  if (error === 'cancelled_after_download') {
    return 'Cancelled, but the file was already saved.';
  }
  return error;
}

async function init(): Promise<void> {
  const exportBtn = document.getElementById('export-btn');
  if (exportBtn instanceof HTMLButtonElement) {
    exportBtn.addEventListener('click', () => {
      void runExport();
    });
  }
  const cancelBtn = document.getElementById('cancel-btn');
  if (cancelBtn instanceof HTMLButtonElement) {
    cancelBtn.addEventListener('click', () => {
      requestAbort();
    });
  }

  const optionsLink = document.getElementById('open-options');
  if (optionsLink) {
    optionsLink.addEventListener('click', openOptions);
  }

  try {
    currentSettings = await getSettings();
    applySettingsToUi(currentSettings);
  } catch {
    /* defaults already in markup */
  }
  activeTabId = await getActiveTabId();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void init());
} else {
  void init();
}

export {};
