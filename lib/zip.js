/**
 * Studio Ultimate ZIP writer v6.0.0
 *
 * Minimal, dependency-free ZIP archive builder that produces a valid ZIP file
 * (PKZip 2.0 / DEFLATE) usable as the container for OOXML formats such as
 * DOCX, XLSX and PPTX.
 *
 * Internals
 *   - CRC32 with a precomputed table.
 *   - DEFLATE via the platform CompressionStream('deflate-raw'). When the
 *     browser does not expose deflate-raw, files are stored uncompressed.
 *     Both branches produce a structurally valid archive.
 *   - Local file headers, central directory, and EOCD record are emitted
 *     manually so we do not rely on any third-party library.
 *
 * Exposes
 *   window.StudioZip = { create, fromBuilders }
 *
 * Usage
 *   const zip = StudioZip.create();
 *   await zip.addText('word/document.xml', xmlString);
 *   const blob = await zip.toBlob('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
 */
(function attachStudioZip(globalScope) {
  'use strict';

  const SIGNATURE_LOCAL = 0x04034b50;
  const SIGNATURE_CENTRAL = 0x02014b50;
  const SIGNATURE_EOCD = 0x06054b50;

  const METHOD_STORE = 0;
  const METHOD_DEFLATE = 8;

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  const TEXT_ENCODER = new TextEncoder();

  function encodeUtf8(value) {
    return TEXT_ENCODER.encode(String(value == null ? '' : value));
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream !== 'function') return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      const buffer = await new Response(stream).arrayBuffer();
      return new Uint8Array(buffer);
    } catch (_) {
      return null;
    }
  }

  function dosDateTime(date) {
    const safe = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const year = Math.max(1980, safe.getFullYear());
    const dosTime = ((safe.getHours() & 0x1f) << 11)
      | ((safe.getMinutes() & 0x3f) << 5)
      | ((Math.floor(safe.getSeconds() / 2)) & 0x1f);
    const dosDate = (((year - 1980) & 0x7f) << 9)
      | (((safe.getMonth() + 1) & 0x0f) << 5)
      | (safe.getDate() & 0x1f);
    return { dosTime: dosTime & 0xffff, dosDate: dosDate & 0xffff };
  }

  function concatBytes(chunks) {
    let total = 0;
    for (const chunk of chunks) total += chunk.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  function writeUint16LE(view, offset, value) {
    view.setUint16(offset, value & 0xffff, true);
  }

  function writeUint32LE(view, offset, value) {
    view.setUint32(offset, value >>> 0, true);
  }

  function buildLocalHeader(entry) {
    const nameBytes = encodeUtf8(entry.name);
    const buffer = new ArrayBuffer(30 + nameBytes.length);
    const view = new DataView(buffer);
    writeUint32LE(view, 0, SIGNATURE_LOCAL);
    writeUint16LE(view, 4, 20);                     // version needed
    writeUint16LE(view, 6, 0x0800);                 // flags: UTF-8 names
    writeUint16LE(view, 8, entry.method);
    writeUint16LE(view, 10, entry.dosTime);
    writeUint16LE(view, 12, entry.dosDate);
    writeUint32LE(view, 14, entry.crc32);
    writeUint32LE(view, 18, entry.compressedSize);
    writeUint32LE(view, 22, entry.uncompressedSize);
    writeUint16LE(view, 26, nameBytes.length);
    writeUint16LE(view, 28, 0);                     // extra length
    const out = new Uint8Array(buffer);
    out.set(nameBytes, 30);
    return out;
  }

  function buildCentralRecord(entry) {
    const nameBytes = encodeUtf8(entry.name);
    const buffer = new ArrayBuffer(46 + nameBytes.length);
    const view = new DataView(buffer);
    writeUint32LE(view, 0, SIGNATURE_CENTRAL);
    writeUint16LE(view, 4, 0x031e);                 // version made by (Unix, ZIP 3.0)
    writeUint16LE(view, 6, 20);                     // version needed
    writeUint16LE(view, 8, 0x0800);                 // flags: UTF-8 names
    writeUint16LE(view, 10, entry.method);
    writeUint16LE(view, 12, entry.dosTime);
    writeUint16LE(view, 14, entry.dosDate);
    writeUint32LE(view, 16, entry.crc32);
    writeUint32LE(view, 20, entry.compressedSize);
    writeUint32LE(view, 24, entry.uncompressedSize);
    writeUint16LE(view, 28, nameBytes.length);
    writeUint16LE(view, 30, 0);                     // extra length
    writeUint16LE(view, 32, 0);                     // comment length
    writeUint16LE(view, 34, 0);                     // disk number start
    writeUint16LE(view, 36, 0);                     // internal attributes
    writeUint32LE(view, 38, 0);                     // external attributes
    writeUint32LE(view, 42, entry.localHeaderOffset);
    const out = new Uint8Array(buffer);
    out.set(nameBytes, 46);
    return out;
  }

  function buildEocd(centralSize, centralOffset, entryCount) {
    const buffer = new ArrayBuffer(22);
    const view = new DataView(buffer);
    writeUint32LE(view, 0, SIGNATURE_EOCD);
    writeUint16LE(view, 4, 0);                       // disk number
    writeUint16LE(view, 6, 0);                       // start disk
    writeUint16LE(view, 8, entryCount);
    writeUint16LE(view, 10, entryCount);
    writeUint32LE(view, 12, centralSize);
    writeUint32LE(view, 16, centralOffset);
    writeUint16LE(view, 20, 0);                      // comment length
    return new Uint8Array(buffer);
  }

  class StudioZipBuilder {
    constructor() {
      this.entries = [];
      this.now = new Date();
    }

    /** Add a UTF-8 text file. */
    async addText(name, text) {
      return this.addBytes(name, encodeUtf8(text));
    }

    /** Add raw bytes. */
    async addBytes(name, bytes) {
      const safeBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
      const compressed = await deflateRaw(safeBytes);
      const useDeflate = Boolean(compressed && compressed.length < safeBytes.length);
      const payload = useDeflate ? compressed : safeBytes;
      const { dosTime, dosDate } = dosDateTime(this.now);

      this.entries.push({
        name: String(name).replace(/^\/+/, ''),
        method: useDeflate ? METHOD_DEFLATE : METHOD_STORE,
        dosTime,
        dosDate,
        crc32: crc32(safeBytes),
        compressedSize: payload.length,
        uncompressedSize: safeBytes.length,
        payload
      });
      return this;
    }

    /** Build the final archive as a Blob. */
    async toBlob(mimeType = 'application/zip') {
      const localChunks = [];
      let offset = 0;

      for (const entry of this.entries) {
        entry.localHeaderOffset = offset;
        const header = buildLocalHeader(entry);
        localChunks.push(header, entry.payload);
        offset += header.length + entry.payload.length;
      }

      const centralChunks = this.entries.map((entry) => buildCentralRecord(entry));
      const centralStart = offset;
      const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const eocd = buildEocd(centralSize, centralStart, this.entries.length);

      const all = concatBytes([...localChunks, ...centralChunks, eocd]);
      return new Blob([all], { type: mimeType });
    }
  }

  function create() {
    return new StudioZipBuilder();
  }

  /** Convenience: build a zip from a plain object map of name -> string|Uint8Array. */
  async function fromBuilders(entries, mimeType) {
    const zip = create();
    for (const [name, value] of Object.entries(entries)) {
      if (value instanceof Uint8Array) {
        await zip.addBytes(name, value);
      } else {
        await zip.addText(name, value == null ? '' : String(value));
      }
    }
    return zip.toBlob(mimeType);
  }

  globalScope.StudioZip = { create, fromBuilders };
}(typeof window !== 'undefined' ? window : globalThis));
