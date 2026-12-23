/**
 * Streaming JSON Lines (.jsonl) toolkit built purely on Bun native APIs:
 * - Reads via Bun.file(path).stream() (or any ReadableStream<Uint8Array>) with streaming TextDecoder
 *   so multi-byte UTF-8 characters split across arbitrary byte chunks decode cleanly.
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

export interface JsonlWriteReceipt {
  count: number;
  bytes: number;
  sha256: string;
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
  const splitter = createLineSplitter(options.allowBlankLines ?? false);
  let lineNo = 0;
  let count = 0;
  const maxRecords = options.maxRecords;

  const handleLine = (line: string): unknown => {
    lineNo++;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch (err) {
      throw new Error(`Invalid JSON on JSONL line ${lineNo}`, { cause: err });
    }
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
    return parsed;
  };

  for await (const chunk of stream) {
    let decoded: string;
    try {
      decoded = decoder.decode(chunk, { stream: true });
    } catch (err) {
      throw new Error(`Invalid UTF-8 in JSONL stream near line ${lineNo + 1}`, { cause: err });
    }
    for (const line of splitter.push(decoded)) yield handleLine(line);
  }
  let tailDecoded: string;
  try {
    tailDecoded = decoder.decode();
  } catch (err) {
    throw new Error(`Truncated multi-byte UTF-8 sequence at end of JSONL stream`, { cause: err });
  }
  const tailLines = splitter.push(tailDecoded).concat(splitter.flush());
  for (const line of tailLines) yield handleLine(line);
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
