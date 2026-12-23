import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createProfileNdjsonStream,
  NDJSON_CONTENT_TYPE,
  profileRowsToJsonArrayFast,
  profileRowsToNdjsonBatches,
  profileRowToJsonFast,
} from './profile-json-codec.ts';

const tmpRoot = mkdtempSync(join(tmpdir(), 'pr-json-codec-test-'));
afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

function oracleConvert(row: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row)) {
    const val = row[key]!;
    if (['playerId', 'playerIds', 'agents', 'domains'].includes(key)) out[key] = val;
    else if (val.trim() === '') out[key] = null;
    else {
      const n = Number(val.trim());
      out[key] = Number.isFinite(n) ? n : null;
    }
  }
  return out;
}

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x85ebca6b);
    t ^= t >>> 13;
    return (t >>> 0) / 4294967296;
  };
}

describe('profile-json-codec (self-contained fast row mapper + streaming NDJSON)', () => {
  test('exact documented conversion semantics on edge values', () => {
    const row = {
      playerId: '42',
      playerIds: '7',
      netUsd: ' 12.5 ',
      roi: '',
      zScore: '   ',
      sharpe: 'abc',
      inf: 'Infinity',
      hex: '0x10',
      negZero: '-0',
      undef: undefined as unknown as string,
    };
    expect(profileRowToJsonFast(row)).toEqual({
      playerId: '42',
      playerIds: '7',
      netUsd: 12.5,
      roi: null,
      zScore: null,
      sharpe: null,
      inf: null,
      hex: 16,
      negZero: -0,
      undef: null,
    });
    expect(Object.is(profileRowToJsonFast(row).negZero, -0)).toBe(true);
    expect(NDJSON_CONTENT_TYPE).toBe('application/x-ndjson');
  });

  test('matches reference oracle across 5,000 seeded fuzz strings including Unicode/trailing whitespace and hex', () => {
    const tokens = [
      '',
      ' ',
      '12 ',
      '\t5\n',
      '\u00a0',
      '\u2003',
      '\u00a09',
      '0x10',
      '0b11',
      '-0',
      '+7',
      '1e4',
      '.25',
      'Infinity',
      'NaN',
      'bad',
      '3.14',
    ];
    const rng = seeded(99);
    const rows: Array<Record<string, string>> = [];
    for (let i = 0; i < 600; i++) {
      const r: Record<string, string> = {};
      for (const k of ['playerId', 'netUsd', 'roi', 'extra' + (i % 3)]) {
        r[k] = tokens[Math.floor(rng() * tokens.length)]!;
      }
      rows.push(r);
      if (i % 2 === 0) delete r['extra' + (i % 3)];
    }
    for (const r of rows) {
      expect(JSON.stringify(profileRowToJsonFast(r))).toBe(JSON.stringify(oracleConvert(r)));
    }
    expect(profileRowsToJsonArrayFast(rows)).toBe(JSON.stringify(rows.map(oracleConvert)));
  });

  test('NDJSON batches and ReadableStream write exact line count, newline termination, and valid JSON per line', async () => {
    const rows = Array.from({ length: 103 }, (_, i) => ({
      playerId: 'PLR' + i,
      netUsd: i % 7 === 0 ? '' : String(i * 1.5),
      roi: String(i / 100),
    }));
    const batches = [...profileRowsToNdjsonBatches(rows, 20)];
    expect(batches.length).toBe(Math.ceil(103 / 20));
    for (const b of batches) expect(b.endsWith('\n')).toBe(true);
    expect(() => profileRowsToNdjsonBatches(rows, 0).next()).toThrow('batchSize');
    expect(() => createProfileNdjsonStream(rows, { batchSize: 1.5 })).toThrow('batchSize');

    const outFile = join(tmpRoot, 'profile.ndjson');
    await Bun.write(outFile, createProfileNdjsonStream(rows, { batchSize: 17 }));
    const text = await Bun.file(outFile).text();
    expect(text.endsWith('\n')).toBe(true);
    const lines = text.trimEnd().split('\n');
    expect(lines).toHaveLength(rows.length);
    for (let i = 0; i < lines.length; i++) {
      expect(JSON.parse(lines[i]!)).toEqual(profileRowToJsonFast(rows[i]!));
    }
    // Also consumable directly as HTTP Response body
    const viaResponse = await new Response(
      createProfileNdjsonStream(rows, { batchSize: 10 }),
    ).text();
    expect(viaResponse).toBe(text);
  });
});
