import { defineConfig } from 'wxt';

// https://wxt.dev/api/config.html
export default defineConfig({
  manifestVersion: 3,
  // Make wxt's `@` alias resolve to `src/` (matches tsconfig + vitest).
  // entrypointsDir stays at the project root where wxt found them in FEAT-001.
  srcDir: 'src',
  entrypointsDir: '../entrypoints',
  publicDir: '../public',
  manifest: ({ browser }) => ({
    name: 'Export DOCX',
    description: 'Export the current web page to a high-fidelity DOCX document.',
    version: '0.1.0',
    permissions: ['activeTab', 'storage', 'scripting', 'downloads'],
    // host_permissions are required so that, when the user explicitly invokes
    // the export action, the extension can read the page DOM and download a
    // generated file. The action is always user-initiated.
    host_permissions: ['<all_urls>'],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      96: 'icon/96.png',
      128: 'icon/128.png',
    },
    // Strict CSP: no remote code, no eval. Default for MV3 is already strict;
    // we set it explicitly to make the intent visible and to fail closed if
    // a future change weakens it.
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'; base-uri 'self';",
    },
    web_accessible_resources: [],
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'export-docx@kiro.local',
              strict_min_version: '115.0',
            },
          },
        }
      : {}),
  }),
});
