import { describe, expect, it } from 'vitest';

import { markdownToBlocks, markdownTokensToBlocks } from '@/lib/ai/markdownToBlocks';
import type { StructuredBlock } from '@/lib/types';

describe('markdownToBlocks', () => {
  it('does not need a Document at the call site', () => {
    // Save and remove the jsdom-provided document; assert the converter
    // still works. This proves the AI-pipeline path is safe to call from a
    // service worker, where `globalThis.document` is undefined.
    const original = (globalThis as { document?: Document }).document;
    delete (globalThis as { document?: Document }).document;
    try {
      const blocks = markdownToBlocks('# Hello\n\nA paragraph.');
      expect(blocks).toEqual([
        { type: 'heading', level: 1, text: 'Hello' },
        { type: 'paragraph', runs: [{ text: 'A paragraph.' }] },
      ]);
    } finally {
      (globalThis as { document?: Document }).document = original;
    }
  });

  it('parses headings, paragraphs, and inline runs', () => {
    const blocks = markdownToBlocks(
      '# Title\n\nplain **bold** *italic* ~~strike~~ `code` [link](https://example.com)',
    );
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, text: 'Title' });
    const para = blocks[1];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    const findRun = (text: string) => para.runs.find((r) => r.text === text);
    expect(findRun('bold')?.bold).toBe(true);
    expect(findRun('italic')?.italic).toBe(true);
    expect(findRun('strike')?.strike).toBe(true);
    expect(findRun('code')?.code).toBe(true);
    expect(findRun('link')?.link).toBe('https://example.com');
  });

  it('parses fenced code blocks with language hints', () => {
    const blocks = markdownToBlocks('```ts\nconst x = 1;\n```');
    expect(blocks).toEqual([{ type: 'code', lang: 'ts', code: 'const x = 1;' }]);
  });

  it('parses ordered and unordered lists with nesting', () => {
    const blocks = markdownToBlocks('1. parent\n   - child\n2. sibling');
    expect(blocks).toHaveLength(1);
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    expect(list.ordered).toBe(true);
    expect(list.items).toHaveLength(2);
    const first = list.items[0];
    const nested = first.find((b) => b.type === 'list');
    expect(nested).toBeDefined();
    if (nested && nested.type === 'list') {
      expect(nested.ordered).toBe(false);
      expect(nested.items).toHaveLength(1);
    }
  });

  it('parses blockquotes recursively', () => {
    const blocks = markdownToBlocks('> a quote\n> with two lines');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('quote');
  });

  it('parses GFM tables with bold header cells', () => {
    const blocks = markdownToBlocks('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(blocks).toHaveLength(1);
    const t = blocks[0];
    expect(t.type).toBe('table');
    if (t.type !== 'table') return;
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0][0][0].bold).toBe(true);
    expect(t.rows[1][0][0].bold).not.toBe(true);
  });

  it('parses a standalone image as an image block (preserving src)', () => {
    const blocks = markdownToBlocks('![cat](https://example.com/c.png)');
    expect(blocks).toEqual([
      { type: 'image', src: 'https://example.com/c.png', alt: 'cat' },
    ]);
  });

  it('emits an image block when a paragraph wraps only an image', () => {
    const blocks = markdownToBlocks(
      'See below.\n\n![diagram](https://example.com/d.png)\n\nNext paragraph.',
    );
    const image = blocks.find((b) => b.type === 'image');
    expect(image).toEqual({
      type: 'image',
      src: 'https://example.com/d.png',
      alt: 'diagram',
    });
  });

  it('keeps inline images inside text as italic alt-text fallback', () => {
    // When an image appears alongside other text in a paragraph it cannot
    // be embedded inline by the DOCX builder, so we keep the previous
    // italic-alt-text behavior for that case only.
    const blocks = markdownToBlocks('Look at ![cat](https://example.com/c.png) here.');
    expect(blocks).toHaveLength(1);
    const para = blocks[0];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    const cat = para.runs.find((r) => r.text === 'cat');
    expect(cat?.italic).toBe(true);
    // The text on either side is preserved.
    const flat = para.runs.map((r) => r.text).join('');
    expect(flat).toContain('Look at ');
    expect(flat).toContain(' here.');
  });

  it('parses an image block even when alt text is empty', () => {
    const blocks = markdownToBlocks('![](https://example.com/empty.png)');
    expect(blocks).toEqual([
      { type: 'image', src: 'https://example.com/empty.png', alt: '' },
    ]);
  });

  it('parses horizontal rules', () => {
    const blocks = markdownToBlocks('---');
    expect(blocks).toEqual([{ type: 'hr' }]);
  });

  it('treats a markdown link inside an inline run as a link Run', () => {
    const blocks = markdownToBlocks('See [docs](https://example.com/d) for more.');
    const para = blocks[0];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    const link = para.runs.find((r) => r.link);
    expect(link?.text).toBe('docs');
    expect(link?.link).toBe('https://example.com/d');
  });

  it('preserves bold and italic combined when nested', () => {
    const blocks = markdownToBlocks('***both*** end.');
    const para = blocks[0];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    const both = para.runs.find((r) => r.text === 'both');
    expect(both?.bold).toBe(true);
    expect(both?.italic).toBe(true);
  });

  it('keeps fenced code without a language hint', () => {
    const blocks = markdownToBlocks('```\nplain\n```');
    expect(blocks).toEqual([{ type: 'code', code: 'plain' }]);
  });

  it('produces an empty array for whitespace-only input', () => {
    expect(markdownToBlocks('   \n\n   ')).toEqual([]);
  });

  it('parses a blockquote that contains a heading', () => {
    const blocks = markdownToBlocks('> # quoted heading\n> body line');
    const q = blocks[0];
    expect(q.type).toBe('quote');
    if (q.type !== 'quote') return;
    expect(q.blocks[0]).toMatchObject({ type: 'heading', level: 1, text: 'quoted heading' });
  });

  it('parses an unordered list with multi-paragraph items', () => {
    const blocks = markdownToBlocks('- first item\n\n  second paragraph\n\n- next');
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    expect(list.items.length).toBeGreaterThanOrEqual(2);
  });

  it('parses a code block inside a list item', () => {
    const blocks = markdownToBlocks('- item\n\n  ```ts\n  const x = 1;\n  ```\n');
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    const code = list.items[0].find((b) => b.type === 'code');
    expect(code).toBeDefined();
  });

  it('falls back to plain text when given raw HTML', () => {
    const blocks = markdownToBlocks('<div>hello <span>world</span></div>');
    expect(blocks.length).toBeGreaterThan(0);
    // Either a paragraph or a single block carries the visible text.
    const flat = JSON.stringify(blocks);
    expect(flat).toContain('hello');
    expect(flat).toContain('world');
  });

  it('clamps headings deeper than h6 to level 6', () => {
    // marked treats anything with more hashes as plain paragraph, so
    // simulate via the API directly. This guards the clamp path.
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'heading',
        depth: 9,
        text: 'Deep',
        tokens: [{ type: 'text', text: 'Deep', raw: 'Deep' }],
        raw: '######### Deep',
      } as never,
    ]);
    expect(blocks).toEqual([{ type: 'heading', level: 6, text: 'Deep' }]);
  });

  it('treats inline <br> as a newline run', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: 'a<br>b',
        text: 'a<br>b',
        tokens: [
          { type: 'text', raw: 'a', text: 'a' },
          { type: 'br', raw: '<br>' },
          { type: 'text', raw: 'b', text: 'b' },
        ],
      } as never,
    ]);
    const para = blocks[0];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    expect(para.runs.map((r) => r.text).join('')).toBe('a\nb');
  });

  it('emits a top-level image block when the lexer surfaces an image directly', () => {
    // Standalone image tokens (without an alt) should still produce an
    // image block now that the adapter preserves the src for the builder.
    // The previous behavior dropped the token entirely, which silently
    // lost every image that flowed through the AI round-trip.
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: '',
        text: '',
        tokens: [
          { type: 'image', raw: '', href: 'https://x', title: null, text: '', tokens: [] },
        ],
      } as never,
    ]);
    expect(blocks).toEqual([{ type: 'image', src: 'https://x', alt: '' }]);
  });

  it('emits an image block for a bare top-level image token', () => {
    // Covers the path where the lexer hands the converter an `image` token
    // outside any paragraph wrapper. Currently uncommon, but the adapter
    // accepts it so the contract stays "src is never silently dropped".
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'image',
        raw: '',
        href: 'https://example.com/raw.png',
        title: null,
        text: 'raw',
        tokens: [],
      } as never,
    ]);
    expect(blocks).toEqual([
      { type: 'image', src: 'https://example.com/raw.png', alt: 'raw' },
    ]);
  });

  it('emits an image block even when surrounded by whitespace text tokens', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: '',
        text: '',
        tokens: [
          { type: 'text', raw: ' ', text: ' ' },
          { type: 'image', raw: '', href: 'https://y', title: null, text: 'pic', tokens: [] },
          { type: 'text', raw: '\n', text: '\n' },
        ],
      } as never,
    ]);
    expect(blocks).toEqual([{ type: 'image', src: 'https://y', alt: 'pic' }]);
  });

  it('handles top-level text tokens as a one-line paragraph', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      { type: 'text', raw: 'orphan', text: 'orphan' } as never,
    ]);
    expect(blocks[0]).toMatchObject({
      type: 'paragraph',
      runs: [{ text: 'orphan' }],
    });
  });

  it('skips space tokens entirely', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      { type: 'space', raw: '\n\n' } as never,
    ]);
    expect(blocks).toEqual([]);
  });

  it('renders codespan tokens as inline `code` runs', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: '`x`',
        text: '`x`',
        tokens: [{ type: 'codespan', raw: '`x`', text: 'x' }],
      } as never,
    ]);
    const para = blocks[0];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    expect(para.runs[0]).toMatchObject({ text: 'x', code: true });
  });

  it('renders del tokens as strike runs', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: '~~x~~',
        text: '~~x~~',
        tokens: [
          {
            type: 'del',
            raw: '~~x~~',
            text: 'x',
            tokens: [{ type: 'text', raw: 'x', text: 'x' }],
          },
        ],
      } as never,
    ]);
    const para = blocks[0];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    expect(para.runs[0]).toMatchObject({ text: 'x', strike: true });
  });

  it('strips tags from inline html tokens and keeps the text', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: '<i>x</i>',
        text: '<i>x</i>',
        tokens: [
          { type: 'html', raw: '<i>', text: '<i>' } as never,
          { type: 'text', raw: 'x', text: 'x' } as never,
          { type: 'html', raw: '</i>', text: '</i>' } as never,
        ],
      } as never,
    ]);
    const para = blocks[0];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    const text = para.runs.map((r) => r.text).join('');
    expect(text).toBe('x');
  });

  it('falls back through the default branches for unknown inline tokens', () => {
    // Unknown token type with nested tokens recovers child runs.
    const withTokens: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: '',
        text: '',
        tokens: [
          {
            type: 'mystery',
            raw: 'x',
            tokens: [{ type: 'text', raw: 'inner', text: 'inner' }],
          },
        ],
      } as never,
    ]);
    const para = withTokens[0];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    expect(para.runs.map((r) => r.text).join('')).toBe('inner');

    // Unknown token type with only text recovers the text directly.
    const withText: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: '',
        text: '',
        tokens: [{ type: 'mystery', raw: 'x', text: 'plainfallback' }],
      } as never,
    ]);
    const para2 = withText[0];
    expect(para2.type).toBe('paragraph');
    if (para2.type !== 'paragraph') return;
    expect(para2.runs.map((r) => r.text).join('')).toBe('plainfallback');

    // Unknown token type with neither tokens nor text yields no run.
    const withNothing: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'paragraph',
        raw: '',
        text: '',
        tokens: [{ type: 'mystery', raw: '' }],
      } as never,
    ]);
    expect(withNothing).toEqual([]);
  });

  it('recovers text from unknown block-level tokens inside list items', () => {
    // Unknown token with raw text inside a list item exercises the
    // fall-through pending-runs branch.
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'list',
        raw: '',
        ordered: false,
        start: '',
        loose: false,
        items: [
          {
            type: 'list_item',
            raw: '',
            task: false,
            loose: false,
            text: '',
            tokens: [{ type: 'mystery', raw: '', text: 'orphan' }],
          },
        ],
      } as never,
    ]);
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    const flat = JSON.stringify(list);
    expect(flat).toContain('orphan');
  });

  it('handles a plain text token without nested tokens inside a list item', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'list',
        raw: '',
        ordered: false,
        start: '',
        loose: false,
        items: [
          {
            type: 'list_item',
            raw: '',
            task: false,
            loose: false,
            text: '',
            tokens: [{ type: 'text', raw: 'plain', text: 'plain' }],
          },
        ],
      } as never,
    ]);
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    expect(JSON.stringify(list)).toContain('plain');
  });

  it('handles a blockquote child inside a list item', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'list',
        raw: '',
        ordered: false,
        start: '',
        loose: false,
        items: [
          {
            type: 'list_item',
            raw: '',
            task: false,
            loose: false,
            text: '',
            tokens: [
              {
                type: 'blockquote',
                raw: '',
                text: '',
                tokens: [
                  {
                    type: 'paragraph',
                    raw: '',
                    text: '',
                    tokens: [{ type: 'text', raw: 'q', text: 'q' }],
                  },
                ],
              },
            ],
          },
        ],
      } as never,
    ]);
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    const quoted = list.items[0].find((b) => b.type === 'quote');
    expect(quoted).toBeDefined();
  });

  it('handles a generic-with-tokens child inside a list item', () => {
    const blocks: StructuredBlock[] = markdownTokensToBlocks([
      {
        type: 'list',
        raw: '',
        ordered: false,
        start: '',
        loose: false,
        items: [
          {
            type: 'list_item',
            raw: '',
            task: false,
            loose: false,
            text: '',
            tokens: [
              {
                type: 'mystery',
                raw: '',
                tokens: [{ type: 'text', raw: 'wrapped', text: 'wrapped' }],
              },
            ],
          },
        ],
      } as never,
    ]);
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    expect(JSON.stringify(list)).toContain('wrapped');
  });
});
