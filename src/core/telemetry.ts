/**
 * Zero-allocation hot-path fetch / SQLite telemetry via node:diagnostics_channel.
 *
 * Verified on Bun 1.5.0:
 * - fetch() publishes undici:request:create, undici:request:headers and
 *   undici:request:error with the SAME `request` reference. Start timestamps are
 *   stashed on that object under a local Symbol (no Map entries, no closures or
 *   objects per event). fetch latency is create -> headers (TTFB).
 * - `sqlite.db.query` fires for node:sqlite with `{ sql, database, duration }`
 *   where duration is NANOSECONDS. Payload `sql` is never read/formatted on the
 *   hot path. bun:sqlite does NOT emit this channel natively — wrap bun:sqlite
 *   calls in `measureSqlite` to feed them into the same SQLite counter.
 */
import dc from 'node:diagnostics_channel';

const START_T0: unique symbol = Symbol('telemetryFetchT0');
const NS_TO_MS = 0.000001;

interface MutableCounter {
  count: number;
  errors: number;
  totalMs: number;
  maxMs: number;
  // [<=5ms, <=25ms, <=100ms, <=500ms, >500ms]
  readonly buckets: Uint32Array;
}

interface FetchMsg {
  request: object & { [START_T0]?: number };
}

interface SqliteMsg {
  duration: number;
}

export interface MetricSnapshot {
  count: number;
  errors: number;
  totalMs: number;
  maxMs: number;
  meanMs: number;
  buckets: number[];
}

export interface TelemetryHandle {
  snapshot(): { fetch: MetricSnapshot; sqlite: MetricSnapshot };
  /** Times a synchronous bun:sqlite call (e.g. () => stmt.get(...)) into the SQLite metric. */
  measureSqlite<T>(run: () => T): T;
  dispose(): void;
}

function createCounter(): MutableCounter {
  return { count: 0, errors: 0, totalMs: 0, maxMs: 0, buckets: new Uint32Array(5) };
}

function bump(c: MutableCounter, ms: number): void {
  c.count++;
  c.totalMs += ms;
  if (ms > c.maxMs) c.maxMs = ms;
  c.buckets[ms <= 5 ? 0 : ms <= 25 ? 1 : ms <= 100 ? 2 : ms <= 500 ? 3 : 4]!++;
}

function toSnapshot(c: MutableCounter): MetricSnapshot {
  return {
    count: c.count,
    errors: c.errors,
    totalMs: c.totalMs,
    maxMs: c.maxMs,
    meanMs: c.count > 0 ? c.totalMs / c.count : 0,
    buckets: Array.from(c.buckets),
  };
}

/** Starts a telemetry subscription. Only `dispose()` / `snapshot()` allocate after this returns. */
export function startTelemetry(): TelemetryHandle {
  const http = createCounter();
  const sqlite = createCounter();

  const onCreate = (raw: unknown): void => {
    (raw as FetchMsg).request[START_T0] = performance.now();
  };
  const onHeaders = (raw: unknown): void => {
    const req = (raw as FetchMsg).request;
    const t0 = req[START_T0];
    if (t0 !== undefined) bump(http, performance.now() - t0);
  };
  const onFetchError = (raw: unknown): void => {
    const req = (raw as FetchMsg).request;
    if (req[START_T0] !== undefined) {
      http.errors++;
      req[START_T0] = undefined;
    }
  };
  const onSqlite = (raw: unknown): void => {
    const d = (raw as SqliteMsg).duration;
    if (typeof d === 'number') bump(sqlite, d * NS_TO_MS);
  };

  dc.subscribe('undici:request:create', onCreate);
  dc.subscribe('undici:request:headers', onHeaders);
  dc.subscribe('undici:request:error', onFetchError);
  dc.subscribe('sqlite.db.query', onSqlite);

  return {
    snapshot: () => ({ fetch: toSnapshot(http), sqlite: toSnapshot(sqlite) }),
    measureSqlite<T>(run: () => T): T {
      const t0 = performance.now();
      try {
        return run();
      } finally {
        bump(sqlite, performance.now() - t0);
      }
    },
    dispose(): void {
      dc.unsubscribe('undici:request:create', onCreate);
      dc.unsubscribe('undici:request:headers', onHeaders);
      dc.unsubscribe('undici:request:error', onFetchError);
      dc.unsubscribe('sqlite.db.query', onSqlite);
    },
  };
}
