#!/usr/bin/env node
/**
 * Router smoke test (Node-runnable, NOT bundled).
 *
 * Boots the router with a stub fetch and a hand-built getSettings to verify:
 *   1. OpenRouter rotates from a 429 key to a 200 key, honoring Retry-After: 30.
 *   2. Groq with two 429 keys throws AllProvidersFailedError with attempts >= 2.
 *   3. Round-robin advances the key pointer between successive calls.
 *   4. maskKey hides the middle of an API key.
 *
 * Imports only ./providers/*.js and ./storage.js (for maskKey). Those modules
 * must not reference chrome.* at import time. We provide a minimal global
 * `chrome` shim defensively in case future edits add a top-level reference.
 */

import { AiRouter, AllProvidersFailedError } from '../providers/router.js';
import { OpenRouterProvider } from '../providers/openrouter.js';
import { GroqProvider } from '../providers/groq.js';
import { maskKey } from '../storage.js';

// Defensive shim: storage.js calls chrome.storage.local in its low-level
// helpers, but only inside getSettings/setSettings/etc. The smoke test
// imports maskKey only and never touches those, so chrome is not required.
// Still, set a stub so any future top-level use does not crash imports.
if (typeof globalThis.chrome === 'undefined') {
  globalThis.chrome = { runtime: { id: 'smoke-id' } };
}

let testNum = 0;
function fail(msg) {
  console.log(`FAIL: ${msg}`);
  process.exit(1);
}

function assert(cond, msg) {
  if (!cond) fail(msg);
}

function makeResponse({ status, body, headers = {} }) {
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return headerMap.get(String(name).toLowerCase()) ?? null;
      },
    },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function okBody(text) {
  return { choices: [{ message: { content: text } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
}

function makeFetchScript(scripted) {
  // scripted is an array of (url, init) -> response. Returns a function that
  // walks through them in order and explodes if it runs out.
  let i = 0;
  return async (_url, _init) => {
    if (i >= scripted.length) {
      throw new Error(`stub fetch out of scripted responses at call #${i}`);
    }
    const next = scripted[i++];
    return makeResponse(next);
  };
}

function buildSettings({ provider, keys, model = 'm1' }) {
  return {
    defaultProvider: provider,
    rotation: { strategy: 'round_robin', cooldownMs: 60_000, maxRetriesPerCall: 4 },
    providers: {
      openrouter: {
        enabled: true,
        models: provider === 'openrouter' ? [{ id: 'mid', name: model }] : [],
        keys: provider === 'openrouter' ? keys : [],
      },
      groq: {
        enabled: true,
        models: provider === 'groq' ? [{ id: 'mid', name: model }] : [],
        keys: provider === 'groq' ? keys : [],
      },
    },
  };
}

async function test1_openrouterRotates() {
  testNum = 1;
  const settings = buildSettings({
    provider: 'openrouter',
    keys: [
      { id: 'k1', label: 'first', value: 'sk-fail' },
      { id: 'k2', label: 'second', value: 'sk-ok' },
    ],
  });
  const fetchImpl = makeFetchScript([
    {
      status: 429,
      headers: { 'Retry-After': '30' },
      body: { error: { code: 'rate_limit_exceeded', message: 'slow down' } },
    },
    { status: 200, body: okBody('hello-from-k2') },
  ]);
  const router = new AiRouter({
    getSettings: async () => settings,
    providers: { openrouter: new OpenRouterProvider(), groq: new GroqProvider() },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    fetchImpl,
  });

  const result = await router.chat([{ role: 'user', content: 'hi' }], { provider: 'openrouter' });
  assert(result.content === 'hello-from-k2', `expected k2 content, got ${JSON.stringify(result.content)}`);
  assert(result.keyId === 'k2', `expected keyId k2, got ${result.keyId}`);
  const cooldown = router.cooldowns.get('openrouter:k1');
  assert(typeof cooldown === 'number', 'k1 should have a cooldown');
  assert(
    cooldown > Date.now() + 28_000,
    `cooldown for k1 should honor Retry-After: 30s; got ${cooldown - Date.now()}ms from now`,
  );
  console.log('[smoke] test 1 ok (openrouter rotates 429 -> 200, Retry-After honored)');
}

async function test2_groqAllFail() {
  testNum = 2;
  const settings = buildSettings({
    provider: 'groq',
    keys: [
      { id: 'gk1', label: 'a', value: 'gsk_aaa' },
      { id: 'gk2', label: 'b', value: 'gsk_bbb' },
    ],
    model: 'llama-3.1-8b-instant',
  });
  const fetchImpl = makeFetchScript([
    { status: 429, headers: { 'Retry-After': '5' }, body: { error: { code: 'rate_limit_exceeded' } } },
    { status: 429, headers: { 'Retry-After': '5' }, body: { error: { code: 'rate_limit_exceeded' } } },
  ]);
  const router = new AiRouter({
    getSettings: async () => settings,
    providers: { openrouter: new OpenRouterProvider(), groq: new GroqProvider() },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    fetchImpl,
  });

  let caught = null;
  try {
    await router.chat([{ role: 'user', content: 'hi' }], { provider: 'groq' });
  } catch (err) {
    caught = err;
  }
  assert(caught != null, 'expected an error when all keys 429');
  assert(
    caught instanceof AllProvidersFailedError,
    `expected AllProvidersFailedError; got ${caught?.name || typeof caught}: ${caught?.message}`,
  );
  assert(
    Array.isArray(caught.attempts) && caught.attempts.length >= 2,
    `expected attempts.length >= 2; got ${caught?.attempts?.length}`,
  );
  console.log('[smoke] test 2 ok (groq all keys 429 -> AllProvidersFailedError)');
}

async function test3_roundRobin() {
  testNum = 3;
  const settings = buildSettings({
    provider: 'openrouter',
    keys: [
      { id: 'r1', label: 'a', value: 'sk-aaa' },
      { id: 'r2', label: 'b', value: 'sk-bbb' },
    ],
  });
  const fetchImpl = makeFetchScript([
    { status: 200, body: okBody('first') },
    { status: 200, body: okBody('second') },
  ]);
  const router = new AiRouter({
    getSettings: async () => settings,
    providers: { openrouter: new OpenRouterProvider(), groq: new GroqProvider() },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    fetchImpl,
  });
  const a = await router.chat([{ role: 'user', content: 'one' }]);
  const b = await router.chat([{ role: 'user', content: 'two' }]);
  assert(a.keyId !== b.keyId, `expected round-robin to use different keys; got ${a.keyId} and ${b.keyId}`);
  console.log('[smoke] test 3 ok (round-robin advances key pointer)');
}

function test4_maskKey() {
  testNum = 4;
  const masked = maskKey('gsk_abcdefghijklmnop');
  assert(typeof masked === 'string', 'maskKey should return a string');
  assert(masked.length === 10, `maskKey length should be 10 (3+3+4); got ${masked.length} (${masked})`);
  assert(!masked.includes('efghij'), `maskKey must hide middle chars; got ${masked}`);
  assert(masked.startsWith('gsk') && masked.endsWith('mnop'), `unexpected mask shape: ${masked}`);
  console.log('[smoke] test 4 ok (maskKey hides middle bytes)');
}

async function main() {
  try {
    await test1_openrouterRotates();
    await test2_groqAllFail();
    await test3_roundRobin();
    test4_maskKey();
    console.log('PASS');
    process.exit(0);
  } catch (err) {
    fail(`test ${testNum} threw unexpectedly: ${err?.stack || err?.message || err}`);
  }
}

main();
