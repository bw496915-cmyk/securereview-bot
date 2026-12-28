/**
 * Canonical, zero-dependency Bun `Blob`, `BunFile.slice`, `ArrayBuffer`,
 * HTTP byte-range (`206`/`416`/`If-Range`), and bounded `Request` body readers.
 *
 * Leaf module: zero imports so the module graph keeps `dependencyCycles = 0`.
 */

export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

export type BoundedJsonResult<T = unknown> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly reason: 'too_large' | 'empty' | 'invalid_json';
      readonly status: 400 | 413;
      readonly error: string;
    };

export interface ReadBoundedBlobOptions {
  readonly type?: string;
  readonly start?: number;
  readonly end?: number;
}

export interface RangeBlobResponseOptions {
  readonly totalSize?: number;
  readonly contentType?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly etag?: string;
  readonly lastModified?: string;
  readonly enableRange?: boolean;
  readonly gzipBlob?: Blob;
}

/**
 * Parses a single RFC 9110 `Range: bytes=...` header into inclusive `[start, end]`.
 * Rejects 0-byte targets, multi-range headers, reversed ranges, bad units, and
 * out-of-bounds offsets as `'invalid'`.
 */
export function parseSingleByteRange(
  rangeHeader: string,
  totalSize: number,
): ByteRange | 'invalid' {
  if (!Number.isFinite(totalSize) || totalSize <= 0) return 'invalid';
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return 'invalid';
  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (!rawStart && !rawEnd) return 'invalid';
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(totalSize - 1, Number(rawEnd)) : totalSize - 1;
  }
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start > end ||
    start >= totalSize
  ) {
    return 'invalid';
  }
  return { start, end };
}

/**
 * RFC 9110 `If-Range`: honor `Range` only for a matching strong ETag or an exact
 * `Last-Modified` HTTP-date. Weak validators (`W/...`) never authorize partial responses.
 */
export function ifRangeAllowsPartial(
  ifRange: string,
  etag: string,
  lastModified?: string,
): boolean {
  const value = ifRange.trim();
  if (!value) return false;
  if (value.startsWith('W/') || value.startsWith('"')) {
    return !value.startsWith('W/') && value === etag;
  }
  if (!lastModified) return false;
  const date = Date.parse(value);
  return Number.isFinite(date) && date === Date.parse(lastModified);
}

/**
 * Returns a standalone `ArrayBuffer` backing `bytes`, avoiding copies when `bytes`
 * already spans the full `ArrayBuffer`.
 */
export function toStandaloneArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes.buffer;
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Slices a `Blob` or `BunFile` lazily via `Blob.prototype.slice`, preserving MIME type by default. */
export function sliceBlob(blob: Blob, start?: number, end?: number, contentType?: string): Blob {
  return blob.slice(start, end, contentType ?? blob.type);
}

/** Converts an inclusive HTTP byte range `[start, end]` into a lazy exclusive `Blob.slice(start, end + 1)`. */
export function sliceBlobRange(blob: Blob, range: ByteRange, contentType?: string): Blob {
  return blob.slice(range.start, range.end + 1, contentType ?? blob.type);
}

/** Reads a slice of a `Blob` or `BunFile` as `Uint8Array`. */
export async function readBlobSliceBytes(
  blob: Blob,
  start?: number,
  end?: number,
): Promise<Uint8Array> {
  return sliceBlob(blob, start, end).bytes();
}

/** Reads a slice of a `Blob` or `BunFile` as `ArrayBuffer`. */
export async function readBlobSliceArrayBuffer(
  blob: Blob,
  start?: number,
  end?: number,
): Promise<ArrayBuffer> {
  return sliceBlob(blob, start, end).arrayBuffer();
}

/** Reads up to the first `maxBytes` of a `Blob` or `BunFile` without loading the whole resource. */
export async function readBlobHead(blob: Blob, maxBytes: number): Promise<Uint8Array> {
  const limit = Math.max(0, Math.floor(maxBytes));
  if (limit === 0) return new Uint8Array(0);
  return blob.slice(0, limit).bytes();
}

/** Reads up to the last `maxBytes` of a `Blob` or `BunFile` using negative `Blob.slice` offset. */
export async function readBlobTail(blob: Blob, maxBytes: number): Promise<Uint8Array> {
  const limit = Math.max(0, Math.floor(maxBytes));
  if (limit === 0) return new Uint8Array(0);
  return blob.slice(-limit).bytes();
}

/** Checks whether a `Blob` or `BunFile` starts with the exact `magic` byte signature. */
export async function hasBlobMagic(
  blob: Blob,
  magic: readonly number[] | Uint8Array,
): Promise<boolean> {
  if (magic.length === 0) return true;
  const head = await readBlobHead(blob, magic.length);
  if (head.byteLength !== magic.length) return false;
  for (let i = 0; i < magic.length; i += 1) {
    if (head[i] !== magic[i]) return false;
  }
  return true;
}

/** Sniffs the first `sniffBytes` (default 8 KiB) of a `Blob` or `BunFile` for a NUL byte. */
export async function isBinaryBlob(blob: Blob, sniffBytes = 8192): Promise<boolean> {
  const head = await readBlobHead(blob, sniffBytes);
  return head.includes(0);
}

/**
 * Serves a `Blob` or `BunFile` with HTTP `Range` (`206`/`416`), `If-Range`,
 * `HEAD`, and optional pre-compressed `gzipBlob` support using lazy `Blob.slice`.
 */
export function buildRangeBlobResponse(
  req: Request,
  blob: Blob,
  options: RangeBlobResponseOptions = {},
): Response {
  const totalSize = options.totalSize ?? blob.size;
  const contentType = options.contentType ?? (blob.type || 'application/octet-stream');
  const headers: Record<string, string> = {
    'content-type': contentType,
    'accept-ranges': 'bytes',
    ...options.headers,
  };

  if (options.enableRange !== false) {
    const rangeHeader = req.headers.get('range');
    const ifRange = req.headers.get('if-range');
    const allowPartial =
      ifRange === null ||
      (options.etag !== undefined &&
        ifRangeAllowsPartial(ifRange, options.etag, options.lastModified));
    if (rangeHeader && allowPartial) {
      const parsed = parseSingleByteRange(rangeHeader, totalSize);
      if (parsed === 'invalid') {
        return new Response(null, {
          status: 416,
          headers: { ...headers, 'content-range': `bytes */${totalSize}` },
        });
      }
      const sliced = sliceBlobRange(blob, parsed, contentType);
      const length = parsed.end - parsed.start + 1;
      return new Response(req.method === 'HEAD' ? null : sliced, {
        status: 206,
        headers: {
          ...headers,
          'content-range': `bytes ${parsed.start}-${parsed.end}/${totalSize}`,
          'content-length': String(length),
        },
      });
    }
  }

  const acceptEncoding = req.headers.get('accept-encoding') ?? '';
  if (options.gzipBlob && /\bgzip\b/i.test(acceptEncoding)) {
    return new Response(req.method === 'HEAD' ? null : options.gzipBlob, {
      status: 200,
      headers: {
        ...headers,
        'content-encoding': 'gzip',
        'content-length': String(options.gzipBlob.size),
      },
    });
  }

  return new Response(req.method === 'HEAD' ? null : blob, {
    status: 200,
    headers: {
      ...headers,
      'content-length': String(totalSize),
    },
  });
}

/**
 * Streams a `Request` body into a `Uint8Array` capped at `maxBytes`.
 * Returns `null` when `Content-Length` or streamed byte count exceeds `maxBytes`.
 */
export async function readBoundedRequestBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new RangeError(`maxBytes must be a non-negative finite number (got ${String(maxBytes)})`);
  }
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (Number.isFinite(parsed) && parsed > maxBytes) return null;
  }
  const body = request.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = (await reader.read()) as { done: boolean; value?: Uint8Array };
      if (step.done) break;
      const chunk = step.value;
      if (!chunk || chunk.byteLength === 0) continue;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/** Reads a `Request` body bounded by `maxBytes` as a standalone `ArrayBuffer`, or `null` if too large. */
export async function readBoundedRequestArrayBuffer(
  request: Request,
  maxBytes: number,
): Promise<ArrayBuffer | null> {
  const bytes = await readBoundedRequestBytes(request, maxBytes);
  if (bytes === null) return null;
  return toStandaloneArrayBuffer(bytes);
}

/** Reads a `Request` body bounded by `maxBytes` into a `Blob`, optionally slicing `[start, end)`. */
export async function readBoundedRequestBlob(
  request: Request,
  maxBytes: number,
  options: ReadBoundedBlobOptions = {},
): Promise<Blob | null> {
  const ab = await readBoundedRequestArrayBuffer(request, maxBytes);
  if (ab === null) return null;
  const type = options.type ?? request.headers.get('content-type') ?? '';
  const blob = new Blob([ab], type ? { type } : undefined);
  if (options.start !== undefined || options.end !== undefined) {
    return sliceBlob(blob, options.start, options.end, type || blob.type);
  }
  return blob;
}

/** Reads a `Request` body bounded by `maxBytes` as UTF-8 text, or `null` if too large. */
export async function readBoundedRequestText(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const bytes = await readBoundedRequestBytes(request, maxBytes);
  if (bytes === null) return null;
  return new TextDecoder().decode(bytes);
}

/** Reads and parses a `Request` JSON body bounded by `maxBytes` with structured error metadata. */
export async function readBoundedRequestJson<T = unknown>(
  request: Request,
  maxBytes: number,
): Promise<BoundedJsonResult<T>> {
  const text = await readBoundedRequestText(request, maxBytes);
  if (text === null) {
    return {
      ok: false,
      reason: 'too_large',
      status: 413,
      error: `Payload Too Large (max ${maxBytes} bytes)`,
    };
  }
  if (!text.trim()) {
    return { ok: false, reason: 'empty', status: 400, error: 'Empty JSON body' };
  }
  try {
    return { ok: true, value: JSON.parse(text) as T };
  } catch {
    return { ok: false, reason: 'invalid_json', status: 400, error: 'Invalid JSON body' };
  }
}
