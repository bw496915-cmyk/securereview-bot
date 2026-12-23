import { timingSafeEqual } from 'node:crypto';

import type { BunRequest, Server } from 'bun';

export interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export type TrustedProxyHeader = 'cf-connecting-ip' | 'x-forwarded-for';

export interface ApiGuardConfig {
  /** Expected API key; empty string disables key verification while keeping rate-limit/CORS active. */
  apiKey: string;
  /** Maximum requests per IP per window (default: 240; <= 0 disables rate limiting). */
  maxRequests?: number;
  /** Monotonic window size in milliseconds (default: 60_000). */
  windowMs?: number;
  /** Hard cap on tracked IP buckets to bound memory under IP-spray attacks (default: 10_000). */
  maxTrackedIps?: number;
  /** Only enable when bound to loopback behind Cloudflare Tunnel / Caddy / nginx. */
  trustProxyHeader?: TrustedProxyHeader;
  /** CORS headers applied to preflight, errors, and guarded responses. */
  corsHeaders?: Record<string, string>;
  /** Optional custom key extractor (e.g., to also allow query ?api_key or session cookies). */
  extractApiKey?: (req: Request) => string | null;
  /** Optional monotonic clock override for deterministic tests (defaults to performance.now). */
  nowMs?: () => number;
}

export const DEFAULT_CORS_HEADERS: Readonly<Record<string, string>> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'Authorization, X-API-Key, Content-Type',
  'access-control-max-age': '86400',
};

const textEncoder = new TextEncoder();

export function encodeApiKeyBytes(apiKey: string): Uint8Array {
  return textEncoder.encode(apiKey);
}

/** Constant-time API-key comparison using timingSafeEqual over UTF-8 bytes. */
export function verifyApiKey(
  provided: string | null | undefined,
  expectedBytes: Uint8Array,
): boolean {
  if (!provided || expectedBytes.byteLength === 0) return false;
  const providedBytes = textEncoder.encode(provided);
  if (providedBytes.byteLength !== expectedBytes.byteLength) return false;
  return timingSafeEqual(providedBytes, expectedBytes);
}

/** Extracts an API key from X-API-Key or Authorization: Bearer <token> headers. */
export function extractHeaderApiKey(req: Request): string | null {
  const headerKey = req.headers.get('x-api-key')?.trim();
  if (headerKey) return headerKey;
  const auth = req.headers.get('authorization')?.trim();
  if (auth && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (token) return token;
  }
  return null;
}

/** True only for loopback TCP peer addresses (guards proxy-header trust). */
export function isLoopbackIp(address: string | undefined | null): boolean {
  if (!address) return false;
  const a = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return (
    a === '::1' ||
    a === '127.0.0.1' ||
    a.startsWith('127.') ||
    a === '::ffff:127.0.0.1' ||
    /^::ffff:7f[0-9a-f]{2}:/.test(a)
  );
}

/** Rejects route params containing Unicode replacement characters (invalid UTF-8) or ASCII control chars. */
export function hasInvalidRouteParamChars(value: string): boolean {
  if (value.includes('\uFFFD')) return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Parses optional MINIAPP_TRUST_PROXY_HEADER env value safely. */
export function parseTrustedProxyHeader(raw: string | undefined): TrustedProxyHeader | undefined {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (normalized === 'cf-connecting-ip' || normalized === 'x-forwarded-for') {
    return normalized;
  }
  return undefined;
}

/** Bounded monotonic fixed-window rate limiter keyed by client IP. */
export function createRateLimiter(
  maxRequests: number,
  windowMs: number,
  maxTrackedIps: number,
  nowMs: () => number = () => performance.now(),
) {
  const buckets = new Map<string, RateLimitBucket>();

  function check(ip: string): RateLimitResult {
    if (maxRequests <= 0 || windowMs <= 0) {
      return { allowed: true, remaining: Number.POSITIVE_INFINITY, retryAfterSec: 0 };
    }
    const now = nowMs();
    let bucket = buckets.get(ip);

    if (!bucket || now >= bucket.resetAtMs) {
      if (!bucket && buckets.size >= Math.max(1, maxTrackedIps)) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      bucket = { count: 1, resetAtMs: now + windowMs };
      buckets.set(ip, bucket);
      return { allowed: true, remaining: Math.max(0, maxRequests - 1), retryAfterSec: 0 };
    }

    bucket.count += 1;
    if (bucket.count > maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((bucket.resetAtMs - now) / 1000)),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - bucket.count),
      retryAfterSec: 0,
    };
  }

  return {
    check,
    size: () => buckets.size,
    clear: () => buckets.clear(),
  };
}

/**
 * Guard factory for Bun.serve({ routes }) that:
 * 1. Rate-limits by IP first (monotonic clock, bounded map) to throttle key brute-force.
 * 2. Verifies API key in constant time (timingSafeEqual).
 * 3. Preserves BunRequest<P> typed params and attaches CORS headers.
 */
export function createApiGuard<T = undefined>(config: ApiGuardConfig) {
  const corsHeaders: Record<string, string> = {
    ...DEFAULT_CORS_HEADERS,
    ...config.corsHeaders,
  };
  const expectedKeyBytes = encodeApiKeyBytes(config.apiKey.trim());
  const requireAuth = expectedKeyBytes.byteLength > 0;
  const maxRequests = config.maxRequests ?? 240;
  const windowMs = config.windowMs ?? 60_000;
  const maxTrackedIps = config.maxTrackedIps ?? 10_000;
  const limiter = createRateLimiter(maxRequests, windowMs, maxTrackedIps, config.nowMs);
  const extractKey = config.extractApiKey ?? extractHeaderApiKey;

  function resolveClientIp(req: Request, server?: Server<T>): string {
    const peerAddress = server?.requestIP(req)?.address;
    if (config.trustProxyHeader && (!server || isLoopbackIp(peerAddress))) {
      const forwarded = req.headers.get(config.trustProxyHeader);
      if (forwarded) {
        const first = forwarded.split(',')[0]?.trim();
        if (first) return first;
      }
    }
    return peerAddress ?? 'unknown';
  }

  function checkRequest(req: Request, server?: Server<T>): Response | null {
    // 1. Rate-limit by IP first (blocks API-key brute-force)
    const ip = resolveClientIp(req, server);
    const limit = limiter.check(ip);
    if (!limit.allowed) {
      return Response.json(
        { error: 'Too Many Requests' },
        {
          status: 429,
          headers: {
            ...corsHeaders,
            'retry-after': String(limit.retryAfterSec),
          },
        },
      );
    }

    // 2. Constant-time API-key check
    if (requireAuth) {
      const supplied = extractKey(req);
      if (!verifyApiKey(supplied, expectedKeyBytes)) {
        return Response.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
      }
    }

    return null;
  }

  function withApiGuard<P extends string>(
    handler: (req: BunRequest<P>, server: Server<T>) => Response | Promise<Response>,
  ) {
    return async (req: BunRequest<P>, server: Server<T>): Promise<Response> => {
      if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }
      const denied = checkRequest(req, server);
      if (denied) return denied;

      let res: Response;
      try {
        res = await handler(req, server);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Internal Server Error';
        return Response.json({ error: message }, { status: 500, headers: corsHeaders });
      }
      for (const [k, v] of Object.entries(corsHeaders)) {
        if (!res.headers.has(k)) res.headers.set(k, v);
      }
      return res;
    };
  }

  /** Zero-allocation static 204 CORS preflight Response factory for Bun.serve routes. */
  function createPreflightResponse(): Response {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  return {
    withApiGuard,
    checkRequest,
    resolveClientIp,
    createPreflightResponse,
    limiter,
  };
}
