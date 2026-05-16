/**
 * OpenRouter chat completions client.
 *
 * OpenRouter exposes an OpenAI-compatible Chat Completions endpoint at
 * https://openrouter.ai/api/v1/chat/completions and a model catalog at
 * https://openrouter.ai/api/v1/models.
 *
 * Key safety: the API key is read from the constructor and only used as a
 * `Bearer` header on outgoing requests. It is never embedded in error
 * messages, never logged, and never returned to callers.
 */

import {
  AIError,
  classifyFetchError,
  classifyHttpError,
  type AIModelInfo,
  type AIProvider,
  type AIRequest,
  type AIResponse,
} from '@/lib/ai/provider';

export const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

export type OpenRouterClientOptions = {
  apiKey: string;
  /** Optional override for testing. Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Override for the `HTTP-Referer` header. Defaults to the extension URL. */
  referer?: string;
  /** Override for the `X-Title` header. */
  title?: string;
};

export class OpenRouterClient implements AIProvider {
  readonly id = 'openrouter' as const;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly referer: string | undefined;
  private readonly title: string;

  constructor(opts: OpenRouterClientOptions) {
    if (!opts.apiKey) {
      throw new AIError('openrouter', 'auth', 'openrouter API key is required');
    }
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.referer = opts.referer ?? defaultReferer();
    this.title = opts.title ?? 'Export DOCX';
  }

  async listModels(signal?: AbortSignal): Promise<AIModelInfo[]> {
    const res = await this.request(`${OPENROUTER_BASE}/models`, {
      method: 'GET',
      signal,
    });
    const json = (await safeJson(res)) as
      | { data?: Array<{ id?: string; name?: string; context_length?: number }> }
      | undefined;
    const data = Array.isArray(json?.data) ? json.data : [];
    return data
      .filter((m): m is { id: string; name?: string; context_length?: number } =>
        typeof m?.id === 'string' && m.id.length > 0,
      )
      .map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        context: typeof m.context_length === 'number' ? m.context_length : undefined,
      }));
  }

  async complete(req: AIRequest): Promise<AIResponse> {
    if (!req.model) {
      throw new AIError('openrouter', 'bad_response', 'openrouter requires a model id');
    }
    const body = JSON.stringify({
      model: req.model,
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
      temperature: req.temperature,
      max_tokens: req.maxTokens,
    });
    const res = await this.request(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST',
      body,
      signal: req.signal,
      jsonBody: true,
    });
    const json = (await safeJson(res)) as {
      choices?: Array<{ message?: { content?: string } }>;
      model?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    } | undefined;
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || text.length === 0) {
      throw new AIError(
        'openrouter',
        'bad_response',
        'openrouter response missing choices[0].message.content',
      );
    }
    return {
      text,
      model: typeof json?.model === 'string' ? json.model : req.model,
      usage: {
        promptTokens: json?.usage?.prompt_tokens,
        completionTokens: json?.usage?.completion_tokens,
      },
    };
  }

  private async request(
    url: string,
    init: { method: string; body?: string; signal?: AbortSignal; jsonBody?: boolean },
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      'X-Title': this.title,
    };
    if (this.referer) headers['HTTP-Referer'] = this.referer;
    if (init.jsonBody) headers['Content-Type'] = 'application/json';

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: init.method,
        headers,
        body: init.body,
        signal: init.signal,
      });
    } catch (err) {
      throw classifyFetchError('openrouter', err);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const safe = redactKey(text, this.apiKey);
      throw classifyHttpError('openrouter', res.status, safe);
    }
    return res;
  }
}

function redactKey(text: string, key: string): string {
  if (!text || !key) return text;
  return text.split(key).join('***');
}

function defaultReferer(): string | undefined {
  try {
    const id = (globalThis as unknown as { chrome?: { runtime?: { id?: string } } }).chrome
      ?.runtime?.id;
    if (typeof id === 'string' && id.length > 0) {
      return `chrome-extension://${id}`;
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

async function safeJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}
