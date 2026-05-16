const els = {
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  accountText: document.getElementById('accountText'),
  providerText: document.getElementById('providerText'),
  tokenText: document.getElementById('tokenText'),
  refreshText: document.getElementById('refreshText'),
  extensionIdText: document.getElementById('extensionIdText'),
  redirectText: document.getElementById('redirectText'),
  signInBtn: document.getElementById('signInBtn'),
  reconnectBtn: document.getElementById('reconnectBtn'),
  signOutBtn: document.getElementById('signOutBtn'),
  refreshBtn: document.getElementById('refreshBtn'),
  copyRedirectBtn: document.getElementById('copyRedirectBtn'),
  error: document.getElementById('error'),
  versionText: document.getElementById('versionText'),
  historyList: document.getElementById('historyList'),
  historyRefreshBtn: document.getElementById('historyRefreshBtn'),
  historyClearBtn: document.getElementById('historyClearBtn')
};


(function setManifestVersionLabel() {
  try {
    const manifest = chrome.runtime.getManifest();
    if (els.versionText) {
      els.versionText.textContent = `v${manifest.version} · multi-format export build`;
    }
  } catch (_) {}
})();

const defaultLabels = {
  signInBtn: 'Sign in with Google',
  reconnectBtn: 'Reconnect / repair session',
  signOutBtn: 'Sign out',
  refreshBtn: 'Refresh',
  copyRedirectBtn: 'Copy OAuth redirect URI'
};

document.addEventListener('DOMContentLoaded', () => {
  checkAuthStatus();
  refreshHistory();
});
checkAuthStatus();
refreshHistory();

els.refreshBtn.addEventListener('click', () => checkAuthStatus());
els.signInBtn.addEventListener('click', () => runAuthAction('sign_in', els.signInBtn, 'Signing in…'));
els.reconnectBtn.addEventListener('click', () => runAuthAction('reconnect', els.reconnectBtn, 'Reconnecting…'));
els.signOutBtn.addEventListener('click', () => runAuthAction('sign_out', els.signOutBtn, 'Signing out…'));
els.copyRedirectBtn.addEventListener('click', copyRedirectUri);
els.historyRefreshBtn?.addEventListener('click', () => refreshHistory());
els.historyClearBtn?.addEventListener('click', () => clearHistory());

async function checkAuthStatus() {
  clearError();
  setBusy(els.refreshBtn, true, 'Checking…');
  try {
    const response = await sendMessage({ action: 'get_auth_status' });
    updateUI(response || { authenticated: false });
    if (response?.error) showError(response.error);
  } catch (error) {
    updateUI({ authenticated: false, provider: 'none' });
    showError(error.message || 'Could not read auth status.');
  } finally {
    setBusy(els.refreshBtn, false);
  }
}

async function runAuthAction(action, button, loadingLabel) {
  clearError();
  setAllButtonsDisabled(true);
  setBusy(button, true, loadingLabel);

  try {
    const response = await sendMessage({ action, forceConsent: action === 'reconnect' });
    if (response?.success === false) throw new Error(response.error || 'Operation failed.');
    if (action === 'sign_out') {
      updateUI({ authenticated: false, provider: 'none' });
    } else {
      updateUI(response || { authenticated: true });
    }
  } catch (error) {
    showError(error.message || 'Operation failed.');
    await checkAuthStatus();
  } finally {
    setBusy(button, false);
    setAllButtonsDisabled(false);
    refreshHistory();
  }
}

function updateUI(status) {
  const authenticated = Boolean(status.authenticated);
  els.statusDot.className = authenticated ? 'dot connected' : 'dot';
  els.statusText.textContent = authenticated ? 'Connected' : 'Not connected';

  const provider = normalizeProvider(status.provider);
  els.accountText.textContent = status.email || 'No account detected';
  els.accountText.className = `value ${status.email ? '' : 'muted'}`;
  els.providerText.textContent = provider;
  els.providerText.className = `value ${provider === 'None' ? 'muted' : ''}`;

  const expiresAt = status.accessTokenExpiresAt ? Number(status.accessTokenExpiresAt) : null;
  els.tokenText.textContent = expiresAt ? formatExpiry(expiresAt) : (authenticated ? 'Managed by browser' : '—');
  els.tokenText.className = `value ${authenticated ? '' : 'muted'}`;

  els.refreshText.textContent = status.refreshAvailable ? 'Available' : (provider === 'Native Chrome' && authenticated ? 'Chrome-managed' : (status.silentRenewAvailable ? 'Silent renew' : 'Not available'));
  els.refreshText.className = `value ${(status.refreshAvailable || provider === 'Native Chrome' || status.silentRenewAvailable) ? '' : 'muted'}`;

  els.extensionIdText.textContent = status.extensionId || '—';
  els.extensionIdText.title = status.extensionId || '';
  els.extensionIdText.className = `value code ${status.extensionId ? '' : 'muted'}`;

  els.redirectText.textContent = status.redirectUrl || '—';
  els.redirectText.title = status.redirectUrl || '';
  els.redirectText.className = `value code ${status.redirectUrl ? '' : 'muted'}`;

  els.signInBtn.style.display = authenticated ? 'none' : 'inline-flex';
  els.signOutBtn.style.display = authenticated ? 'inline-flex' : 'none';
  els.reconnectBtn.style.display = 'inline-flex';

  if (authenticated && provider !== 'Native Chrome' && !status.refreshAvailable && !status.silentRenewAvailable) {
    els.statusDot.className = 'dot warning';
    els.statusText.textContent = 'Needs reconnect';
  }
}

function normalizeProvider(provider) {
  if (provider === 'native') return 'Native Chrome';
  if (provider === 'pkce') return 'PKCE refresh';
  if (provider === 'implicit') return 'Web OAuth';
  if (provider === 'legacy') return 'Web OAuth';
  return 'None';
}

function formatExpiry(timestamp) {
  const deltaMs = timestamp - Date.now();
  if (deltaMs <= 0) return 'Expired; refresh on next export';
  const minutes = Math.round(deltaMs / 60000);
  if (minutes < 90) return `Expires in ${minutes} min`;
  const date = new Date(timestamp);
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.previousHtml = button.innerHTML;
    button.innerHTML = `<span class="spinner"></span>${escapeHtml(label || 'Working…')}`;
    button.disabled = true;
  } else {
    button.disabled = false;
    button.innerHTML = button.dataset.previousHtml || defaultLabels[button.id] || button.textContent;
    delete button.dataset.previousHtml;
  }
}

function setAllButtonsDisabled(disabled) {
  [els.signInBtn, els.reconnectBtn, els.signOutBtn, els.refreshBtn, els.copyRedirectBtn].forEach((btn) => {
    if (!btn) return;
    btn.disabled = disabled;
  });
}


async function copyRedirectUri() {
  clearError();
  els.copyRedirectBtn.disabled = true;
  els.copyRedirectBtn.textContent = 'Copying…';
  try {
    const response = await sendMessage({ action: 'diagnostics' });
    const value = response?.redirectUrl;
    if (!value) throw new Error('No redirect URI available.');
    await copyText(value);
    els.copyRedirectBtn.textContent = 'Copied redirect URI';
    setTimeout(() => {
      els.copyRedirectBtn.textContent = defaultLabels.copyRedirectBtn;
      els.copyRedirectBtn.disabled = false;
    }, 1400);
  } catch (error) {
    els.copyRedirectBtn.textContent = defaultLabels.copyRedirectBtn;
    els.copyRedirectBtn.disabled = false;
    showError(error.message || 'Could not copy redirect URI.');
  }
}

async function copyText(value) {
  if (navigator.clipboard?.writeText) {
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
  if (!ok) throw new Error(value);
}

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

function showError(message) {
  els.error.textContent = message;
  els.error.style.display = 'block';
}

function clearError() {
  els.error.textContent = '';
  els.error.style.display = 'none';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[char]));
}



// ---------------------------------------------------------------------------
// Recent exports
// ---------------------------------------------------------------------------

const FORMAT_LABEL = {
  gdoc: 'DOC',
  docx: 'DOCX',
  md: 'MD',
  html: 'HTML',
  png: 'PNG'
};

const FORMAT_DESC = {
  gdoc: 'Google Doc',
  docx: 'Word document',
  md: 'Markdown',
  html: 'HTML',
  png: 'PNG snapshot'
};

async function refreshHistory() {
  if (!els.historyList) return;
  try {
    const response = await sendMessage({ action: 'get_export_history' });
    renderHistory(response?.history || []);
  } catch (_) {
    renderHistory([]);
  }
}

async function clearHistory() {
  if (!els.historyList) return;
  els.historyClearBtn.disabled = true;
  try {
    await sendMessage({ action: 'clear_export_history' });
    renderHistory([]);
  } catch (error) {
    showError(error.message || 'Could not clear history.');
  } finally {
    els.historyClearBtn.disabled = false;
  }
}

function renderHistory(entries) {
  els.historyList.innerHTML = '';
  if (!entries.length) return;

  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'history-row';

    const tag = document.createElement('span');
    const formatKey = FORMAT_LABEL[entry.format] ? entry.format : 'gdoc';
    tag.className = `history-tag ${formatKey}`;
    tag.textContent = FORMAT_LABEL[formatKey] || 'EXP';
    row.appendChild(tag);

    const meta = document.createElement('div');
    meta.className = 'history-meta';

    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = entry.title || entry.fileName || 'Untitled';
    title.title = title.textContent;
    meta.appendChild(title);

    const sub = document.createElement('div');
    sub.className = 'sub';
    const desc = FORMAT_DESC[formatKey] || 'Export';
    sub.textContent = `${desc} · ${formatRelativeTime(entry.at)}${entry.bytes ? ` · ${formatBytes(entry.bytes)}` : ''}`;
    meta.appendChild(sub);

    row.appendChild(meta);

    if (entry.url) {
      const link = document.createElement('a');
      link.href = entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open';
      row.appendChild(link);
    }

    els.historyList.appendChild(row);
  }
}

function formatRelativeTime(timestamp) {
  if (!timestamp) return 'just now';
  const diff = Date.now() - Number(timestamp);
  if (diff < 60000) return 'just now';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  return new Date(timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
