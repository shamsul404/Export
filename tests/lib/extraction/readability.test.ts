import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { extractReadable } from '@/lib/extraction/readability';

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>The Joys of Testing</title>
    <meta name="author" content="Jane Doe" />
  </head>
  <body>
    <header><nav><a href="/home">Home</a></nav></header>
    <main>
      <article>
        <h1>The Joys of Testing</h1>
        <p>By Jane Doe</p>
        <p>Software testing is the discipline of giving yourself confidence in the
          behavior of your code. It is also a form of documentation, an experimental
          tool, and an excellent way to find bugs before your users do.</p>
        <p>This article explores the deeper joys of writing automated tests, including
          the meditative pleasure of red-green-refactor cycles, the satisfaction of
          watching a flaky test become reliable, and the social good of preventing
          regressions in shared codebases. We'll cover unit, integration, and
          end-to-end strategies, and discuss when each fits.</p>
        <p>Read more at <a href="/article/2">the next article</a>.</p>
        <script>alert('xss');</script>
      </article>
    </main>
    <footer>Footer junk</footer>
  </body>
</html>`;

describe('extractReadable', () => {
  it('returns title, byline-friendly content, and sanitized HTML', () => {
    const dom = new JSDOM(SAMPLE_HTML, { url: 'https://example.com/article/1' });
    const content = extractReadable(dom.window.document, 'https://example.com/article/1');

    expect(content.title).toContain('Joys of Testing');
    expect(content.url).toBe('https://example.com/article/1');
    expect(content.textContent.length).toBeGreaterThan(100);
    expect(content.html).not.toMatch(/<script/i);
    expect(content.html.toLowerCase()).not.toContain('alert(');
    expect(content.lang).toBe('en');
  });

  it('resolves relative href and src to absolute URLs', () => {
    const dom = new JSDOM(SAMPLE_HTML, { url: 'https://example.com/article/1' });
    const content = extractReadable(dom.window.document, 'https://example.com/article/1');
    // The <a href="/article/2"> in the sample should be resolved to absolute.
    expect(content.html).toContain('https://example.com/article/2');
    expect(content.html).not.toMatch(/href="\/article\/2"/);
  });

  it('falls back to body innerText when Readability finds no article', () => {
    const dom = new JSDOM(
      `<!doctype html><html><head><title>Bare</title></head><body><div>Tiny stub.</div></body></html>`,
      { url: 'https://example.com/' },
    );
    const content = extractReadable(dom.window.document, 'https://example.com/');
    expect(content.title.length).toBeGreaterThan(0);
    expect(content.textContent.length).toBeGreaterThan(0);
  });
});
