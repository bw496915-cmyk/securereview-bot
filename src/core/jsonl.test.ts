import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createLineSplitter,
  JSONL_MIME,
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
});
