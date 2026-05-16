import { describe, expect, it, vi } from 'vitest';

import { enhanceContent, shouldEnhance } from '@/lib/ai/pipeline';
import type { AIProvider, AIRequest, AIResponse } from '@/lib/ai/provider';
import { blocksToMarkdown, truncateForModel } from '@/lib/ai/serialize';
import { DEFAULT_SETTINGS, type ExtractedContent, type Settings, type StructuredBlock } from '@/lib/types';

function fixtureContent(): ExtractedContent {
  return {
    title: 'Untitled',
    url: 'https://example.com/',
    capturedAt: '2024-04-15T10:00:00.000Z',
    html: '',
    textContent: 'Hello',
  };
}

function fixtureBlocks(): StructuredBlock[] {
  return [
    { type: 'heading', level: 1, text: 'Title' },
    { type: 'paragraph', runs: [{ text: 'Hello world.' }] },
  ];
}

function settingsWithProvider(overrides: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    provider: 'openrouter',
    apiKeys: { openrouter: 'sk-test' },
    models: { openrouter: 'openai/gpt-4o', grok: 'grok-2-latest' },
    ai: { ...DEFAULT_SETTINGS.ai, enabled: true, mode: 'cleanup' },
    ...overrides,
  };
}

class StubProvider implements AIProvider {
  readonly id = 'openrouter' as const;
  calls: AIRequest[] = [];
  constructor(private readonly responseText: string) {}
  async listModels(): Promise<{ id: string; name: string }[]> {
    return [];
  }
  async complete(req: AIRequest): Promise<AIResponse> {
    this.calls.push(req);
    return { text: this.responseText, model: req.model };
  }
}

describe('shouldEnhance', () => {
  it('returns false when AI is disabled', () => {
    expect(shouldEnhance(DEFAULT_SETTINGS)).toBe(false);
  });

  it('returns false when provider is none', () => {
    const s: Settings = { ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai, enabled: true } };
    expect(shouldEnhance(s)).toBe(false);
  });

  it('returns false when key missing', () => {
    const s: Settings = {
      ...DEFAULT_SETTINGS,
      provider: 'openrouter',
      apiKeys: {},
      models: { openrouter: 'm', grok: 'grok-2-latest' },
      ai: { ...DEFAULT_SETTINGS.ai, enabled: true },
    };
    expect(shouldEnhance(s)).toBe(false);
  });

  it('returns true with provider+key+model+enabled', () => {
    expect(shouldEnhance(settingsWithProvider())).toBe(true);
  });
});

describe('enhanceContent', () => {
  it('returns blocks unchanged when AI is disabled', async () => {
    const blocks = fixtureBlocks();
    const result = await enhanceContent(fixtureContent(), blocks, DEFAULT_SETTINGS);
    expect(result.blocks).toBe(blocks);
    expect(result.notes).toBeUndefined();
  });

  it('returns blocks unchanged when no provider can be built', async () => {
    const blocks = fixtureBlocks();
    const result = await enhanceContent(
      fixtureContent(),
      blocks,
      settingsWithProvider({ apiKeys: {} }),
    );
    expect(result.blocks).toBe(blocks);
  });

  it('returns parsed blocks from a markdown response', async () => {
    const provider = new StubProvider('# Cleaner Title\n\nA cleaner paragraph.');
    const blocks = fixtureBlocks();
    const result = await enhanceContent(
      fixtureContent(),
      blocks,
      settingsWithProvider(),
      undefined,
      { provider },
    );
    expect(provider.calls).toHaveLength(1);
    expect(result.blocks.length).toBeGreaterThan(0);
    expect(result.blocks[0]).toMatchObject({ type: 'heading', level: 1, text: 'Cleaner Title' });
    expect(result.blocks[1]).toMatchObject({ type: 'paragraph' });
    expect(result.notes).toMatch(/AI: openrouter \/ openai\/gpt-4o \(cleanup\)/);
  });

  it('runs without globalThis.document (service worker shape)', async () => {
    // The AI pipeline runs in the MV3 service worker, where `document` is
    // undefined. Delete the jsdom-provided global for this test to prove the
    // path no longer needs a Document.
    const original = (globalThis as { document?: Document }).document;
    delete (globalThis as { document?: Document }).document;
    try {
      const provider = new StubProvider('# Worker Title\n\nA worker paragraph.');
      const result = await enhanceContent(
        fixtureContent(),
        fixtureBlocks(),
        settingsWithProvider(),
        undefined,
        { provider },
      );
      expect(result.blocks[0]).toMatchObject({ type: 'heading', level: 1, text: 'Worker Title' });
      expect(result.blocks[1]).toMatchObject({ type: 'paragraph' });
    } finally {
      (globalThis as { document?: Document }).document = original;
    }
  });

  it('forwards the AbortSignal to provider.complete', async () => {
    const provider = new StubProvider('# x');
    const controller = new AbortController();
    await enhanceContent(
      fixtureContent(),
      fixtureBlocks(),
      settingsWithProvider(),
      controller.signal,
      { provider },
    );
    expect(provider.calls[0].signal).toBe(controller.signal);
  });

  it('keeps original blocks when the AI returns unparseable content', async () => {
    const provider = new StubProvider('   ');
    const blocks = fixtureBlocks();
    const result = await enhanceContent(
      fixtureContent(),
      blocks,
      settingsWithProvider(),
      undefined,
      { provider },
    );
    expect(result.blocks).toBe(blocks);
    expect(result.notes).toMatch(/no-op fallback/);
  });

  it('preserves image blocks across the serialize -> parse round-trip', async () => {
    // The serializer emits `![alt](src)` for image blocks; the parser must
    // turn that back into an image block (not italic alt text) so the DOCX
    // builder can fetch the bytes. A regression here silently drops every
    // image from AI-on exports.
    const inputBlocks: StructuredBlock[] = [
      { type: 'heading', level: 1, text: 'Title' },
      {
        type: 'paragraph',
        runs: [{ text: 'Intro paragraph.' }],
      },
      { type: 'image', src: 'https://example.com/diagram.png', alt: 'diagram' },
      {
        type: 'paragraph',
        runs: [{ text: 'Outro paragraph.' }],
      },
    ];
    // The stub echoes the markdown serialization back as the model's reply,
    // simulating an AI cleanup that preserved the image syntax verbatim.
    const provider: AIProvider = {
      id: 'openrouter',
      listModels: async () => [],
      complete: async (req: AIRequest): Promise<AIResponse> => ({
        // The user prompt prepends Title/URL meta; strip them and echo the
        // markdown body (everything after the meta separator).
        text: req.userPrompt.includes('\n\n---\n\n')
          ? req.userPrompt.split('\n\n---\n\n').slice(1).join('\n\n---\n\n')
          : req.userPrompt,
        model: req.model,
      }),
    };
    const result = await enhanceContent(
      fixtureContent(),
      inputBlocks,
      settingsWithProvider(),
      undefined,
      { provider },
    );
    const image = result.blocks.find((b) => b.type === 'image');
    expect(image).toEqual({
      type: 'image',
      src: 'https://example.com/diagram.png',
      alt: 'diagram',
    });
    // And no italic-alt-text paragraph has crept in as a duplicate.
    const italicAlt = result.blocks.find(
      (b) =>
        b.type === 'paragraph' &&
        b.runs.length === 1 &&
        b.runs[0].text === 'diagram' &&
        b.runs[0].italic === true,
    );
    expect(italicAlt).toBeUndefined();
  });

  it('appends a truncation marker when input exceeds maxInputChars', async () => {
    const long = 'paragraph '.repeat(2000); // > 12000 chars
    const provider: AIProvider = {
      id: 'openrouter',
      listModels: vi.fn(async () => []),
      complete: vi.fn(async (req: AIRequest) => ({
        text: req.userPrompt,
        model: req.model,
      })),
    };
    const blocks: StructuredBlock[] = [
      { type: 'paragraph', runs: [{ text: long }] },
    ];
    const settings = settingsWithProvider({
      ai: { ...DEFAULT_SETTINGS.ai, enabled: true, mode: 'cleanup', maxInputChars: 500 },
    });
    await enhanceContent(fixtureContent(), blocks, settings, undefined, { provider });
    const call = (provider.complete as unknown as { mock: { calls: [AIRequest][] } }).mock.calls[0][0];
    expect(call.userPrompt.length).toBeGreaterThan(0);
    expect(call.userPrompt).toMatch(/\[truncated: original length \d+ chars\]/);
  });
});

describe('blocksToMarkdown / truncateForModel', () => {
  it('serializes the common block types deterministically', () => {
    const md = blocksToMarkdown([
      { type: 'heading', level: 2, text: 'Hello' },
      {
        type: 'paragraph',
        runs: [
          { text: 'plain ' },
          { text: 'bold', bold: true },
          { text: ' & ' },
          { text: 'link', link: 'https://example.com/' },
        ],
      },
      {
        type: 'list',
        ordered: false,
        items: [
          [{ type: 'paragraph', runs: [{ text: 'one' }] }],
          [{ type: 'paragraph', runs: [{ text: 'two' }] }],
        ],
      },
      { type: 'code', lang: 'ts', code: 'const x = 1;' },
    ]);
    expect(md).toContain('## Hello');
    expect(md).toContain('**bold**');
    expect(md).toContain('[link](https://example.com/)');
    expect(md).toContain('- one');
    expect(md).toContain('```ts\nconst x = 1;\n```');
  });

  it('serializes quotes, tables, images, ordered nested lists, and rules', () => {
    const md = blocksToMarkdown([
      {
        type: 'quote',
        blocks: [{ type: 'paragraph', runs: [{ text: 'famous quote' }] }],
      },
      {
        type: 'table',
        rows: [
          [[{ text: 'a' }], [{ text: 'b' }]],
          [[{ text: '1' }], [{ text: '2' }]],
        ],
      },
      { type: 'image', src: 'https://example.com/cat.png', alt: 'cat' },
      {
        type: 'list',
        ordered: true,
        items: [
          [
            { type: 'paragraph', runs: [{ text: 'parent' }] },
            {
              type: 'list',
              ordered: false,
              items: [[{ type: 'paragraph', runs: [{ text: 'child' }] }]],
            },
          ],
        ],
      },
      { type: 'hr' },
    ]);
    expect(md).toMatch(/> famous quote/);
    expect(md).toMatch(/\| a \| b \|/);
    expect(md).toMatch(/\| --- \| --- \|/);
    expect(md).toMatch(/!\[cat\]\(https:\/\/example\.com\/cat\.png\)/);
    expect(md).toMatch(/1\. parent/);
    expect(md).toMatch(/- child/);
    expect(md).toMatch(/^---$/m);
  });

  it('preserves italic, strike-through, and inline code formatting', () => {
    const md = blocksToMarkdown([
      {
        type: 'paragraph',
        runs: [
          { text: 'italic', italic: true },
          { text: ' / ' },
          { text: 'strike', strike: true },
          { text: ' / ' },
          { text: 'snippet', code: true },
          { text: ' / ' },
          { text: 'both', bold: true, italic: true },
        ],
      },
    ]);
    expect(md).toContain('*italic*');
    expect(md).toContain('~~strike~~');
    expect(md).toContain('`snippet`');
    expect(md).toContain('***both***');
  });

  it('appends a labeled marker when truncating', () => {
    const out = truncateForModel('a'.repeat(100), 50);
    expect(out.startsWith('a'.repeat(50))).toBe(true);
    expect(out).toMatch(/\[truncated: original length 100 chars\]/);
  });

  it('returns the input unchanged when within budget', () => {
    expect(truncateForModel('hello', 100)).toBe('hello');
  });
});
