/**
 * xAI Grok chat completions client.
 *
 * xAI exposes an OpenAI-compatible Chat Completions endpoint at
 * https://api.x.ai/v1/chat/completions and a model catalog at
 * https://api.x.ai/v1/models. The default model below is a sane fallback
 * when `/models` is unreachable; in normal flow the options page calls
 * `listModels()` and lets the user pick.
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

export const GROK_BASE = 'https://api.x.ai/v1';
export const GROK_DEFAULT_MODEL = 'grok-2-latest';

export type GrokClientOptions = {
  apiKey: string;
  /** Optional override for testing. Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
};

export class GrokClient implements AIProvider {
  readonly id = 'grok' as const;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: GrokClientOptions) {
    if (!opts.apiKey) {
      throw new AIError('grok', 'auth', 'grok API key is required');
    }
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async listModels(signal?: AbortSignal): Promise<AIModelInfo[]> {
    const res = await this.request(`${GROK_BASE}/models`, {
      method: 'GET',
      signal,
    });
    const json = (await safeJson(res)) as
      | { data?: Array<{ id?: string; name?: string; context_length?: number }> }
      | undefined;
    const data = Array.isArray(json?.data) ? json.data : [];
    if (data.length === 0) {
      // xAI returns a stable list, but if a future change returns an empty
      // array we still surface the documented default so the UI is usable.
      return [{ id: GROK_DEFAULT_MODEL, name: GROK_DEFAULT_MODEL }];
    }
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
    const model = req.model || GROK_DEFAULT_MODEL;
    const body = JSON.stringify({
      model,
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
      temperature: req.temperature,
      max_tokens: req.maxTokens,
    });
    const res = await this.request(`${GROK_BASE}/chat/completions`, {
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
        'grok',
        'bad_response',
        'grok response missing choices[0].message.content',
      );
    }
    return {
      text,
      model: typeof json?.model === 'string' ? json.model : model,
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
    };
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
      throw classifyFetchError('grok', err);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const safe = redactKey(text, this.apiKey);
      throw classifyHttpError('grok', res.status, safe);
    }
    return res;
  }
}

function redactKey(text: string, key: string): string {
  if (!text || !key) return text;
  return text.split(key).join('***');
}

async function safeJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}
