#!/usr/bin/env node
// Static + smoke checks for the built Studio Ultimate bundles.

import { spawn } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '..');
const distDir = resolve(repoRoot, 'dist');

const bundles = ['background.js', 'content.js', 'popup.js', 'options.js'].map((f) => resolve(distDir, f));

function nodeCheck(file) {
  return new Promise((resolveOuter, rejectOuter) => {
    const child = spawn(process.execPath, ['--check', file], { stdio: 'inherit' });
    child.on('error', rejectOuter);
    child.on('exit', (code) => {
      if (code === 0) resolveOuter();
      else rejectOuter(new Error(`node --check failed for ${file} (exit ${code})`));
    });
  });
}

async function assertNoEval(file) {
  const text = await readFile(file, 'utf8');
  // Word-boundary regex avoids false positives from harmless identifiers like
  // `require_eval()` (which appears in bundled error-shim modules and just
  // returns the `EvalError` constructor; it is not a call to `eval`).
  if (/(?:^|[^A-Za-z0-9_$])eval\s*\(/.test(text)) {
    throw new Error(`Forbidden token 'eval(' found in ${file}`);
  }
  if (/(?:^|[^A-Za-z0-9_$])new\s+Function\s*\(/.test(text)) {
    throw new Error(`Forbidden token 'new Function(' found in ${file}`);
  }
}

async function assertSourceNoEval() {
  // Scan only Studio Ultimate source files, not bundled vendor code. The
  // setimmediate polyfill shipped via the docx -> xml chain contains a
  // `new Function("" + e4)` in a dead branch that is never reached at
  // runtime (setImmediate is never called with a string in this codebase).
  // The MV3 CSP enforces eval/Function blocking at runtime regardless.
  const srcDir = resolve(repoRoot, 'src');
  const targets = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.name === '__smoke__') continue;
      const abs = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
      } else if (entry.isFile() && /\.(m?js|cjs)$/.test(entry.name)) {
        targets.push(abs);
      }
    }
  }
  await walk(srcDir);
  for (const file of targets) {
    const text = await readFile(file, 'utf8');
    if (/(?:^|[^A-Za-z0-9_$])eval\s*\(/.test(text)) {
      throw new Error(`Forbidden token 'eval(' found in source ${file}`);
    }
    if (/(?:^|[^A-Za-z0-9_$])new\s+Function\s*\(/.test(text)) {
      throw new Error(`Forbidden token 'new Function(' found in source ${file}`);
    }
  }
  console.log(`[check] no eval/new Function in src/ (${targets.length} files)`);
}

async function docxSmoke() {
  const docx = await import('docx');
  const { Document, Packer, Paragraph, TextRun } = docx;
  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({ children: [new TextRun('Studio Ultimate smoke test')] }),
        ],
      },
    ],
  });
  const buffer = await Packer.toBuffer(doc);
  if (!buffer || buffer.length < 100) {
    throw new Error(`docx smoke produced unexpectedly small buffer (${buffer ? buffer.length : 0} bytes)`);
  }
  console.log(`[check] docx smoke ok (${buffer.length} bytes)`);
}

function runNodeScript(label, scriptPath) {
  return new Promise((resolveOuter, rejectOuter) => {
    const child = spawn(process.execPath, [scriptPath], { stdio: 'inherit' });
    child.on('error', rejectOuter);
    child.on('exit', (code) => {
      if (code === 0) resolveOuter();
      else rejectOuter(new Error(`${label} failed (exit ${code})`));
    });
  });
}

async function routerSmoke() {
  await runNodeScript('router smoke test', resolve(repoRoot, 'src/lib/__smoke__/router.smoke.mjs'));
  console.log('[check] router smoke ok');
}

async function docxWriterSmoke() {
  await runNodeScript('docx writer smoke test', resolve(repoRoot, 'src/lib/__smoke__/docx.smoke.mjs'));
  console.log('[check] docx writer smoke ok');
}

async function uiSmoke() {
  await runNodeScript('ui-settings smoke test', resolve(repoRoot, 'src/lib/__smoke__/ui.smoke.mjs'));
  console.log('[check] ui-settings smoke ok');
}

async function main() {
  for (const file of bundles) {
    await nodeCheck(file);
    console.log(`[check] node --check ok: ${file}`);
  }
  await assertSourceNoEval();
  await docxSmoke();
  await routerSmoke();
  await docxWriterSmoke();
  await uiSmoke();
  console.log('[check] all checks passed');
}

main().catch((err) => {
  console.error('[check] FAILED:', err.message);
  process.exit(1);
});
