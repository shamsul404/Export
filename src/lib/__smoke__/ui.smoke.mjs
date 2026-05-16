#!/usr/bin/env node
/**
 * Smoke test for ui-settings.js helpers.
 *
 * Verifies:
 *   1. debounce calls the wrapped fn once, with the LAST args, after the wait window.
 *   2. escapeHtml turns '<script>' into '&lt;script&gt;'.
 *   3. html`<p>${'<bad>'}</p>` produces a fragment-shaped object whose
 *      interpolation slot contains the escaped form '&lt;bad&gt;'.
 */

import { debounce, escapeHtml, html } from '../ui-settings.js';

let testNum = 0;
function fail(msg) {
  console.log(`FAIL: ${msg}`);
  process.exit(1);
}
function assert(cond, msg) {
  if (!cond) fail(msg);
}

async function test1_debounceTrailingEdge() {
  testNum = 1;
  const calls = [];
  const wrapped = debounce((label) => calls.push(label), 30);
  wrapped('a');
  wrapped('b');
  wrapped('c');
  // Before the timeout fires, no calls.
  assert(calls.length === 0, `expected 0 calls before timeout, got ${calls.length}`);
  await new Promise((r) => setTimeout(r, 80));
  assert(calls.length === 1, `expected 1 trailing call, got ${calls.length}`);
  assert(calls[0] === 'c', `expected last args 'c', got '${calls[0]}'`);
  console.log('[smoke] test 1 ok (debounce trailing edge)');
}

function test2_escapeHtml() {
  testNum = 2;
  const out = escapeHtml('<script>alert("x")</script>');
  assert(
    out === '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
    `unexpected escapeHtml output: ${out}`,
  );
  console.log('[smoke] test 2 ok (escapeHtml)');
}

function test3_htmlTaggedTemplate() {
  testNum = 3;
  const result = html`<p>${'<bad>'}</p>`;
  // Under Node we expect the placeholder shape, not a DocumentFragment.
  assert(result && result.__htmlFragment === true, 'expected __htmlFragment shape under Node');
  assert(Array.isArray(result.parts) && result.parts.length === 3, `expected 3 parts, got ${result.parts && result.parts.length}`);
  assert(result.parts[0].kind === 'literal' && result.parts[0].value === '<p>', 'first literal mismatch');
  assert(result.parts[1].kind === 'string', `expected interpolated string part, got kind=${result.parts[1].kind}`);
  assert(
    result.parts[1].value === '&lt;bad&gt;',
    `expected escaped interpolation, got ${result.parts[1].value}`,
  );
  assert(result.parts[2].kind === 'literal' && result.parts[2].value === '</p>', 'closing literal mismatch');
  console.log('[smoke] test 3 ok (html`` escapes interpolations)');
}

async function main() {
  try {
    await test1_debounceTrailingEdge();
    test2_escapeHtml();
    test3_htmlTaggedTemplate();
    console.log('PASS');
    process.exit(0);
  } catch (err) {
    fail(`test ${testNum} threw unexpectedly: ${err && (err.stack || err.message) || err}`);
  }
}

main();
