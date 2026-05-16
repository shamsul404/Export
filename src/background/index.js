/**
 * Studio Ultimate Background Worker v6.0.0
 *
 * Android Chromium compatibility build with stable development extension ID and rich export formatting.
 *
 * Important design choice:
 * - This build intentionally DOES NOT use manifest.oauth2 or chrome.identity.getAuthToken().
 * - The user's original extension worked with a Google Cloud "Web application" OAuth client
 *   through chrome.identity.launchWebAuthFlow + implicit response_type=token.
 * - Adding manifest.oauth2 / getAuthToken can make the browser start a native Chrome-extension
 *   OAuth flow with the wrong client type, producing Google's redirect_uri_mismatch page before
 *   the fallback code ever runs.
 *
 * Session improvement without breaking the old setup:
 * - no repeated prompt=consent
 * - cached token with expiry skew
 * - silent re-auth using prompt=none when possible
 * - automatic one-time retry after Drive 401
 *
 * v6 additions:
 * - AI provider abstraction (OpenRouter, Groq) with multi-key + multi-model rotation.
 * - Settings stored in chrome.storage.local under 'studioAiSettings' (light obfuscation).
 * - New message actions: ai_settings_get/set/reset, ai_test_provider, ai_chat.
 */

import {
  getSettings,
  setSettings,
  getSettingsForUi,
  getDecodedKeys,
} from '../lib/storage.js';
import { createLogger } from '../lib/logger.js';
import { OpenRouterProvider } from '../lib/providers/openrouter.js';
import { GroqProvider } from '../lib/providers/groq.js';
import { AiRouter, AllProvidersFailedError } from '../lib/providers/router.js';
import { ProviderError } from '../lib/providers/base.js';

const log = createLogger('background');

/**
 * Build the settings view that the router consumes: same shape as
 * getSettings(), but each provider's `keys` array contains plaintext
 * `value` strings via getDecodedKeys(). Background-internal only.
 */
async function getDecodedSettings() {
  const stored = await getSettings();
  return {
    ...stored,
    providers: {
      ...stored.providers,
      openrouter: {
        ...stored.providers.openrouter,
        keys: await getDecodedKeys('openrouter'),
      },
      groq: {
        ...stored.providers.groq,
        keys: await getDecodedKeys('groq'),
      },
    },
  };
}

const router = new AiRouter({
  getSettings: getDecodedSettings,
  providers: {
    openrouter: new OpenRouterProvider(),
    groq: new GroqProvider(),
  },
  logger: log,
});

const PING_MESSAGES = [
  { role: 'user', content: 'reply with the single word: ok' },
];

async function handleAiSettingsGet(sendResponse) {
  try {
    const view = await getSettingsForUi();
    sendResponse({ success: true, settings: view });
  } catch (error) {
    log.error('ai_settings_get failed', error);
    sendResponse({ success: false, error: error.message || String(error) });
  }
}

async function handleAiSettingsSet(patch, sendResponse) {
  try {
    await setSettings(patch || {});
    const view = await getSettingsForUi();
    sendResponse({ success: true, settings: view });
  } catch (error) {
    log.error('ai_settings_set failed', error);
    sendResponse({ success: false, error: error.message || String(error) });
  }
}

async function handleAiSettingsReset(sendResponse) {
  try {
    await chrome.storage.local.remove('studioAiSettings');
    const view = await getSettingsForUi();
    sendResponse({ success: true, settings: view });
  } catch (error) {
    log.error('ai_settings_reset failed', error);
    sendResponse({ success: false, error: error.message || String(error) });
  }
}

async function handleAiTestProvider(request, sendResponse) {
  const { provider, model, keyId } = request || {};
  try {
    if (!provider) throw new Error('provider is required');
    if (!model) throw new Error('model is required');

    if (keyId) {
      const keys = await getDecodedKeys(provider);
      const keyEntry = keys.find((k) => k.id === keyId);
      if (!keyEntry) throw new Error(`Key not found: ${keyId}`);
      const started = Date.now();
      const result = await router.pingProviderWithKey({
        provider,
        model,
        keyEntry,
        messages: PING_MESSAGES,
        options: { temperature: 0, maxTokens: 16 },
      });
      sendResponse({
        success: true,
        latencyMs: result.latencyMs ?? Date.now() - started,
        content: result.content,
        usedKeyId: result.keyId,
      });
      return;
    }

    const result = await router.chat(PING_MESSAGES, {
      provider,
      model,
      temperature: 0,
      maxTokens: 16,
    });
    sendResponse({
      success: true,
      latencyMs: result.latencyMs,
      content: result.content,
      usedKeyId: result.keyId,
    });
  } catch (error) {
    const payload = { success: false, error: error.message || String(error) };
    if (error instanceof ProviderError) payload.status = error.status;
    log.error('ai_test_provider failed', { provider, model, error: payload.error });
    sendResponse(payload);
  }
}

async function handleAiChat(request, sendResponse) {
  try {
    const { messages, provider, model, system, temperature, maxTokens } = request || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new Error('messages must be a non-empty array');
    }
    const result = await router.chat(messages, {
      provider,
      model,
      system,
      temperature,
      maxTokens,
    });
    sendResponse({
      success: true,
      content: result.content,
      provider: result.provider,
      model: result.model,
      keyId: result.keyId,
      usage: result.usage,
    });
  } catch (error) {
    const payload = { success: false, error: error.message || String(error) };
    if (error instanceof AllProvidersFailedError) {
      payload.attempts = error.attempts;
    } else if (error instanceof ProviderError) {
      payload.status = error.status;
    }
    log.error('ai_chat failed', payload);
    sendResponse(payload);
  }
}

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

  if (request.action === 'ai_settings_get') {
    handleAiSettingsGet(sendResponse);
    return true;
  }

  if (request.action === 'ai_settings_set') {
    handleAiSettingsSet(request.patch, sendResponse);
    return true;
  }

  if (request.action === 'ai_settings_reset') {
    handleAiSettingsReset(sendResponse);
    return true;
  }

  if (request.action === 'ai_test_provider') {
    handleAiTestProvider(request, sendResponse);
    return true;
  }

  if (request.action === 'ai_chat') {
    handleAiChat(request, sendResponse);
    return true;
  }

  return false;
});
