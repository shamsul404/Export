import type {
  ExportPreset,
  ExportProgress,
  ExportRequest,
  ExportResult,
} from '@/lib/types';
import { EXPORT_PRESETS } from '@/lib/types';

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

async function getActiveTabId(): Promise<number | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  return typeof tab?.id === 'number' ? tab.id : null;
}

function progressMessage(stage: ExportProgress['stage']): string {
  switch (stage) {
    case 'extracting':
      return 'Extracting page content…';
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

async function runExport(button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  setStatus('Preparing…');
  const stopProgress = listenForProgress();
  try {
    const tabId = await getActiveTabId();
    if (tabId == null) {
      setStatus('No active tab.', 'error');
      return;
    }
    const request: ExportRequest = {
      type: 'EXPORT',
      tabId,
      preset: selectedPreset(),
      selectionOnly: selectionOnly(),
      useAI: false,
    };
    const result: ExportResult = await chrome.runtime.sendMessage(request);
    if (!result || result.ok === false) {
      const msg = result && result.ok === false ? result.error : 'Export failed.';
      setStatus(msg, 'error');
      return;
    }
    const sizeKb = (result.byteLength / 1024).toFixed(1);
    const note = result.selectionFellBack
      ? ' (no selection found, exported full page)'
      : '';
    setStatus(`Saved ${result.filename} (${sizeKb} KB)${note}`, 'success');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setStatus(`Export failed: ${message}`, 'error');
  } finally {
    stopProgress();
    button.disabled = false;
  }
}

function init(): void {
  const button = document.getElementById('export-btn');
  if (button instanceof HTMLButtonElement) {
    button.addEventListener('click', () => {
      void runExport(button);
    });
  }

  const optionsLink = document.getElementById('open-options');
  if (optionsLink) {
    optionsLink.addEventListener('click', openOptions);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

export {};
