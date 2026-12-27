import dc from 'node:diagnostics_channel';

/**
 * Fixed-capacity ring-buffer telemetry on Bun 1.5 diagnostics channels.
 * Hot-path subscribers allocate nothing: fetch start times ride on undici's
 * `request` reference under a Symbol; samples go into preallocated Uint32Array
 * rings. Percentiles and plain-object snapshots are computed only in snapshot().
 */
import type { int32 } from 'bun';

const T0: unique symbol = Symbol('diagTelemetryT0');
const MS_TO_US = 1000;
const NS_TO_US = 1 / 1000;

type InflightRequest = object & { [T0]?: number };

interface CreateMsg {
  request: InflightRequest;
}

interface HeadersMsg {
  request: InflightRequest;
  response: { statusCode: number };
}

interface SqliteMsg {
  duration: number;
}

interface RingMetric {
  readonly ring: Uint32Array;
  readonly scratch: Uint32Array;
  readonly cap: int32;
  readonly mask: int32;
  readonly slowUs: int32;
  next: int32;
  count: int32;
  maxUs: int32;
  slowCount: int32;
}

export interface LatencyMetricSnapshot {
  count: number;
  window: number;
  maxUs: number;
  slowCount: number;
  p50Us: number;
  p95Us: number;
  p99Us: number;
}

export interface DiagnosticsTelemetryOptions {
  /** Power-of-two ring capacity >= 2 (default 1024). */
  capacity?: number;
  slowFetchUs?: number;
  slowSqliteUs?: number;
}

export interface DiagnosticsSnapshot {
  fetchStatus: {
    s1xx: number;
    s2xx: number;
    s3xx: number;
    s4xx: number;
    s5xx: number;
    errors: number;
  };
  fetchTtfb: LatencyMetricSnapshot;
  fetchTotal: LatencyMetricSnapshot;
  sqliteQuery: LatencyMetricSnapshot;
}

export type LatencySnapshot = LatencyMetricSnapshot;
export type TelemetrySnapshot = DiagnosticsSnapshot;

export interface DiagnosticsTelemetry {
  snapshot(): DiagnosticsSnapshot;
  reset(): void;
  dispose(): void;
  [Symbol.dispose](): void;
}

function clampInt32(value: number): int32 {
  return Math.min(0x7fff_ffff, Math.max(0, value)) | 0;
}

function makeRing(cap: int32, slowUs: int32): RingMetric {
  return {
    ring: new Uint32Array(cap),
    scratch: new Uint32Array(cap),
    cap,
    mask: (cap - 1) | 0,
    slowUs,
    next: 0,
    count: 0,
    maxUs: 0,
    slowCount: 0,
  };
}

function record(r: RingMetric, us: int32): void {
  r.ring[r.next] = us;
  r.next = ((r.next + 1) & r.mask) | 0;
  r.count = (r.count + 1) | 0;
  if (us > r.maxUs) r.maxUs = us;
  if (us > r.slowUs) r.slowCount = (r.slowCount + 1) | 0;
}

function quantileU32(sorted: Uint32Array, n: int32, p: number): number {
  if (n === 0) return 0;
  const idx = Math.floor(p * (n - 1));
  return sorted[idx] ?? 0;
}

function snapshotRing(r: RingMetric): LatencyMetricSnapshot {
  const n: int32 = r.count < r.cap ? r.count : r.cap;
  for (let i: int32 = 0; i < n; i = (i + 1) | 0) r.scratch[i] = r.ring[i]!;
  const sorted = r.scratch.subarray(0, n);
  sorted.sort();
  return {
    count: r.count,
    window: n,
    maxUs: r.maxUs,
    slowCount: r.slowCount,
    p50Us: quantileU32(sorted, n, 0.5),
    p95Us: quantileU32(sorted, n, 0.95),
    p99Us: quantileU32(sorted, n, 0.99),
  };
}

export function installDiagnosticsTelemetry(
  options: DiagnosticsTelemetryOptions = {},
): DiagnosticsTelemetry {
  const capacity = options.capacity ?? 1024;
  if (
    !Number.isInteger(capacity) ||
    capacity < 2 ||
    capacity > 0x4000_0000 ||
    (capacity & (capacity - 1)) !== 0
  ) {
    throw new RangeError(`capacity must be a power of two >= 2, got ${capacity}`);
  }
  const cap32: int32 = capacity | 0;
  const slowFetchUs = clampInt32(options.slowFetchUs ?? 500_000);
  const slowSqliteUs = clampInt32(options.slowSqliteUs ?? 50_000);

  const fetchTtfb = makeRing(cap32, slowFetchUs);
  const fetchTotal = makeRing(cap32, slowFetchUs);
  const sqliteQuery = makeRing(cap32, slowSqliteUs);
  const fetchStatus: {
    s1xx: int32;
    s2xx: int32;
    s3xx: int32;
    s4xx: int32;
    s5xx: int32;
    errors: int32;
  } = { s1xx: 0, s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0, errors: 0 };

  const onCreate = (raw: unknown): void => {
    (raw as CreateMsg).request[T0] = performance.now();
  };
  const onHeaders = (raw: unknown): void => {
    const { request, response } = raw as HeadersMsg;
    const t0 = request[T0];
    if (t0 !== undefined) {
      record(fetchTtfb, clampInt32(Math.round((performance.now() - t0) * MS_TO_US)));
    }
    const s = response.statusCode;
    if (s >= 100 && s < 200) fetchStatus.s1xx = (fetchStatus.s1xx + 1) | 0;
    else if (s < 300) fetchStatus.s2xx = (fetchStatus.s2xx + 1) | 0;
    else if (s < 400) fetchStatus.s3xx = (fetchStatus.s3xx + 1) | 0;
    else if (s < 500) fetchStatus.s4xx = (fetchStatus.s4xx + 1) | 0;
    else if (s < 600) fetchStatus.s5xx = (fetchStatus.s5xx + 1) | 0;
  };
  const onTrailers = (raw: unknown): void => {
    const req = (raw as CreateMsg).request;
    const t0 = req[T0];
    if (t0 !== undefined) {
      record(fetchTotal, clampInt32(Math.round((performance.now() - t0) * MS_TO_US)));
      req[T0] = undefined;
    }
  };
  const onError = (raw: unknown): void => {
    const req = (raw as CreateMsg).request;
    req[T0] = undefined;
    fetchStatus.errors = (fetchStatus.errors + 1) | 0;
  };
  const onSqlite = (raw: unknown): void => {
    const d = (raw as SqliteMsg).duration;
    if (typeof d === 'number' && d >= 0) record(sqliteQuery, clampInt32(Math.floor(d * NS_TO_US)));
  };

  dc.subscribe('undici:request:create', onCreate);
  dc.subscribe('undici:request:headers', onHeaders);
  dc.subscribe('undici:request:trailers', onTrailers);
  dc.subscribe('undici:request:error', onError);
  dc.subscribe('sqlite.db.query', onSqlite);

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    dc.unsubscribe('undici:request:create', onCreate);
    dc.unsubscribe('undici:request:headers', onHeaders);
    dc.unsubscribe('undici:request:trailers', onTrailers);
    dc.unsubscribe('undici:request:error', onError);
    dc.unsubscribe('sqlite.db.query', onSqlite);
  };

  return {
    snapshot: () => ({
      fetchStatus: { ...fetchStatus },
      fetchTtfb: snapshotRing(fetchTtfb),
      fetchTotal: snapshotRing(fetchTotal),
      sqliteQuery: snapshotRing(sqliteQuery),
    }),
    reset(): void {
      for (const r of [fetchTtfb, fetchTotal, sqliteQuery]) {
        r.next = 0;
        r.count = 0;
        r.maxUs = 0;
        r.slowCount = 0;
      }
      fetchStatus.s1xx = 0;
      fetchStatus.s2xx = 0;
      fetchStatus.s3xx = 0;
      fetchStatus.s4xx = 0;
      fetchStatus.s5xx = 0;
      fetchStatus.errors = 0;
    },
    dispose,
    [Symbol.dispose]: dispose,
  };
}
