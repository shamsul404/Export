/**
 * Studio Ultimate shared UI helpers.
 *
 * Used by both the popup (`src/popup/index.js`) and the options page
 * (`src/popup/options.js`). Pure helpers only; the file must be importable
 * under Node for the smoke test, so any chrome.* access is guarded.
 */

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#039;',
};

/**
 * Escape a string for safe HTML insertion.
 * @param {*} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/**
 * Trailing-edge debounce. The wrapped fn is called with the most recent args
 * after `ms` milliseconds of quiet have elapsed.
 *
 * @template {(...args: any[]) => any} F
 * @param {F} fn
 * @param {number} ms
 * @returns {F & { cancel(): void }}
 */
export function debounce(fn, ms) {
  let timer = null;
  let lastArgs = null;
  let lastThis = null;
  function wrapped(...args) {
    lastArgs = args;
    lastThis = this;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const a = lastArgs;
      const t = lastThis;
      lastArgs = null;
      lastThis = null;
      fn.apply(t, a);
    }, ms);
  }
  wrapped.cancel = function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    lastArgs = null;
    lastThis = null;
  };
  return wrapped;
}

const HAS_DOM = typeof document !== 'undefined' && typeof document.createDocumentFragment === 'function';

function isNodeLike(v) {
  return v && typeof v === 'object' && typeof v.nodeType === 'number';
}

/**
 * Tagged template literal that builds a DocumentFragment with auto-escaped
 * interpolations. Strings are HTML-escaped, Nodes / DocumentFragments are
 * appended directly, and arrays of either are appended in order.
 *
 * In a Node environment (no DOM), returns a plain object describing the
 * interleaved parts so the smoke test can inspect them without a DOM shim.
 *
 * @param {TemplateStringsArray} strings
 * @param  {...any} values
 * @returns {DocumentFragment | { __htmlFragment: true, parts: Array<{ kind: string, value: any }> }}
 */
export function html(strings, ...values) {
  if (!HAS_DOM) {
    const parts = [];
    for (let i = 0; i < strings.length; i++) {
      parts.push({ kind: 'literal', value: strings[i] });
      if (i < values.length) {
        const v = values[i];
        if (Array.isArray(v)) {
          parts.push({ kind: 'array', value: v.map((item) => describeInterpolation(item)) });
        } else {
          parts.push(describeInterpolation(v));
        }
      }
    }
    return { __htmlFragment: true, parts };
  }

  // Build an HTML string with placeholders, then assemble the fragment so
  // that Node interpolations are inserted at the correct positions.
  const placeholders = [];
  let htmlString = '';
  for (let i = 0; i < strings.length; i++) {
    htmlString += strings[i];
    if (i < values.length) {
      const v = values[i];
      if (isNodeLike(v) || Array.isArray(v)) {
        const id = `__studio_slot_${i}__`;
        placeholders.push({ id, value: v });
        htmlString += `<template data-slot="${id}"></template>`;
      } else {
        htmlString += escapeHtml(v);
      }
    }
  }

  const template = document.createElement('template');
  template.innerHTML = htmlString;
  const fragment = template.content;

  for (const { id, value } of placeholders) {
    const slot = fragment.querySelector(`template[data-slot="${id}"]`);
    if (!slot) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isNodeLike(item)) slot.parentNode.insertBefore(item, slot);
        else if (item != null) slot.parentNode.insertBefore(document.createTextNode(escapeHtml(item)), slot);
      }
    } else if (isNodeLike(value)) {
      slot.parentNode.insertBefore(value, slot);
    }
    slot.remove();
  }

  return fragment;
}

function describeInterpolation(v) {
  if (v == null) return { kind: 'string', value: '' };
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    return { kind: 'string', value: escapeHtml(v) };
  }
  if (isNodeLike(v)) return { kind: 'node', value: v };
  return { kind: 'string', value: escapeHtml(String(v)) };
}

/**
 * `document.querySelector` shortcut. Returns null if not found.
 */
export function $(selector, root) {
  const r = root || (typeof document !== 'undefined' ? document : null);
  return r ? r.querySelector(selector) : null;
}

/**
 * `document.querySelectorAll` -> Array.
 */
export function $$(selector, root) {
  const r = root || (typeof document !== 'undefined' ? document : null);
  if (!r) return [];
  return Array.from(r.querySelectorAll(selector));
}

function hasRuntimeMessaging() {
  return typeof chrome !== 'undefined' && chrome && chrome.runtime && typeof chrome.runtime.sendMessage === 'function';
}

/**
 * Promise wrapper around `chrome.runtime.sendMessage`. Rejects with the
 * runtime.lastError if any. No-op outside the extension context.
 */
export function sendMessage(message) {
  return new Promise((resolve, reject) => {
    if (!hasRuntimeMessaging()) {
      reject(new Error('chrome.runtime.sendMessage is not available'));
      return;
    }
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

/**
 * Read the AI settings via the background `ai_settings_get` action.
 * @returns {Promise<object>} the masked settings view.
 */
export async function readSettings() {
  const response = await sendMessage({ action: 'ai_settings_get' });
  if (!response || response.success === false) {
    throw new Error(response && response.error ? response.error : 'Failed to read settings');
  }
  return response.settings;
}

/**
 * Send an `ai_settings_set` patch to background.
 * @param {object} patch
 * @returns {Promise<object>} the updated masked settings view.
 */
export async function writeSettings(patch) {
  const response = await sendMessage({ action: 'ai_settings_set', patch });
  if (!response || response.success === false) {
    throw new Error(response && response.error ? response.error : 'Failed to save settings');
  }
  return response.settings;
}

/**
 * Send the `ai_settings_reset` action.
 */
export async function resetSettings() {
  const response = await sendMessage({ action: 'ai_settings_reset' });
  if (!response || response.success === false) {
    throw new Error(response && response.error ? response.error : 'Failed to reset settings');
  }
  return response.settings;
}
