/**
 * Provider factory: picks the right AI client given current settings.
 *
 * Returns `null` when AI is disabled, no provider is selected, or the
 * configured provider has no API key — the pipeline treats that as
 * "skip enhancement and pass blocks through unchanged".
 */

import { GrokClient } from '@/lib/ai/grok';
import { OpenRouterClient } from '@/lib/ai/openrouter';
import type { AIProvider } from '@/lib/ai/provider';
import { activeApiKey } from '@/lib/storage/settings';
import type { Settings } from '@/lib/types';

export type GetProviderOptions = {
  /** Inject a custom fetch (used by tests). */
  fetchImpl?: typeof fetch;
};

export function getProvider(
  settings: Settings,
  options: GetProviderOptions = {},
): AIProvider | null {
  if (settings.provider === 'none') return null;
  const key = activeApiKey(settings);
  if (!key) return null;
  if (settings.provider === 'openrouter') {
    return new OpenRouterClient({ apiKey: key, fetchImpl: options.fetchImpl });
  }
  if (settings.provider === 'grok') {
    return new GrokClient({ apiKey: key, fetchImpl: options.fetchImpl });
  }
  return null;
}
