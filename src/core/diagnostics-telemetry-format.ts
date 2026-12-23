import type { LatencySnapshot, TelemetrySnapshot } from './diagnostics-telemetry.ts';

export type RuntimeHealthStatus = 'ok' | 'warn' | 'degraded';

export interface RuntimeLatencyBudgets {
  readonly fetchP95WarnUs: number;
  readonly sqliteP95WarnUs: number;
  readonly maxFetchErrorsBeforeDegraded: number;
  readonly maxFetch5xxBeforeWarn: number;
}

export const DEFAULT_RUNTIME_BUDGETS: RuntimeLatencyBudgets = {
  fetchP95WarnUs: 250_000, // 250 ms
  sqliteP95WarnUs: 10_000, // 10 ms
  maxFetchErrorsBeforeDegraded: 1,
  maxFetch5xxBeforeWarn: 1,
};

export interface RuntimeTelemetrySummary {
  readonly status: RuntimeHealthStatus;
  readonly fetch: {
    readonly count: number;
    readonly window: number;
    readonly ttfbUs: {
      readonly p50: number;
      readonly p95: number;
      readonly p99: number;
      readonly max: number;
    };
    readonly totalUs: {
      readonly p50: number;
      readonly p95: number;
      readonly p99: number;
      readonly max: number;
    };
    readonly slowCount: number;
    readonly status: TelemetrySnapshot['fetchStatus'];
  };
  readonly sqlite: {
    readonly count: number;
    readonly window: number;
    readonly queryUs: {
      readonly p50: number;
      readonly p95: number;
      readonly p99: number;
      readonly max: number;
    };
    readonly slowCount: number;
  };
}

const US_PER_MS = 1_000;
const US_PER_SEC = 1_000_000;

export function formatDurationUs(us: number): string {
  if (us <= 0 || !Number.isFinite(us)) return '0µs';
  if (us < US_PER_MS) return `${Math.round(us)}µs`;
  if (us < US_PER_SEC) return `${(us / US_PER_MS).toFixed(1)}ms`;
  return `${(us / US_PER_SEC).toFixed(2)}s`;
}

export function evaluateRuntimeHealth(
  snap: TelemetrySnapshot,
  budgets: RuntimeLatencyBudgets = DEFAULT_RUNTIME_BUDGETS,
): RuntimeHealthStatus {
  if (snap.fetchStatus.errors >= budgets.maxFetchErrorsBeforeDegraded) {
    return 'degraded';
  }
  if (
    snap.fetchStatus.s5xx >= budgets.maxFetch5xxBeforeWarn ||
    snap.fetchTotal.p95Us >= budgets.fetchP95WarnUs ||
    snap.sqliteQuery.p95Us >= budgets.sqliteP95WarnUs
  ) {
    return 'warn';
  }
  return 'ok';
}

/** Zero-PII structured block for the codebase_insights MCP / HTTP JSON response. */
export function buildCodebaseInsightsRuntimeBlock(
  snap: TelemetrySnapshot,
  budgets: RuntimeLatencyBudgets = DEFAULT_RUNTIME_BUDGETS,
): RuntimeTelemetrySummary {
  return {
    status: evaluateRuntimeHealth(snap, budgets),
    fetch: {
      count: snap.fetchTotal.count,
      window: snap.fetchTotal.window,
      ttfbUs: {
        p50: snap.fetchTtfb.p50Us,
        p95: snap.fetchTtfb.p95Us,
        p99: snap.fetchTtfb.p99Us,
        max: snap.fetchTtfb.maxUs,
      },
      totalUs: {
        p50: snap.fetchTotal.p50Us,
        p95: snap.fetchTotal.p95Us,
        p99: snap.fetchTotal.p99Us,
        max: snap.fetchTotal.maxUs,
      },
      slowCount: snap.fetchTotal.slowCount,
      status: { ...snap.fetchStatus },
    },
    sqlite: {
      count: snap.sqliteQuery.count,
      window: snap.sqliteQuery.window,
      queryUs: {
        p50: snap.sqliteQuery.p50Us,
        p95: snap.sqliteQuery.p95Us,
        p99: snap.sqliteQuery.p99Us,
        max: snap.sqliteQuery.maxUs,
      },
      slowCount: snap.sqliteQuery.slowCount,
    },
  };
}

function formatMetricRow(label: string, m: LatencySnapshot): string {
  if (m.count === 0) {
    return `${label.padEnd(7)} idle (n=0)`;
  }
  const p50 = formatDurationUs(m.p50Us).padStart(7);
  const p95 = formatDurationUs(m.p95Us).padStart(7);
  const max = formatDurationUs(m.maxUs).padStart(7);
  return `${label.padEnd(7)} ${p50} ${p95} ${max}  n=${m.count}`;
}

function formatBodyLines(snap: TelemetrySnapshot): string[] {
  const s = snap.fetchStatus;
  const lines = [
    'metric      p50     p95     max',
    formatMetricRow('ttfb', snap.fetchTtfb),
    formatMetricRow('fetch', snap.fetchTotal),
    formatMetricRow('sqlite', snap.sqliteQuery),
    `http    2xx=${s.s2xx} 3xx=${s.s3xx} 4xx=${s.s4xx} 5xx=${s.s5xx} err=${s.errors}`,
  ];

  const slowTotal = snap.fetchTotal.slowCount + snap.sqliteQuery.slowCount;
  if (slowTotal > 0) {
    lines.push(`slow    fetch=${snap.fetchTotal.slowCount} sqlite=${snap.sqliteQuery.slowCount}`);
  }
  return lines;
}

const STATUS_BADGE: Record<RuntimeHealthStatus, string> = {
  ok: '🟢 OK',
  warn: '🟡 WARN',
  degraded: '🔴 DEGRADED',
};

/** Compact Telegram HTML block (parse_mode: "HTML") for /codehealth. */
export function formatTelegramLatencyBlock(
  snap: TelemetrySnapshot,
  budgets: RuntimeLatencyBudgets = DEFAULT_RUNTIME_BUDGETS,
): string {
  const status = evaluateRuntimeHealth(snap, budgets);
  const body = formatBodyLines(snap).join('\n');
  return `<b>Runtime Latency</b> · ${STATUS_BADGE[status]}\n<pre>${body}</pre>`;
}

/** Plain-text block for bun run codehealth CLI output. */
export function formatCliLatencyBlock(
  snap: TelemetrySnapshot,
  budgets: RuntimeLatencyBudgets = DEFAULT_RUNTIME_BUDGETS,
): string {
  const status = evaluateRuntimeHealth(snap, budgets);
  return [`Runtime Latency [${status.toUpperCase()}]`, ...formatBodyLines(snap)].join('\n');
}
