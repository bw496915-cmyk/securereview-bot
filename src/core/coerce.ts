/** Coerces unknown numeric-like values to a finite number, returning 0 for non-finite input. */
export function toFiniteNumber(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** True for non-null, non-array objects (plain or prototype objects). */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Escapes & < > for untrusted string/number/boolean values.
 * Non-primitive inputs become ''; quotes are intentionally left unescaped for text-node HTML.
 */
export function escapeHtmlBasic(value: unknown): string {
  const s =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
