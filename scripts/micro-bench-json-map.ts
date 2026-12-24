import { profileRowToJson } from '../src/audit/profiling-cli.ts';
import { medianOf } from '../src/audit/slice-analytics.ts';
import { elapsedNsSince, startMonotonicTimer } from '../src/core/monotonic-timer.ts';

/**
 * Compact Bun 1.5 microbenchmark:
 *  1) Map iteration: `for...of` entry destructuring vs `forEach` callback (plus `values()`).
 *  2) `profileRowToJson` + `JSON.stringify` throughput: homogeneous vs sparse rows
 *     (plus pure `JSON.stringify` on pre-built objects to separate transform vs serialize cost).
 *  3) Release-note JSC fast-path spot checks (typed arrays, regex, toLocaleString, toISOString, includes).
 *
 * Run: bun run bench:micro
 * Method: seeded inputs, 3 warm-up passes + median of 11 timed passes (Bun.nanoseconds()), checksum guards.
 */

const ROWS = 25_000;
const MAP_SIZE = 100_000;
const WARMUP = 3;
const TRIALS = 11;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STR_KEYS = [
  'playerId',
  'canonicalKey',
  'playerIds',
  'agents',
  'domains',
  'harvestContextType',
  'topSport',
  'topSubSport',
  'topPeriod',
  'topMarket',
  'topBetType',
  'topProfile',
] as const;
const NUM_KEYS = [
  'tickets',
  'netUsd',
  'roi',
  'winRate',
  'zScore',
  'pValue',
  'fdrQ',
  'latencyP90',
  'slippageBps',
  'evEdgeBps',
  'avgStake',
  'maxStake',
] as const;

function makeRowSet(mode: 'homogeneous' | 'sparse'): Array<Record<string, string>> {
  const rng = mulberry32(mode === 'homogeneous' ? 1337 : 4242);
  const out: Array<Record<string, string>> = [];
  for (let i = 0; i < ROWS; i++) {
    const row: Record<string, string> = {};
    for (const k of STR_KEYS) row[k] = k + '_' + String(i % 97);
    for (let j = 0; j < NUM_KEYS.length; j++) {
      const k = NUM_KEYS[j]!;
      if (mode === 'sparse') {
        // 4 shape templates: omit ~1/3 numeric keys per template and leave some values '' (-> null).
        const variant = i & 3;
        if ((j + variant) % 3 === 0) continue;
        row[k] = (j + variant) % 4 === 0 ? '' : (rng() * 1000).toFixed(4);
      } else {
        row[k] = (rng() * 1000).toFixed(4);
      }
    }
    out.push(row);
  }
  return out;
}

let sink = 0;
function benchMs(fn: () => unknown): number {
  for (let w = 0; w < WARMUP; w++) sink = (sink + Number(fn())) | 0;
  const samples: number[] = [];
  for (let t = 0; t < TRIALS; t++) {
    const t0 = startMonotonicTimer();
    const r = fn();
    samples.push(elapsedNsSince(t0) / 1e6);
    sink = (sink + Number(r)) | 0;
  }
  return medianOf(samples)!;
}
const f2 = (n: number) => n.toFixed(2);
const mOps = (ms: number, count: number) => count / (ms / 1000) / 1e6;

// ---------- 1. Map iteration ----------
const map = new Map<string, number>();
for (let i = 0; i < MAP_SIZE; i++) map.set('player_' + i, i * 0.5);

const forOfMs = benchMs(() => {
  let sum = 0;
  for (const [key, val] of map) sum += val + key.length;
  return sum;
});
const forEachMs = benchMs(() => {
  let sum = 0;
  map.forEach((val, key) => {
    sum += val + key.length;
  });
  return sum;
});
const valuesOnlyMs = benchMs(() => {
  let sum = 0;
  for (const val of map.values()) sum += val;
  return sum;
});

// ---------- 2. profileRowToJson + JSON.stringify ----------
const homRows = makeRowSet('homogeneous');
const spRows = makeRowSet('sparse');
const homJsonStrings = homRows.map((r) => JSON.stringify(profileRowToJson(r)));
const spJsonStrings = spRows.map((r) => JSON.stringify(profileRowToJson(r)));
const homObjs = homRows.map(profileRowToJson);
const spObjs = spRows.map(profileRowToJson);
const homBytes = homJsonStrings.reduce((a, s) => a + s.length, 0);
const spBytes = spJsonStrings.reduce((a, s) => a + s.length, 0);

function serializeTransformed(rows: Array<Record<string, string>>): number {
  let bytes = 0;
  for (let i = 0; i < rows.length; i++) bytes += JSON.stringify(profileRowToJson(rows[i]!)).length;
  return bytes;
}
function stringifyOnly(objs: Array<Record<string, unknown>>): number {
  let bytes = 0;
  for (let i = 0; i < objs.length; i++) bytes += JSON.stringify(objs[i]).length;
  return bytes;
}

const homAllMs = benchMs(() => serializeTransformed(homRows));
const spAllMs = benchMs(() => serializeTransformed(spRows));
const homSerMs = benchMs(() => stringifyOnly(homObjs));
const spSerMs = benchMs(() => stringifyOnly(spObjs));

// ---------- 3. Release-note JSC fast-path spot checks ----------
function benchNsPerOp(inner: number, fn: () => unknown): number {
  for (let w = 0; w < 2; w++) {
    let s = 0;
    for (let i = 0; i < inner; i++) s = (s + Number(fn())) | 0;
    sink = (sink + s) | 0;
  }
  const samples: number[] = [];
  for (let t = 0; t < TRIALS; t++) {
    const t0 = startMonotonicTimer();
    let s = 0;
    for (let i = 0; i < inner; i++) s = (s + Number(fn())) | 0;
    samples.push(elapsedNsSince(t0) / inner); // ns/op directly from nanoseconds
    sink = (sink + s) | 0;
  }
  return medianOf(samples)!;
}

const i32 = new Int32Array(100_000);
for (let i = 0; i < 100_000; i++) i32[i] = (i * 7919) % 100_003;
const sortMs = benchMs(() => {
  const c = i32.slice();
  c.sort();
  return c[0]!;
});

const hdr16 = new Uint8Array(16).fill(7);
const dest16 = new Uint8Array(64);
let setIdx = 0;
const setNs = benchNsPerOp(50_000, () => {
  dest16.set(hdr16, (setIdx++ & 3) * 16);
  return dest16[0]!;
});
const u8k = new Uint8Array(1_000).map((_, i) => i & 255);
const spreadMs = benchMs(() => [...u8k].length);
const joinMs = benchMs(() => u8k.join(',').length);

const text50k = 'line of audit text,123\n'.repeat(2_050);
const nlMatchMs = benchMs(() => (text50k.match(/\n/g) ?? []).length);
const splitMs = benchMs(() => text50k.split(/\r?\n/).length);
const shortPad = '  padded route input  ';
const trimNs = benchNsPerOp(30_000, () => shortPad.replace(/^\s+|\s+$/g, '').length);
const routes = Array.from({ length: 30 }, (_, i) => new RegExp('^/api/v1/route/' + i + '/[a-z]+$'));
const routePath = '/api/v1/x';
const routeNs = benchNsPerOp(
  10_000,
  () => routes.find((r) => r.test(routePath))?.source.length ?? 0,
);
// Intentional Array (not Set): this microbenchmark measures Array.prototype.includes().
// eslint-disable-next-line unicorn/prefer-set-has
const includesArr = Array.from({ length: 20_000 }, (_, i) => i);
let qIdx = 0;
const queries = [100, 5_000, 19_990, -1];
const incNs = benchNsPerOp(10_000, () => (includesArr.includes(queries[qIdx++ & 3]!) ? 1 : 0));
const locNum = 1_234_567;
const locNs = benchNsPerOp(10_000, () => locNum.toLocaleString('en-US').length);
const dateObj = new Date(1_768_000_000_000);
const isoNs = benchNsPerOp(20_000, () => dateObj.toISOString().length);

console.log(
  `Bun ${Bun.version} microbenchmark | Map=${MAP_SIZE.toLocaleString()} entries, rows=${ROWS.toLocaleString()} | warmup=${WARMUP}, median of ${TRIALS}`,
);
console.log('\n1) Map iteration (ms/pass, M ops/s):');
console.log(`  for...of [k,v]      ${f2(forOfMs)} ms   ${f2(mOps(forOfMs, MAP_SIZE))} M ops/s`);
console.log(`  map.forEach(cb)     ${f2(forEachMs)} ms   ${f2(mOps(forEachMs, MAP_SIZE))} M ops/s`);
console.log(
  `  for...of values()   ${f2(valuesOnlyMs)} ms   ${f2(mOps(valuesOnlyMs, MAP_SIZE))} M ops/s`,
);
console.log(`  ratio forEach / for...of [k,v]: ${f2(forEachMs / forOfMs)}x`);

console.log('\n2) profileRowToJson + JSON.stringify throughput (ms/pass, k rows/s, MB/s):');
for (const [label, ms, bytes] of [
  ['homogeneous (transform+stringify)', homAllMs, homBytes],
  ['sparse      (transform+stringify)', spAllMs, spBytes],
  ['homogeneous (stringify only)     ', homSerMs, homBytes],
  ['sparse      (stringify only)     ', spSerMs, spBytes],
] as const) {
  const rowsK = ROWS / (ms / 1000) / 1_000;
  const mb = bytes / (1024 * 1024) / (ms / 1000);
  console.log(`  ${label}  ${f2(ms)} ms  ${f2(rowsK)}k rows/s  ${f2(mb)} MB/s`);
}
console.log(
  `  sparse/homogeneous ms ratio (full): ${f2(spAllMs / homAllMs)}x | transform share of full pipeline: ~${Math.round((1 - homSerMs / homAllMs) * 100)}% (hom)`,
);

console.log(
  '\n3) Release-note JSC spot checks on this machine (ref = Bun post Linux Xeon numbers, different hardware):',
);
console.log(`  Int32Array(100k).slice().sort()   ${f2(sortMs)} ms/op      (ref 1.23 ms)`);
console.log(`  u8.set(16 bytes)                  ${setNs.toFixed(2)} ns/op     (ref 4.55 ns)`);
console.log(
  `  [...u8(1000 bytes)]               ${(spreadMs * 1e3).toFixed(2)} µs/op     (ref 4.74 µs)`,
);
console.log(
  `  u8(1000).join(',')                ${(joinMs * 1e3).toFixed(2)} µs/op     (ref 6.26 µs)`,
);
console.log(
  `  text(50KB) newline regex match    ${(nlMatchMs * 1e3).toFixed(2)} µs/op     (ref 6.42 µs)`,
);
console.log(
  `  text(50KB) CRLF/LF split          ${(splitMs * 1e3).toFixed(1)} µs/op     (ref 62.4 µs)`,
);
console.log(`  short string regex trim           ${trimNs.toFixed(1)} ns/op     (ref 66.6 ns)`);
console.log(`  30-route regex .find().test()     ${routeNs.toFixed(1)} ns/op     (ref 258 ns)`);
console.log(`  includes() on 20k number[]        ${incNs.toFixed(0)} ns/op`);
console.log(`  toLocaleString('en-US')           ${locNs.toFixed(1)} ns/op     (ref 350 ns)`);
console.log(`  date.toISOString()                ${isoNs.toFixed(1)} ns/op      (ref 67.8 ns)`);
console.log(`\nChecksum sink=${sink}`);
