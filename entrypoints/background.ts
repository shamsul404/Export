import { buildDocx, makeFilename } from '@/lib/docx/builder';
import type {
  ContentScriptRequest,
  ContentScriptResponse,
  ExportRequest,
  ExportResult,
} from '@/lib/types';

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
    if ((message as { type: string }).type !== 'EXPORT') {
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
  const blocks = extractResponse.blocks;
  if (!content.textContent || content.textContent.trim().length === 0) {
    return { ok: false, error: 'No readable content found on this page.' };
  }

  postProgress('building');

  let bytes: Uint8Array;
  try {
    bytes = await buildDocx(content, blocks, req.preset);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `build_failed: ${error}` };
  }

  postProgress('downloading');

  const filename = makeFilename(content.title, content.capturedAt);
  try {
    await downloadBytes(bytes, filename);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `download_failed: ${error}` };
  }

  return {
    ok: true,
    filename,
    byteLength: bytes.byteLength,
    selectionFellBack: content.selectionFellBack === true ? true : undefined,
  };
}

function isInjectableUrl(url: string | undefined): boolean {
  if (!url) return false;
  return /^(https?|file|ftp):/i.test(url);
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

function postProgress(stage: 'extracting' | 'building' | 'downloading'): void {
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
