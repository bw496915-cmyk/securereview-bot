/**
 * Zero-dependency Bun 1.5 `Bun.Cookie` & `Bun.CookieMap` helpers.
 *
 * Pure leaf module (zero internal imports) so CLI, MCP, bot, and dev-server
 * callers share identical RFC 6265 expiry, domain-scoping, wire-preservation,
 * and duplicate-name fail-closed guarantees.
 *
 * Bun 1.5 invariants enforced here:
 * - Always `.trim()` before `Bun.Cookie.parse()` (leading/trailing whitespace
 *   throws `TypeError: cookie string is not a valid HTTP header value`).
 * - Never mutate `cookie.domain = null | undefined` after construction
 *   (Bun 1.5 serializes literal `Domain=null` / `Domain=undefined`).
 * - Keep opaque upstream tokens on `Bun.Cookie.parse()` (preserves `%XX` and
 *   base64 `=` without percent-decoding or double-encoding). Do not round-trip
 *   opaque tokens through `new Bun.CookieMap(header)`.
 * - `Bun.CookieMap` retains duplicate names in `.size`/`.entries()`, so unique
 *   lookups iterate `.entries()` and fail closed (`''`) on duplicates.
 */

export interface ExtractSetCookieOptions {
  requestHost?: string;
  includeDeleted?: boolean;
  includeExpired?: boolean;
}

export function isDeletedCookieValue(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  return trimmed === '' || trimmed === 'deleted';
}

/**
 * Constructs a fresh `Bun.Cookie`, omitting `domain` whenever it is undefined
 * or blank so `Domain=null` / `Domain=undefined` can never serialize.
 */
export function createSafeCookie(init: Bun.CookieInit): Bun.Cookie {
  const domain = typeof init.domain === 'string' ? init.domain.trim() : '';
  const { domain: _omitted, ...rest } = init;
  return new Bun.Cookie(domain ? { ...rest, domain } : rest);
}

/**
 * Parses a single cookie or `Set-Cookie` header string via `Bun.Cookie.parse`
 * after trimming outer whitespace. Returns `null` for empty or invalid input.
 */
export function parseSetCookie(raw: string): Bun.Cookie | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return Bun.Cookie.parse(trimmed);
  } catch {
    return null;
  }
}

function normalizeHost(raw: string): string {
  let host = raw.trim().toLowerCase();
  if (host.startsWith('[')) {
    const closeIdx = host.indexOf(']');
    if (closeIdx > 0) {
      host = host.slice(1, closeIdx);
    }
  } else {
    const firstColon = host.indexOf(':');
    const lastColon = host.lastIndexOf(':');
    if (firstColon > 0 && firstColon === lastColon) {
      host = host.slice(0, firstColon);
    }
  }
  return host.replace(/\.$/, '');
}

/**
 * RFC 6265 domain-match check for `Set-Cookie` `Domain` attributes.
 * Host-only cookies (blank/null/undefined `cookieDomain`) match any host.
 * Rejects single-label TLD cookies and subdomain matching on IP literals.
 */
export function isCookieDomainMatch(
  cookieDomain: string | null | undefined,
  requestHost: string | null | undefined,
): boolean {
  if (!cookieDomain?.trim() || !requestHost?.trim()) return true;
  const host = normalizeHost(requestHost);
  const domain = cookieDomain.trim().toLowerCase().replace(/^\.+/, '').replace(/\.$/, '');
  if (!domain) return true;
  if (host === domain) return true;
  if (/^\d+(?:\.\d+){3}$/.test(host) || host.includes(':')) return false;
  if (!domain.includes('.')) return false;
  return host.endsWith('.' + domain);
}

function readRawSetCookieHeaders(headers: Headers): string[] {
  const withGetSetCookie = headers as { getSetCookie?: (this: Headers) => string[] };
  if (typeof withGetSetCookie.getSetCookie === 'function') {
    return withGetSetCookie.getSetCookie.call(headers);
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

/**
 * Extracts active `Bun.Cookie` objects from `Set-Cookie` response headers.
 * Drops malformed, expired (per `cookie.isExpired()`, honoring `Max-Age` over
 * `Expires`), deleted/empty, and cross-domain entries by default.
 * Case-insensitive last-wins deduplication matches browser RFC 6265 order.
 */
export function extractActiveSetCookies(
  headers: Headers,
  options?: ExtractSetCookieOptions,
): Bun.Cookie[] {
  const byLowerName = new Map<string, Bun.Cookie>();
  for (const raw of readRawSetCookieHeaders(headers)) {
    const cookie = parseSetCookie(raw);
    if (!cookie) continue;
    if (!options?.includeExpired && cookie.isExpired()) continue;
    if (!options?.includeDeleted && isDeletedCookieValue(cookie.value)) continue;
    if (options?.requestHost && !isCookieDomainMatch(cookie.domain, options.requestHost)) continue;
    byLowerName.set(cookie.name.toLowerCase(), cookie);
  }
  return [...byLowerName.values()];
}

/**
 * Formats active `Set-Cookie` headers into a single wire `Cookie:` header value,
 * preserving raw `%XX` and base64 `=` tokens verbatim.
 */
export function extractSetCookieHeader(
  headers: Headers,
  options?: Pick<ExtractSetCookieOptions, 'requestHost'>,
): string | null {
  const active = extractActiveSetCookies(headers, options);
  if (active.length === 0) return null;
  return active.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

/**
 * Parses a `Cookie:` request header into case-insensitive `Bun.Cookie` entries,
 * keeping each entry's original casing and raw wire value intact.
 */
export function parseCookieHeaderPairs(header: string | null | undefined): Map<string, Bun.Cookie> {
  const map = new Map<string, Bun.Cookie>();
  if (!header) return map;
  for (const segment of header.split(';')) {
    const cookie = parseSetCookie(segment);
    if (!cookie || isDeletedCookieValue(cookie.value)) continue;
    map.set(cookie.name.toLowerCase(), cookie);
  }
  return map;
}

/**
 * Merges two `Cookie:` header strings case-insensitively (incoming wins),
 * preserving exact wire values and skipping deleted/empty/malformed entries.
 */
export function mergeCookieHeader(
  existing?: string | null,
  incoming?: string | null,
): string | undefined {
  const merged = parseCookieHeaderPairs(existing);
  for (const [key, cookie] of parseCookieHeaderPairs(incoming)) {
    merged.set(key, cookie);
  }
  if (merged.size === 0) return undefined;
  return [...merged.values()].map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

/**
 * Extracts the serialized wire `name=value` pair from a `Bun.Cookie` without
 * any trailing attributes (`Path`, `Max-Age`, `HttpOnly`, etc.).
 */
export function formatCookiePair(cookie: Bun.Cookie): string {
  const serialized = cookie.serialize();
  const semiIdx = serialized.indexOf(';');
  return semiIdx >= 0 ? serialized.slice(0, semiIdx) : serialized;
}

/**
 * Validates and formats an opaque `name=rawValue` pair via `Bun.Cookie.parse`
 * without double percent-encoding. Rejects CRLF, semicolons, empty names, and
 * deleted/empty values.
 */
export function formatRawCookiePair(name: string, rawValue: string): string | null {
  const trimmedName = name.trim();
  const trimmedValue = rawValue.trim();
  if (!trimmedName || trimmedValue.includes(';')) return null;
  const parsed = parseSetCookie(`${trimmedName}=${trimmedValue}`);
  if (!parsed || isDeletedCookieValue(parsed.value)) return null;
  return `${parsed.name}=${parsed.value}`;
}

/**
 * Replaces every occurrence (including duplicates) of `cookie.name` inside a
 * `Cookie:` request header while preserving unrelated cookies verbatim.
 */
export function upsertRequestCookieHeader(
  existingHeader: string | null | undefined,
  cookie: Bun.Cookie,
): string {
  const kept: string[] = [];
  if (existingHeader) {
    for (const segment of existingHeader.split(';')) {
      const parsed = parseSetCookie(segment);
      if (!parsed || parsed.name === cookie.name) continue;
      kept.push(`${parsed.name}=${parsed.value}`);
    }
  }
  kept.push(formatCookiePair(cookie));
  return kept.join('; ');
}

/**
 * Reads a cookie from a `Bun.CookieMap`, failing closed (`''`) if the cookie
 * name appears more than once (since `Bun.CookieMap` retains duplicates).
 */
export function readUniqueCookieFromMap(
  cookies: Pick<Bun.CookieMap, 'size' | 'entries'>,
  name: string,
): string {
  if (cookies.size === 0) return '';
  let value: string | null = null;
  for (const [k, v] of cookies.entries()) {
    if (k !== name) continue;
    if (value !== null) return '';
    value = v;
  }
  return value ?? '';
}

/**
 * Parses a `Cookie:` header via `Bun.CookieMap` and returns the unique value
 * for `name`, or `''` if missing or duplicated.
 */
export function readUniqueCookieHeader(header: string | null, name: string): string {
  if (!header) return '';
  return readUniqueCookieFromMap(new Bun.CookieMap(header), name);
}

/**
 * Reads a unique cookie from a `Request` or `Bun.BunRequest`, preferring Bun's
 * native `req.cookies` `CookieMap` when populated.
 */
export function readUniqueRequestCookie(req: Request | Bun.BunRequest, name: string): string {
  return 'cookies' in req && req.cookies instanceof Bun.CookieMap && req.cookies.size > 0
    ? readUniqueCookieFromMap(req.cookies, name)
    : readUniqueCookieHeader(req.headers.get('cookie'), name);
}

/**
 * Replaces any existing `Set-Cookie` headers with the same cookie name while
 * keeping unrelated `Set-Cookie` headers intact.
 */
export function replaceSetCookieHeader(headers: Headers, cookie: Bun.Cookie): void {
  const kept: string[] = [];
  for (const raw of readRawSetCookieHeaders(headers)) {
    const parsed = parseSetCookie(raw);
    if (parsed?.name === cookie.name) continue;
    kept.push(raw);
  }
  headers.delete('set-cookie');
  for (const raw of kept) {
    headers.append('set-cookie', raw);
  }
  headers.append('set-cookie', cookie.serialize());
}

/**
 * Returns sorted unique cookie names (metadata only, never values) from a
 * `Cookie:` header string.
 */
export function listCookieNames(header: string | null | undefined): string[] {
  const names = [...parseCookieHeaderPairs(header).values()].map((cookie) => cookie.name);
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return names;
}

/**
 * Case-insensitively reports whether a `Cookie:` header contains an active
 * entry for `name`.
 */
export function hasCookieName(header: string | null | undefined, name: string): boolean {
  const key = name.trim().toLowerCase();
  if (!key) return false;
  return parseCookieHeaderPairs(header).has(key);
}
