/**
 * Fixed-capacity ring-buffer telemetry on Bun 1.5 diagnostics channels.
 * Hot-path subscribers allocate nothing: fetch start times ride on undici's
 * `request` reference under a Symbol; samples go into preallocated Uint32Array
 * rings. Percentiles and plain-object snapshots are computed only in snapshot().
 */
import dc from 'node:diagnostics_channel';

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
  readonly cap: number;
  readonly mask: number;
  readonly slowUs: number;
  next: number;
  count: number;
  maxUs: number;
  slowCount: number;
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

function makeRing(cap: number, slowUs: number): RingMetric {
  return {
    ring: new Uint32Array(cap),
    scratch: new Uint32Array(cap),
    cap,
    mask: cap - 1,
    slowUs,
    next: 0,
    count: 0,
    maxUs: 0,
    slowCount: 0,
  };
}

function record(r: RingMetric, us: number): void {
  r.ring[r.next] = us;
  r.next = (r.next + 1) & r.mask;
  r.count++;
  if (us > r.maxUs) r.maxUs = us;
  if (us > r.slowUs) r.slowCount++;
}

function quantile(sorted: Uint32Array, n: number, p: number): number {
  if (n === 0) return 0;
  const idx = Math.floor(p * (n - 1));
  return sorted[idx] ?? 0;
}

function snapshotRing(r: RingMetric): LatencyMetricSnapshot {
  const n = Math.min(r.count, r.cap);
  for (let i = 0; i < n; i++) r.scratch[i] = r.ring[i]!;
  const sorted = r.scratch.subarray(0, n);
  sorted.sort();
  return {
    count: r.count,
    window: n,
    maxUs: r.maxUs,
    slowCount: r.slowCount,
    p50Us: quantile(sorted, n, 0.5),
    p95Us: quantile(sorted, n, 0.95),
    p99Us: quantile(sorted, n, 0.99),
  };
}

export function installDiagnosticsTelemetry(
  options: DiagnosticsTelemetryOptions = {},
): DiagnosticsTelemetry {
  const capacity = options.capacity ?? 1024;
  if (!Number.isInteger(capacity) || capacity < 2 || (capacity & (capacity - 1)) !== 0) {
    throw new RangeError(`capacity must be a power of two >= 2, got ${capacity}`);
  }
  const slowFetchUs = options.slowFetchUs ?? 500_000;
  const slowSqliteUs = options.slowSqliteUs ?? 50_000;

  const fetchTtfb = makeRing(capacity, slowFetchUs);
  const fetchTotal = makeRing(capacity, slowFetchUs);
  const sqliteQuery = makeRing(capacity, slowSqliteUs);
  const fetchStatus = { s1xx: 0, s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0, errors: 0 };

  const onCreate = (raw: unknown): void => {
    (raw as CreateMsg).request[T0] = performance.now();
  };
  const onHeaders = (raw: unknown): void => {
    const { request, response } = raw as HeadersMsg;
    const t0 = request[T0];
    if (t0 !== undefined) record(fetchTtfb, Math.round((performance.now() - t0) * MS_TO_US));
    const s = response.statusCode;
    if (s >= 100 && s < 200) fetchStatus.s1xx++;
    else if (s < 300) fetchStatus.s2xx++;
    else if (s < 400) fetchStatus.s3xx++;
    else if (s < 500) fetchStatus.s4xx++;
    else if (s < 600) fetchStatus.s5xx++;
  };
  const onTrailers = (raw: unknown): void => {
    const req = (raw as CreateMsg).request;
    const t0 = req[T0];
    if (t0 !== undefined) {
      record(fetchTotal, Math.round((performance.now() - t0) * MS_TO_US));
      req[T0] = undefined;
    }
  };
  const onError = (raw: unknown): void => {
    const req = (raw as CreateMsg).request;
    req[T0] = undefined;
    fetchStatus.errors++;
  };
  const onSqlite = (raw: unknown): void => {
    const d = (raw as SqliteMsg).duration;
    if (typeof d === 'number' && d >= 0) record(sqliteQuery, Math.floor(d * NS_TO_US));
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
