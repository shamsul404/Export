import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GROK_BASE, GROK_DEFAULT_MODEL, GrokClient } from '@/lib/ai/grok';
import { AIError } from '@/lib/ai/provider';

const SECRET_KEY = 'xai-fake-secret-key-1234';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(text: string, status = 500): Response {
  return new Response(text, { status });
}

type FetchSpy = ReturnType<typeof vi.fn<typeof fetch>>;

function fetchSpy(impl: (url: string, init?: RequestInit) => Promise<Response>): FetchSpy {
  return vi.fn<typeof fetch>(((input, init) =>
    impl(typeof input === 'string' ? input : String(input), init)) as typeof fetch);
}

function lastCall(spy: FetchSpy): { url: string; init: RequestInit } {
  const call = spy.mock.calls[spy.mock.calls.length - 1] ?? [];
  const [input, init] = call as [unknown, RequestInit | undefined];
  return {
    url: typeof input === 'string' ? input : String(input),
    init: init ?? {},
  };
}

let consoleSpy: ReturnType<typeof vi.spyOn>;
let consoleErrSpy: ReturnType<typeof vi.spyOn>;
let consoleWarnSpy: ReturnType<typeof vi.spyOn>;
let consoleInfoSpy: ReturnType<typeof vi.spyOn>;
let consoleDebugSpy: ReturnType<typeof vi.spyOn>;
let consoleTraceSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  consoleTraceSpy = vi.spyOn(console, 'trace').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleSpy.mockRestore();
  consoleErrSpy.mockRestore();
  consoleWarnSpy.mockRestore();
  consoleInfoSpy.mockRestore();
  consoleDebugSpy.mockRestore();
  consoleTraceSpy.mockRestore();
});

function assertNoKeyLeaked(...spies: ReturnType<typeof vi.spyOn>[]): void {
  for (const spy of spies) {
    for (const call of spy.mock.calls) {
      for (const arg of call) {
        expect(String(arg)).not.toContain(SECRET_KEY);
      }
    }
  }
}

describe('GrokClient', () => {
  it('rejects construction without a key', () => {
    expect(() => new GrokClient({ apiKey: '' })).toThrow(AIError);
  });

  it('listModels GETs /models with a Bearer auth header (no Referer)', async () => {
    const fetchImpl = fetchSpy(async () =>
      jsonResponse({
        data: [
          { id: 'grok-2-latest', name: 'Grok 2 Latest', context_length: 131072 },
          { id: 'grok-2-vision', name: 'Grok 2 Vision' },
        ],
      }),
    );
    const client = new GrokClient({ apiKey: SECRET_KEY, fetchImpl });
    const models = await client.listModels();
    expect(models[0]).toEqual({ id: 'grok-2-latest', name: 'Grok 2 Latest', context: 131072 });
    const { url, init } = lastCall(fetchImpl);
    expect(url).toBe(`${GROK_BASE}/models`);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(headers['HTTP-Referer']).toBeUndefined();
  });

  it('falls back to the documented default when /models returns empty', async () => {
    const fetchImpl = fetchSpy(async () => jsonResponse({ data: [] }));
    const client = new GrokClient({ apiKey: SECRET_KEY, fetchImpl });
    const models = await client.listModels();
    expect(models).toEqual([{ id: GROK_DEFAULT_MODEL, name: GROK_DEFAULT_MODEL }]);
  });

  it('complete posts the OpenAI-compatible body to /chat/completions', async () => {
    const fetchImpl = fetchSpy(async () =>
      jsonResponse({
        choices: [{ message: { content: 'Howdy' } }],
        model: 'grok-2-latest',
        usage: { prompt_tokens: 5, completion_tokens: 3 },
      }),
    );
    const client = new GrokClient({ apiKey: SECRET_KEY, fetchImpl });
    const result = await client.complete({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      model: 'grok-2-latest',
      temperature: 0.2,
    });
    expect(result.text).toBe('Howdy');
    expect(result.model).toBe('grok-2-latest');
    expect(result.usage).toEqual({ promptTokens: 5, completionTokens: 3 });
    const { url, init } = lastCall(fetchImpl);
    expect(url).toBe(`${GROK_BASE}/chat/completions`);
    const body = JSON.parse(String(init.body));
    expect(body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'usr' },
    ]);
    expect(body.model).toBe('grok-2-latest');
    expect(body.temperature).toBe(0.2);
  });

  it('uses the default model when complete is called with an empty model id', async () => {
    const fetchImpl = fetchSpy(async () =>
      jsonResponse({ choices: [{ message: { content: 'ok' } }] }),
    );
    const client = new GrokClient({ apiKey: SECRET_KEY, fetchImpl });
    await client.complete({ systemPrompt: 's', userPrompt: 'u', model: '' });
    const body = JSON.parse(String(lastCall(fetchImpl).init.body));
    expect(body.model).toBe(GROK_DEFAULT_MODEL);
  });

  it('maps 401 to auth and 429 to rate_limit', async () => {
    const fetch401 = fetchSpy(async () => textResponse('nope', 401));
    const fetch429 = fetchSpy(async () => textResponse('slow down', 429));
    const c1 = new GrokClient({ apiKey: SECRET_KEY, fetchImpl: fetch401 });
    const c2 = new GrokClient({ apiKey: SECRET_KEY, fetchImpl: fetch429 });
    await expect(c1.complete({ systemPrompt: 's', userPrompt: 'u', model: 'm' })).rejects.toMatchObject({
      kind: 'auth',
    });
    await expect(c2.complete({ systemPrompt: 's', userPrompt: 'u', model: 'm' })).rejects.toMatchObject({
      kind: 'rate_limit',
    });
  });

  it('aborts cleanly when the signal fires', async () => {
    const fetchImpl = fetchSpy(async (_url, init) => {
      if (init?.signal?.aborted) {
        throw new DOMException('aborted', 'AbortError');
      }
      return jsonResponse({ choices: [{ message: { content: 'never' } }] });
    });
    const controller = new AbortController();
    controller.abort();
    const client = new GrokClient({ apiKey: SECRET_KEY, fetchImpl });
    await expect(
      client.complete({
        systemPrompt: 's',
        userPrompt: 'u',
        model: 'm',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('redacts the API key from upstream error bodies', async () => {
    const fetchImpl = fetchSpy(async () =>
      textResponse(`upstream error: bearer ${SECRET_KEY}`, 500),
    );
    const client = new GrokClient({ apiKey: SECRET_KEY, fetchImpl });
    let caught: unknown;
    try {
      await client.complete({ systemPrompt: 's', userPrompt: 'u', model: 'm' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AIError);
    expect((caught as AIError).message).not.toContain(SECRET_KEY);
    assertNoKeyLeaked(
      consoleSpy,
      consoleErrSpy,
      consoleWarnSpy,
      consoleInfoSpy,
      consoleDebugSpy,
      consoleTraceSpy,
    );
  });
});
