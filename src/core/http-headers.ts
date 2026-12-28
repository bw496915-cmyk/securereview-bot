/**
 * Canonical, zero-dependency HTTP `Headers` builders, serializers, redactors,
 * auth-header helpers, CORS/security headers, and R2 CAS/metadata headers.
 *
 * Leaf module: zero imports so the module graph keeps `dependencyCycles = 0`.
 */

export const SENSITIVE_HEADER_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'proxy-authenticate',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-csrf-token',
  'x-gsid',
  'x-gs-session',
  'x-pfeed',
  'cf-access-client-secret',
  'cf-access-jwt-assertion',
  'x-amz-security-token',
  'x-amz-signature',
  'x-telegram-bot-api-secret-token',
]);

export const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
};

const R2_META_KEY_RE = /^[a-z0-9][a-z0-9_-]*$/i;
// eslint-disable-next-line no-control-regex -- intentionally rejecting header injection / control chars
const HEADER_CONTROL_RE = /[\r\n\x00-\x1f\x7f]/;

function assertNoHeaderControlChars(value: string, label: string): void {
  if (HEADER_CONTROL_RE.test(value)) {
    throw new TypeError(`${label} must not contain control characters`);
  }
}

export type HttpHeadersInit = NonNullable<ConstructorParameters<typeof Headers>[0]>;

/** Creates a fresh `Headers` instance merging all supplied sources in order (later wins). */
export function mergeHeaders(
  ...sources: ReadonlyArray<HttpHeadersInit | undefined | null>
): Headers {
  const out = new Headers();
  for (const source of sources) {
    if (!source) continue;
    applyHeaders(out, source);
  }
  return out;
}

/** Copies entries from `source` into `target` (overwriting matching names) and returns `target`. */
export function applyHeaders(target: Headers, source: HttpHeadersInit | undefined | null): Headers {
  if (!source) return target;
  const incoming = source instanceof Headers ? source : new Headers(source);
  incoming.forEach((value, key) => {
    target.set(key, value);
  });
  return target;
}

/** Serializes any `HeadersInit` into a lowercase-key `Record<string, string>` using Bun's `Headers.prototype.toJSON()`. */
export function headersToRecord(headers: HttpHeadersInit): Record<string, string> {
  const h = headers instanceof Headers ? headers : new Headers(headers);
  const raw = h.toJSON() as Record<string, string | string[]>;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

/** Converts headers to a plain record with values for `SENSITIVE_HEADER_NAMES` redacted. */
export function redactHeaders(
  headers: HttpHeadersInit,
  replacement = 'REDACTED',
): Record<string, string> {
  const record = headersToRecord(headers);
  for (const key of Object.keys(record)) {
    if (SENSITIVE_HEADER_NAMES.has(key.toLowerCase())) {
      record[key] = replacement;
    }
  }
  return record;
}

export interface CorsHeadersOptions {
  readonly allowedOrigin?: string | null;
  /**
   * When omitted (`undefined`), emits `access-control-allow-origin` for static pre-built
   * CORS tables when `allowedOrigin` is configured. When supplied (`string | null`),
   * emits it only on exact match with `allowedOrigin`.
   */
  readonly requestOrigin?: string | null;
  readonly methods?: readonly string[];
  readonly allowHeaders?: readonly string[];
  readonly maxAgeSec?: number;
}

/** Builds strict, non-wildcard CORS `Headers`. Never emits `access-control-allow-origin: *`. */
export function buildCorsHeaders(options: CorsHeadersOptions = {}): Headers {
  const headers = new Headers();
  const allowedOrigin = options.allowedOrigin?.trim();
  const allowedOriginLower = allowedOrigin?.toLowerCase();
  const allowCrossOrigin =
    Boolean(allowedOrigin) &&
    allowedOrigin !== '*' &&
    allowedOriginLower !== 'null' &&
    (options.requestOrigin === undefined || options.requestOrigin === allowedOrigin);

  if (allowCrossOrigin && allowedOrigin) {
    assertNoHeaderControlChars(allowedOrigin, 'allowedOrigin');
    headers.set('access-control-allow-origin', allowedOrigin);
    headers.set('vary', 'Origin');
  }
  if (options.methods && options.methods.length > 0) {
    for (const method of options.methods) {
      assertNoHeaderControlChars(method, 'CORS method');
    }
    headers.set('access-control-allow-methods', options.methods.join(', '));
  }
  if (options.allowHeaders && options.allowHeaders.length > 0) {
    for (const headerName of options.allowHeaders) {
      assertNoHeaderControlChars(headerName, 'CORS allow-header');
    }
    headers.set('access-control-allow-headers', options.allowHeaders.join(', '));
  }
  if (
    options.maxAgeSec !== undefined &&
    Number.isFinite(options.maxAgeSec) &&
    options.maxAgeSec >= 0
  ) {
    headers.set('access-control-max-age', String(Math.trunc(options.maxAgeSec)));
  }
  return headers;
}

export interface SecurityHeadersOptions extends CorsHeadersOptions {
  readonly cacheControl?: string;
}

/** Builds baseline HTTP security headers plus CORS headers only when the request origin matches. */
export function buildSecurityHeaders(options: SecurityHeadersOptions = {}): Headers {
  const headers = new Headers(BASE_SECURITY_HEADERS);
  if (options.cacheControl !== undefined) {
    assertNoHeaderControlChars(options.cacheControl, 'cacheControl');
    headers.set('cache-control', options.cacheControl);
  }
  const allowedOrigin = options.allowedOrigin?.trim();
  const requestOrigin = options.requestOrigin;
  if (
    allowedOrigin &&
    allowedOrigin !== '*' &&
    allowedOrigin.toLowerCase() !== 'null' &&
    requestOrigin === allowedOrigin
  ) {
    const cors = buildCorsHeaders({
      allowedOrigin,
      requestOrigin,
      methods: options.methods,
      allowHeaders: options.allowHeaders,
      maxAgeSec: options.maxAgeSec,
    });
    applyHeaders(headers, cors);
  }
  return headers;
}

/** Builds an `Authorization: Bearer <token>` `Headers` object. */
export function buildBearerAuthHeaders(token: string): Headers {
  const trimmed = token.trim();
  if (!trimmed || HEADER_CONTROL_RE.test(trimmed)) {
    throw new TypeError('Bearer token must be non-empty and free of control characters');
  }
  return new Headers({ authorization: `Bearer ${trimmed}` });
}

/** Extracts a single whitespace-free Bearer token from `Authorization`, or `null`. */
export function extractBearerTokenFromHeaders(headers: Headers): string | null {
  const auth = headers.get('authorization')?.trim();
  if (!auth) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  return match?.[1] ?? null;
}

/** Builds Cloudflare Access Service Token headers when both client ID and secret are present. */
export function buildCfAccessHeaders(input: { clientId?: string; clientSecret?: string }): Headers {
  const headers = new Headers();
  const clientId = input.clientId?.trim();
  const clientSecret = input.clientSecret?.trim();
  if (clientId && clientSecret) {
    if (HEADER_CONTROL_RE.test(clientId) || HEADER_CONTROL_RE.test(clientSecret)) {
      throw new TypeError('Cloudflare Access header values must not contain control characters');
    }
    headers.set('cf-access-client-id', clientId);
    headers.set('cf-access-client-secret', clientSecret);
  }
  return headers;
}

/** Presence-only check for Cloudflare Access JWT or Service Token header pairs. */
export function hasCfAccessAuthHeaders(headers: Headers): boolean {
  const jwt = headers.get('cf-access-jwt-assertion')?.trim();
  if (jwt && jwt.length > 0) return true;
  const clientId = headers.get('cf-access-client-id')?.trim();
  const clientSecret = headers.get('cf-access-client-secret')?.trim();
  return Boolean(clientId && clientSecret);
}

/** Builds validated `x-amz-meta-*` custom metadata headers for R2 / S3 requests. */
export function buildR2MetadataHeaders(
  metadata: Readonly<Record<string, string | number | boolean | null | undefined>>,
): Headers {
  const headers = new Headers();
  for (const [rawKey, rawValue] of Object.entries(metadata)) {
    if (rawValue === undefined || rawValue === null) continue;
    const key = rawKey.trim().toLowerCase();
    if (!R2_META_KEY_RE.test(key)) {
      throw new TypeError(`Invalid R2 metadata header key: ${JSON.stringify(rawKey)}`);
    }
    const value = String(rawValue).trim();
    if (HEADER_CONTROL_RE.test(value)) {
      throw new TypeError(`R2 metadata header "${key}" contains forbidden control characters`);
    }
    headers.set(`x-amz-meta-${key}`, value);
  }
  return headers;
}

export interface R2CasHeadersOptions {
  readonly ifNoneMatch?: boolean;
  readonly ifMatch?: string;
  readonly writeId: string;
  readonly contentType?: string;
  readonly cacheControl?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null | undefined>>;
}

/** Builds validated `Headers` for immutable/CAS R2 uploads (`If-None-Match` / `If-Match` + `x-amz-meta-write-id`). */
export function buildR2CasHeaders(options: R2CasHeadersOptions): Headers {
  const writeId = options.writeId.trim();
  if (!writeId) {
    throw new Error('writeId must be a non-empty string for x-amz-meta-write-id');
  }
  assertNoHeaderControlChars(writeId, 'writeId');
  if (options.ifNoneMatch && options.ifMatch) {
    throw new Error('Specify either ifNoneMatch or ifMatch, not both');
  }
  const contentType = options.contentType ?? 'application/gzip';
  assertNoHeaderControlChars(contentType, 'contentType');
  const headers = new Headers({
    'content-type': contentType,
  });
  if (options.ifNoneMatch) headers.set('if-none-match', '*');
  else if (options.ifMatch) {
    assertNoHeaderControlChars(options.ifMatch, 'ifMatch');
    headers.set('if-match', options.ifMatch);
  }
  if (options.cacheControl !== undefined) {
    assertNoHeaderControlChars(options.cacheControl, 'cacheControl');
    headers.set('cache-control', options.cacheControl);
  }
  applyHeaders(
    headers,
    buildR2MetadataHeaders({
      ...options.metadata,
      'write-id': writeId,
    }),
  );
  return headers;
}
