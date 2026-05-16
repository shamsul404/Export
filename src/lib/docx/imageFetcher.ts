/**
 * Fetch an image URL and return its raw bytes plus a `docx`-compatible type
 * tag. Used by the DOCX builder to embed inline images.
 *
 * Designed to run inside the MV3 service worker context where `fetch` is
 * available. Has a per-call timeout so a hung server cannot stall an export.
 */

export type FetchedImage = {
  data: Uint8Array;
  type: 'jpg' | 'png' | 'gif' | 'bmp';
};

export type ImageFetcher = (url: string) => Promise<FetchedImage | null>;

/** Default per-image fetch timeout, in milliseconds. */
export const DEFAULT_IMAGE_TIMEOUT_MS = 5000;

/**
 * Default fetcher: HTTP(S) GET with a 5s timeout. Returns null on any error
 * (network, non-2xx, unsupported MIME, abort).
 */
export const defaultImageFetcher: ImageFetcher = async (url) => {
  if (!/^https?:|^data:/i.test(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_IMAGE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, credentials: 'omit' });
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0) return null;
    const type = detectImageType(buf, res.headers.get('content-type'));
    if (!type) return null;
    return { data: buf, type };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Inspect the magic bytes (and fall back to the response Content-Type) to
 * pick a `docx`-compatible image type.
 */
export function detectImageType(
  bytes: Uint8Array,
  contentType?: string | null,
): FetchedImage['type'] | null {
  if (bytes.length >= 8) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'png';
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'jpg';
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return 'gif';
    }
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return 'bmp';
    }
  }
  if (contentType) {
    const ct = contentType.toLowerCase();
    if (ct.includes('png')) return 'png';
    if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';
    if (ct.includes('gif')) return 'gif';
    if (ct.includes('bmp')) return 'bmp';
  }
  return null;
}
