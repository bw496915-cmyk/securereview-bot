/**
 * Streaming JSON Lines (.jsonl) toolkit with a runtime-neutral parser seam:
 * - Core validation/streaming works with any injectable `JsonlChunkParser`; the default parser uses
 *   Bun 1.5's native C++ `Bun.JSONL.parseChunk()` when present and falls back to the pure JS parser.
 * - Reads via Bun.file(path).stream() (or any ReadableStream<Uint8Array>) directly as bytes, with
 *   zero-copy `subarray(end)` carry buffers and optional `strictUtf8` (default `true`) via
 *   streaming `TextDecoder('utf-8', { fatal: true })`.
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
  /** Optional runtime-neutral chunk parser; defaults to Bun.JSONL.parseChunk with a pure JS fallback. */
  chunkParser?: JsonlChunkParser;
}

export interface JsonlChunkParseResult {
  values: unknown[];
  read: number;
  done: boolean;
  error: SyntaxError | null;
}

export type JsonlChunkParser = (
  input: Uint8Array,
  start?: number,
  end?: number,
) => JsonlChunkParseResult;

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
const BLANK_LINE_ERROR = 'Blank JSONL line encountered (set allowBlankLines to skip blank lines)';

function isAsciiJsonlWs(code: number): boolean {
  return code === 10 || code === 13 || code === 32 || code === 9;
}

function hasBlankOrWhitespaceLine(bytes: Uint8Array, start: number, end: number): boolean {
  let pos = start;
  if (pos + 3 <= end && bytes[pos] === 0xef && bytes[pos + 1] === 0xbb && bytes[pos + 2] === 0xbf) {
    pos += 3;
  }
  while (pos < end) {
    const nl = bytes.indexOf(NEWLINE, pos);
    const lineEnd = nl >= 0 && nl < end ? nl : end;
    let hasContent = false;
    for (let i = pos; i < lineEnd; i += 1) {
      if (!isAsciiJsonlWs(bytes[i]!)) {
        hasContent = true;
        break;
      }
    }
    if (!hasContent) return true;
    if (nl < 0 || nl >= end) break;
    pos = nl + 1;
  }
  return false;
}

interface JsonlParseState {
  lineNo: number;
  count: number;
}

function lineCountInRange(bytes: Uint8Array, start: number, end: number): number {
  let lines = 0;
  let pos = start;
  while (pos < end) {
    const nl = bytes.indexOf(NEWLINE, pos);
    lines++;
    if (nl < 0 || nl >= end) break;
    pos = nl + 1;
  }
  return lines;
}

function checkJsonlRecord(
  parsed: unknown,
  options: JsonlReadOptions,
  state: JsonlParseState,
): void {
  if (options.guard && !options.guard(parsed)) {
    throw new Error(
      `JSONL line ${state.lineNo} failed record guard${options.guardName ? ` (${options.guardName})` : ''}`,
    );
  }
  state.count++;
  if (options.maxRecords !== undefined && state.count > options.maxRecords) {
    throw new Error(
      `JSONL record count exceeds maxRecords=${options.maxRecords} (stopped at line ${state.lineNo})`,
    );
  }
}

/** Line-by-line strict path: enforces one physical JSONL line per record and exact line numbers. */
function* parseJsonlPhysicalLines(
  bytes: Uint8Array,
  start: number,
  end: number,
  options: JsonlReadOptions,
  state: JsonlParseState,
  parseChunk: JsonlChunkParser,
): Generator<unknown> {
  const allowBlankLines = options.allowBlankLines ?? false;
  let pos = start;
  while (pos < end) {
    const nl = bytes.indexOf(NEWLINE, pos);
    const lineEnd = nl >= 0 && nl < end ? nl + 1 : end;
    const res = parseChunk(bytes, pos, lineEnd);
    state.lineNo++;
    if (res.error) {
      throw new Error(`Invalid JSON on JSONL line ${state.lineNo}`, { cause: res.error });
    }
    if (!res.done) {
      throw new Error(`Invalid JSON on JSONL line ${state.lineNo}`, {
        cause: new SyntaxError('Incomplete JSONL record'),
      });
    }
    if (res.values.length === 0) {
      if (!allowBlankLines) throw new Error(BLANK_LINE_ERROR);
    } else if (res.values.length === 1) {
      const parsed = res.values[0];
      checkJsonlRecord(parsed, options, state);
      yield parsed;
    } else {
      throw new Error(`Invalid JSON on JSONL line ${state.lineNo}`, {
        cause: new SyntaxError('Multiple JSON values on one JSONL line'),
      });
    }
    pos = lineEnd;
  }
}

/**
 * Batch-validate complete lines with the configured chunk parser first for the common well-formed
 * case, then fall back to physical line-by-line parsing so corrupt, blank, or multi-value lines
 * never emit a partial record and errors report the exact physical line number.
 */
function* parseJsonlSegment(
  bytes: Uint8Array,
  end: number,
  options: JsonlReadOptions,
  state: JsonlParseState,
  parseChunk: JsonlChunkParser,
): Generator<unknown> {
  const res = parseChunk(bytes, 0, end);
  if (!res.error && res.done) {
    const lines = lineCountInRange(bytes, 0, end);
    if (res.values.length === lines && !hasBlankOrWhitespaceLine(bytes, 0, end)) {
      for (const parsed of res.values) {
        state.lineNo++;
        checkJsonlRecord(parsed, options, state);
        yield parsed;
      }
      return;
    }
  }
  yield* parseJsonlPhysicalLines(bytes, 0, end, options, state, parseChunk);
}

/**
 * Pure JavaScript chunk parser matching Bun.JSONL.parseChunk's result contract.
 * Used when the Bun native parser is unavailable or when callers inject it
 * explicitly, decoupling streaming/validation logic from the Bun runtime API.
 */
export function parseJsonlChunkFallback(
  input: Uint8Array,
  start = 0,
  end = input.byteLength,
): JsonlChunkParseResult {
  const values: unknown[] = [];
  const rangeStart = Math.max(0, Math.min(start, input.byteLength));
  const rangeEnd = Math.max(rangeStart, Math.min(end, input.byteLength));
  let pos = rangeStart;
  let lastTokenEnd = rangeStart;
  if (
    pos + 3 <= rangeEnd &&
    input[pos] === 0xef &&
    input[pos + 1] === 0xbb &&
    input[pos + 2] === 0xbf
  ) {
    pos += 3;
  }
  const decoder = new TextDecoder('utf-8');
  while (pos < rangeEnd) {
    // Scan raw bytes for '\n' before decoding so offsets stay byte-accurate.
    let newlineAt = -1;
    for (let i = pos; i < rangeEnd; i += 1) {
      if (input[i] === NEWLINE) {
        newlineAt = i;
        break;
      }
    }
    const hasNewline = newlineAt !== -1;
    const lineEnd = hasNewline ? newlineAt : rangeEnd;
    const raw = decoder.decode(input.subarray(pos, lineEnd));
    const hasCr = raw.endsWith('\r');
    const line = hasCr ? raw.slice(0, -1) : raw;
    if (line.trim() === '') {
      pos = hasNewline ? newlineAt + 1 : rangeEnd;
      continue;
    }
    try {
      values.push(JSON.parse(line));
      lastTokenEnd = hasCr ? lineEnd - 1 : lineEnd;
    } catch (err) {
      if (!hasNewline) {
        // Unterminated trailing line: Bun.JSONL treats it as incomplete input (no error yet).
        return { values, read: lastTokenEnd, done: false, error: null };
      }
      return {
        values,
        read: lastTokenEnd,
        done: false,
        error: new SyntaxError(
          `Failed to parse JSONL: ${err instanceof Error ? err.message : String(err)}`,
        ),
      };
    }
    pos = hasNewline ? newlineAt + 1 : rangeEnd;
  }
  return { values, read: lastTokenEnd, done: true, error: null };
}

interface BunJsonlRuntime {
  JSONL?: { parseChunk?: JsonlChunkParser };
}

export const defaultJsonlChunkParser: JsonlChunkParser = (input, start, end) => {
  const runtime = (globalThis as { Bun?: BunJsonlRuntime }).Bun;
  const native = runtime?.JSONL?.parseChunk;
  if (typeof native === 'function') {
    return native.call(runtime?.JSONL, input, start, end);
  }
  return parseJsonlChunkFallback(input, start, end);
};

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
  const parseChunk = options.chunkParser ?? defaultJsonlChunkParser;
  const strictUtf8 = options.strictUtf8 ?? true;
  const decoder = strictUtf8 ? new TextDecoder('utf-8', { fatal: true }) : null;
  let buf: Uint8Array<ArrayBufferLike> = EMPTY_BYTES;
  const state: JsonlParseState = { lineNo: 0, count: 0 };

  for await (const chunk of stream) {
    if (chunk.byteLength === 0) continue;
    if (decoder) {
      try {
        decoder.decode(chunk, { stream: true });
      } catch (err) {
        throw new Error(`Invalid UTF-8 in JSONL stream near line ${state.lineNo + 1}`, {
          cause: err,
        });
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
    yield* parseJsonlSegment(buf, end, options, state, parseChunk);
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
    // Assert EOF has zero non-whitespace-only tail before synthesizing the final newline.
    // Pure trailing whitespace after the last record is harmless; any other byte is parsed
    // and fails loudly above if the trailing record was truncated.
    let hasNonWhitespace = false;
    for (let i = 0; i < buf.byteLength; i += 1) {
      if (!isAsciiJsonlWs(buf[i]!)) {
        hasNonWhitespace = true;
        break;
      }
    }
    if (hasNonWhitespace) {
      const eof = new Uint8Array(buf.byteLength + 1);
      eof.set(buf, 0);
      eof[buf.byteLength] = NEWLINE;
      yield* parseJsonlSegment(eof, eof.byteLength, options, state, parseChunk);
    }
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
  const parseChunk = options.chunkParser ?? defaultJsonlChunkParser;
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
  const state: JsonlParseState = { lineNo: 0, count: 0 };
  const out: T[] = [];
  for (const value of parseJsonlSegment(view, view.byteLength, options, state, parseChunk)) {
    out.push(value as T);
  }
  return out;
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
