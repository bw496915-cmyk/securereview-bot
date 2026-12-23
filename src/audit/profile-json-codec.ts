/**
 * High-throughput profile row JSON/NDJSON codec (self-contained, deterministic).
 *
 * Contract per field:
 * - Known string-identity fields (PROFILE_STRING_KEYS: playerId, canonicalKey, ...) stay verbatim strings.
 * - Numeric/metric fields: `undefined` or whitespace-only/empty -> `null`; finite `Number(trimmed)` -> number;
 *   non-finite (`NaN`, `Infinity`, non-numeric text) -> `null` (non-strict normalization, no throws on bad cells).
 *
 * Speed vs naive `Object.entries` transform comes from three measured changes:
 * 1) `for...in` + `Object.hasOwn` — avoids allocating an `[key, value]` tuple array per row.
 * 2) Inline fast numeric path that skips `raw.trim()` allocation when first/last chars are non-whitespace ASCII.
 * 3) Optional NDJSON `ReadableStream` output — O(batchSize) memory per pull instead of building one huge JSON string.
 */

export const PROFILE_STRING_KEYS: ReadonlySet<string> = new Set([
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
]);

export const NDJSON_CONTENT_TYPE = 'application/x-ndjson';

function toMetricNumber(value: string | undefined): number | null {
  if (value === undefined || value === '') return null;
  const c0 = value.charCodeAt(0);
  if (c0 > 32 && c0 < 127) {
    const last = value.charCodeAt(value.length - 1);
    if (last > 32 && last < 127) {
      const n = Number(value);
      // '0x10' etc. handled identically by Number(); non-finite falls through to null below.
      if (Number.isFinite(n)) return n;
      // Non-ASCII/internal whitespace cases fall through to trim path if needed.
    }
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function profileRowToJsonFast(row: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in row) {
    if (!Object.hasOwn(row, key)) continue;
    out[key] = PROFILE_STRING_KEYS.has(key) ? row[key] : toMetricNumber(row[key]);
  }
  return out;
}

/** Compact JSON array of converted rows — byte-identical to JSON.stringify of profileRowToJsonFast per row. */
export function profileRowsToJsonArrayFast(rows: readonly Record<string, string>[]): string {
  const parts: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    parts.push(JSON.stringify(profileRowToJsonFast(rows[i]!)));
  }
  return '[' + parts.join(',') + ']';
}

function validateBatchSize(batchSize: number): void {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100_000) {
    throw new Error(`batchSize must be an integer between 1 and 100000 (got ${batchSize})`);
  }
}

/** Lazy newline-joined batches (each string ends with '\n') — O(batchSize) rows materialized at a time. */
export function* profileRowsToNdjsonBatches(
  rows: readonly Record<string, string>[],
  batchSize = 512,
): Generator<string> {
  validateBatchSize(batchSize);
  const buf: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    buf.push(JSON.stringify(profileRowToJsonFast(rows[i]!)));
    if (buf.length >= batchSize) {
      yield buf.join('\n') + '\n';
      buf.length = 0;
    }
  }
  if (buf.length > 0) yield buf.join('\n') + '\n';
}

/** Lazy pull-based NDJSON Uint8Array stream — pipeable directly to Bun.write(path, stream) or new Response(stream). */
export function createProfileNdjsonStream(
  rows: readonly Record<string, string>[],
  options: { batchSize?: number } = {},
): ReadableStream<Uint8Array> {
  const batchSize = options.batchSize ?? 512;
  validateBatchSize(batchSize);
  const iter = profileRowsToNdjsonBatches(rows, batchSize);
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = iter.next();
      if (next.done) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(next.value));
    },
  });
}
