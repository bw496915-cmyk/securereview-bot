const TENTHS_SCALE = 10;
const PCT_SCALE = 100;

function roundTenths(v: number): number {
  const r = Math.round(v * TENTHS_SCALE) / TENTHS_SCALE;
  return r === 0 ? 0 : r;
}

/** Formats a 0..1 ratio (e.g., gsSlippagePositiveShare) as a 1-decimal percentage. */
export function fmtPct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '-';
  return `${roundTenths(v * PCT_SCALE).toFixed(1)}%`;
}

export function fmtBps(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '-';
  const r = roundTenths(v);
  return `${r > 0 ? '+' : ''}${r.toFixed(1)}bps`;
}

export function fmtSec(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '-';
  return `${roundTenths(v).toFixed(1)}s`;
}

export const PROFILE_STRING_FIELDS: ReadonlySet<string> = new Set([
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

/** Safe numeric cell parser: empty/whitespace -> null; non-numeric -> null or strict throw. */
export function parseProfileNumber(
  raw: string | undefined,
  field?: string,
  strict = false,
): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) {
    if (strict) {
      throw new Error(
        `Non-numeric profile metric${field ? ` (${field})` : ''}: ${JSON.stringify(trimmed)}`,
      );
    }
    return null;
  }
  return n;
}
