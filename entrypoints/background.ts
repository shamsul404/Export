import { enhanceContent, shouldEnhance } from '@/lib/ai/pipeline';
import { AIError } from '@/lib/ai/provider';
import { buildDocx, makeFilename } from '@/lib/docx/builder';
import { getSettings } from '@/lib/storage/settings';
import {
  DEFAULT_SETTINGS,
  type ContentScriptRequest,
  type ContentScriptResponse,
  type ExportRequest,
  type ExportResult,
  type Settings,
} from '@/lib/types';

/**
 * Lightweight registry of in-flight exports so an ABORT message from the
 * popup can find the right AbortController. Keyed by tab id since the popup
 * always knows the active tab and only one export per tab can be in flight.
 */
const inFlight = new Map<number, AbortController>();

export default defineBackground(() => {
  // eslint-disable-next-line no-console
  console.log('Export DOCX background ready');

  chrome.runtime.onInstalled.addListener(() => {
    // eslint-disable-next-line no-console
    console.log('Export DOCX background ready');
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return false;
    }
    const type = (message as { type: string }).type;
    if (type === 'ABORT') {
      const tabId = (message as { tabId?: number }).tabId;
      const handled = abortInFlight(typeof tabId === 'number' ? tabId : null);
      sendResponse({ ok: handled });
      return false;
    }
    if (type !== 'EXPORT') {
      sendResponse({ ok: false, error: 'unknown_message' });
      return false;
    }
    handleExport(message as ExportRequest)
      .then((result) => sendResponse(result))
      .catch((err: unknown) => {
        const error = err instanceof Error ? err.message : String(err);
        sendResponse({ ok: false, error } satisfies ExportResult);
      });
    return true; // keep the channel open for async sendResponse
  });
});

async function handleExport(req: ExportRequest): Promise<ExportResult> {
  if (typeof req.tabId !== 'number') {
    return { ok: false, error: 'no_tab' };
  }

  // Replace any prior controller for the tab; a stale export is implicitly
  // cancelled when a new one starts.
  inFlight.get(req.tabId)?.abort();
  const controller = new AbortController();
  inFlight.set(req.tabId, controller);
  const startedAt = Date.now();

  try {
    return await runExport(req, controller.signal);
  } finally {
    if (inFlight.get(req.tabId) === controller) {
      inFlight.delete(req.tabId);
    }
    // eslint-disable-next-line no-console
    console.log(`export tab=${req.tabId} elapsed=${Date.now() - startedAt}ms`);
  }
}

async function runExport(req: ExportRequest, signal: AbortSignal): Promise<ExportResult> {
  postProgress('extracting');

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(req.tabId);
  } catch {
    return { ok: false, error: 'tab_not_found' };
  }
  if (!isInjectableUrl(tab.url)) {
    return {
      ok: false,
      error: 'This page cannot be exported (browser-internal or extension page).',
    };
  }

  const extractMessage: ContentScriptRequest = req.selectionOnly
    ? { type: 'EXTRACT_SELECTION' }
    : { type: 'EXTRACT' };

  let extractResponse: ContentScriptResponse | undefined;
  try {
    extractResponse = await sendToTab(req.tabId, extractMessage);
  } catch {
    // The content script may not be loaded yet (cold tab). Inject it and retry.
    try {
      await chrome.scripting.executeScript({
        target: { tabId: req.tabId, allFrames: false },
        files: ['content-scripts/content.js'],
      });
      extractResponse = await sendToTab(req.tabId, extractMessage);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `extract_failed: ${error}` };
    }
  }

  if (!extractResponse || !extractResponse.ok) {
    return {
      ok: false,
      error: extractResponse?.ok === false ? extractResponse.error : 'extract_failed',
    };
  }

  const content = extractResponse.content;
  let blocks = extractResponse.blocks;
  if (!content.textContent || content.textContent.trim().length === 0) {
    return { ok: false, error: 'No readable content found on this page.' };
  }

  if (signal.aborted) return { ok: false, error: 'cancelled' };

  let aiNote: string | undefined;
  const settings = await loadSettings();
  if (req.useAI && shouldEnhance(settings)) {
    postProgress('enhancing');
    try {
      const enhanced = await enhanceContent(content, blocks, settings, signal);
      blocks = enhanced.blocks;
      aiNote = enhanced.notes;
    } catch (err) {
      if (err instanceof AIError && err.kind === 'aborted') {
        return { ok: false, error: 'cancelled' };
      }
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `ai_failed: ${message}` };
    }
  }

  if (signal.aborted) return { ok: false, error: 'cancelled' };

  postProgress('building');

  let bytes: Uint8Array;
  try {
    bytes = await buildDocx(content, blocks, req.preset, { signal });
  } catch (err) {
    if (isAbortError(err) || signal.aborted) {
      return { ok: false, error: 'cancelled' };
    }
    const error = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `build_failed: ${error}` };
  }

  if (signal.aborted) return { ok: false, error: 'cancelled' };

  postProgress('downloading');

  const filename = makeFilename(content.title, content.capturedAt);
  // Final check immediately before invoking the platform download API.
  // `chrome.downloads.download` cannot be revoked once it returns a download
  // id, so we accept that a Cancel that lands between this check and the
  // call may still produce a saved file.
  if (signal.aborted) {
    return { ok: false, error: 'cancelled' };
  }
  try {
    await downloadBytes(bytes, filename);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `download_failed: ${error}` };
  }

  if (signal.aborted) {
    // The download was already triggered; surface a specific message so the
    // popup can tell the user the file may have been saved despite Cancel.
    return { ok: false, error: 'cancelled_after_download' };
  }

  return {
    ok: true,
    filename,
    byteLength: bytes.byteLength,
    selectionFellBack: content.selectionFellBack === true ? true : undefined,
    aiNote,
  };
}

async function loadSettings(): Promise<Settings> {
  try {
    return await getSettings();
  } catch {
    // Storage failure is not fatal: we just skip AI and export the raw page.
    return DEFAULT_SETTINGS;
  }
}

function abortInFlight(tabId: number | null): boolean {
  if (tabId === null) {
    let any = false;
    for (const controller of inFlight.values()) {
      controller.abort();
      any = true;
    }
    inFlight.clear();
    return any;
  }
  const controller = inFlight.get(tabId);
  if (!controller) return false;
  controller.abort();
  inFlight.delete(tabId);
  return true;
}

function isInjectableUrl(url: string | undefined): boolean {
  if (!url) return false;
  return /^(https?|file|ftp):/i.test(url);
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err && typeof err === 'object' && 'name' in err) {
    return (err as { name?: string }).name === 'AbortError';
  }
  return false;
}

async function sendToTab(
  tabId: number,
  message: ContentScriptRequest,
): Promise<ContentScriptResponse> {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response: ContentScriptResponse | undefined) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          reject(new Error(lastError.message));
          return;
        }
        if (!response) {
          reject(new Error('no_response'));
          return;
        }
        resolve(response);
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * Trigger a download of the given bytes.
 *
 * MV3 service workers cannot reliably create object URLs from arbitrary
 * Blobs across all Chrome versions, so we encode the bytes to base64 and
 * hand `chrome.downloads` a `data:` URL. The DOCX MIME type triggers a
 * proper "save as" prompt.
 */
async function downloadBytes(bytes: Uint8Array, filename: string): Promise<void> {
  const base64 = bytesToBase64(bytes);
  const dataUrl =
    'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,' +
    base64;
  await new Promise<void>((resolve, reject) => {
    chrome.downloads.download(
      {
        url: dataUrl,
        filename,
        saveAs: true,
      },
      (downloadId) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          reject(new Error(lastError.message));
          return;
        }
        if (typeof downloadId !== 'number') {
          reject(new Error('download_failed'));
          return;
        }
        resolve();
      },
    );
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  // Service worker has btoa(); chunk to keep us off the call-stack ceiling.
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function postProgress(stage: 'extracting' | 'enhancing' | 'building' | 'downloading'): void {
  // The popup listens via chrome.runtime.onMessage; ignore failures since the
  // popup may already be closed.
  try {
    chrome.runtime.sendMessage({ type: 'EXPORT_PROGRESS', stage }).catch?.(() => {
      /* popup closed */
    });
  } catch {
    /* noop */
  }
}
