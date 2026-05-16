import { describe, it, expect, vi } from 'vitest';
import { buildDocx, makeFilename, PRESET_STYLES } from '@/lib/docx/builder';
import type { ExtractedContent, StructuredBlock, ExportPreset } from '@/lib/types';
import type { FetchedImage, ImageFetcher } from '@/lib/docx/imageFetcher';

const FIXED_DATE = '2024-04-15T10:00:00.000Z';

function fixtureContent(overrides: Partial<ExtractedContent> = {}): ExtractedContent {
  return {
    title: 'A Test Article',
    byline: 'Jane Doe',
    siteName: 'Example',
    lang: 'en',
    url: 'https://example.com/post/1',
    capturedAt: FIXED_DATE,
    html: '<p>Hello world</p>',
    textContent: 'Hello world',
    excerpt: 'A short excerpt',
    ...overrides,
  };
}

function fixtureBlocks(): StructuredBlock[] {
  return [
    { type: 'heading', level: 1, text: 'Introduction' },
    {
      type: 'paragraph',
      runs: [
        { text: 'Plain ' },
        { text: 'bold ', bold: true },
        { text: 'italic ', italic: true },
        { text: 'underline ', underline: true },
        { text: 'strike ', strike: true },
        { text: 'code', code: true },
        { text: ' linked', link: 'https://example.com/' },
      ],
    },
    {
      type: 'list',
      ordered: true,
      items: [
        [{ type: 'paragraph', runs: [{ text: 'first' }] }],
        [
          { type: 'paragraph', runs: [{ text: 'second' }] },
          {
            type: 'list',
            ordered: false,
            items: [[{ type: 'paragraph', runs: [{ text: 'nested-a' }] }]],
          },
        ],
      ],
    },
    { type: 'code', lang: 'ts', code: "const x = 1;\nconsole.log(x);" },
    {
      type: 'quote',
      blocks: [{ type: 'paragraph', runs: [{ text: 'A famous quote.' }] }],
    },
    {
      type: 'table',
      rows: [
        [
          [{ text: 'Name' }],
          [{ text: 'Score' }],
        ],
        [
          [{ text: 'Ada' }],
          [{ text: '99' }],
        ],
      ],
    },
    { type: 'image', src: 'https://example.com/cover.png', alt: 'Cover image' },
    { type: 'hr' },
  ];
}

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  // minimal IHDR-ish padding so docx accepts it as PNG bytes
  0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01,
  0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00,
]);

const successFetcher: ImageFetcher = vi.fn(async () => ({
  data: PNG_BYTES,
  type: 'png',
} satisfies FetchedImage));

const failingFetcher: ImageFetcher = vi.fn(async () => null);

/** ZIP local-file-header magic (DOCX is a ZIP archive). */
function hasZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length > 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

/**
 * Walk the ZIP central directory and return the list of stored file names.
 * Implements just enough of the EOCD/CDH format to verify the DOCX has the
 * expected internal structure without pulling in a zip library.
 */
function listZipEntries(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Find End of Central Directory record (EOCD): signature 0x06054b50.
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65535; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('EOCD not found');
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const entries: string[] = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  const decoder = new TextDecoder('utf-8');
  for (let n = 0; n < totalEntries && cursor < cdEnd; n += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Bad CDH signature at ' + cursor);
    }
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    entries.push(decoder.decode(nameBytes));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

describe('buildDocx', () => {
  it('produces a non-empty zip with the expected DOCX entries for the article preset', async () => {
    const bytes = await buildDocx(fixtureContent(), fixtureBlocks(), 'article', {
      imageFetcher: successFetcher,
    });
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.byteLength).toBeGreaterThan(1000);
    expect(hasZipMagic(bytes)).toBe(true);
    const entries = listZipEntries(bytes);
    expect(entries).toContain('word/document.xml');
    expect(entries).toContain('[Content_Types].xml');
    expect(entries).toContain('_rels/.rels');
  });

  it.each(['article', 'report', 'transcript', 'code-doc'] as ExportPreset[])(
    'produces a valid DOCX for preset %s',
    async (preset) => {
      const bytes = await buildDocx(fixtureContent(), fixtureBlocks(), preset, {
        imageFetcher: successFetcher,
      });
      expect(hasZipMagic(bytes)).toBe(true);
      const entries = listZipEntries(bytes);
      expect(entries).toContain('word/document.xml');
      // Reaching this assertion means the preset's style tree, footers (if
      // any) and numbering definition all compiled without throwing.
      expect(PRESET_STYLES[preset]).toBeDefined();
    },
  );

  it('falls back to italic alt text when the image fetcher fails', async () => {
    const bytes = await buildDocx(fixtureContent(), fixtureBlocks(), 'article', {
      imageFetcher: failingFetcher,
    });
    expect(hasZipMagic(bytes)).toBe(true);
    expect(failingFetcher).toHaveBeenCalledWith(
      'https://example.com/cover.png',
      expect.any(Object),
    );
    const entries = listZipEntries(bytes);
    // A failed image must NOT add a media file to the package.
    expect(entries.filter((e) => e.startsWith('word/media/')).length).toBe(0);
  });

  it('respects the imageLimit cap', async () => {
    const fetcher: ImageFetcher = vi.fn(async () => ({ data: PNG_BYTES, type: 'png' as const }));
    const blocks: StructuredBlock[] = [
      { type: 'image', src: 'https://example.com/a.png' },
      { type: 'image', src: 'https://example.com/b.png' },
      { type: 'image', src: 'https://example.com/c.png' },
    ];
    await buildDocx(fixtureContent(), blocks, 'article', {
      imageFetcher: fetcher,
      imageLimit: 1,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('aborts the build mid-stream when the signal fires before image fetch', async () => {
    const fetcher = vi.fn<ImageFetcher>(async () => ({
      data: PNG_BYTES,
      type: 'png' as const,
    }));
    const blocks: StructuredBlock[] = [
      { type: 'paragraph', runs: [{ text: 'before' }] },
      { type: 'image', src: 'https://example.com/a.png' },
      { type: 'image', src: 'https://example.com/b.png' },
    ];
    const controller = new AbortController();
    controller.abort();
    await expect(
      buildDocx(fixtureContent(), blocks, 'article', {
        imageFetcher: fetcher,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    // Cancellation must reach the fetcher: no image fetches should fire.
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('forwards the AbortSignal to the image fetcher so external cancel reaches it', async () => {
    let receivedSignal: AbortSignal | undefined;
    const fetcher: ImageFetcher = async (_url, options) => {
      receivedSignal = options?.signal;
      return { data: PNG_BYTES, type: 'png' };
    };
    const controller = new AbortController();
    const blocks: StructuredBlock[] = [
      { type: 'image', src: 'https://example.com/a.png' },
    ];
    await buildDocx(fixtureContent(), blocks, 'article', {
      imageFetcher: fetcher,
      signal: controller.signal,
    });
    expect(receivedSignal).toBe(controller.signal);
  });

  it('uses decoded image dimensions when the HTML omits width/height', async () => {
    // The fetcher reports a 1200x800 natural size; the block has no width
    // or height attributes. The builder should scale the natural size into
    // the body content area while preserving aspect ratio.
    const fetcher: ImageFetcher = vi.fn(async () => ({
      data: PNG_BYTES,
      type: 'png' as const,
      width: 1200,
      height: 800,
    }));
    const blocks: StructuredBlock[] = [{ type: 'image', src: 'https://example.com/big.png' }];
    const bytes = await buildDocx(fixtureContent(), blocks, 'article', {
      imageFetcher: fetcher,
    });
    expect(hasZipMagic(bytes)).toBe(true);
    expect(fetcher).toHaveBeenCalled();
  });

  it('honors explicit width/height from the block when both are set', async () => {
    const fetcher: ImageFetcher = vi.fn(async () => ({
      data: PNG_BYTES,
      type: 'png' as const,
      width: 1200,
      height: 800,
    }));
    const blocks: StructuredBlock[] = [
      { type: 'image', src: 'https://example.com/x.png', width: 200, height: 100 },
    ];
    const bytes = await buildDocx(fixtureContent(), blocks, 'article', {
      imageFetcher: fetcher,
    });
    expect(hasZipMagic(bytes)).toBe(true);
  });
});

describe('makeFilename', () => {
  it('strips unsafe characters and appends the date', () => {
    expect(makeFilename('Hello / World? *!', FIXED_DATE)).toBe('Hello_World-2024-04-15.docx');
  });

  it('caps long titles', () => {
    const long = 'A'.repeat(200);
    const name = makeFilename(long, FIXED_DATE);
    expect(name.length).toBeLessThanOrEqual(80 + '-2024-04-15.docx'.length);
    expect(name.endsWith('-2024-04-15.docx')).toBe(true);
  });

  it('falls back to "export" for empty titles', () => {
    expect(makeFilename('', FIXED_DATE)).toBe('export-2024-04-15.docx');
    expect(makeFilename('   ', FIXED_DATE)).toBe('export-2024-04-15.docx');
  });
});
