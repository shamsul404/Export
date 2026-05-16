import { extractReadable } from '@/lib/extraction/readability';
import { htmlToBlocks } from '@/lib/extraction/htmlToBlocks';
import type {
  ContentScriptRequest,
  ContentScriptResponse,
  ExtractedContent,
  StructuredBlock,
} from '@/lib/types';

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== 'object' || !('type' in message)) return false;
      const req = message as ContentScriptRequest;
      if (req.type !== 'EXTRACT' && req.type !== 'EXTRACT_SELECTION') {
        return false;
      }
      try {
        const { content, blocks } = handleExtract(req);
        const response: ContentScriptResponse = { ok: true, content, blocks };
        sendResponse(response);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        const response: ContentScriptResponse = { ok: false, error };
        sendResponse(response);
      }
      return false;
    });
  },
});

function handleExtract(
  req: ContentScriptRequest,
): { content: ExtractedContent; blocks: StructuredBlock[] } {
  let content: ExtractedContent;
  if (req.type === 'EXTRACT_SELECTION') {
    const selectionDoc = buildSelectionDocument();
    if (selectionDoc) {
      content = extractReadable(selectionDoc, location.href);
    } else {
      // Selection was empty: fall back to the full page and flag the result.
      content = { ...extractFullPage(), selectionFellBack: true };
    }
  } else {
    content = extractFullPage();
  }
  const blocks = htmlToBlocks(content.html, document);
  return { content, blocks };
}

function extractFullPage(): ExtractedContent {
  const clone = document.cloneNode(true) as Document;
  return extractReadable(clone, location.href);
}

function buildSelectionDocument(): Document | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const text = sel.toString().trim();
  if (!text) return null;

  const docClone = document.cloneNode(true) as Document;
  // Replace the body with a fragment that contains only the selected DOM.
  const fragment = sel.getRangeAt(0).cloneContents();
  const newBody = docClone.createElement('body');
  newBody.appendChild(fragment);
  // Preserve the original head (title etc.) so Readability has metadata.
  const html = docClone.documentElement;
  const oldBody = docClone.body;
  if (oldBody && html) {
    html.replaceChild(newBody, oldBody);
  }
  return docClone;
}
