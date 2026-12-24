/**
 * Streaming JSON Lines (.jsonl) toolkit built purely on Bun native APIs:
 * - Reads via Bun.file(path).stream() (or any ReadableStream<Uint8Array>) with streaming TextDecoder
 *   (`fatal: true`) and Bun 1.5's native C++ `Bun.JSONL.parseChunk()` parser so multi-byte UTF-8
 *   characters split across arbitrary byte chunks decode cleanly while keeping strict validation.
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
}

export interface JsonlByteParseOptions extends JsonlReadOptions {
  start?: number;
  end?: number;
  strictUtf8?: boolean;
}

export interface JsonlWriteReceipt {
  count: number;
  bytes: number;
  sha256: string;
}

const BLANK_LINE_ERROR = 'Blank JSONL line encountered (set allowBlankLines to skip blank lines)';

function isAsciiJsonlWs(code: number): boolean {
  return code === 10 || code === 13 || code === 32 || code === 9;
}

function hasBlankLineInString(text: string): boolean {
  if (text.length === 0) return false;
  if (text.charCodeAt(0) === 10) return true;
  if (text.length >= 2 && text.charCodeAt(0) === 13 && text.charCodeAt(1) === 10) return true;
  return text.includes('\n\n') || text.includes('\n\r\n');
}

function hasBlankLineInBytes(bytes: Uint8Array, limit: number): boolean {
  let start = 0;
  if (limit >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
  }
  if (start >= limit) return false;
  if (bytes[start] === 10) return true;
  if (start + 1 < limit && bytes[start] === 13 && bytes[start + 1] === 10) return true;
  for (let i = start; i + 1 < limit; i++) {
    if (bytes[i] !== 10) continue;
    const next = bytes[i + 1];
    if (next === 10) return true;
    if (next === 13 && i + 2 < limit && bytes[i + 2] === 10) return true;
  }
  return false;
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
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const allowBlankLines = options.allowBlankLines ?? false;
  const maxRecords = options.maxRecords;
  let carry = '';
  let lineNo = 0;
  let count = 0;

  function* parseSegment(segment: string, isFinal: boolean): Generator<unknown> {
    if (isFinal && segment === '\r') {
      if (!allowBlankLines) throw new Error(BLANK_LINE_ERROR);
      return;
    }
    const input = isFinal ? segment + '\n' : segment;
    const res = Bun.JSONL.parseChunk(input);
    if (!allowBlankLines) {
      let prefixEnd = input.length;
      if (res.error || !res.done) {
        let p = res.read;
        while (p < input.length && isAsciiJsonlWs(input.charCodeAt(p))) p++;
        prefixEnd = p;
      }
      if (hasBlankLineInString(input.slice(0, prefixEnd))) {
        throw new Error(BLANK_LINE_ERROR);
      }
    }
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
    let decoded: string;
    try {
      decoded = decoder.decode(chunk, { stream: true });
    } catch (err) {
      throw new Error(`Invalid UTF-8 in JSONL stream near line ${lineNo + 1}`, { cause: err });
    }
    carry += decoded;
    const nlIdx = carry.lastIndexOf('\n');
    if (nlIdx >= 0) {
      const segment = carry.slice(0, nlIdx + 1);
      carry = carry.slice(nlIdx + 1);
      yield* parseSegment(segment, false);
    }
  }
  let tailDecoded: string;
  try {
    tailDecoded = decoder.decode();
  } catch (err) {
    throw new Error(`Truncated multi-byte UTF-8 sequence at end of JSONL stream`, { cause: err });
  }
  carry += tailDecoded;
  const nlIdx = carry.lastIndexOf('\n');
  if (nlIdx >= 0) {
    const segment = carry.slice(0, nlIdx + 1);
    carry = carry.slice(nlIdx + 1);
    yield* parseSegment(segment, false);
  }
  if (carry.length > 0) {
    yield* parseSegment(carry, true);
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
