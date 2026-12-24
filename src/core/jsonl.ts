/**
 * Streaming JSON Lines (.jsonl) toolkit built purely on Bun native APIs:
 * - Reads via Bun.file(path).stream() (or any ReadableStream<Uint8Array>) directly as bytes into
 *   Bun 1.5's native C++ `Bun.JSONL.parseChunk(buf, 0, end)` parser (hitting the 8-bit ASCII fast
 *   path), with zero-copy `subarray(end)` carry buffers and optional `strictUtf8` (default `true`)
 *   via streaming `TextDecoder('utf-8', { fatal: true })`.
 * - Uses `Buffer.prototype.indexOf` SIMD scanning for blank-line detection when
 *   `allowBlankLines` is `false` (default).
 * - Also provides `parseJsonlBytes()` for zero-copy `Uint8Array` buffer parsing with UTF-8 BOM
 *   handling and optional byte offsets (`start` / `end`).
 * - Writes via Bun.write(path, ReadableStream<Uint8Array>) with Bun.CryptoHasher SHA-256 computed inline
 *   and verified after write (byte count and on-disk SHA-256 must match the receipt).
 * - Fails loudly on missing files, invalid UTF-8, blank/corrupt lines (with exact 1-based line number),
 *   non-JSON-serializable rows, and record-count caps (no silent fallbacks).
 */

export const JSONL_MIME = 'application/x-ndjson';

export interface JsonlReadOptions {
  allowBlankLines?: boolean;
  maxRecords?: number;
  guard?: (value: unknown) => boolean;
  guardName?: string;
  strictUtf8?: boolean;
}

export interface JsonlByteParseOptions extends JsonlReadOptions {
  start?: number;
  end?: number;
}

export interface JsonlWriteReceipt {
  count: number;
  bytes: number;
  sha256: string;
}

const NEWLINE = 0x0a;
const EMPTY_BYTES = new Uint8Array(0);
const NL_NL = new Uint8Array([10, 10]);
const NL_CR_NL = new Uint8Array([10, 13, 10]);
const BLANK_LINE_ERROR = 'Blank JSONL line encountered (set allowBlankLines to skip blank lines)';

function isAsciiJsonlWs(code: number): boolean {
  return code === 10 || code === 13 || code === 32 || code === 9;
}

function hasBlankLineInBytes(bytes: Uint8Array, limit: number, stripBom = true): boolean {
  let start = 0;
  if (stripBom && limit >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
  }
  if (start >= limit) return false;
  if (bytes[start] === 10) return true;
  if (start + 1 < limit && bytes[start] === 13 && bytes[start + 1] === 10) return true;
  const view = Buffer.from(bytes.buffer, bytes.byteOffset + start, limit - start);
  return view.includes(NL_NL) || view.includes(NL_CR_NL);
}

/** Synchronous line splitter with carry buffer for streaming decoded text chunks. */
export function createLineSplitter(allowBlankLines = false): {
  push: (text: string) => string[];
  flush: () => string[];
} {
  let carry = '';
  const extract = (line: string): string | null => {
    const clean = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (clean === '') {
      if (allowBlankLines) return null;
      throw new Error('Blank JSONL line encountered (set allowBlankLines to skip blank lines)');
    }
    return clean;
  };
  return {
    push(text: string): string[] {
      carry += text;
      if (!carry.includes('\n')) return [];
      const parts = carry.split('\n');
      carry = parts.pop() ?? '';
      const out: string[] = [];
      for (const p of parts) {
        const l = extract(p);
        if (l !== null) out.push(l);
      }
      return out;
    },
    flush(): string[] {
      if (carry === '') return [];
      const rest = carry;
      carry = '';
      const l = extract(rest);
      return l === null ? [] : [l];
    },
  };
}

export async function* readJsonlFromStream(
  stream: ReadableStream<Uint8Array>,
  options: JsonlReadOptions = {},
): AsyncGenerator<unknown> {
  const strictUtf8 = options.strictUtf8 ?? true;
  const decoder = strictUtf8 ? new TextDecoder('utf-8', { fatal: true }) : null;
  const allowBlankLines = options.allowBlankLines ?? false;
  const maxRecords = options.maxRecords;
  let buf: Uint8Array<ArrayBufferLike> = EMPTY_BYTES;
  let lineNo = 0;
  let count = 0;
  let isFirstSegment = true;

  function* parseSlice(slice: Uint8Array, end: number, isFinal: boolean): Generator<unknown> {
    const res = Bun.JSONL.parseChunk(slice, 0, end);
    if (!allowBlankLines) {
      let prefixEnd = end;
      if (res.error || !res.done) {
        let p = res.read;
        while (p < end && isAsciiJsonlWs(slice[p]!)) p++;
        prefixEnd = p;
      }
      if (hasBlankLineInBytes(slice, prefixEnd, isFirstSegment)) {
        throw new Error(BLANK_LINE_ERROR);
      }
    }
    isFirstSegment = false;
    for (const parsed of res.values) {
      lineNo++;
      if (options.guard && !options.guard(parsed)) {
        throw new Error(
          `JSONL line ${lineNo} failed record guard${options.guardName ? ` (${options.guardName})` : ''}`,
        );
      }
      count++;
      if (maxRecords !== undefined && count > maxRecords) {
        throw new Error(
          `JSONL record count exceeds maxRecords=${maxRecords} (stopped at line ${lineNo})`,
        );
      }
      yield parsed;
    }
    if (res.error) {
      throw new Error(`Invalid JSON on JSONL line ${lineNo + 1}`, { cause: res.error });
    }
    if (!res.done) {
      throw new Error(`Invalid JSON on JSONL line ${lineNo + 1}`, {
        cause: new SyntaxError('Incomplete JSONL record'),
      });
    }
    if (isFinal && res.values.length === 0) {
      throw new Error(`Invalid JSON on JSONL line ${lineNo + 1}`, {
        cause: new SyntaxError('Unexpected end of JSON input'),
      });
    }
  }

  for await (const chunk of stream) {
    if (chunk.byteLength === 0) continue;
    if (decoder) {
      try {
        decoder.decode(chunk, { stream: true });
      } catch (err) {
        throw new Error(`Invalid UTF-8 in JSONL stream near line ${lineNo + 1}`, { cause: err });
      }
    }
    if (buf.byteLength === 0) {
      buf = chunk;
    } else {
      const merged = new Uint8Array(buf.byteLength + chunk.byteLength);
      merged.set(buf, 0);
      merged.set(chunk, buf.byteLength);
      buf = merged;
    }
    const lastNl = buf.lastIndexOf(NEWLINE);
    if (lastNl === -1) continue;
    const end = lastNl + 1;
    yield* parseSlice(buf, end, false);
    // Advance past the consumed '\n' (not res.read, which stops before '\n' in Bun 1.5).
    buf = end === buf.byteLength ? EMPTY_BYTES : buf.subarray(end);
  }
  if (decoder) {
    try {
      decoder.decode();
    } catch (err) {
      throw new Error(`Truncated multi-byte UTF-8 sequence at end of JSONL stream`, { cause: err });
    }
  }
  if (buf.byteLength > 0) {
    if (buf.byteLength === 1 && buf[0] === 13) {
      if (!allowBlankLines) throw new Error(BLANK_LINE_ERROR);
      return;
    }
    const eof = new Uint8Array(buf.byteLength + 1);
    eof.set(buf, 0);
    eof[buf.byteLength] = NEWLINE;
    yield* parseSlice(eof, eof.byteLength, true);
  }
}

/**
 * Parse a `Uint8Array` JSONL buffer directly via Bun's native C++ `Bun.JSONL.parseChunk()`.
 * Always checks `error` and `done` (unlike bare `Bun.JSONL.parse()`, which swallows errors
 * occurring after the first valid record), strips a leading UTF-8 BOM, and supports byte offsets.
 */
export function parseJsonlBytes<T = unknown>(
  bytes: Uint8Array,
  options: JsonlByteParseOptions = {},
): T[] {
  const start = options.start ?? 0;
  const end = options.end ?? bytes.byteLength;
  const view = bytes.subarray(start, end);
  if (view.byteLength === 0) return [];
  if (options.strictUtf8) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(view);
    } catch (err) {
      throw new Error('Invalid UTF-8 in JSONL buffer', { cause: err });
    }
  }
  const res = Bun.JSONL.parseChunk(bytes, start, end);
  const allowBlankLines = options.allowBlankLines ?? false;
  if (!allowBlankLines) {
    let prefixEnd = view.byteLength;
    if (res.error || !res.done) {
      let p = Math.max(0, res.read - start);
      while (p < view.byteLength && isAsciiJsonlWs(view[p]!)) p++;
      prefixEnd = p;
    }
    if (hasBlankLineInBytes(view, prefixEnd)) {
      throw new Error(BLANK_LINE_ERROR);
    }
  }
  const maxRecords = options.maxRecords;
  for (let i = 0; i < res.values.length; i++) {
    const lineNo = i + 1;
    if (options.guard && !options.guard(res.values[i])) {
      throw new Error(
        `JSONL line ${lineNo} failed record guard${options.guardName ? ` (${options.guardName})` : ''}`,
      );
    }
    if (maxRecords !== undefined && lineNo > maxRecords) {
      throw new Error(
        `JSONL record count exceeds maxRecords=${maxRecords} (stopped at line ${lineNo})`,
      );
    }
  }
  if (res.error) {
    throw new Error(`Invalid JSON on JSONL line ${res.values.length + 1}`, { cause: res.error });
  }
  if (!res.done) {
    throw new Error(`Invalid JSON on JSONL line ${res.values.length + 1}`, {
      cause: new SyntaxError('Incomplete or invalid JSONL record at end of input'),
    });
  }
  return res.values as T[];
}

export async function* readJsonl(
  path: string,
  options: JsonlReadOptions = {},
): AsyncGenerator<unknown> {
  const file = Bun.file(path);
  if (!(await file.exists())) throw new Error(`JSONL file not found: ${path}`);
  yield* readJsonlFromStream(file.stream(), options);
}

export async function readJsonlAll<T = unknown>(
  path: string,
  options: JsonlReadOptions & { maxRecords?: number } = {},
): Promise<T[]> {
  const out: T[] = [];
  const max = options.maxRecords ?? 1_000_000; // finite default memory ceiling; raise explicitly if needed
  for await (const row of readJsonl(path, { ...options, maxRecords: max })) out.push(row as T);
  return out;
}

/** Pure Bun streaming JSONL writer with inline SHA-256 and post-write verification. */
export async function writeJsonl(
  path: string,
  rows: Iterable<unknown> | AsyncIterable<unknown>,
  options: { rowsPerChunk?: number } = {},
): Promise<JsonlWriteReceipt> {
  const rowsPerChunk = options.rowsPerChunk ?? 256;
  if (!Number.isInteger(rowsPerChunk) || rowsPerChunk < 1) {
    throw new Error(`rowsPerChunk must be a positive integer (got ${rowsPerChunk})`);
  }
  const hasher = new Bun.CryptoHasher('sha256');
  const encoder = new TextEncoder();
  let count = 0;
  let bytes = 0;

  async function* chunks(): AsyncGenerator<Uint8Array> {
    let batch: string[] = [];
    for await (const row of rows) {
      const s = JSON.stringify(row);
      if (s === undefined)
        throw new Error(`Row ${count} is not JSON-serializable (undefined/function/symbol)`);
      batch.push(s);
      count++;
      if (batch.length >= rowsPerChunk) {
        const u8 = encoder.encode(batch.join('\n') + '\n');
        hasher.update(u8);
        bytes += u8.byteLength;
        batch = [];
        yield u8;
      }
    }
    if (batch.length > 0) {
      const u8 = encoder.encode(batch.join('\n') + '\n');
      hasher.update(u8);
      bytes += u8.byteLength;
      yield u8;
    }
  }

  const iter = chunks();
  const written = await Bun.write(
    path,
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await iter.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
    }),
  );
  const receipt = { count, bytes, sha256: hasher.digest('hex') };
  if (written !== receipt.bytes) {
    throw new Error(`Bun.write reported ${written} bytes but stream hashed ${receipt.bytes} bytes`);
  }
  const diskBytes = await Bun.file(path).bytes();
  const diskHash = new Bun.CryptoHasher('sha256').update(diskBytes).digest('hex');
  if (diskHash !== receipt.sha256) {
    throw new Error(
      `On-disk JSONL SHA-256 mismatch after write (disk=${diskHash}, expected=${receipt.sha256})`,
    );
  }
  return receipt;
}
