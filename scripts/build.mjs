#!/usr/bin/env node
// Build script for Studio Ultimate extension. Bundles three IIFE entries
// from src/ into dist/ using the esbuild API.

import { build, context } from 'esbuild';
import { rm, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '..');
const distDir = resolve(repoRoot, 'dist');

const watchMode = process.argv.includes('--watch');

const entries = [
  {
    name: 'background',
    entryPoint: resolve(repoRoot, 'src/background/index.js'),
    outfile: resolve(distDir, 'background.js'),
  },
  {
    name: 'content',
    entryPoint: resolve(repoRoot, 'src/content/index.js'),
    outfile: resolve(distDir, 'content.js'),
    banner: { js: '/* Studio Ultimate content script bundle. */' },
  },
  {
    name: 'popup',
    entryPoint: resolve(repoRoot, 'src/popup/index.js'),
    outfile: resolve(distDir, 'popup.js'),
  },
  {
    name: 'options',
    entryPoint: resolve(repoRoot, 'src/popup/options.js'),
    outfile: resolve(distDir, 'options.js'),
  },
];

function makeOptions(entry) {
  const options = {
    entryPoints: [entry.entryPoint],
    outfile: entry.outfile,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    minify: false,
    sourcemap: false,
    logLevel: 'info',
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
  };
  if (entry.banner) {
    options.banner = entry.banner;
  }
  return options;
}

async function cleanDist() {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });
}

async function runOnce() {
  await cleanDist();
  for (const entry of entries) {
    await build(makeOptions(entry));
    console.log(`[build] ${entry.name} -> ${entry.outfile}`);
  }
}

async function runWatch() {
  await mkdir(distDir, { recursive: true });
  const ctxs = [];
  for (const entry of entries) {
    const ctx = await context(makeOptions(entry));
    await ctx.watch();
    console.log(`[watch] ${entry.name} watching ${entry.entryPoint}`);
    ctxs.push(ctx);
  }
  // Keep process alive until SIGINT.
  await new Promise((resolveOuter) => {
    process.on('SIGINT', async () => {
      for (const ctx of ctxs) {
        await ctx.dispose();
      }
      resolveOuter();
    });
  });
}

if (watchMode) {
  await runWatch();
} else {
  await runOnce();
}
