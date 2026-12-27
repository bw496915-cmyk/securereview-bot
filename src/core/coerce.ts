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

/**
 * Coerces arbitrary values to a display/CSV string: nullish -> '', primitives -> String,
 * objects -> JSON, and unserializable values -> ''.
 */
export function coerceText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

/**
 * Full attribute-safe HTML escaping powered by Bun.escapeHTML.
 * Applies coerceText first so object/null/primitive semantics stay consistent
 * with the rest of the display helpers. Unlike escapeHtmlBasic, quotes are escaped.
 */
export function escapeHtmlFull(value: unknown): string {
  return Bun.escapeHTML(coerceText(value));
}

/** Coerces string/number/boolean primitives to text without JSON-serializing objects. */
export function coercePrimitiveText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** Coerces a trimmed string or finite number to text, returning `fallback` when blank/non-primitive. */
export function coerceTrimmedText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value.trim() || fallback;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

/** Reads a finite numeric property from an untyped record, returning 0 when absent or non-finite. */
export function readFiniteNumber(
  rec: Readonly<Record<string, unknown>> | null | undefined,
  key: string,
): number {
  if (!rec) return 0;
  const val = rec[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

/** Normalizes Windows backslashes to POSIX forward slashes. */
export function toPosixPath(path: string): string {
  return path.replaceAll('\\', '/');
}

/** Type guard for HTTPS URLs (`https://...`). */
export function isHttpsUrl(url?: string): url is string {
  return Boolean(url && url.startsWith('https://'));
}

/** Trims and escapes & < > for untrusted display text values. */
export function escapeTrimmedHtml(value: unknown): string {
  return escapeHtmlBasic(coerceTrimmedText(value));
}
