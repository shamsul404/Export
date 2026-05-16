/**
 * Studio Ultimate Background Worker v6.0.0
 *
 * Manifest v3 service worker. Owns Google OAuth, Drive upload, Docs margin
 * cleanup, and a small export-history log.
 *
 * Highlights
 *   - Web OAuth via launchWebAuthFlow + implicit response_type=token. We
 *     intentionally avoid manifest.oauth2 / chrome.identity.getAuthToken so
 *     existing Web-Application client setups keep working unchanged.
 *   - Cached access token with skew, plus silent renewal (prompt=none) so the
 *     popup rarely shows a login page.
 *   - Drive multipart upload to create native Google Docs from HTML, followed
 *     by a Docs API margin update for clean print geometry.
 *   - record_export action lets the content script log local DOCX/MD/HTML
 *     downloads. The popup reads the same store to show recent exports.
 *
 * Important design choice (kept verbatim from v5):
 *   This build does NOT use manifest.oauth2 or chrome.identity.getAuthToken().
 *   Adding those forces Chrome to prefer a Chrome-Extension OAuth flow, which
 *   conflicts with the Web-Application OAuth client most users already have
 *   configured and produces redirect_uri_mismatch.
 */

const CLIENT_ID = '1072970531114-hnkaodl5dgi4t7lb7gqiqg750do7e3ja.apps.googleusercontent.com';
const SCOPES = ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/documents'];
const EXTENSION_ID = chrome.runtime.id;
const REDIRECT_URL = chrome.identity.getRedirectURL();
const LEGACY_REDIRECT_URL_FROM_V3_README = 'https://aimdkbjplgmcmbgiaogbcblikpmblndh.chromiumapp.org/';
const STABLE_REDIRECT_URL = 'https://dpfgfidmepemombkcloinehjljbgaplm.chromiumapp.org/';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const DRIVE_UPLOAD_ENDPOINT = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink';
const DOCS_BATCH_UPDATE_ENDPOINT = (documentId) => `https://docs.googleapis.com/v1/documents/${documentId}:batchUpdate`;
const DOC_MARGIN_POINTS = { top: 36, right: 36, bottom: 36, left: 50.4 }; // T/B/R = 0.5in, L = 0.7in
const AUTH_KEY = 'studioUltimateAuth';
const EXPORT_HISTORY_KEY = 'studioUltimateExportHistory';
const EXPORT_HISTORY_MAX = 25;
const TOKEN_EXPIRY_SKEW_MS = 2 * 60 * 1000;
const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600;

function storageGet(keys) {
  return chrome.storage.local.get(keys);
}

function storageSet(value) {
  return chrome.storage.local.set(value);
}

function storageRemove(keys) {
  return chrome.storage.local.remove(keys);
}

function now() {
  return Date.now();
}

function runtimeErrorMessage(prefix = 'Extension error') {
  return chrome.runtime.lastError ? `${prefix}: ${chrome.runtime.lastError.message}` : null;
}

function oauthSetupHint(extra = '') {
  const lines = [
    extra,
    'Google rejected the OAuth redirect URI. Add the exact redirect URI below to the same Web Application OAuth client that matches this client ID.',
    `Client ID: ${CLIENT_ID}`,
    `Current extension ID: ${EXTENSION_ID}`,
    `Authorized redirect URI to add: ${REDIRECT_URL}`,
    `Stable build redirect URI should be: ${STABLE_REDIRECT_URL}`,
    `Old v3 README redirect URI was: ${LEGACY_REDIRECT_URL_FROM_V3_README}`,
    'Use the popup Copy OAuth redirect URI button; do not type it manually.'
  ].filter(Boolean);
  return lines.join('\n');
}

function hasRequiredScopes(auth) {
  const granted = new Set(auth?.scopes || []);
  return SCOPES.every((scope) => granted.has(scope));
}

function isAccessTokenFresh(auth) {
  return Boolean(
    auth?.accessToken
    && auth?.accessTokenExpiry
    && auth.accessTokenExpiry - TOKEN_EXPIRY_SKEW_MS > now()
    && hasRequiredScopes(auth)
  );
}

async function readAuth() {
  const result = await storageGet([AUTH_KEY, 'access_token', 'token_expiry']);

  // Migrate old v3 storage keys.
  if (!result[AUTH_KEY] && result.access_token) {
    const migrated = {
      provider: 'implicit',
      accessToken: result.access_token,
      accessTokenExpiry: result.token_expiry || 0,
      scopes: SCOPES,
      updatedAt: now(),
      silentRenewAvailable: true
    };
    await saveAuth(migrated);
    await storageRemove(['access_token', 'token_expiry']);
    return migrated;
  }

  return result[AUTH_KEY] || null;
}

async function saveAuth(authPatch) {
  const current = (await storageGet([AUTH_KEY]))[AUTH_KEY] || {};
  const merged = { ...current, ...authPatch, updatedAt: now() };
  await storageSet({ [AUTH_KEY]: merged });
  return merged;
}

async function clearStoredAuth() {
  await storageRemove([AUTH_KEY, 'access_token', 'token_expiry', 'refresh_token']);
}

function getProfileUserInfo(accountStatus = 'ANY') {
  return new Promise((resolve) => {
    if (!chrome.identity?.getProfileUserInfo) {
      resolve({ email: '', id: '' });
      return;
    }
    try {
      chrome.identity.getProfileUserInfo({ accountStatus }, (info) => {
        if (chrome.runtime.lastError) {
          resolve({ email: '', id: '' });
          return;
        }
        resolve(info || { email: '', id: '' });
      });
    } catch (_) {
      resolve({ email: '', id: '' });
    }
  });
}

function launchWebAuthFlow(url, interactive = true) {
  return new Promise((resolve, reject) => {
    if (!chrome.identity?.launchWebAuthFlow) {
      reject(new Error('chrome.identity.launchWebAuthFlow is not available in this browser.'));
      return;
    }

    chrome.identity.launchWebAuthFlow({ url, interactive }, (responseUrl) => {
      const err = runtimeErrorMessage('Web OAuth failed');
      if (err) {
        reject(new Error(oauthSetupHint(err)));
        return;
      }
      if (!responseUrl) {
        reject(new Error('Authorization was cancelled or returned no redirect URL.'));
        return;
      }
      resolve(responseUrl);
    });
  });
}

function parseOAuthRedirect(responseUrl) {
  const url = new URL(responseUrl);
  const queryParams = new URLSearchParams(url.search);
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
  const params = new URLSearchParams([...queryParams.entries(), ...hashParams.entries()]);

  const error = params.get('error');
  if (error) {
    const description = params.get('error_description') || `OAuth error: ${error}`;
    throw new Error(oauthSetupHint(description));
  }
  return params;
}

function buildImplicitAuthUrl({ prompt = null, loginHint = '' } = {}) {
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', CLIENT_ID);
  authUrl.searchParams.set('redirect_uri', REDIRECT_URL);
  authUrl.searchParams.set('response_type', 'token');
  authUrl.searchParams.set('scope', SCOPES.join(' '));
  authUrl.searchParams.set('include_granted_scopes', 'true');

  // Do not use prompt=consent by default. It destroys the perceived session.
  if (prompt) authUrl.searchParams.set('prompt', prompt);
  if (loginHint) authUrl.searchParams.set('login_hint', loginHint);
  return authUrl.toString();
}

async function acquireImplicitToken({ interactive = true, prompt = null } = {}) {
  const existing = await readAuth();
  const authUrl = buildImplicitAuthUrl({ prompt, loginHint: existing?.email || '' });
  const responseUrl = await launchWebAuthFlow(authUrl, interactive);
  const params = parseOAuthRedirect(responseUrl);

  const accessToken = params.get('access_token');
  if (!accessToken) throw new Error('OAuth redirect did not contain an access token.');

  const expiresIn = Number(params.get('expires_in') || DEFAULT_TOKEN_LIFETIME_SECONDS);
  const scope = params.get('scope');
  const profile = await getProfileUserInfo('ANY');

  const auth = await saveAuth({
    provider: 'implicit',
    accessToken,
    accessTokenExpiry: now() + expiresIn * 1000,
    tokenType: params.get('token_type') || 'Bearer',
    scopes: scope ? scope.split(/\s+/).filter(Boolean) : SCOPES,
    email: profile.email || existing?.email || '',
    accountId: profile.id || existing?.accountId || '',
    silentRenewAvailable: true
  });
  return auth.accessToken;
}

async function refreshImplicitToken({ interactive = false } = {}) {
  try {
    // Reuse the existing Google browser session. This usually succeeds without a visible login page
    // if the account is still signed in to Google inside the browser.
    return await acquireImplicitToken({ interactive: false, prompt: 'none' });
  } catch (silentError) {
    await saveAuth({ accessToken: null, accessTokenExpiry: 0 });
    if (!interactive) throw silentError;
    return acquireImplicitToken({ interactive: true, prompt: null });
  }
}

async function getAccessToken({ interactive = true, forceRefresh = false, selectAccount = false } = {}) {
  const auth = await readAuth();
  if (!forceRefresh && isAccessTokenFresh(auth)) return auth.accessToken;

  if (auth?.provider === 'implicit') {
    return refreshImplicitToken({ interactive });
  }

  if (!interactive) {
    return acquireImplicitToken({ interactive: false, prompt: 'none' });
  }

  return acquireImplicitToken({ interactive: true, prompt: selectAccount ? 'select_account' : null });
}

async function authorizedFetch(url, options = {}, { interactive = true, retry = true } = {}) {
  let token = await getAccessToken({ interactive });
  let response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });

  if (response.status !== 401 || !retry) return response;

  token = await getAccessToken({ interactive, forceRefresh: true });
  return fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });
}

function normalizeHtmlDocument(htmlContent) {
  const trimmed = String(htmlContent || '').trim();
  if (!trimmed) throw new Error('No HTML content received for export.');

  if (/<!doctype html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) {
    return trimmed;
  }

  return `<!doctype html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Studio Ultimate Export</title>
</head>
<body>${trimmed}</body>
</html>`;
}

function generateTitle(html) {
  let text = String(html || '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  text = text.slice(0, 72).replace(/[\\/:*?"<>|#{}%~&]/g, '').trim();
  const date = new Date().toISOString().slice(0, 10);
  return text ? `${text} — ${date}` : `Studio Ultimate Export — ${date}`;
}


async function applyGoogleDocMargins(documentId) {
  if (!documentId) return;
  const body = JSON.stringify({
    requests: [
      {
        updateDocumentStyle: {
          documentStyle: {
            marginTop: { magnitude: DOC_MARGIN_POINTS.top, unit: 'PT' },
            marginRight: { magnitude: DOC_MARGIN_POINTS.right, unit: 'PT' },
            marginBottom: { magnitude: DOC_MARGIN_POINTS.bottom, unit: 'PT' },
            marginLeft: { magnitude: DOC_MARGIN_POINTS.left, unit: 'PT' }
          },
          fields: 'marginTop,marginRight,marginBottom,marginLeft'
        }
      }
    ]
  });

  const response = await authorizedFetch(DOCS_BATCH_UPDATE_ENDPOINT(documentId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body
  }, { interactive: true, retry: true });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Document margin update failed (${response.status}): ${text || response.statusText}`);
  }
}

async function handleHtmlDocCreation(htmlContent, sendResponse) {
  try {
    const fullHtml = normalizeHtmlDocument(htmlContent);
    const metadata = {
      name: generateTitle(fullHtml),
      mimeType: 'application/vnd.google-apps.document'
    };

    const boundary = `studio_ultimate_${crypto.randomUUID().replace(/-/g, '')}`;
    const body = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify(metadata),
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      '',
      fullHtml,
      `--${boundary}--`,
      ''
    ].join('\r\n');

    const response = await authorizedFetch(DRIVE_UPLOAD_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    }, { interactive: true, retry: true });

    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }

    if (!response.ok) {
      const message = data?.error?.message || data.error_description || data.error || text || `HTTP ${response.status}`;
      throw new Error(`Drive upload failed (${response.status}): ${message}`);
    }

    let marginWarning = '';
    try {
      await applyGoogleDocMargins(data.id);
    } catch (marginError) {
      console.warn('[Studio Ultimate] Margin update warning:', marginError);
      marginWarning = marginError.message || String(marginError);
    }

    const docUrl = data.webViewLink || `https://docs.google.com/document/d/${data.id}/edit`;

    try {
      await recordExport({
        format: 'gdoc',
        fileName: data.name || metadata.name,
        title: data.name || metadata.name,
        bytes: fullHtml.length,
        url: docUrl
      });
    } catch (_) {}

    sendResponse({ success: true, url: docUrl, id: data.id, name: data.name, warning: marginWarning });
  } catch (error) {
    console.error('[Studio Ultimate] Export failed:', error);
    sendResponse({ success: false, error: error.message || String(error) });
  }
}

async function getAuthStatus(sendResponse) {
  try {
    const auth = await readAuth();
    const profile = await getProfileUserInfo('ANY');
    const hasLiveAccess = isAccessTokenFresh(auth);
    const canSilentRenew = auth?.provider === 'implicit';

    sendResponse({
      authenticated: Boolean(hasLiveAccess || canSilentRenew),
      provider: auth?.provider || 'none',
      email: auth?.email || profile.email || '',
      accountId: auth?.accountId || profile.id || '',
      accessTokenExpiresAt: auth?.accessTokenExpiry || null,
      refreshAvailable: false,
      silentRenewAvailable: canSilentRenew,
      scopes: auth?.scopes || [],
      extensionId: EXTENSION_ID,
      redirectUrl: REDIRECT_URL,
      legacyRedirectUrl: LEGACY_REDIRECT_URL_FROM_V3_README,
      expectedStableRedirectUrl: STABLE_REDIRECT_URL,
      clientId: CLIENT_ID
    });
  } catch (error) {
    sendResponse({ authenticated: false, provider: 'none', error: error.message });
  }
}

async function signOut(sendResponse) {
  try {
    const auth = await readAuth();
    const token = auth?.accessToken;
    if (token) {
      await fetch(`${REVOKE_ENDPOINT}?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => null);
    }
    await clearStoredAuth();
    sendResponse({ success: true });
  } catch (error) {
    await clearStoredAuth();
    sendResponse({ success: false, error: error.message || 'Local auth cleared, but remote revoke may have failed.' });
  }
}

async function readExportHistory() {
  const result = await storageGet([EXPORT_HISTORY_KEY]);
  const list = result[EXPORT_HISTORY_KEY];
  return Array.isArray(list) ? list : [];
}

async function recordExport(entry) {
  const safeEntry = {
    format: String(entry?.format || 'unknown'),
    fileName: String(entry?.fileName || ''),
    title: String(entry?.title || '').slice(0, 200),
    bytes: Number.isFinite(entry?.bytes) ? Number(entry.bytes) : 0,
    url: typeof entry?.url === 'string' ? entry.url : null,
    at: now()
  };
  const history = await readExportHistory();
  history.unshift(safeEntry);
  while (history.length > EXPORT_HISTORY_MAX) history.pop();
  await storageSet({ [EXPORT_HISTORY_KEY]: history });
  return safeEntry;
}

async function clearExportHistory() {
  await storageRemove([EXPORT_HISTORY_KEY]);
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request?.action) return false;

  if (request.action === 'create_doc_html') {
    handleHtmlDocCreation(request.html, sendResponse);
    return true;
  }

  if (request.action === 'get_auth_status') {
    getAuthStatus(sendResponse);
    return true;
  }

  if (request.action === 'sign_in') {
    getAccessToken({ interactive: true, selectAccount: false })
      .then(() => getAuthStatus(sendResponse))
      .catch((error) => sendResponse({ success: false, authenticated: false, error: error.message || oauthSetupHint('Authorization failed.') }));
    return true;
  }

  if (request.action === 'reconnect') {
    clearStoredAuth()
      .then(() => getAccessToken({ interactive: true, selectAccount: true }))
      .then(() => getAuthStatus(sendResponse))
      .catch((error) => sendResponse({ success: false, authenticated: false, error: error.message || oauthSetupHint('Authorization failed.') }));
    return true;
  }

  if (request.action === 'sign_out') {
    signOut(sendResponse);
    return true;
  }

  if (request.action === 'diagnostics') {
    readAuth().then((auth) => sendResponse({
      extensionId: EXTENSION_ID,
      redirectUrl: REDIRECT_URL,
      legacyRedirectUrl: LEGACY_REDIRECT_URL_FROM_V3_README,
      expectedStableRedirectUrl: STABLE_REDIRECT_URL,
      clientId: CLIENT_ID,
      scopes: SCOPES,
      auth: auth ? {
        provider: auth.provider,
        email: auth.email,
        accessTokenExpiresAt: auth.accessTokenExpiry,
        refreshAvailable: false,
        silentRenewAvailable: auth.provider === 'implicit',
        scopes: auth.scopes
      } : null
    }));
    return true;
  }

  if (request.action === 'record_export') {
    recordExport(request)
      .then((entry) => sendResponse({ success: true, entry }))
      .catch((error) => sendResponse({ success: false, error: error.message || String(error) }));
    return true;
  }

  if (request.action === 'get_export_history') {
    readExportHistory()
      .then((history) => sendResponse({ success: true, history }))
      .catch((error) => sendResponse({ success: false, error: error.message || String(error), history: [] }));
    return true;
  }

  if (request.action === 'clear_export_history') {
    clearExportHistory()
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message || String(error) }));
    return true;
  }

  return false;
});
