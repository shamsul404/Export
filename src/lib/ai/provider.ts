/**
 * Provider interface and shared error types for the AI enhancement layer.
 *
 * Both clients (OpenRouter, Grok) implement `AIProvider`. Errors thrown out
 * of `complete` and `listModels` are typed: the caller can branch on
 * `error.kind` without parsing free-form messages, and the original API key
 * is *never* included in `error.message`.
 */

import type { AIProviderId } from '@/lib/types';

/** A single chat completion request. */
export type AIRequest = {
  systemPrompt: string;
  userPrompt: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
};

/** A single chat completion response. */
export type AIResponse = {
  text: string;
  model: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
};

/** Model entry returned by a provider's `listModels()`. */
export type AIModelInfo = {
  id: string;
  name: string;
  /** Maximum input context length, when known. */
  context?: number;
};

export interface AIProvider {
  readonly id: AIProviderId;
  listModels(signal?: AbortSignal): Promise<AIModelInfo[]>;
  complete(req: AIRequest): Promise<AIResponse>;
}

/**
 * Discriminator for typed AI errors. `auth` and `rate_limit` map to specific
 * HTTP statuses; `network` covers fetch-level failures; `aborted` is raised
 * when the caller's `AbortSignal` fires; `bad_response` covers 5xx, malformed
 * payloads, and missing fields.
 */
export type AIErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'network'
  | 'aborted'
  | 'bad_response';

export class AIError extends Error {
  readonly kind: AIErrorKind;
  readonly status?: number;
  readonly provider: AIProviderId;
  constructor(provider: AIProviderId, kind: AIErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'AIError';
    this.kind = kind;
    this.status = status;
    this.provider = provider;
  }
}

/**
 * Map an unknown error or HTTP response into an `AIError`. Used by both
 * provider implementations so they share the same status -> kind mapping.
 */
export function classifyHttpError(
  provider: AIProviderId,
  status: number,
  bodyText: string,
): AIError {
  // Truncate noisy provider error pages so the message stays log-safe.
  const snippet = bodyText.slice(0, 200).replace(/\s+/g, ' ').trim();
  if (status === 401 || status === 403) {
    return new AIError(
      provider,
      'auth',
      `${provider} authentication failed (HTTP ${status})`,
      status,
    );
  }
  if (status === 429) {
    return new AIError(
      provider,
      'rate_limit',
      `${provider} rate limit hit (HTTP 429)`,
      status,
    );
  }
  return new AIError(
    provider,
    'bad_response',
    `${provider} returned HTTP ${status}${snippet ? `: ${snippet}` : ''}`,
    status,
  );
}

/**
 * Wrap a network-level failure (DOMException 'AbortError', TypeError fetch
 * failure, etc.) into an `AIError`. Accepts an unknown so callers can pass
 * `catch` parameters directly.
 */
export function classifyFetchError(provider: AIProviderId, err: unknown): AIError {
  if (err instanceof AIError) return err;
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new AIError(provider, 'aborted', `${provider} request was aborted`);
  }
  if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
    return new AIError(provider, 'aborted', `${provider} request was aborted`);
  }
  const message = err instanceof Error ? err.message : String(err);
  // Strip anything that looks like a query string / header bleed before
  // surfacing the message.
  const safe = message.replace(/Bearer\s+[^\s'",]+/gi, 'Bearer ***');
  return new AIError(provider, 'network', `${provider} network error: ${safe}`);
}
