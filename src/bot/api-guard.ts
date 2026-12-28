import { timingSafeEqual } from 'node:crypto';

import type { BunRequest, Server } from 'bun';

import {
  buildCorsHeaders,
  extractBearerTokenFromHeaders,
  headersToRecord,
  mergeHeaders,
} from '../core/http-headers.ts';
import {
  canonicalizeClientIp,
  extractForwardedClientIp,
  isLoopbackIpAddress,
} from '../core/server-address.ts';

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
  /**
   * Expected API key. An empty value fails closed (503) unless
   * `allowUnauthenticated` is explicitly set, so a missing key can never turn
   * every guarded route public by accident.
   */
  apiKey: string;
  /**
   * Explicit opt-out from API-key verification when no key is configured.
   * Intended for local tests and embedded use only; never enable it for a
   * network-reachable server.
   */
  allowUnauthenticated?: boolean;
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
  /** Optional hook for logging/surfacing handler failures without reflecting them to clients. */
  onError?: (error: unknown, req: Request) => void;
}

/**
 * Transport-agnostic CORS defaults. No `access-control-allow-origin` is
 * included: cross-origin callers must be allowlisted explicitly (the Mini App
 * itself is same-origin), rather than defaulting to a wildcard.
 */
export const DEFAULT_CORS_HEADERS: Readonly<Record<string, string>> = headersToRecord(
  buildCorsHeaders({
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'X-API-Key', 'Content-Type'],
    maxAgeSec: 86400,
  }),
);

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
  return extractBearerTokenFromHeaders(req.headers);
}

/** True only for loopback TCP peer addresses (guards proxy-header trust). */
export function isLoopbackIp(address: string | undefined | null): boolean {
  return isLoopbackIpAddress(address);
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
  const corsHeadersObj = mergeHeaders(DEFAULT_CORS_HEADERS, config.corsHeaders);
  const corsHeaders: Record<string, string> = headersToRecord(corsHeadersObj);
  const expectedKeyBytes = encodeApiKeyBytes(config.apiKey.trim());
  const hasConfiguredKey = expectedKeyBytes.byteLength > 0;
  const allowUnauthenticated = config.allowUnauthenticated === true;
  const maxRequests = config.maxRequests ?? 240;
  const windowMs = config.windowMs ?? 60_000;
  const maxTrackedIps = config.maxTrackedIps ?? 10_000;
  const limiter = createRateLimiter(maxRequests, windowMs, maxTrackedIps, config.nowMs);
  const extractKey = config.extractApiKey ?? extractHeaderApiKey;

  function resolveClientIp(req: Request, server?: Server<T>): string {
    const peerAddress = server?.requestIP(req)?.address;
    if (config.trustProxyHeader && (!server || isLoopbackIp(peerAddress))) {
      const forwarded = req.headers.get(config.trustProxyHeader);
      const extracted = extractForwardedClientIp(
        forwarded,
        config.trustProxyHeader === 'cf-connecting-ip'
          ? { singleValue: true }
          : { strategy: 'rightmost' },
      );
      if (extracted) return extracted;
    }
    return canonicalizeClientIp(peerAddress) ?? peerAddress ?? 'unknown';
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

    // 2. Fail closed when no key is configured unless explicitly opted out,
    //    then verify the key in constant time.
    if (!hasConfiguredKey) {
      if (!allowUnauthenticated) {
        return Response.json(
          { error: 'Mini App API key not configured' },
          { status: 503, headers: { ...corsHeaders, 'cache-control': 'no-store' } },
        );
      }
    } else {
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
        // Never reflect exception text to the client: upstream failures may
        // contain URLs, tokens or internal paths. Callers can opt into a
        // server-side hook for logging.
        if (config.onError) config.onError(error, req);
        else {
          console.error(
            '[api-guard] unhandled handler error:',
            error instanceof Error ? error.message : String(error),
          );
        }
        return Response.json(
          { error: 'Internal Server Error' },
          { status: 500, headers: corsHeaders },
        );
      }
      corsHeadersObj.forEach((v, k) => {
        if (!res.headers.has(k)) res.headers.set(k, v);
      });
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
