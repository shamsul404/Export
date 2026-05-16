#!/usr/bin/env node
// Produces a zip of the loadable extension at studio-ultimate-<version>.zip.

import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, join } from 'node:path';
import JSZip from 'jszip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '..');

async function readManifestVersion() {
  const text = await readFile(resolve(repoRoot, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(text);
  if (!manifest.version) throw new Error('manifest.json missing version');
  return manifest.version;
}

async function addFile(zip, absPath, zipPath) {
  const data = await readFile(absPath);
  zip.file(zipPath, data);
}

async function addDirectory(zip, absDir, zipPrefix) {
  const entries = await readdir(absDir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = join(absDir, entry.name);
    const rel = zipPrefix ? `${zipPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await addDirectory(zip, abs, rel);
    } else if (entry.isFile()) {
      await addFile(zip, abs, rel);
    }
  }
}

async function main() {
  const version = await readManifestVersion();
  const zip = new JSZip();

  const topLevel = ['manifest.json', 'icon.png', 'popup.html', 'options.html', 'html2canvas.min.js'];
  for (const name of topLevel) {
    await addFile(zip, resolve(repoRoot, name), name);
  }

  const distDir = resolve(repoRoot, 'dist');
  try {
    await stat(distDir);
  } catch {
    throw new Error('dist/ does not exist; run npm run build first.');
  }
  await addDirectory(zip, distDir, 'dist');

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const outPath = resolve(repoRoot, `studio-ultimate-${version}.zip`);
  await writeFile(outPath, buffer);
  console.log(`[package] wrote ${relative(repoRoot, outPath)} (${buffer.length} bytes)`);
}

main().catch((err) => {
  console.error('[package] FAILED:', err.message);
  process.exit(1);
});
