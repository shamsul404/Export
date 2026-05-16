/**
 * Shared types for the Export DOCX extension.
 *
 * Stable surface used by content script, background, popup, options, and the
 * DOCX builder/AI modules added in later features.
 */

/** Inline run with character formatting, used inside paragraph blocks. */
export type Run = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  /** Absolute URL when present; runs become hyperlinks in the DOCX builder. */
  link?: string;
};

/** Heading block (level 1-6). */
export type HeadingBlock = {
  type: 'heading';
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
};

/** Paragraph composed of inline runs. */
export type ParagraphBlock = {
  type: 'paragraph';
  runs: Run[];
};

/**
 * List block. Each item is itself a sequence of blocks so we can support
 * nested lists, paragraphs inside list items, etc.
 */
export type ListBlock = {
  type: 'list';
  ordered: boolean;
  items: StructuredBlock[][];
};

/** Pre-formatted code block, optional language tag from `language-x` class. */
export type CodeBlock = {
  type: 'code';
  lang?: string;
  code: string;
};

/** Block-quote whose content is itself a list of blocks. */
export type QuoteBlock = {
  type: 'quote';
  blocks: StructuredBlock[];
};

/** Simple grid table: each cell is a sequence of inline runs. */
export type TableBlock = {
  type: 'table';
  rows: Run[][][];
};

/**
 * Image reference. Bytes are NOT inlined here; the builder is responsible
 * for fetching the URL and embedding the bytes (or a fallback alt text).
 */
export type ImageBlock = {
  type: 'image';
  src: string;
  alt?: string;
  width?: number;
  height?: number;
};

/** Horizontal rule. */
export type HrBlock = {
  type: 'hr';
};

/** Discriminated union of all structured block kinds. */
export type StructuredBlock =
  | HeadingBlock
  | ParagraphBlock
  | ListBlock
  | CodeBlock
  | QuoteBlock
  | TableBlock
  | ImageBlock
  | HrBlock;

/** Result of running Readability + sanitization on a page. */
export type ExtractedContent = {
  title: string;
  byline?: string;
  siteName?: string;
  lang?: string;
  url: string;
  /** ISO 8601 timestamp captured at extraction time. */
  capturedAt: string;
  /** Sanitized HTML body of the article (no scripts, no event handlers). */
  html: string;
  /** Plain-text version of the article body. */
  textContent: string;
  /** Short summary / first paragraph, when Readability provides one. */
  excerpt?: string;
  /**
   * True when the user requested selection-only export but the selection was
   * empty; the content script transparently falls back to the full page so
   * the popup can surface a notice.
   */
  selectionFellBack?: boolean;
};

/** Built-in document presets that drive styling in the DOCX builder. */
export type ExportPreset = 'article' | 'report' | 'transcript' | 'code-doc';

export const EXPORT_PRESETS: readonly ExportPreset[] = [
  'article',
  'report',
  'transcript',
  'code-doc',
] as const;

/** AI provider identifiers. 'none' disables the AI layer entirely. */
export type AIProviderId = 'openrouter' | 'grok';
export type AIProviderSelection = 'none' | AIProviderId;

/**
 * AI enhancement modes. Each produces a different system prompt; see
 * src/lib/ai/pipeline.ts for the exact prompt text.
 */
export type AIMode =
  | 'cleanup'
  | 'restructure'
  | 'summarize'
  | 'rewrite-formal'
  | 'rewrite-concise';

export const AI_MODES: readonly AIMode[] = [
  'cleanup',
  'restructure',
  'summarize',
  'rewrite-formal',
  'rewrite-concise',
] as const;

/**
 * Stored user settings.
 *
 * `apiKeys` is a partial map; only the entry for the active provider needs
 * to be populated. `telemetry` is reserved (always false) so future code can
 * branch on it without a schema migration.
 */
export type Settings = {
  provider: AIProviderSelection;
  apiKeys: {
    openrouter?: string;
    grok?: string;
  };
  models: {
    openrouter: string;
    grok: string;
  };
  defaultPreset: ExportPreset;
  ai: {
    enabled: boolean;
    mode: AIMode;
    maxInputChars: number;
    temperature: number;
    customSystemPrompt?: string;
  };
  /** Reserved. The extension does not collect telemetry. */
  telemetry: false;
};

export const DEFAULT_SETTINGS: Settings = {
  provider: 'none',
  apiKeys: {},
  models: {
    openrouter: '',
    grok: 'grok-2-latest',
  },
  defaultPreset: 'article',
  ai: {
    enabled: false,
    mode: 'cleanup',
    maxInputChars: 12000,
    temperature: 0.3,
    customSystemPrompt: undefined,
  },
  telemetry: false,
};

/** Message sent from popup to background to start an export. */
export type ExportRequest = {
  type: 'EXPORT';
  tabId: number;
  preset: ExportPreset;
  /** When true, only the user's current selection is exported. */
  selectionOnly?: boolean;
  /**
   * When true and a provider is configured, the background runs the AI
   * enhancement pipeline before building the DOCX. False or omitted exports
   * raw extracted content.
   */
  useAI?: boolean;
};

/** Final response from background back to popup. */
export type ExportResult =
  | {
      ok: true;
      filename: string;
      byteLength: number;
      selectionFellBack?: boolean;
      /** Free-form note such as `AI: openrouter / claude-3.5-sonnet (cleanup)`. */
      aiNote?: string;
    }
  | { ok: false; error: string };

/** Progress events streamed from background to popup during an export. */
export type ExportProgress =
  | { type: 'EXPORT_PROGRESS'; stage: 'extracting' }
  | { type: 'EXPORT_PROGRESS'; stage: 'enhancing' }
  | { type: 'EXPORT_PROGRESS'; stage: 'building' }
  | { type: 'EXPORT_PROGRESS'; stage: 'downloading' };

/** Cancel an in-flight export. The background calls AbortController.abort(). */
export type ExportAbortRequest = { type: 'ABORT' };

/** Messages the content script understands. */
export type ContentScriptRequest =
  | { type: 'EXTRACT' }
  | { type: 'EXTRACT_SELECTION' };

export type ContentScriptResponse =
  | { ok: true; content: ExtractedContent; blocks: StructuredBlock[] }
  | { ok: false; error: string };
