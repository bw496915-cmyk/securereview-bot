/**
 * Pure zero-import leaf module for shared numeric formatting and summary math.
 * Contains zero internal imports, zero domain types, and zero I/O so it can never
 * participate in a dependency cycle.
 */

export interface MoneyFormatOptions {
  /** Prefix positive rounded values with `+`. Default: `false`. */
  signed?: boolean;
  /** Fraction digits. Default: `0` (integer USD). */
  decimals?: number;
}

export interface PctFormatOptions {
  /** Fraction digits. Default: `1`. */
  decimals?: number;
  /** When `true` (default), multiplies ratio input by 100 (`0.125` -> `12.5%`). */
  isRatio?: boolean;
  /** Prefix positive formatted values with `+`. Default: `false`. */
  signed?: boolean;
}

const INTL_FMT_CACHE = new Map<number, Intl.NumberFormat>();

function getDecimalFormatter(decimals: number): Intl.NumberFormat {
  let fmt = INTL_FMT_CACHE.get(decimals);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    INTL_FMT_CACHE.set(decimals, fmt);
  }
  return fmt;
}

/**
 * Formats a USD amount with sign before `$` (`-$12`, `$0`, `+$50`).
 * Returns `'—'` for non-finite inputs and never outputs `-$0`.
 */
export function formatMoney(value: number, options: MoneyFormatOptions = {}): string {
  if (!Number.isFinite(value)) return '—';
  const decimals = Math.max(0, Math.floor(options.decimals ?? 0));
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  if (rounded === 0) {
    return decimals === 0 ? '$0' : '$' + getDecimalFormatter(decimals).format(0);
  }
  const absFormatted =
    decimals === 0
      ? Math.abs(rounded).toLocaleString('en-US')
      : getDecimalFormatter(decimals).format(Math.abs(rounded));
  if (rounded < 0) return '-$' + absFormatted;
  return (options.signed ? '+$' : '$') + absFormatted;
}

/**
 * Formats a percentage value (ratio by default: `0.125` -> `'12.5%'`).
 * Returns `'—'` for `null` or non-finite inputs and never outputs `-0.0%`.
 */
export function formatSignedMoney(value: number): string {
  return formatMoney(value, { signed: true });
}

/**
 * Formats epoch seconds as an ISO-8601 UTC timestamp.
 * Returns `''` for `null`, `undefined`, or non-finite inputs.
 */
export function formatEpochSecIso(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '';
  return new Date(seconds * 1000).toISOString();
}

export function formatPct(
  value: number | null | undefined,
  options: PctFormatOptions = {},
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const decimals = Math.max(0, Math.floor(options.decimals ?? 1));
  const scaled = (options.isRatio ?? true) ? value * 100 : value;
  const factor = 10 ** decimals;
  const rounded = Math.round(scaled * factor) / factor;
  const normalized = rounded === 0 ? 0 : rounded;
  const prefix = options.signed && normalized > 0 ? '+' : '';
  return prefix + normalized.toFixed(decimals) + '%';
}

/**
 * Non-mutating median over finite numbers. Returns `0` for empty input.
 * Sorts a copy of the array so the caller's array is never mutated.
 */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0);
}

/** Rounds a number to 4 decimal places. */
export function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}
