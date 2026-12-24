import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createLineSplitter,
  JSONL_MIME,
  parseJsonlBytes,
  parseJsonlChunkFallback,
  readJsonl,
  readJsonlAll,
  readJsonlFromStream,
  writeJsonl,
} from './jsonl.ts';

const dir = mkdtempSync(join(tmpdir(), 'bun-jsonl-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('Bun-native streaming JSONL toolkit', () => {
  test('writeJsonl streams via Bun.write, returns verified SHA-256 receipt, and readJsonl round-trips all rows', async () => {
    const path = join(dir, 'roundtrip.jsonl');
    const rows = Array.from({ length: 2_500 }, (_, i) => ({
      i,
      tag: `emoji 😀 é 中 ${i}`,
      val: i % 11 === 0 ? null : i * 1.25,
    }));
    const receipt = await writeJsonl(path, rows, { rowsPerChunk: 33 });
    expect(receipt.count).toBe(2_500);
    expect(receipt.bytes).toBe(Bun.file(path).size);
    const diskBytes = await Bun.file(path).bytes();
    expect(new Bun.CryptoHasher('sha256').update(diskBytes).digest('hex')).toBe(receipt.sha256);
    expect(JSONL_MIME).toBe('application/x-ndjson');

    const readBack = await readJsonlAll(path);
    expect(readBack).toEqual(rows);
  });

  test('readJsonlFromStream handles 1-byte-chunk splits inside multi-byte UTF-8 emoji/CJK characters and CRLF', async () => {
    const text = '{"s":"😀中é"}\r\n{"s":"ok"}'; // CRLF + missing trailing newline
    const allBytes = new TextEncoder().encode(text);
    const oneByteChunks = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < allBytes.length; i++) c.enqueue(allBytes.subarray(i, i + 1));
        c.close();
      },
    });
    const out: unknown[] = [];
    for await (const r of readJsonlFromStream(oneByteChunks)) out.push(r);
    expect(out).toEqual([{ s: '😀中é' }, { s: 'ok' }]);
  });

  test('fails loudly with exact line number on corrupt JSON, blank lines by default, guard failures, and maxRecords', async () => {
    const badPath = join(dir, 'corrupt.jsonl');
    await Bun.write(badPath, '{"ok":1}\n{"ok":2}\n{BROKEN\n{"ok":4}\n');
    const collect = async (opts?: Parameters<typeof readJsonl>[1]) => {
      const out: unknown[] = [];
      for await (const r of readJsonl(badPath, opts)) out.push(r);
      return out;
    };
    let caught: unknown;
    try {
      await collect();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('line 3');
    expect((caught as Error).cause).toBeInstanceOf(SyntaxError);

    const blankPath = join(dir, 'blank.jsonl');
    await Bun.write(blankPath, '{"a":1}\n\n{"a":2}\n');
    await expect(readJsonlAll(blankPath)).rejects.toThrow('Blank JSONL line');
    expect(await readJsonlAll(blankPath, { allowBlankLines: true })).toEqual([{ a: 1 }, { a: 2 }]);

    const goodPath = join(dir, 'three.jsonl');
    await Bun.write(goodPath, '{"a":1}\n{"a":2}\n{"a":3}\n');
    await expect(readJsonlAll(goodPath, { maxRecords: 2 })).rejects.toThrow('maxRecords=2');
    await expect(
      readJsonlAll(goodPath, {
        guard: (v) => typeof v === 'object' && v !== null && (v as { a?: unknown }).a !== 2,
        guardName: 'not-two',
      }),
    ).rejects.toThrow('line 2');
  });

  test('line splitter unit behavior and writer fail-loud on undefined row', async () => {
    const s = createLineSplitter(false);
    expect(s.push('{"a"')).toEqual([]);
    expect(s.push(':1}\n{"b":2}')).toEqual(['{"a":1}']);
    expect(s.flush()).toEqual(['{"b":2}']);
    expect(s.flush()).toEqual([]);

    await expect(writeJsonl(join(dir, 'bad.jsonl'), [{ a: 1 }, undefined])).rejects.toThrow(
      'not JSON-serializable',
    );
  });

  test('streams primitives across 1-byte chunks without splitting tokens', async () => {
    const raw = new TextEncoder().encode('123\n456\ntrue\nnull\n"ok"\n');
    const oneByteChunks = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < raw.length; i++) c.enqueue(raw.subarray(i, i + 1));
        c.close();
      },
    });
    const out: unknown[] = [];
    for await (const v of readJsonlFromStream(oneByteChunks)) out.push(v);
    expect(out).toEqual([123, 456, true, null, 'ok']);
  });

  test('fails loudly on truncated/corrupt EOF, ordering vs blank lines, and invalid UTF-8 in stream', async () => {
    const toStream = (bytes: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      });
    const collectStream = async (bytes: Uint8Array) => {
      const out: unknown[] = [];
      for await (const v of readJsonlFromStream(toStream(bytes))) out.push(v);
      return out;
    };

    for (const bad of ['{"a":1}\n{"b":', '{"a":1}\n{BROKEN', '{"ok":1}\n{BROKEN\n\n']) {
      let err: unknown;
      try {
        await collectStream(new TextEncoder().encode(bad));
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('line 2');
      expect((err as Error).cause).toBeInstanceOf(SyntaxError);
    }

    await expect(collectStream(new TextEncoder().encode('{"ok":1}\n\n{BROKEN\n'))).rejects.toThrow(
      'Blank JSONL line',
    );

    const badUtf8 = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d, 0x0a]);
    await expect(collectStream(badUtf8)).rejects.toThrow('Invalid UTF-8');
  });

  test('EOF scan accepts trailing whitespace and rejects trailing non-whitespace truncation', async () => {
    const enc = new TextEncoder();
    const collectStream = async (bytes: Uint8Array) => {
      const out: unknown[] = [];
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      });
      for await (const v of readJsonlFromStream(stream)) out.push(v);
      return out;
    };

    for (const trailing of ['   ', '\t\r', ' \t\r']) {
      expect(await collectStream(enc.encode(`{"a":1}\n${trailing}`))).toEqual([{ a: 1 }]);
    }
    expect(await collectStream(enc.encode('   '))).toEqual([]);

    for (const bad of ['{"a":1}\nX', '{"a":1}\n{}garbage', '{"a":1}\n{"b":']) {
      let err: unknown;
      try {
        await collectStream(enc.encode(bad));
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('Invalid JSON on JSONL line');
    }
  });

  test('parseJsonlBytes handles BOM, offsets, strictUtf8, guards, maxRecords, blank lines, and errors after valid record', () => {
    const enc = new TextEncoder();
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('{"a":1}\n{"b":2}\n')]);
    expect(parseJsonlBytes(withBom)).toEqual([{ a: 1 }, { b: 2 }]);

    const sliced = enc.encode('{"a":1}\n{"b":2}\n{"c":3}\n');
    expect(parseJsonlBytes(sliced, { start: 8, end: 16 })).toEqual([{ b: 2 }]);
    expect(parseJsonlBytes(sliced, { start: 8 })).toEqual([{ b: 2 }, { c: 3 }]);
    expect(parseJsonlBytes(new Uint8Array(0))).toEqual([]);

    const withBlank = enc.encode('{"a":1}\n\n{"b":2}\n');
    expect(() => parseJsonlBytes(withBlank)).toThrow('Blank JSONL line');
    expect(parseJsonlBytes(withBlank, { allowBlankLines: true })).toEqual([{ a: 1 }, { b: 2 }]);

    expect(() => parseJsonlBytes(sliced, { maxRecords: 2 })).toThrow('maxRecords=2');
    expect(() =>
      parseJsonlBytes(sliced, {
        guard: (v) => (v as { b?: number }).b !== 2,
        guardName: 'no-b2',
      }),
    ).toThrow('line 2');

    const badUtf8 = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d, 0x0a]);
    expect(() => parseJsonlBytes(badUtf8, { strictUtf8: true })).toThrow('Invalid UTF-8');

    for (const bad of ['{"ok":1}\n{BROKEN\n', '{"ok":1}\n{"b":']) {
      let err: unknown;
      try {
        parseJsonlBytes(enc.encode(bad));
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('line 2');
      expect((err as Error).cause).toBeInstanceOf(SyntaxError);
    }
  });

  test('zero-copy Uint8Array stream handles chunk boundaries, split BOM, truncated UTF-8, and strictUtf8: false', async () => {
    const enc = new TextEncoder();
    const toChunkedStream = (chunks: Uint8Array[]) =>
      new ReadableStream<Uint8Array>({
        start(c) {
          for (const ch of chunks) c.enqueue(ch);
          c.close();
        },
      });
    const collect = async (
      chunks: Uint8Array[],
      opts?: Parameters<typeof readJsonlFromStream>[1],
    ) => {
      const out: unknown[] = [];
      for await (const v of readJsonlFromStream(toChunkedStream(chunks), opts)) out.push(v);
      return out;
    };

    // Exact '\n'-ending chunks and mid-line split chunks must not leak a trailing '\n'
    // (which would trigger a false blank-line error on the next chunk).
    const multiChunk = [
      enc.encode('{"i":1}\n'),
      enc.encode('{"i":2}\n{"i":'),
      enc.encode('3}\n{"i":4}'),
    ];
    expect(await collect(multiChunk)).toEqual([{ i: 1 }, { i: 2 }, { i: 3 }, { i: 4 }]);

    // UTF-8 BOM split across 1-byte chunks
    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('{"bom":1}\n{"b":2}\n')]);
    const oneByteBom = Array.from({ length: bomBytes.length }, (_, i) =>
      bomBytes.subarray(i, i + 1),
    );
    expect(await collect(oneByteBom)).toEqual([{ bom: 1 }, { b: 2 }]);

    // Truncated multi-byte UTF-8 sequence at EOF
    const truncUtf8 = new Uint8Array([...enc.encode('{"a":"'), 0xf0, 0x9f]);
    await expect(collect([truncUtf8])).rejects.toThrow('Truncated multi-byte UTF-8');

    // strictUtf8: false skips TextDecoder so Bun.JSONL applies U+FFFD replacement
    const badUtf8 = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d, 0x0a]);
    expect(await collect([badUtf8], { strictUtf8: false })).toEqual([{ a: '\uFFFD' }]);
  });

  test('pure JS fallback and injected chunk parser decouple core logic from Bun.JSONL', async () => {
    const enc = new TextEncoder();
    const fallback = parseJsonlChunkFallback;

    expect(fallback(enc.encode('{"a":1}\n{"b":2}'))).toEqual({
      values: [{ a: 1 }, { b: 2 }],
      read: 15,
      done: true,
      error: null,
    });
    expect(fallback(enc.encode('{"a":1}\r\n'))).toEqual({
      values: [{ a: 1 }],
      read: 7,
      done: true,
      error: null,
    });
    expect(fallback(enc.encode('123\ntrue\n"ok"\n'))).toEqual({
      values: [123, true, 'ok'],
      read: 13,
      done: true,
      error: null,
    });

    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('{"bom":1}\n')]);
    expect(fallback(bom).values).toEqual([{ bom: 1 }]);

    const sliced = enc.encode('{"a":1}\n{"b":2}\n{"c":3}\n');
    expect(fallback(sliced, 8, 16)).toEqual({
      values: [{ b: 2 }],
      read: 15,
      done: true,
      error: null,
    });

    const broken = fallback(enc.encode('{"ok":1}\n{BROKEN\n'));
    expect(broken.values).toEqual([{ ok: 1 }]);
    expect(broken.done).toBe(false);
    expect(broken.read).toBe(8);
    expect(broken.error).toBeInstanceOf(SyntaxError);

    const incomplete = fallback(enc.encode('{"ok":1}\n{"broken'));
    expect(incomplete.values).toEqual([{ ok: 1 }]);
    expect(incomplete.done).toBe(false);
    expect(incomplete.read).toBe(8);
    expect(incomplete.error).toBeNull();

    // Differential parity with Bun.JSONL.parseChunk across shapes, offsets, BOM, CRLF,
    // unicode byte offsets, blank lines and errors.
    const parityCases = [
      '',
      '{"a":1}',
      '{"a":1}\n',
      '{"a":1}\n{"b":2}',
      '{"a":1}\r\n{"b":2}\r\n',
      '\n',
      '   \n',
      '{"a":1}\n\n{"b":2}\n',
      '{"s":"😀中é"}\n{"ok":true}\n',
      '123\n456\ntrue\nnull\n"ok"\n',
      '{"a":1}\n{BROKEN\n{"c":3}\n',
      '{"a":1}\n{BROKEN',
      '{"a":1}\n{"b":',
      '{"a":1}\n{"b":2}\n   ',
    ];
    for (const text of parityCases) {
      const bytes = enc.encode(text);
      const native = Bun.JSONL.parseChunk(bytes);
      const pure = fallback(bytes);
      expect({ values: pure.values, read: pure.read, done: pure.done }).toEqual({
        values: native.values,
        read: native.read,
        done: native.done,
      });
      expect(pure.error === null).toBe(native.error === null);
      if (pure.error) expect(pure.error).toBeInstanceOf(SyntaxError);
    }
    const bomCase = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('{"bom":1}\n{"b":2}\n')]);
    const bomNative = Bun.JSONL.parseChunk(bomCase);
    const bomPure = fallback(bomCase);
    expect({ values: bomPure.values, read: bomPure.read, done: bomPure.done }).toEqual({
      values: bomNative.values,
      read: bomNative.read,
      done: bomNative.done,
    });
    const offsetBytes = enc.encode('{"a":1}\n{"b":2}\n{"c":3}\n');
    for (const [start, end] of [
      [0, offsetBytes.length],
      [8, offsetBytes.length],
      [8, 16],
      [0, 8],
    ] as const) {
      const native = Bun.JSONL.parseChunk(offsetBytes, start, end);
      const pure = fallback(offsetBytes, start, end);
      expect({ values: pure.values, read: pure.read, done: pure.done }).toEqual({
        values: native.values,
        read: native.read,
        done: native.done,
      });
      expect(pure.error === null).toBe(native.error === null);
    }

    expect(() =>
      parseJsonlBytes(enc.encode('{"a":1}\n\n{"b":2}\n'), { chunkParser: fallback }),
    ).toThrow('Blank JSONL line');
    expect(
      parseJsonlBytes(enc.encode('{"a":1}\n\n{"b":2}\n'), {
        allowBlankLines: true,
        chunkParser: fallback,
      }),
    ).toEqual([{ a: 1 }, { b: 2 }]);

    const fallbackStream = new ReadableStream<Uint8Array>({
      start(c) {
        const bytes = enc.encode('{"i":1}\r\n{"i":2}\n{"i":3}');
        for (let i = 0; i < bytes.length; i += 1) c.enqueue(bytes.subarray(i, i + 1));
        c.close();
      },
    });
    const streamed: unknown[] = [];
    for await (const row of readJsonlFromStream(fallbackStream, { chunkParser: fallback })) {
      streamed.push(row);
    }
    expect(streamed).toEqual([{ i: 1 }, { i: 2 }, { i: 3 }]);

    let parserCalls = 0;
    const spy = ((input: Uint8Array, start?: number, end?: number) => {
      parserCalls += 1;
      return fallback(input, start, end);
    }) satisfies NonNullable<Parameters<typeof parseJsonlBytes>[1]>['chunkParser'];
    expect(parseJsonlBytes(enc.encode('1\n2\n'), { chunkParser: spy })).toEqual([1, 2]);
    expect(parserCalls).toBe(1);
  });

  test('rejects whitespace-only blank lines and reports exact physical lines without partial malformed records', async () => {
    const enc = new TextEncoder();
    const toStream = (bytes: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      });
    const collectStream = async (
      bytes: Uint8Array,
      opts?: Parameters<typeof readJsonlFromStream>[1],
    ) => {
      const out: unknown[] = [];
      for await (const v of readJsonlFromStream(toStream(bytes), opts)) out.push(v);
      return out;
    };

    const whitespaceBlank = enc.encode('{"a":1}\n   \n\t\r\n{"b":2}\n');
    expect(() => parseJsonlBytes(whitespaceBlank)).toThrow('Blank JSONL line');
    expect(parseJsonlBytes(whitespaceBlank, { allowBlankLines: true })).toEqual([
      { a: 1 },
      { b: 2 },
    ]);
    await expect(collectStream(whitespaceBlank)).rejects.toThrow('Blank JSONL line');
    expect(await collectStream(whitespaceBlank, { allowBlankLines: true })).toEqual([
      { a: 1 },
      { b: 2 },
    ]);

    const concat = enc.encode('{"a":1}\n{"b":2}{"c":3}\n');
    const partial: unknown[] = [];
    let firstErr: unknown;
    try {
      for await (const v of readJsonlFromStream(toStream(concat))) partial.push(v);
    } catch (err) {
      firstErr = err;
    }
    expect(partial).toEqual([{ a: 1 }]);
    expect(firstErr).toBeInstanceOf(Error);
    expect((firstErr as Error).message).toContain('line 2');
    expect((firstErr as Error).cause).toBeInstanceOf(SyntaxError);
    expect(() => parseJsonlBytes(concat)).toThrow('line 2');

    // Multi-value line followed by a blank line must not fool values.length === lines fast path.
    expect(() => parseJsonlBytes(enc.encode('{"a":1}{"b":2}\n\n'))).toThrow('line 1');
    expect(() =>
      parseJsonlBytes(enc.encode('{"a":1}{"b":2}\n\n'), { allowBlankLines: true }),
    ).toThrow('line 1');

    const firstLineConcat = enc.encode('{"a":1}{"b":2}\n');
    const firstLineValues: unknown[] = [];
    let firstLineErr: unknown;
    try {
      for await (const v of readJsonlFromStream(toStream(firstLineConcat))) firstLineValues.push(v);
    } catch (err) {
      firstLineErr = err;
    }
    expect(firstLineValues).toEqual([]);
    expect((firstLineErr as Error).message).toContain('line 1');
    expect(() => parseJsonlBytes(firstLineConcat)).toThrow('line 1');

    expect(() =>
      parseJsonlBytes(enc.encode('{"a":1}\n\n{"a":2}\n'), {
        allowBlankLines: true,
        guard: (v) => (v as { a?: number }).a !== 2,
      }),
    ).toThrow('line 3');
  });
});
