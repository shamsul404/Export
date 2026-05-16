import { Readability } from '@mozilla/readability';
import DOMPurify from 'dompurify';
import type { ExtractedContent } from '@/lib/types';

/**
 * Extract a Readability-parsed, sanitized snapshot of the given Document.
 *
 * The caller is expected to pass a *clone* of the live document (via
 * `document.cloneNode(true)`) so Readability can mutate it without affecting
 * the page the user is looking at.
 *
 * If Readability cannot identify article content, we fall back to the body's
 * innerText. The returned HTML is always run through DOMPurify, with relative
 * URLs in `href`/`src` resolved against the location URL so the DOCX builder
 * does not see protocol-relative or path-relative links.
 */
export function extractReadable(documentClone: Document, url?: string): ExtractedContent {
  const baseUrl = url ?? documentClone.location?.href ?? '';
  const capturedAt = new Date().toISOString();

  let title = (documentClone.title ?? '').trim();
  let byline: string | undefined;
  let siteName: string | undefined;
  let lang: string | undefined =
    documentClone.documentElement?.getAttribute('lang')?.trim() || undefined;
  let excerpt: string | undefined;
  let rawHtml = '';
  let textContent = '';

  try {
    const reader = new Readability(documentClone);
    const article = reader.parse();
    if (article) {
      title = (article.title ?? title ?? '').trim() || title;
      byline = article.byline?.trim() || undefined;
      siteName = article.siteName?.trim() || undefined;
      lang = article.lang?.trim() || lang;
      excerpt = article.excerpt?.trim() || undefined;
      rawHtml = article.content ?? '';
      textContent = (article.textContent ?? '').trim();
    }
  } catch {
    // fall through to body fallback below
  }

  if (!rawHtml || !textContent) {
    const body = documentClone.body;
    rawHtml = body?.innerHTML ?? '';
    textContent = (body?.textContent ?? '').trim();
  }

  // Resolve relative URLs to absolute against baseUrl so downstream consumers
  // (htmlToBlocks, the DOCX builder, the image fetcher) see real URLs.
  const purify = pickDomPurify(documentClone);
  let html = purify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['style', 'onload', 'onclick', 'onerror', 'onmouseover'],
  });

  if (typeof html !== 'string') {
    // Some DOMPurify configs return a TrustedHTML / Node; coerce to string.
    html = String(html);
  }

  if (baseUrl) {
    html = resolveUrls(html, baseUrl, documentClone);
  }

  return {
    title: title || 'Untitled',
    byline,
    siteName,
    lang,
    url: baseUrl,
    capturedAt,
    html,
    textContent,
    excerpt,
  };
}

/**
 * Pick a DOMPurify instance bound to the given document so it works in both
 * the live content-script DOM and a jsdom-built test document.
 */
function pickDomPurify(documentClone: Document): { sanitize: (s: string, c?: unknown) => string } {
  const win = documentClone.defaultView;
  if (win) {
    // DOMPurify can be invoked with a Window-like factory.
    const factory = DOMPurify as unknown as (w: unknown) => { sanitize: (s: string, c?: unknown) => string };
    if (typeof factory === 'function') {
      return factory(win);
    }
  }
  return DOMPurify as unknown as { sanitize: (s: string, c?: unknown) => string };
}

/**
 * Walk the sanitized HTML once, rewriting relative `href` and `src`
 * attributes to absolute URLs against the page URL. Uses the same Document
 * we already have so no extra DOMParser is required.
 */
function resolveUrls(html: string, baseUrl: string, doc: Document): string {
  const container = doc.createElement('div');
  container.innerHTML = html;
  for (const el of Array.from(container.querySelectorAll('[href]'))) {
    const href = el.getAttribute('href');
    if (href) {
      const resolved = safeResolve(href, baseUrl);
      if (resolved) el.setAttribute('href', resolved);
    }
  }
  for (const el of Array.from(container.querySelectorAll('[src]'))) {
    const src = el.getAttribute('src');
    if (src) {
      const resolved = safeResolve(src, baseUrl);
      if (resolved) el.setAttribute('src', resolved);
    }
  }
  return container.innerHTML;
}

function safeResolve(value: string, base: string): string | null {
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
}
