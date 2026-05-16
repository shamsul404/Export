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
  /** Pixel width decoded from the image's header bytes, when available. */
  width?: number;
  /** Pixel height decoded from the image's header bytes, when available. */
  height?: number;
};

export type ImageFetcher = (
  url: string,
  options?: { signal?: AbortSignal },
) => Promise<FetchedImage | null>;

/** Default per-image fetch timeout, in milliseconds. */
export const DEFAULT_IMAGE_TIMEOUT_MS = 5000;

/**
 * Default fetcher: HTTP(S) GET with a 5s timeout. Returns null on any error
 * (network, non-2xx, unsupported MIME, abort).
 *
 * If the caller passes an external `AbortSignal`, it is wired into the
 * fetch alongside the internal timeout: aborting the caller's signal
 * cancels the in-flight request immediately, regardless of the timeout.
 */
export const defaultImageFetcher: ImageFetcher = async (url, options) => {
  if (!/^https?:|^data:/i.test(url)) return null;
  const external = options?.signal;
  if (external?.aborted) return null;
  const controller = new AbortController();
  const onExternalAbort = (): void => controller.abort();
  if (external) {
    external.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), DEFAULT_IMAGE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, credentials: 'omit' });
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0) return null;
    const type = detectImageType(buf, res.headers.get('content-type'));
    if (!type) return null;
    const dims = decodeImageDimensions(type, buf);
    return { data: buf, type, width: dims?.width, height: dims?.height };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (external) external.removeEventListener('abort', onExternalAbort);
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

/**
 * Decode pixel dimensions from an image's header bytes. Implemented for the
 * two formats that account for the overwhelming majority of inline images
 * (PNG and JPEG); GIF/BMP fall through and return null so the builder uses
 * its existing fallback.
 */
export function decodeImageDimensions(
  type: FetchedImage['type'],
  bytes: Uint8Array,
): { width: number; height: number } | null {
  if (type === 'png') return decodePngDimensions(bytes);
  if (type === 'jpg') return decodeJpegDimensions(bytes);
  return null;
}

function decodePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  // PNG file structure: 8-byte signature, then chunks. The IHDR chunk is
  // always first and lays out [length(4)][type(4)='IHDR'][width(4)][height(4)]...
  // So width/height live at offsets 16 and 20 (big-endian, 32 bits each).
  if (bytes.length < 24) return null;
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function decodeJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  // JPEG markers: 0xFFD8 SOI, then a sequence of 0xFFxx segments. The frame
  // header (SOF0..SOF15, excluding DHT/DAC at C4/CC) carries the image size.
  // After 0xFFxx + 2-byte length, the SOF payload is:
  //   1 byte  precision
  //   2 bytes height (big-endian)
  //   2 bytes width  (big-endian)
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 2;
  while (i + 3 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    // Skip fill bytes between segments. Any movement of `i` here must keep
    // `i + 3 < bytes.length` true so the segment-length read below stays
    // in-bounds even when the buffer is truncated mid-segment.
    let marker = bytes[i + 1];
    while (marker === 0xff && i + 3 < bytes.length) {
      i += 1;
      marker = bytes[i + 1];
    }
    if (i + 3 >= bytes.length) return null;
    if (marker === 0xd8 || marker === 0xd9) return null; // SOI/EOI again, give up
    if (marker === 0xda) return null; // Reached compressed data (SOS); no SOF found.
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    const segLen = view.getUint16(i + 2, false);
    if (segLen < 2) return null;
    if (isSof) {
      // SOF payload starts at i+4. We need precision (1) + height (2) +
      // width (2) = 5 bytes available, so the last byte we read is at i+8.
      if (i + 9 > bytes.length) return null;
      const height = view.getUint16(i + 5, false);
      const width = view.getUint16(i + 7, false);
      if (width <= 0 || height <= 0) return null;
      return { width, height };
    }
    i += 2 + segLen;
  }
  return null;
}
