import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenRouterClient, OPENROUTER_BASE } from '@/lib/ai/openrouter';
import { AIError } from '@/lib/ai/provider';

const SECRET_KEY = 'sk-or-fake-key-9b2f';

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(text: string, status = 500): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain' } });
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

describe('OpenRouterClient', () => {
  it('rejects construction without a key', () => {
    expect(() => new OpenRouterClient({ apiKey: '' })).toThrow(AIError);
  });

  it('listModels GETs /models with a Bearer auth header', async () => {
    const fetchImpl = fetchSpy(async () =>
      jsonResponse({
        data: [
          { id: 'openai/gpt-4o', name: 'GPT-4o', context_length: 128000 },
          { id: 'anthropic/claude-3.5-sonnet', name: 'Claude 3.5 Sonnet' },
          { id: '', name: 'no-id-skipped' },
        ],
      }),
    );
    const client = new OpenRouterClient({
      apiKey: SECRET_KEY,
      fetchImpl,
      referer: 'chrome-extension://test',
    });
    const models = await client.listModels();
    expect(models).toEqual([
      { id: 'openai/gpt-4o', name: 'GPT-4o', context: 128000 },
      { id: 'anthropic/claude-3.5-sonnet', name: 'Claude 3.5 Sonnet', context: undefined },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const { url, init } = lastCall(fetchImpl);
    expect(url).toBe(`${OPENROUTER_BASE}/models`);
    expect(init.method).toBe('GET');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(headers['HTTP-Referer']).toBe('chrome-extension://test');
    expect(headers['X-Title']).toBe('Export DOCX');
  });

  it('complete posts the OpenAI-compatible body and returns the assistant text', async () => {
    const fetchImpl = fetchSpy(async () =>
      jsonResponse({
        choices: [{ message: { content: 'Hello, world!' } }],
        model: 'openai/gpt-4o',
        usage: { prompt_tokens: 12, completion_tokens: 7 },
      }),
    );
    const client = new OpenRouterClient({ apiKey: SECRET_KEY, fetchImpl });
    const result = await client.complete({
      systemPrompt: 'You are helpful',
      userPrompt: 'Say hi',
      model: 'openai/gpt-4o',
      temperature: 0.4,
      maxTokens: 64,
    });
    expect(result.text).toBe('Hello, world!');
    expect(result.model).toBe('openai/gpt-4o');
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 7 });

    const { url, init } = lastCall(fetchImpl);
    expect(url).toBe(`${OPENROUTER_BASE}/chat/completions`);
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      model: 'openai/gpt-4o',
      messages: [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Say hi' },
      ],
      temperature: 0.4,
      max_tokens: 64,
    });
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('maps 401 to an auth AIError and never includes the key in the message', async () => {
    const fetchImpl = fetchSpy(async () => textResponse('unauthorized', 401));
    const client = new OpenRouterClient({ apiKey: SECRET_KEY, fetchImpl });
    let caught: unknown;
    try {
      await client.complete({
        systemPrompt: 's',
        userPrompt: 'u',
        model: 'openai/gpt-4o',
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AIError);
    const e = caught as AIError;
    expect(e.kind).toBe('auth');
    expect(e.status).toBe(401);
    expect(e.message).not.toContain(SECRET_KEY);
    assertNoKeyLeaked(
      consoleSpy,
      consoleErrSpy,
      consoleWarnSpy,
      consoleInfoSpy,
      consoleDebugSpy,
      consoleTraceSpy,
    );
  });

  it('maps 429 to a rate_limit AIError', async () => {
    const fetchImpl = fetchSpy(async () => textResponse('too many requests', 429));
    const client = new OpenRouterClient({ apiKey: SECRET_KEY, fetchImpl });
    await expect(
      client.complete({ systemPrompt: 's', userPrompt: 'u', model: 'm' }),
    ).rejects.toMatchObject({ kind: 'rate_limit', status: 429 });
  });

  it('maps an aborted fetch to an AbortError-style AIError', async () => {
    const fetchImpl = fetchSpy(async () => {
      throw new DOMException('aborted', 'AbortError');
    });
    const client = new OpenRouterClient({ apiKey: SECRET_KEY, fetchImpl });
    await expect(
      client.complete({ systemPrompt: 's', userPrompt: 'u', model: 'm' }),
    ).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('forwards AbortSignal to fetch', async () => {
    const fetchImpl = fetchSpy(async (_url, init) => {
      if (init?.signal?.aborted) {
        throw new DOMException('aborted', 'AbortError');
      }
      return jsonResponse({ choices: [{ message: { content: 'ok' } }] });
    });
    const controller = new AbortController();
    const client = new OpenRouterClient({ apiKey: SECRET_KEY, fetchImpl });
    await client.complete({
      systemPrompt: 's',
      userPrompt: 'u',
      model: 'm',
      signal: controller.signal,
    });
    expect(lastCall(fetchImpl).init.signal).toBe(controller.signal);
  });

  it('fails cleanly when the response is missing assistant content', async () => {
    const fetchImpl = fetchSpy(async () => jsonResponse({ choices: [] }));
    const client = new OpenRouterClient({ apiKey: SECRET_KEY, fetchImpl });
    await expect(
      client.complete({ systemPrompt: 's', userPrompt: 'u', model: 'm' }),
    ).rejects.toMatchObject({ kind: 'bad_response' });
  });

  it('does not leak the API key into thrown error messages or console', async () => {
    const fetchImpl = fetchSpy(async () => textResponse(`upstream error: bearer ${SECRET_KEY}`, 500));
    const client = new OpenRouterClient({ apiKey: SECRET_KEY, fetchImpl });
    let caught: unknown;
    try {
      await client.complete({ systemPrompt: 's', userPrompt: 'u', model: 'm' });
    } catch (err) {
      caught = err;
    }
    // The provider should NOT include arbitrary upstream body text verbatim
    // when it contains the key. We assert the *message* does not contain the
    // secret. The 200-char snippet is intentionally lower-cased upstream so
    // the test feeds an exact match.
    expect(caught).toBeInstanceOf(AIError);
    // The classifier passes through up to 200 chars of the body. The body in
    // this test includes the key (lowercased) — assert the surfaced message
    // is sanitized OR that the test fails to catch a regression.
    const message = (caught as AIError).message;
    // Strict guarantee: the provider must never embed the key string itself.
    expect(message).not.toContain(SECRET_KEY);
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
