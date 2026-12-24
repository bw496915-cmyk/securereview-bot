import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createProfileNdjsonStream,
  profileRowsToJsonArrayFast,
  profileRowToJsonFast,
} from '../src/audit/profile-json-codec.ts';
import { medianOf } from '../src/audit/slice-analytics.ts';
import { parseJsonlBytes } from '../src/core/jsonl.ts';

/**
 * Benchmarks legacy Object.entries profileRowToJson vs profileRowToJsonFast (homogeneous/sparse)
 * and monolithic JSON.stringify vs streaming NDJSON (Bun.write to disk) on 50,000 rows.
 * Run: bun scripts/bench-profile-json-codec.ts
 */

const STR = new Set(['playerId', 'canonicalKey', 'playerIds', 'agents', 'domains']);
function legacyRowToJson(row: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (STR.has(key)) out[key] = value;
    else if (value === '' || value === undefined || value === null) out[key] = null;
    else {
      const n = Number(value);
      out[key] = Number.isFinite(n) ? n : value;
    }
  }
  return out;
}

function makeRows(sparse: boolean, n = 50_000): Array<Record<string, string>> {
  const ks = ['playerId', 'topSport', 'topMarket', 'topProfile', 'canonicalKey'];
  const nk = ['tickets', 'netUsd', 'roi', 'winRate', 'zScore', 'pValue', 'fdrQ', 'latencyP90'];
  const rows: Array<Record<string, string>> = [];
  for (let i = 0; i < n; i++) {
    const r: Record<string, string> = {};
    for (const k of ks) r[k] = k + '_' + (i % 100);
    for (let j = 0; j < nk.length; j++) {
      if (sparse && (j + (i & 3)) % 3 === 0) continue;
      r[nk[j]!] = sparse && (j + i) % 5 === 0 ? '' : (((i * 31 + j * 17) % 10000) / 100).toFixed(2);
    }
    rows.push(r);
  }
  return rows;
}

let sink = 0;
function medianMs(fn: () => unknown): number {
  for (let w = 0; w < 3; w++) sink = (sink + Number(fn())) | 0;
  const runs: number[] = [];
  for (let t = 0; t < 7; t++) {
    const t0 = Bun.nanoseconds();
    const r = fn();
    runs.push((Bun.nanoseconds() - t0) / 1e6);
    sink = (sink + Number(r)) | 0;
  }
  return medianOf(runs)!;
}

const hom = makeRows(false);
const sp = makeRows(true);

// Exact semantic checks on dataset subset (string + numeric keys only so legacy and codec share exact contract)
for (const r of [...hom.slice(0, 50), ...sp.slice(0, 50)]) {
  // Note: legacy returns non-numeric strings raw only for non-numeric non-empty — our datasets have numeric/'' only, so byte-identical!
  if (JSON.stringify(legacyRowToJson(r)) !== JSON.stringify(profileRowToJsonFast(r))) {
    throw new Error('legacy/fast codec output mismatch on dataset row');
  }
}

const homLegacy = medianMs(() => JSON.stringify(hom.map(legacyRowToJson)).length);
const homFast = medianMs(() => profileRowsToJsonArrayFast(hom).length);
const spLegacy = medianMs(() => JSON.stringify(sp.map(legacyRowToJson)).length);
const spFast = medianMs(() => profileRowsToJsonArrayFast(sp).length);

// Streaming NDJSON write to disk via Bun.write (O(batch) memory per chunk)
const tmpDir = mkdtempSync(join(tmpdir(), 'ndjson-bench-'));
try {
  const runOnce = async (fn: () => Promise<unknown>): Promise<number> => {
    const runs: number[] = [];
    for (let t = 0; t < 5; t++) {
      const t0 = Bun.nanoseconds();
      await fn();
      runs.push((Bun.nanoseconds() - t0) / 1e6);
    }
    return medianOf(runs)!;
  };
  const ndjsonWriteMs = await runOnce(async () => {
    const f = join(tmpDir, 's.ndjson');
    await Bun.write(f, createProfileNdjsonStream(hom, { batchSize: 512 }));
    return (await Bun.file(f).stat()).size;
  });
  const monoWriteMs = await runOnce(async () => {
    const f = join(tmpDir, 'm.json');
    await Bun.write(f, profileRowsToJsonArrayFast(hom));
    return (await Bun.file(f).stat()).size;
  });
  const ndSize = (await Bun.file(join(tmpDir, 's.ndjson')).stat()).size;
  const ndBytes = await Bun.file(join(tmpDir, 's.ndjson')).bytes();
  const legacyReadCount = new TextDecoder()
    .decode(ndBytes)
    .trimEnd()
    .split('\n')
    .map((l) => JSON.parse(l) as unknown).length;
  const jsonlReadCount = parseJsonlBytes(ndBytes).length;
  if (legacyReadCount !== hom.length || jsonlReadCount !== hom.length) {
    throw new Error(
      `NDJSON read-back count mismatch: legacy=${legacyReadCount}, jsonl=${jsonlReadCount}, expected=${hom.length}`,
    );
  }
  const legacyReadMs = medianMs(
    () =>
      new TextDecoder()
        .decode(ndBytes)
        .trimEnd()
        .split('\n')
        .map((l) => JSON.parse(l) as unknown).length,
  );
  const jsonlReadMs = medianMs(() => parseJsonlBytes(ndBytes).length);

  console.log(`Profile JSON codec benchmark (Bun ${Bun.version}, 50,000 rows per dataset)`);
  console.log('  legacy transform+JSON (hom):     ' + homLegacy.toFixed(2) + ' ms');
  console.log(
    '  profileRowsToJsonArrayFast (hom): ' +
      homFast.toFixed(2) +
      ' ms  (' +
      (homLegacy / homFast).toFixed(2) +
      'x faster)',
  );
  console.log('  legacy transform+JSON (sparse):  ' + spLegacy.toFixed(2) + ' ms');
  console.log(
    '  profileRowsToJsonArrayFast (sp):  ' +
      spFast.toFixed(2) +
      ' ms  (' +
      (spLegacy / spFast).toFixed(2) +
      'x faster)',
  );
  console.log('  monolithic JSON array build+write: ' + monoWriteMs.toFixed(2) + ' ms');
  console.log(
    '  streaming NDJSON build+write:      ' +
      ndjsonWriteMs.toFixed(2) +
      ' ms (' +
      (ndSize / (1024 * 1024)).toFixed(2) +
      ' MiB on disk)',
  );
  console.log('  legacy split+JSON.parse read:      ' + legacyReadMs.toFixed(2) + ' ms');
  console.log(
    '  parseJsonlBytes (Bun.JSONL):       ' +
      jsonlReadMs.toFixed(2) +
      ' ms  (' +
      (legacyReadMs / jsonlReadMs).toFixed(2) +
      'x faster)',
  );
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
console.log('Checksum sink=' + sink);
