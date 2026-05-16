import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  convertInchesToTwip,
  convertMillimetersToTwip,
  type IBaseParagraphStyleOptions,
  type IRunOptions,
  type ISectionOptions,
  type ParagraphChild,
} from 'docx';
import type {
  CodeBlock,
  ExtractedContent,
  ExportPreset,
  HeadingBlock,
  ImageBlock,
  ListBlock,
  ParagraphBlock,
  QuoteBlock,
  Run,
  StructuredBlock,
  TableBlock,
} from '@/lib/types';
import {
  defaultImageFetcher,
  type FetchedImage,
  type ImageFetcher,
} from '@/lib/docx/imageFetcher';

/** Maximum number of inline images to embed; further images become alt text. */
export const DEFAULT_IMAGE_LIMIT = 50;

const NUMBERING_REF = 'export-docx-ordered';

/** Per-preset typography and page geometry. */
export type PresetStyle = {
  bodyFont: string;
  headingFont: string;
  codeFont: string;
  /** Body font size in half-points (docx convention). 22 == 11pt. */
  bodyHalfPt: number;
  codeHalfPt: number;
  /**
   * Line spacing as a docx `line` value. 240 == single, 276 == 1.15,
   * 360 == 1.5, 480 == double.
   */
  lineSpacing: number;
  /** Page margins in twips. */
  pageMargin: { top: number; right: number; bottom: number; left: number };
  /** When true, the section footer renders centered page numbers. */
  showPageNumbers: boolean;
  /** When true, headings get an auto numbered prefix (Report preset). */
  numberHeadings: boolean;
};

export const PRESET_STYLES: Record<ExportPreset, PresetStyle> = {
  article: {
    bodyFont: 'Calibri',
    headingFont: 'Calibri',
    codeFont: 'Consolas',
    bodyHalfPt: 22,
    codeHalfPt: 20,
    lineSpacing: 276, // 1.15
    pageMargin: {
      top: convertInchesToTwip(1),
      right: convertInchesToTwip(1),
      bottom: convertInchesToTwip(1),
      left: convertInchesToTwip(1),
    },
    showPageNumbers: false,
    numberHeadings: false,
  },
  report: {
    bodyFont: 'Cambria',
    headingFont: 'Cambria',
    codeFont: 'Consolas',
    bodyHalfPt: 22,
    codeHalfPt: 20,
    lineSpacing: 360, // 1.5
    pageMargin: {
      top: convertInchesToTwip(1),
      right: convertInchesToTwip(1.25),
      bottom: convertInchesToTwip(1),
      left: convertInchesToTwip(1.25),
    },
    showPageNumbers: true,
    numberHeadings: true,
  },
  transcript: {
    bodyFont: 'Consolas',
    headingFont: 'Consolas',
    codeFont: 'Consolas',
    bodyHalfPt: 20,
    codeHalfPt: 18,
    lineSpacing: 240, // single
    pageMargin: {
      top: convertInchesToTwip(0.75),
      right: convertInchesToTwip(0.75),
      bottom: convertInchesToTwip(0.75),
      left: convertInchesToTwip(0.75),
    },
    showPageNumbers: false,
    numberHeadings: false,
  },
  'code-doc': {
    bodyFont: 'Inter',
    headingFont: 'Inter',
    codeFont: 'Fira Code',
    bodyHalfPt: 22,
    codeHalfPt: 20,
    lineSpacing: 276,
    pageMargin: {
      top: convertMillimetersToTwip(20),
      right: convertMillimetersToTwip(18),
      bottom: convertMillimetersToTwip(20),
      left: convertMillimetersToTwip(18),
    },
    showPageNumbers: true,
    numberHeadings: false,
  },
};

export type BuildDocxOptions = {
  /** Override the image fetcher (tests pass a fake). */
  imageFetcher?: ImageFetcher;
  /** Cap on embedded images. */
  imageLimit?: number;
  /**
   * External cancellation signal. Forwarded into the image fetcher so the
   * popup's Cancel button aborts in-flight image requests instead of waiting
   * for each per-image timeout. Building the DOCX itself is a synchronous
   * operation in `docx`'s `Packer.toBuffer`, so the signal mainly gates the
   * image-fetch loop and the final pack step.
   */
  signal?: AbortSignal;
};

/**
 * Build a DOCX representation of `content` + parsed `blocks` using the given
 * preset, returning the raw .docx bytes (a ZIP archive) ready for download.
 */
export async function buildDocx(
  content: ExtractedContent,
  blocks: StructuredBlock[],
  preset: ExportPreset,
  options: BuildDocxOptions = {},
): Promise<Uint8Array> {
  const style = PRESET_STYLES[preset];
  const fetcher = options.imageFetcher ?? defaultImageFetcher;
  const imageLimit = options.imageLimit ?? DEFAULT_IMAGE_LIMIT;
  const signal = options.signal;

  const headerCounters = [0, 0, 0, 0, 0, 0];
  let imagesEmbedded = 0;

  const titleBlock = makeTitleBlock(content, style);

  const bodyChildren: (Paragraph | Table)[] = [];
  for (const block of blocks) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const rendered = await renderBlock(block, style, {
      fetcher,
      headerCounters,
      remainingImages: () => imageLimit - imagesEmbedded,
      onImageEmbedded: () => {
        imagesEmbedded += 1;
      },
      signal,
    });
    for (const r of rendered) bodyChildren.push(r);
  }

  const section: ISectionOptions = {
    properties: {
      page: { margin: style.pageMargin },
    },
    children: [...titleBlock, ...bodyChildren],
    footers: style.showPageNumbers
      ? {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES],
                    font: style.bodyFont,
                    size: style.bodyHalfPt,
                  }),
                ],
              }),
            ],
          }),
        }
      : undefined,
  };

  const doc = new Document({
    title: content.title,
    description: content.excerpt,
    creator: 'Export DOCX',
    styles: {
      default: {
        document: {
          run: { font: style.bodyFont, size: style.bodyHalfPt },
          paragraph: { spacing: { line: style.lineSpacing } },
        },
        title: {
          run: { font: style.headingFont, size: 48, bold: true },
          paragraph: { spacing: { after: 240 } },
        },
        heading1: headingStyle(style, 36),
        heading2: headingStyle(style, 30),
        heading3: headingStyle(style, 26),
        heading4: headingStyle(style, 24),
        heading5: headingStyle(style, 22),
        heading6: headingStyle(style, 22),
      },
    },
    numbering: {
      config: [
        {
          reference: NUMBERING_REF,
          levels: orderedListLevels(),
        },
      ],
    },
    sections: [section],
  });

  const buffer = await Packer.toBuffer(doc);
  // Packer.toBuffer returns Node's Buffer (extends Uint8Array). Normalize so
  // callers always see a plain Uint8Array regardless of runtime.
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

function headingStyle(style: PresetStyle, halfPt: number): IBaseParagraphStyleOptions {
  return {
    run: { font: style.headingFont, size: halfPt, bold: true },
    paragraph: { spacing: { before: 240, after: 120 } },
  };
}

function orderedListLevels(): {
  level: number;
  format: (typeof LevelFormat)[keyof typeof LevelFormat];
  text: string;
  alignment: (typeof AlignmentType)[keyof typeof AlignmentType];
}[] {
  const levels: {
    level: number;
    format: (typeof LevelFormat)[keyof typeof LevelFormat];
    text: string;
    alignment: (typeof AlignmentType)[keyof typeof AlignmentType];
  }[] = [];
  for (let i = 0; i < 5; i += 1) {
    levels.push({
      level: i,
      format: LevelFormat.DECIMAL,
      text: `%${i + 1}.`,
      alignment: AlignmentType.START,
    });
  }
  return levels;
}

function makeTitleBlock(content: ExtractedContent, style: PresetStyle): Paragraph[] {
  const children: Paragraph[] = [];
  children.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [
        new TextRun({
          text: content.title,
          font: style.headingFont,
          size: 48,
          bold: true,
        }),
      ],
      spacing: { after: 120 },
    }),
  );

  const metaBits: string[] = [];
  if (content.byline) metaBits.push(content.byline);
  if (content.siteName) metaBits.push(content.siteName);
  metaBits.push(formatDate(content.capturedAt));
  if (metaBits.length > 0) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: metaBits.join('  ·  '),
            italics: true,
            color: '595959',
            font: style.bodyFont,
            size: 20,
          }),
        ],
        spacing: { after: 120 },
      }),
    );
  }

  if (content.url) {
    children.push(
      new Paragraph({
        children: [
          new ExternalHyperlink({
            link: content.url,
            children: [
              new TextRun({
                text: content.url,
                style: 'Hyperlink',
                color: '0563C1',
                underline: { type: 'single' },
                font: style.bodyFont,
                size: 20,
              }),
            ],
          }),
        ],
        spacing: { after: 240 },
      }),
    );
  }

  return children;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

type RenderContext = {
  fetcher: ImageFetcher;
  headerCounters: number[];
  remainingImages: () => number;
  onImageEmbedded: () => void;
  signal?: AbortSignal;
};

async function renderBlock(
  block: StructuredBlock,
  style: PresetStyle,
  ctx: RenderContext,
): Promise<(Paragraph | Table)[]> {
  switch (block.type) {
    case 'heading':
      return [renderHeading(block, style, ctx)];
    case 'paragraph':
      return [renderParagraph(block, style)];
    case 'list':
      return renderList(block, style, ctx, 0);
    case 'code':
      return renderCode(block, style);
    case 'quote':
      return renderQuote(block, style, ctx);
    case 'table':
      return [renderTable(block, style)];
    case 'image':
      return [await renderImage(block, style, ctx)];
    case 'hr':
      return [renderHr(style)];
  }
}

function renderHeading(
  block: HeadingBlock,
  style: PresetStyle,
  ctx: RenderContext,
): Paragraph {
  const level = block.level;
  const headingLevel = (
    [
      HeadingLevel.HEADING_1,
      HeadingLevel.HEADING_2,
      HeadingLevel.HEADING_3,
      HeadingLevel.HEADING_4,
      HeadingLevel.HEADING_5,
      HeadingLevel.HEADING_6,
    ] as const
  )[level - 1];

  let text = block.text;
  if (style.numberHeadings) {
    ctx.headerCounters[level - 1] += 1;
    for (let i = level; i < ctx.headerCounters.length; i += 1) {
      ctx.headerCounters[i] = 0;
    }
    const prefix = ctx.headerCounters.slice(0, level).join('.');
    text = `${prefix} ${text}`;
  }

  return new Paragraph({
    heading: headingLevel,
    children: [
      new TextRun({
        text,
        font: style.headingFont,
        bold: true,
      }),
    ],
  });
}

function renderParagraph(block: ParagraphBlock, style: PresetStyle): Paragraph {
  return new Paragraph({
    children: runsToChildren(block.runs, style),
    spacing: { after: 120 },
  });
}

function renderList(
  block: ListBlock,
  style: PresetStyle,
  ctx: RenderContext,
  level: number,
): Paragraph[] {
  const out: Paragraph[] = [];
  for (const item of block.items) {
    let first = true;
    for (const child of item) {
      if (child.type === 'paragraph') {
        out.push(
          new Paragraph({
            children: runsToChildren(child.runs, style),
            ...(first
              ? listMarker(block.ordered, level)
              : { indent: { left: convertInchesToTwip(0.25 * (level + 1)) } }),
          }),
        );
        first = false;
      } else if (child.type === 'list') {
        out.push(...renderList(child, style, ctx, level + 1));
      } else {
        // Anything more exotic (code, quote) inside a list flattens to a
        // paragraph for simplicity in this MVP.
        out.push(
          new Paragraph({
            children: [new TextRun({ text: stringifyBlock(child), font: style.bodyFont })],
            indent: { left: convertInchesToTwip(0.25 * (level + 1)) },
          }),
        );
      }
    }
  }
  return out;
}

function listMarker(ordered: boolean, level: number): {
  bullet?: { level: number };
  numbering?: { reference: string; level: number };
} {
  if (ordered) return { numbering: { reference: NUMBERING_REF, level } };
  return { bullet: { level } };
}

function renderCode(block: CodeBlock, style: PresetStyle): Paragraph[] {
  const lines = block.code.split(/\r?\n/);
  return lines.map(
    (line) =>
      new Paragraph({
        children: [
          new TextRun({
            text: line || ' ',
            font: style.codeFont,
            size: style.codeHalfPt,
          }),
        ],
        shading: { type: 'clear', color: 'auto', fill: 'F5F5F5' },
        spacing: { after: 0 },
      }),
  );
}

function renderQuote(
  block: QuoteBlock,
  style: PresetStyle,
  ctx: RenderContext,
): Paragraph[] {
  const out: Paragraph[] = [];
  // Render inner blocks but mark each paragraph as italic and indent it.
  for (const inner of block.blocks) {
    if (inner.type === 'paragraph') {
      out.push(
        new Paragraph({
          children: runsToChildren(
            inner.runs.map((r) => ({ ...r, italic: true })),
            style,
          ),
          indent: { left: convertInchesToTwip(0.4) },
          spacing: { after: 120 },
        }),
      );
    } else if (inner.type === 'heading') {
      out.push(renderHeading(inner, style, ctx));
    } else {
      // Flatten anything else to plain text for the MVP.
      out.push(
        new Paragraph({
          children: [new TextRun({ text: stringifyBlock(inner), italics: true })],
          indent: { left: convertInchesToTwip(0.4) },
        }),
      );
    }
  }
  return out;
}

function renderTable(block: TableBlock, style: PresetStyle): Table {
  const rows = block.rows.map(
    (row) =>
      new TableRow({
        children: row.map(
          (cell) =>
            new TableCell({
              children: [
                new Paragraph({
                  children: runsToChildren(cell, style),
                }),
              ],
            }),
        ),
      }),
  );
  return new Table({
    rows,
    width: { size: 100, type: WidthType.PERCENTAGE },
  });
}

async function renderImage(
  block: ImageBlock,
  style: PresetStyle,
  ctx: RenderContext,
): Promise<Paragraph> {
  const remaining = ctx.remainingImages();
  let fetched: FetchedImage | null = null;
  if (remaining > 0 && block.src) {
    if (ctx.signal?.aborted) {
      // Skip the fetch entirely on cancel; the image falls back to alt text
      // below.
    } else {
      fetched = await ctx.fetcher(block.src, { signal: ctx.signal });
    }
  }
  if (fetched) {
    ctx.onImageEmbedded();
    const transformation = imageTransformation(block, fetched);
    return new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [
        new ImageRun({
          type: fetched.type,
          data: fetched.data,
          transformation,
          altText: block.alt
            ? { title: block.alt, description: block.alt, name: block.alt }
            : undefined,
        }),
      ],
      spacing: { after: 120 },
    });
  }
  // Fallback: italic alt text.
  const placeholder = block.alt?.trim() || `Image: ${block.src}`;
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({
        text: `[${placeholder}]`,
        italics: true,
        font: style.bodyFont,
        color: '888888',
      }),
    ],
    spacing: { after: 120 },
  });
}

function imageTransformation(
  block: ImageBlock,
  fetched: FetchedImage,
): { width: number; height: number } {
  // 1) Honor explicit width/height from the HTML, clamped to a reasonable
  //    range so we don't blow past the page margins.
  // 2) Otherwise, prefer the dimensions decoded from the bytes themselves.
  // 3) Otherwise, fall back to a 480x320 placeholder.
  const fallbackWidth = 480;
  const fallbackHeight = 320;
  const decodedW = fetched.width;
  const decodedH = fetched.height;
  const explicitW = block.width;
  const explicitH = block.height;

  let width: number;
  let height: number;
  if (explicitW && explicitH) {
    width = explicitW;
    height = explicitH;
  } else if (decodedW && decodedH) {
    // Scale the natural dimensions into the body content area while
    // preserving aspect ratio. The previous behavior clamped width and
    // height independently, which deformed images whose natural aspect
    // ratio didn't match the bounds.
    const targetMaxW = explicitW ?? 600;
    const ratio = decodedW > targetMaxW ? targetMaxW / decodedW : 1;
    width = Math.round(decodedW * ratio);
    height = Math.round(decodedH * ratio);
  } else {
    width = explicitW ?? fallbackWidth;
    height = explicitH ?? fallbackHeight;
  }
  return {
    width: clamp(width, 64, 600),
    height: clamp(height, 48, 800),
  };
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value) || !Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function renderHr(style: PresetStyle): Paragraph {
  return new Paragraph({
    children: [
      new TextRun({
        text: '',
        font: style.bodyFont,
      }),
    ],
    border: {
      bottom: { color: 'AAAAAA', size: 6, space: 1, style: 'single' },
    },
    spacing: { before: 120, after: 120 },
  });
}

function runsToChildren(runs: Run[], style: PresetStyle): ParagraphChild[] {
  const children: ParagraphChild[] = [];
  for (const run of runs) {
    const run$ = runToTextRun(run, style);
    if (run.link) {
      children.push(new ExternalHyperlink({ link: run.link, children: [run$] }));
    } else {
      children.push(run$);
    }
  }
  if (children.length === 0) {
    children.push(new TextRun({ text: '', font: style.bodyFont }));
  }
  return children;
}

function runToTextRun(run: Run, style: PresetStyle): TextRun {
  const opts: IRunOptions = {
    text: run.text,
    bold: run.bold,
    italics: run.italic,
    strike: run.strike,
    font: run.code ? style.codeFont : style.bodyFont,
    size: run.code ? style.codeHalfPt : style.bodyHalfPt,
    underline: run.underline || run.link ? { type: 'single' } : undefined,
    style: run.link ? 'Hyperlink' : undefined,
    color: run.link ? '0563C1' : undefined,
  };
  return new TextRun(opts);
}

function stringifyBlock(block: StructuredBlock): string {
  if (block.type === 'paragraph') return block.runs.map((r) => r.text).join('');
  if (block.type === 'code') return block.code;
  if (block.type === 'heading') return block.text;
  return '';
}

/** Sanitize a free-form title into a safe filename and append the date. */
export function makeFilename(title: string, capturedAt: string): string {
  const datePart = formatDate(capturedAt);
  const trimmed = (title || 'export').replace(/[^a-zA-Z0-9._-]+/g, '_');
  const collapsed = trimmed.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  const base = collapsed.slice(0, 80) || 'export';
  return `${base}-${datePart}.docx`;
}
