#!/usr/bin/env node
// Static + smoke checks for the built Studio Ultimate bundles.

import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '..');
const distDir = resolve(repoRoot, 'dist');

const bundles = ['background.js', 'content.js', 'popup.js'].map((f) => resolve(distDir, f));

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
  if (text.includes('eval(')) {
    throw new Error(`Forbidden token 'eval(' found in ${file}`);
  }
  if (text.includes('new Function(')) {
    throw new Error(`Forbidden token 'new Function(' found in ${file}`);
  }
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

async function routerSmoke() {
  const smokePath = resolve(repoRoot, 'src/lib/__smoke__/router.smoke.mjs');
  await new Promise((resolveOuter, rejectOuter) => {
    const child = spawn(process.execPath, [smokePath], { stdio: 'inherit' });
    child.on('error', rejectOuter);
    child.on('exit', (code) => {
      if (code === 0) resolveOuter();
      else rejectOuter(new Error(`router smoke test failed (exit ${code})`));
    });
  });
  console.log('[check] router smoke ok');
}

async function main() {
  for (const file of bundles) {
    await nodeCheck(file);
    console.log(`[check] node --check ok: ${file}`);
  }
  for (const file of bundles) {
    await assertNoEval(file);
    console.log(`[check] no eval/new Function in ${file}`);
  }
  await docxSmoke();
  await routerSmoke();
  console.log('[check] all checks passed');
}

main().catch((err) => {
  console.error('[check] FAILED:', err.message);
  process.exit(1);
});
