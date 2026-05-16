/**
 * AI enhancement pipeline.
 *
 * Given the user's settings and the structured blocks parsed from the page,
 * runs the configured provider on a markdown serialization of the content
 * and returns a new (or unchanged) StructuredBlock[]. The contract is
 * "blocks in, blocks out" so the rest of the export pipeline does not need
 * to know whether AI was applied.
 *
 * Failure handling: any AIError is rethrown so the background can surface
 * it to the popup. Aborts also surface as the typed `AbortError` (an
 * `AIError` with `kind === 'aborted'`).
 */

import { marked } from 'marked';

import { getProvider, type GetProviderOptions } from '@/lib/ai/factory';
import { systemPromptForMode } from '@/lib/ai/prompts';
import type { AIProvider, AIResponse } from '@/lib/ai/provider';
import { blocksToMarkdown, truncateForModel } from '@/lib/ai/serialize';
import { htmlToBlocks } from '@/lib/extraction/htmlToBlocks';
import { activeApiKey, activeModel } from '@/lib/storage/settings';
import type {
  ExtractedContent,
  Settings,
  StructuredBlock,
} from '@/lib/types';

marked.setOptions({ gfm: true, breaks: false });

export type EnhanceResult = {
  blocks: StructuredBlock[];
  /** Human-readable note such as `AI: openrouter / openai/gpt-4o (cleanup)`. */
  notes?: string;
};

export type EnhanceOptions = GetProviderOptions & {
  /** Inject a provider directly (used by tests). */
  provider?: AIProvider | null;
  /**
   * Document used by `htmlToBlocks` to parse the model's markdown response.
   * Defaults to the ambient `globalThis.document` (jsdom in tests, the
   * extension's offscreen / popup DOM at runtime).
   */
  doc?: Document;
};

/**
 * Run the AI enhancement pipeline.
 *
 * Returns the original blocks unchanged when AI is disabled, when no
 * provider is configured, or when the configured provider has no key.
 */
export async function enhanceContent(
  content: ExtractedContent,
  blocks: StructuredBlock[],
  settings: Settings,
  signal?: AbortSignal,
  options: EnhanceOptions = {},
): Promise<EnhanceResult> {
  if (!shouldEnhance(settings)) {
    return { blocks };
  }

  const provider =
    options.provider !== undefined ? options.provider : getProvider(settings, options);
  if (!provider) {
    return { blocks };
  }

  const model = activeModel(settings);
  if (!model) {
    return { blocks };
  }
  // Touching activeApiKey ensures the redaction discipline is enforced even
  // if a future change skips the factory: we never pass the key into prompt
  // text or notes.
  void activeApiKey(settings);

  const markdown = blocksToMarkdown(blocks);
  const trimmed = truncateForModel(markdown, settings.ai.maxInputChars);
  const systemPrompt = systemPromptForMode(settings.ai.mode, settings.ai.customSystemPrompt);
  const userPrompt = buildUserPrompt(content, trimmed);

  const response: AIResponse = await provider.complete({
    systemPrompt,
    userPrompt,
    model,
    temperature: settings.ai.temperature,
    signal,
  });

  const html = await renderMarkdown(response.text);
  const newBlocks = htmlToBlocks(html, options.doc ?? globalThis.document);
  if (newBlocks.length === 0) {
    // If the model returned something the parser cannot understand, prefer
    // leaving the original document intact over shipping an empty DOCX.
    return {
      blocks,
      notes: noteForModel(provider, response.model, settings, true),
    };
  }
  return {
    blocks: newBlocks,
    notes: noteForModel(provider, response.model, settings, false),
  };
}

/** Predicate exposed for testing; the background also calls it. */
export function shouldEnhance(settings: Settings): boolean {
  if (!settings.ai.enabled) return false;
  if (settings.provider === 'none') return false;
  if (!activeApiKey(settings)) return false;
  if (!activeModel(settings)) return false;
  return true;
}

function buildUserPrompt(content: ExtractedContent, markdown: string): string {
  const meta: string[] = [];
  if (content.title) meta.push(`Title: ${content.title}`);
  if (content.byline) meta.push(`Byline: ${content.byline}`);
  if (content.siteName) meta.push(`Site: ${content.siteName}`);
  if (content.url) meta.push(`URL: ${content.url}`);
  const header = meta.length > 0 ? `${meta.join('\n')}\n\n---\n\n` : '';
  return `${header}${markdown}`;
}

async function renderMarkdown(md: string): Promise<string> {
  const result = await marked.parse(md);
  return typeof result === 'string' ? result : String(result);
}

function noteForModel(
  provider: AIProvider,
  model: string,
  settings: Settings,
  fellBack: boolean,
): string {
  const suffix = fellBack ? ' [no-op fallback]' : '';
  return `AI: ${provider.id} / ${model} (${settings.ai.mode})${suffix}`;
}
