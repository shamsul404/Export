export default defineBackground(() => {
  // eslint-disable-next-line no-console
  console.log('Export DOCX background ready');

  chrome.runtime.onInstalled.addListener(() => {
    // eslint-disable-next-line no-console
    console.log('Export DOCX background ready');
  });

  // Stub message handler. Real export orchestration is added in FEAT-002/003.
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && typeof message === 'object' && 'type' in message) {
      sendResponse({ ok: false, error: 'not_implemented' });
    }
    // Return false: synchronous response only, no async work yet.
    return false;
  });
});
