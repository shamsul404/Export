# Security Policy

## Supported Versions

The latest published release of Export DOCX is the only supported version. Security fixes are issued against `main` and shipped in the next release.

## Reporting a Vulnerability

If you believe you have found a security issue in Export DOCX, please **do not open a public GitHub issue**. Instead, send a description of the problem to the project maintainers via a private channel:

- Open a [private security advisory](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) on the GitHub repository.
- Include reproduction steps, the affected version, and any relevant logs (with API keys redacted).

We will acknowledge new reports within 5 business days and aim to ship a fix or mitigation within 30 days for high severity issues.

## API Key Handling Guarantees

Export DOCX talks to third-party AI providers (OpenRouter, xAI Grok) only when the user explicitly configures and enables it. The extension makes the following commitments:

1. **Local storage only.** API keys live in `chrome.storage.local`. The extension never syncs them to any cloud account, never copies them into a remote database, and never embeds them in build artifacts.
2. **HTTPS only.** Outbound API calls go to `https://openrouter.ai/api/v1` and `https://api.x.ai/v1` exclusively. No other hosts are contacted.
3. **No telemetry.** The extension does not collect analytics, error reports, or usage metrics. There is no opt-out toggle because there is no telemetry to disable.
4. **Never logged.** API keys never appear in `console.*` calls or in thrown `Error` messages. The provider clients redact the configured key from upstream error bodies before surfacing them. Unit tests assert this discipline.
5. **Strict CSP.** The extension's content security policy disallows remote script loading and `eval`. All code is bundled at build time.
6. **Minimal permissions.** Each entry in the manifest gates a specific browser API, and the extension does not request anything else:
   - `activeTab` lets the popup ask the browser for the URL of the tab the user just clicked the toolbar icon on.
   - `storage` gates `chrome.storage.local`, where the user's settings (provider, model, API key) live.
   - `scripting` gates `chrome.scripting.executeScript`, which the service worker calls to inject the content script into a tab where it has not yet auto-loaded (a "cold" tab opened before the extension was installed).
   - `downloads` gates `chrome.downloads.download`, the API that writes the generated DOCX to the user's filesystem.
   - `host_permissions: ['<all_urls>']` lets the content script read the DOM of whatever tab the user is on. Export is always user-initiated, and the extension never opens new tabs or pages on its own.

## Resource Limits

The DOCX builder holds the document bytes, an intermediate binary string, the base64 encoding of those bytes, and the resulting `data:` URL in memory simultaneously while triggering the download. Peak transient memory is roughly 3-4x the final DOCX size. In practice this is fine for documents up to about 25 MB; very large pages with hundreds of embedded images may exceed the service worker's memory budget. If you hit this limit, lower the in-page image count (e.g., switch to selection-only export) or split the page.

If you discover any deviation from the guarantees above, that is treated as a security bug and should be reported via the channel described in [Reporting a Vulnerability](#reporting-a-vulnerability).
