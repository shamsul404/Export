import { describe, it, expect } from 'vitest';
import { htmlToBlocks } from '@/lib/extraction/htmlToBlocks';

describe('htmlToBlocks', () => {
  it('parses headings and paragraphs with inline runs', () => {
    const html = `
      <h1>Title</h1>
      <h2>Subtitle</h2>
      <p>Hello <strong>bold</strong> and <em>italic</em> and <a href="https://example.com">link</a>.</p>
    `;
    const blocks = htmlToBlocks(html);
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, text: 'Title' });
    expect(blocks[1]).toEqual({ type: 'heading', level: 2, text: 'Subtitle' });
    const para = blocks[2];
    expect(para.type).toBe('paragraph');
    if (para.type !== 'paragraph') return;
    const findText = (text: string) => para.runs.find((r) => r.text.includes(text));
    expect(findText('bold')?.bold).toBe(true);
    expect(findText('italic')?.italic).toBe(true);
    expect(findText('link')?.link).toBe('https://example.com');
  });

  it('parses ordered and unordered lists with nesting', () => {
    const html = `
      <ol>
        <li>first</li>
        <li>
          second
          <ul>
            <li>nested-a</li>
            <li>nested-b</li>
          </ul>
        </li>
      </ol>
    `;
    const blocks = htmlToBlocks(html);
    expect(blocks).toHaveLength(1);
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    expect(list.ordered).toBe(true);
    expect(list.items).toHaveLength(2);

    const second = list.items[1];
    // The second item should contain a paragraph followed by a nested list.
    expect(second[0].type).toBe('paragraph');
    const nested = second.find((b) => b.type === 'list');
    expect(nested).toBeDefined();
    if (nested && nested.type === 'list') {
      expect(nested.ordered).toBe(false);
      expect(nested.items).toHaveLength(2);
    }
  });

  it('parses code blocks and detects language from class', () => {
    const html = `
      <pre><code class="language-ts">const x: number = 1;
console.log(x);</code></pre>
    `;
    const blocks = htmlToBlocks(html);
    expect(blocks).toHaveLength(1);
    const code = blocks[0];
    expect(code.type).toBe('code');
    if (code.type !== 'code') return;
    expect(code.lang).toBe('ts');
    expect(code.code).toContain('const x: number = 1');
    expect(code.code).toContain('console.log(x)');
  });

  it('parses blockquotes', () => {
    const html = `<blockquote><p>Quoted text.</p></blockquote>`;
    const blocks = htmlToBlocks(html);
    expect(blocks).toHaveLength(1);
    const q = blocks[0];
    expect(q.type).toBe('quote');
    if (q.type !== 'quote') return;
    expect(q.blocks[0].type).toBe('paragraph');
  });

  it('parses simple tables with th rows marked bold', () => {
    const html = `
      <table>
        <thead>
          <tr><th>Name</th><th>Score</th></tr>
        </thead>
        <tbody>
          <tr><td>Ada</td><td>99</td></tr>
          <tr><td>Linus</td><td>88</td></tr>
        </tbody>
      </table>
    `;
    const blocks = htmlToBlocks(html);
    expect(blocks).toHaveLength(1);
    const table = blocks[0];
    expect(table.type).toBe('table');
    if (table.type !== 'table') return;
    expect(table.rows).toHaveLength(3);
    expect(table.rows[0]).toHaveLength(2);
    // Header cells should be bold.
    expect(table.rows[0][0][0].bold).toBe(true);
    expect(table.rows[1][0][0].bold).not.toBe(true);
  });

  it('captures images with src + alt without inlining bytes', () => {
    const html = `<img src="https://example.com/x.png" alt="cool" width="320" height="200" />`;
    const blocks = htmlToBlocks(html);
    expect(blocks).toEqual([
      {
        type: 'image',
        src: 'https://example.com/x.png',
        alt: 'cool',
        width: 320,
        height: 200,
      },
    ]);
  });

  it('parses horizontal rules and unknown elements', () => {
    const html = `<hr/><span>plain text</span><div>nested <em>div</em></div>`;
    const blocks = htmlToBlocks(html);
    expect(blocks[0]).toEqual({ type: 'hr' });
    // span and div both collapse to paragraphs.
    const paragraphs = blocks.filter((b) => b.type === 'paragraph');
    expect(paragraphs.length).toBeGreaterThanOrEqual(1);
  });
});
