// Placeholder options entrypoint. Real settings UI is added in FEAT-002.
function init(): void {
  const title = document.getElementById('options-title');
  if (title) {
    title.setAttribute('tabindex', '-1');
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

export {};
