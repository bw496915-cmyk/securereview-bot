import {
  installDiagnosticsTelemetry,
  type DiagnosticsTelemetry,
  type DiagnosticsTelemetryOptions,
  type TelemetrySnapshot,
} from './diagnostics-telemetry.ts';

let runtimeTelemetry: DiagnosticsTelemetry | null = null;

/** Install the process-wide diagnostics telemetry once (idempotent). */
export function ensureRuntimeTelemetry(
  options: DiagnosticsTelemetryOptions = {},
): DiagnosticsTelemetry {
  if (!runtimeTelemetry) runtimeTelemetry = installDiagnosticsTelemetry(options);
  return runtimeTelemetry;
}

/** Attach or replace the runtime telemetry handle (useful for app context/tests). */
export function setRuntimeTelemetry(telemetry: DiagnosticsTelemetry | null): void {
  runtimeTelemetry = telemetry;
}

export function getRuntimeTelemetry(): DiagnosticsTelemetry | null {
  return runtimeTelemetry;
}

export function getRuntimeTelemetrySnapshot(): TelemetrySnapshot | null {
  return runtimeTelemetry ? runtimeTelemetry.snapshot() : null;
}

export function disposeRuntimeTelemetry(): void {
  runtimeTelemetry?.dispose();
  runtimeTelemetry = null;
}

export function createEmptyTelemetrySnapshot(): TelemetrySnapshot {
  const emptyMetric = {
    count: 0,
    window: 0,
    maxUs: 0,
    slowCount: 0,
    p50Us: 0,
    p95Us: 0,
    p99Us: 0,
  };
  return {
    fetchStatus: { s1xx: 0, s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0, errors: 0 },
    fetchTtfb: { ...emptyMetric },
    fetchTotal: { ...emptyMetric },
    sqliteQuery: { ...emptyMetric },
  };
}
