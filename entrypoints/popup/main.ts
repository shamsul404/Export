function setStatus(message: string): void {
  const status = document.getElementById('status');
  if (status) {
    status.textContent = message;
  }
}

function openOptions(event: Event): void {
  event.preventDefault();
  if (typeof chrome !== 'undefined' && chrome.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  }
}

function init(): void {
  const button = document.getElementById('export-btn');
  if (button) {
    button.addEventListener('click', () => {
      setStatus('Coming soon');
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
