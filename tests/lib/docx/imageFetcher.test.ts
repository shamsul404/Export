import { describe, expect, it } from 'vitest';

import {
  decodeImageDimensions,
  defaultImageFetcher,
  detectImageType,
} from '@/lib/docx/imageFetcher';

/** Minimal PNG header: 8-byte signature + IHDR carrying 320x200. */
function makePngHeader(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR length = 13
  out[8] = 0x00;
  out[9] = 0x00;
  out[10] = 0x00;
  out[11] = 0x0d;
  out.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(out.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return out;
}

/** Minimal JPEG: SOI + SOF0 carrying 640x480 + EOI. */
function makeJpegHeader(width: number, height: number): Uint8Array {
  const out = new Uint8Array(20);
  out[0] = 0xff;
  out[1] = 0xd8; // SOI
  out[2] = 0xff;
  out[3] = 0xc0; // SOF0
  out[4] = 0x00;
  out[5] = 0x11; // segment length 17 (placeholder; we only read width/height)
  out[6] = 0x08; // precision
  const view = new DataView(out.buffer);
  view.setUint16(7, height, false);
  view.setUint16(9, width, false);
  // remaining bytes don't matter for the dimension scan
  out[18] = 0xff;
  out[19] = 0xd9; // EOI
  return out;
}

describe('detectImageType', () => {
  it('detects PNG / JPEG / GIF / BMP from magic bytes', () => {
    expect(detectImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))).toBe('png');
    expect(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe('jpg');
    expect(detectImageType(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0, 0, 0, 0]))).toBe('gif');
    expect(detectImageType(new Uint8Array([0x42, 0x4d, 0, 0, 0, 0, 0, 0]))).toBe('bmp');
  });

  it('falls back to Content-Type when magic bytes are absent', () => {
    expect(detectImageType(new Uint8Array(2), 'image/png')).toBe('png');
    expect(detectImageType(new Uint8Array(2), 'image/jpeg')).toBe('jpg');
    expect(detectImageType(new Uint8Array(2), 'application/octet-stream')).toBeNull();
  });
});

describe('decodeImageDimensions', () => {
  it('reads PNG width and height from the IHDR chunk', () => {
    const dims = decodeImageDimensions('png', makePngHeader(320, 200));
    expect(dims).toEqual({ width: 320, height: 200 });
  });

  it('reads JPEG width and height from the SOF0 segment', () => {
    const dims = decodeImageDimensions('jpg', makeJpegHeader(640, 480));
    expect(dims).toEqual({ width: 640, height: 480 });
  });

  it('returns null for unsupported / truncated inputs', () => {
    expect(decodeImageDimensions('gif', new Uint8Array(8))).toBeNull();
    expect(decodeImageDimensions('bmp', new Uint8Array(8))).toBeNull();
    expect(decodeImageDimensions('png', new Uint8Array(4))).toBeNull();
    expect(decodeImageDimensions('jpg', new Uint8Array(2))).toBeNull();
  });

  it('returns null without throwing on a JPEG truncated inside a fill-byte run', () => {
    // SOI followed by ten 0xFF fill bytes and no SOF: the fill-byte inner
    // loop walks `i` toward EOF, and a previous version of the parser would
    // then call `view.getUint16(i + 2)` past the buffer end and throw a
    // RangeError. The fetcher's outer try/catch swallowed that as a hard
    // null, so a slightly-broken JPEG was dropped instead of falling back
    // to the builder's default dimensions.
    const malformed = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(() => decodeImageDimensions('jpg', malformed)).not.toThrow();
    expect(decodeImageDimensions('jpg', malformed)).toBeNull();
  });

  it('returns null on a JPEG truncated immediately after the SOI marker', () => {
    // Bare SOI with no segment header at all.
    expect(() => decodeImageDimensions('jpg', new Uint8Array([0xff, 0xd8]))).not.toThrow();
    expect(decodeImageDimensions('jpg', new Uint8Array([0xff, 0xd8]))).toBeNull();
  });

  it('returns null on a JPEG whose SOF segment is truncated before the size fields', () => {
    // SOI + SOF0 marker + segment-length 17 declared, but buffer ends right
    // after the length: there is no precision/height/width payload to read.
    const truncatedSof = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11]);
    expect(() => decodeImageDimensions('jpg', truncatedSof)).not.toThrow();
    expect(decodeImageDimensions('jpg', truncatedSof)).toBeNull();
  });
});

describe('defaultImageFetcher', () => {
  const originalFetch = globalThis.fetch;

  function installFetch(impl: typeof fetch): void {
    (globalThis as { fetch: typeof fetch }).fetch = impl;
  }
  function restoreFetch(): void {
    (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
  }

  it('returns null for non-http(s)/data: URLs without touching fetch', async () => {
    let called = false;
    installFetch((async () => {
      called = true;
      return new Response();
    }) as typeof fetch);
    try {
      const out = await defaultImageFetcher('javascript:alert(1)');
      expect(out).toBeNull();
      expect(called).toBe(false);
    } finally {
      restoreFetch();
    }
  });

  it('decodes width and height from PNG bytes when the response succeeds', async () => {
    const bytes = makePngHeader(123, 456);
    installFetch((async () =>
      new Response(bytes as unknown as ArrayBuffer, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })) as typeof fetch);
    try {
      const out = await defaultImageFetcher('https://example.com/x.png');
      expect(out).not.toBeNull();
      expect(out?.type).toBe('png');
      expect(out?.width).toBe(123);
      expect(out?.height).toBe(456);
    } finally {
      restoreFetch();
    }
  });

  it('forwards an external AbortSignal to the underlying fetch', async () => {
    let observedSignal: AbortSignal | undefined;
    installFetch(((_url: string, init?: RequestInit) => {
      observedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_, reject) => {
        if (observedSignal) {
          observedSignal.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          );
        }
      });
    }) as typeof fetch);
    try {
      const controller = new AbortController();
      const promise = defaultImageFetcher('https://example.com/x.png', {
        signal: controller.signal,
      });
      controller.abort();
      const out = await promise;
      expect(out).toBeNull();
      // The fetcher should have wired its own controller's signal in;
      // aborting the external signal must propagate.
      expect(observedSignal).toBeDefined();
    } finally {
      restoreFetch();
    }
  });

  it('returns null synchronously when the external signal is already aborted', async () => {
    let fetchCalled = false;
    installFetch((async () => {
      fetchCalled = true;
      return new Response(new Uint8Array() as unknown as ArrayBuffer, { status: 200 });
    }) as typeof fetch);
    try {
      const controller = new AbortController();
      controller.abort();
      const out = await defaultImageFetcher('https://example.com/x.png', {
        signal: controller.signal,
      });
      expect(out).toBeNull();
      expect(fetchCalled).toBe(false);
    } finally {
      restoreFetch();
    }
  });
});
