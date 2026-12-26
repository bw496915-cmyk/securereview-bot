import { join } from 'node:path';

import { AUDIT_TOOL_DEFINITIONS } from '../audit/audit-tool-definitions.ts';
import { loadOrCreateMiniAppApiKey } from '../bot/miniapp-api-key.ts';
import {
  AUDIT_MCP_SERVER_INFO,
  type AuditMcpServerOptions,
  createAuditMcpRequestHandler,
} from './audit-server.ts';
import type { McpEnv } from './types.ts';

export const DEFAULT_REMOTE_MCP_HOST = '127.0.0.1';
export const DEFAULT_REMOTE_MCP_PORT = 8791;
export const DEFAULT_REMOTE_MCP_MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_REMOTE_MCP_MAX_BATCH_SIZE = 20;
export const DEFAULT_REMOTE_MCP_RATE_LIMIT_PER_MIN = 120;
export const DEFAULT_REMOTE_MCP_PRE_AUTH_RATE_LIMIT_PER_MIN = 10;
export const DEFAULT_REMOTE_MCP_MAX_RATE_BUCKETS = 10_000;
export const DEFAULT_REMOTE_MCP_TOKEN_FILE = join('data', 'remote-mcp-token.txt');

/**
 * Default read-only, snapshot-backed tools exposed over remote Streamable HTTP MCP.
 * Intentionally excludes `manager_tools_session` (session probing/rotation) and
 * `telegram_command` (broad bot router) unless explicitly opted in via
 * `REMOTE_MCP_ALLOWED_TOOLS`.
 */
export const REMOTE_MCP_DEFAULT_TOOL_ALLOWLIST: readonly string[] = [
  'overview',
  'customer_base',
  'winners',
  'channel_domain',
  'wager_issues',
  'ip_lookup',
  'slice_analytics',
  'player_profile',
  'audit_policy',
  'lookalikes',
  'manager_tools_contract',
  'data_inventory',
  'codebase_insights',
];

export interface RemoteAuditMcpHttpOptions extends AuditMcpServerOptions {
  /** Bind host (default `127.0.0.1`). Non-loopback requires `allowNonLoopback: true`. */
  hostname?: string;
  /** Bind port (default `8791`). */
  port?: number;
  /** Explicit opt-in required to bind outside loopback (`127.0.0.0/8` / `localhost` / `::1`). */
  allowNonLoopback?: boolean;
  /** One or more accepted Bearer tokens (constant-time SHA-256 compared). */
  bearerTokens?: readonly string[];
  /** Explicit allowlist of MCP tool names (defaults to `REMOTE_MCP_DEFAULT_TOOL_ALLOWLIST`). */
  allowedTools?: readonly string[];
  /** Require Cloudflare Access headers (`CF-Access-Jwt-Assertion` or Service Token pair). Defaults to `true` (fail-closed, matching `workers/remote-audit-mcp`). */
  requireCfAccess?: boolean;
  /** Optional single allowed browser `Origin` (never accepts `*`). */
  allowedOrigin?: string;
  /** Maximum JSON-RPC request body size in bytes (default 64 KiB). */
  maxBodyBytes?: number;
  /** Maximum number of items allowed in a JSON-RPC batch array (default 20). */
  maxBatchSize?: number;
  /** Per-client requests (or batch items) per 60-second window (default 120; 0 disables). */
  rateLimitPerMinute?: number;
  /** Per-client failed authentication attempts per 60-second window before pre-auth 429 (default 10; 0 disables). */
  preAuthRateLimitPerMinute?: number;
  /** Max tracked rate-limit client buckets before expired/LRU eviction (default 10,000). */
  maxRateLimitBuckets?: number;
  /** Structured secret-safe log sink (never receives auth headers or tokens). */
  onLog?: (entry: RemoteMcpLogEntry) => void;
}

export interface RemoteMcpLogEntry {
  ts: string;
  method: string;
  path: string;
  status: number;
  rpcMethod?: string;
  toolName?: string;
  durationMs: number;
  clientTag: string;
}

export interface RunningRemoteAuditMcpHttpServer {
  url: string;
  hostname: string;
  port: number;
  allowedTools: readonly string[];
  stop: () => Promise<void>;
}

const KNOWN_AUDIT_TOOL_NAMES = new Set(AUDIT_TOOL_DEFINITIONS.map((tool) => tool.name));

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower) return false;
  if (lower === 'localhost' || lower === '::1' || lower === '[::1]') return true;
  if (/^127\.(?:\d{1,3})\.(?:\d{1,3})\.(?:\d{1,3})$/.test(lower)) {
    const octets = lower.split('.').map(Number);
    return octets.every((n) => n >= 0 && n <= 255);
  }
  if (/^::ffff:127\.(?:\d{1,3})\.(?:\d{1,3})\.(?:\d{1,3})$/.test(lower)) {
    const octets = lower.slice('::ffff:'.length).split('.').map(Number);
    return octets.every((n) => n >= 0 && n <= 255);
  }
  return false;
}

export function parseRemoteMcpToolAllowlist(
  raw: string | undefined,
  fallback: readonly string[] = REMOTE_MCP_DEFAULT_TOOL_ALLOWLIST,
): readonly string[] {
  if (!raw || !raw.trim()) return [...fallback];
  const parsed: string[] = [];
  for (const part of raw.split(',')) {
    const name = part.trim();
    if (!name || name === '*' || !KNOWN_AUDIT_TOOL_NAMES.has(name)) continue;
    if (!parsed.includes(name)) parsed.push(name);
  }
  return parsed.length > 0 ? parsed : [...fallback];
}

export function parseRemoteBearerTokens(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length >= 24);
}

/**
 * Constant-time token check hashing both values with SHA-256 first so
 * length differences cannot leak via timing.
 */
export async function verifyBearerTokenConstantTime(
  provided: string,
  expectedTokens: readonly string[],
): Promise<boolean> {
  if (!provided || expectedTokens.length === 0) return false;
  const encoder = new TextEncoder();
  const providedDigest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(provided)),
  );
  let matched = false;
  for (const candidate of expectedTokens) {
    const expectedDigest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', encoder.encode(candidate)),
    );
    let diff = providedDigest.length ^ expectedDigest.length;
    for (let i = 0; i < providedDigest.length && i < expectedDigest.length; i += 1) {
      diff |= (providedDigest[i] ?? 0) ^ (expectedDigest[i] ?? 0);
    }
    if (diff === 0) {
      matched = true;
    }
  }
  return matched;
}

export function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('authorization')?.trim();
  if (!auth) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  return match?.[1] ?? null;
}

/**
 * Presence-only check for Cloudflare Access headers (`CF-Access-Jwt-Assertion`
 * or Service Token pair). Real cryptographic JWT verification is enforced by
 * Cloudflare Access / Tunnel at the edge; Bearer token auth
 * (`verifyBearerTokenConstantTime`) is the server-side authentication gate.
 */
export function hasCloudflareAccessHeaders(request: Request): boolean {
  const jwt = request.headers.get('cf-access-jwt-assertion')?.trim();
  if (jwt && jwt.length > 0) return true;
  const clientId = request.headers.get('cf-access-client-id')?.trim();
  const clientSecret = request.headers.get('cf-access-client-secret')?.trim();
  return Boolean(clientId && clientSecret);
}

function normalizeAllowedOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function buildSecurityHeaders(allowedOrigin: string | null, reqOrigin: string | null): Headers {
  const headers = new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
  });
  if (allowedOrigin && reqOrigin === allowedOrigin) {
    headers.set('access-control-allow-origin', allowedOrigin);
    headers.set('vary', 'Origin');
    headers.set('access-control-allow-methods', 'POST, DELETE, OPTIONS');
    headers.set(
      'access-control-allow-headers',
      'content-type, authorization, mcp-session-id, mcp-protocol-version, cf-access-client-id, cf-access-client-secret',
    );
  }
  return headers;
}

function jsonResponse(
  body: unknown,
  status: number,
  baseHeaders: Headers,
  extra?: Record<string, string>,
): Response {
  const headers = new Headers(baseHeaders);
  headers.set('content-type', 'application/json; charset=utf-8');
  if (extra) {
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function jsonRpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (Number.isFinite(parsed) && parsed > maxBytes) return null;
  }
  const body = request.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = (await reader.read()) as { done: boolean; value?: Uint8Array };
      if (step.done) break;
      const chunk = step.value;
      if (!chunk) continue;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

interface RateBucket {
  count: number;
  resetAt: number;
}

/**
 * Creates a Streamable HTTP MCP fetch handler (`POST /mcp`, `DELETE /mcp`, `GET /health`).
 * Always enforces:
 * - Constant-time Bearer token auth (fail-closed if no tokens are configured)
 * - Read-only tool allowlist (no wildcard)
 * - Forced `AUDIT_TOOLS_LIVE_NETWORK=off` so remote callers never trigger upstream API probes
 * - Bounded request body and per-client rate limiting
 */
export function createAuditMcpHttpFetchHandler(options: RemoteAuditMcpHttpOptions = {}) {
  const env = options.env ?? process.env;
  const bearerTokens = (
    options.bearerTokens ?? parseRemoteBearerTokens(env.REMOTE_MCP_BEARER_TOKENS)
  ).filter((t) => t.length >= 24);
  if (bearerTokens.length === 0) {
    throw new Error(
      'Remote MCP HTTP server requires at least one Bearer token (>= 24 chars) via bearerTokens or REMOTE_MCP_BEARER_TOKENS.',
    );
  }

  const allowedToolsList = options.allowedTools
    ? parseRemoteMcpToolAllowlist(options.allowedTools.join(','))
    : parseRemoteMcpToolAllowlist(env.REMOTE_MCP_ALLOWED_TOOLS);
  const allowedToolSet = new Set(allowedToolsList);
  const filteredToolDefs = AUDIT_TOOL_DEFINITIONS.filter((tool) => allowedToolSet.has(tool.name));

  const requireCfAccess =
    options.requireCfAccess ??
    !/^(?:0|false|no|off)$/i.test((env.REMOTE_MCP_REQUIRE_CF_ACCESS ?? 'true').trim());
  const allowedOrigin = normalizeAllowedOrigin(
    options.allowedOrigin ?? env.REMOTE_MCP_ALLOWED_ORIGIN,
  );
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_REMOTE_MCP_MAX_BODY_BYTES;
  const rawMaxBatchSize =
    options.maxBatchSize ??
    Number(env.REMOTE_MCP_MAX_BATCH_SIZE ?? DEFAULT_REMOTE_MCP_MAX_BATCH_SIZE);
  const maxBatchSize =
    Number.isFinite(rawMaxBatchSize) && rawMaxBatchSize >= 1
      ? Math.floor(rawMaxBatchSize)
      : DEFAULT_REMOTE_MCP_MAX_BATCH_SIZE;
  const rateLimitPerMinute = options.rateLimitPerMinute ?? DEFAULT_REMOTE_MCP_RATE_LIMIT_PER_MIN;
  const preAuthRateLimitPerMinute =
    options.preAuthRateLimitPerMinute ?? DEFAULT_REMOTE_MCP_PRE_AUTH_RATE_LIMIT_PER_MIN;
  const maxRateLimitBuckets = Math.max(
    1,
    Math.floor(options.maxRateLimitBuckets ?? DEFAULT_REMOTE_MCP_MAX_RATE_BUCKETS),
  );
  const now = options.now ?? (() => Date.now());

  // Force offline local-snapshot mode for all remote MCP invocations.
  const remoteEnv: McpEnv = {
    ...env,
    AUDIT_TOOLS_LIVE_NETWORK: 'off',
  };

  const rpcHandler = createAuditMcpRequestHandler({
    ...options,
    env: remoteEnv,
  });

  const buckets = new Map<string, RateBucket>();
  const preAuthFailureBuckets = new Map<string, RateBucket>();

  const evictBucketsIfFull = (map: Map<string, RateBucket>, ts: number): void => {
    if (map.size < maxRateLimitBuckets) return;
    for (const [key, bucket] of map) {
      if (ts >= bucket.resetAt) map.delete(key);
    }
    while (map.size >= maxRateLimitBuckets) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const checkPreAuthBlocked = (clientKey: string): { ok: boolean; retryAfterSec: number } => {
    if (preAuthRateLimitPerMinute <= 0) return { ok: true, retryAfterSec: 0 };
    const ts = now();
    const existing = preAuthFailureBuckets.get(clientKey);
    if (!existing) return { ok: true, retryAfterSec: 0 };
    if (ts >= existing.resetAt) {
      preAuthFailureBuckets.delete(clientKey);
      return { ok: true, retryAfterSec: 0 };
    }
    if (existing.count >= preAuthRateLimitPerMinute) {
      preAuthFailureBuckets.delete(clientKey);
      preAuthFailureBuckets.set(clientKey, existing);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - ts) / 1000)) };
    }
    return { ok: true, retryAfterSec: 0 };
  };

  const recordPreAuthFailure = (clientKey: string): void => {
    if (preAuthRateLimitPerMinute <= 0) return;
    const ts = now();
    const existing = preAuthFailureBuckets.get(clientKey);
    if (existing && ts < existing.resetAt) {
      preAuthFailureBuckets.delete(clientKey);
      existing.count += 1;
      preAuthFailureBuckets.set(clientKey, existing);
      return;
    }
    if (existing) preAuthFailureBuckets.delete(clientKey);
    evictBucketsIfFull(preAuthFailureBuckets, ts);
    preAuthFailureBuckets.set(clientKey, { count: 1, resetAt: ts + 60_000 });
  };

  const peekRateLimit = (clientKey: string): { ok: boolean; retryAfterSec: number } => {
    if (rateLimitPerMinute <= 0) return { ok: true, retryAfterSec: 0 };
    const ts = now();
    const existing = buckets.get(clientKey);
    if (!existing) return { ok: true, retryAfterSec: 0 };
    if (ts >= existing.resetAt) {
      buckets.delete(clientKey);
      return { ok: true, retryAfterSec: 0 };
    }
    if (existing.count >= rateLimitPerMinute) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - ts) / 1000)) };
    }
    return { ok: true, retryAfterSec: 0 };
  };

  const consumeRateLimit = (
    clientKey: string,
    cost = 1,
  ): { ok: boolean; retryAfterSec: number } => {
    if (rateLimitPerMinute <= 0) return { ok: true, retryAfterSec: 0 };
    const charge = Math.max(1, Math.floor(cost));
    const ts = now();
    const existing = buckets.get(clientKey);
    if (existing && ts < existing.resetAt) {
      // Refresh LRU insertion order so active clients are not evicted before idle ones.
      buckets.delete(clientKey);
      buckets.set(clientKey, existing);
      if (existing.count + charge > rateLimitPerMinute) {
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - ts) / 1000)) };
      }
      existing.count += charge;
      return { ok: true, retryAfterSec: 0 };
    }
    if (existing) {
      buckets.delete(clientKey);
    }
    if (charge > rateLimitPerMinute) {
      return { ok: false, retryAfterSec: 60 };
    }
    evictBucketsIfFull(buckets, ts);
    buckets.set(clientKey, { count: charge, resetAt: ts + 60_000 });
    return { ok: true, retryAfterSec: 0 };
  };

  const emitLog = (
    request: Request,
    url: URL,
    status: number,
    startedAt: number,
    clientTag: string,
    rpcMethod?: string,
    toolName?: string,
  ): void => {
    if (!options.onLog) return;
    options.onLog({
      ts: new Date(now()).toISOString(),
      method: request.method,
      path: url.pathname,
      status,
      ...(rpcMethod ? { rpcMethod } : {}),
      ...(toolName ? { toolName } : {}),
      durationMs: Math.max(0, now() - startedAt),
      clientTag,
    });
  };

  const dispatchSingleRpc = async (
    raw: unknown,
  ): Promise<{
    response: Record<string, unknown> | null;
    rpcMethod?: string;
    toolName?: string;
    isInitialize?: boolean;
  }> => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { response: jsonRpcError(null, -32600, 'Invalid Request') };
    }
    const msg = raw as { id?: unknown; method?: unknown; params?: unknown };
    const method = typeof msg.method === 'string' ? msg.method : '';
    const hasId = msg.id !== undefined && msg.id !== null;

    if (method === 'tools/list' && hasId) {
      return {
        rpcMethod: method,
        response: { jsonrpc: '2.0', id: msg.id, result: { tools: filteredToolDefs } },
      };
    }

    if (method === 'tools/call') {
      const params =
        msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
          ? (msg.params as { name?: unknown })
          : {};
      const toolName = typeof params.name === 'string' ? params.name : '';
      if (toolName && !allowedToolSet.has(toolName)) {
        return {
          rpcMethod: method,
          toolName,
          response: hasId
            ? jsonRpcError(
                msg.id,
                -32601,
                `Tool "${toolName}" is not permitted on the remote read-only MCP endpoint.`,
              )
            : null,
        };
      }
      const response = await rpcHandler.handleMessage(raw);
      return { rpcMethod: method, toolName: toolName || undefined, response };
    }

    const response = await rpcHandler.handleMessage(raw);
    return { rpcMethod: method || undefined, isInitialize: method === 'initialize', response };
  };

  const fetch = async (request: Request): Promise<Response> => {
    const startedAt = now();
    const url = new URL(request.url);
    const reqOrigin = request.headers.get('origin');
    const secHeaders = buildSecurityHeaders(allowedOrigin, reqOrigin);
    // 'local' is loopback-only; headerless external traffic hits 401 before the post-auth bucket when requireCfAccess is enabled.
    const cfConnectingIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'local';
    const clientTag = cfConnectingIp.slice(0, 48);

    try {
      if (request.method === 'OPTIONS') {
        if (reqOrigin && (!allowedOrigin || reqOrigin !== allowedOrigin)) {
          emitLog(request, url, 403, startedAt, clientTag);
          return jsonResponse({ error: 'Origin not allowed' }, 403, secHeaders);
        }
        emitLog(request, url, 204, startedAt, clientTag);
        return new Response(null, { status: 204, headers: secHeaders });
      }

      if (url.pathname === '/health' && request.method === 'GET') {
        emitLog(request, url, 200, startedAt, clientTag);
        return jsonResponse(
          {
            ok: true,
            service: AUDIT_MCP_SERVER_INFO.name,
            version: AUDIT_MCP_SERVER_INFO.version,
            transport: 'streamable-http',
            mode: 'read-only-offline',
            liveNetwork: 'off',
            requireCfAccess,
            allowedToolCount: filteredToolDefs.length,
          },
          200,
          secHeaders,
        );
      }

      if (url.pathname !== '/mcp') {
        emitLog(request, url, 404, startedAt, clientTag);
        return jsonResponse({ error: 'Not Found' }, 404, secHeaders);
      }

      if (reqOrigin && (!allowedOrigin || reqOrigin !== allowedOrigin)) {
        emitLog(request, url, 403, startedAt, clientTag);
        return jsonResponse({ error: 'Origin not allowed' }, 403, secHeaders);
      }

      const preAuthLimit = checkPreAuthBlocked(clientTag);
      if (!preAuthLimit.ok) {
        emitLog(request, url, 429, startedAt, clientTag);
        return jsonResponse({ error: 'Too many authentication failures' }, 429, secHeaders, {
          'retry-after': String(preAuthLimit.retryAfterSec),
        });
      }

      if (requireCfAccess && !hasCloudflareAccessHeaders(request)) {
        recordPreAuthFailure(clientTag);
        emitLog(request, url, 401, startedAt, clientTag);
        return jsonResponse({ error: 'Cloudflare Access credentials required' }, 401, secHeaders);
      }

      const token = extractBearerToken(request);
      const authed = token ? await verifyBearerTokenConstantTime(token, bearerTokens) : false;
      if (!authed) {
        recordPreAuthFailure(clientTag);
        emitLog(request, url, 401, startedAt, clientTag);
        return jsonResponse({ error: 'Unauthorized' }, 401, secHeaders, {
          'www-authenticate': 'Bearer realm="securereview-audit-mcp"',
        });
      }

      const peekLimit = peekRateLimit(clientTag);
      if (!peekLimit.ok) {
        emitLog(request, url, 429, startedAt, clientTag);
        return jsonResponse({ error: 'Rate limit exceeded' }, 429, secHeaders, {
          'retry-after': String(peekLimit.retryAfterSec),
        });
      }

      const enforceSingleCost = (): Response | null => {
        const limit = consumeRateLimit(clientTag, 1);
        if (!limit.ok) {
          emitLog(request, url, 429, startedAt, clientTag);
          return jsonResponse({ error: 'Rate limit exceeded' }, 429, secHeaders, {
            'retry-after': String(limit.retryAfterSec),
          });
        }
        return null;
      };

      if (request.method === 'GET') {
        const blocked = enforceSingleCost();
        if (blocked) return blocked;
        emitLog(request, url, 405, startedAt, clientTag);
        return jsonResponse(
          { error: 'Method Not Allowed: use POST /mcp for Streamable HTTP JSON-RPC' },
          405,
          secHeaders,
          { allow: 'POST, DELETE, OPTIONS' },
        );
      }

      if (request.method === 'DELETE') {
        const blocked = enforceSingleCost();
        if (blocked) return blocked;
        emitLog(request, url, 204, startedAt, clientTag);
        return new Response(null, { status: 204, headers: secHeaders });
      }

      if (request.method !== 'POST') {
        const blocked = enforceSingleCost();
        if (blocked) return blocked;
        emitLog(request, url, 405, startedAt, clientTag);
        return jsonResponse({ error: 'Method Not Allowed' }, 405, secHeaders, {
          allow: 'POST, DELETE, OPTIONS',
        });
      }

      const contentType = request.headers.get('content-type') ?? '';
      if (!/application\/json/i.test(contentType)) {
        const blocked = enforceSingleCost();
        if (blocked) return blocked;
        emitLog(request, url, 415, startedAt, clientTag);
        return jsonResponse(
          { error: 'Unsupported Media Type: expected application/json' },
          415,
          secHeaders,
        );
      }

      const rawBody = await readBoundedText(request, maxBodyBytes);
      if (rawBody === null) {
        const blocked = enforceSingleCost();
        if (blocked) return blocked;
        emitLog(request, url, 413, startedAt, clientTag);
        return jsonResponse(
          { error: `Payload Too Large (max ${maxBodyBytes} bytes)` },
          413,
          secHeaders,
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody) as unknown;
      } catch {
        const blocked = enforceSingleCost();
        if (blocked) return blocked;
        emitLog(request, url, 400, startedAt, clientTag);
        return jsonResponse(jsonRpcError(null, -32700, 'Parse error'), 400, secHeaders);
      }

      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          const blocked = enforceSingleCost();
          if (blocked) return blocked;
          emitLog(request, url, 400, startedAt, clientTag);
          return jsonResponse(jsonRpcError(null, -32600, 'Empty batch'), 400, secHeaders);
        }
        if (parsed.length > maxBatchSize) {
          const blocked = enforceSingleCost();
          if (blocked) return blocked;
          emitLog(request, url, 413, startedAt, clientTag, 'batch-too-large');
          // Code -32600 is aligned with workers/remote-audit-mcp (HTTP 413 is the primary signal); revisit if strict JSON-RPC clients expect -32000.
          return jsonResponse(
            jsonRpcError(null, -32600, `Batch too large (max ${maxBatchSize} items)`),
            413,
            secHeaders,
          );
        }
        const batchLimit = consumeRateLimit(clientTag, parsed.length);
        if (!batchLimit.ok) {
          emitLog(request, url, 429, startedAt, clientTag, 'batch-rate-limited');
          return jsonResponse({ error: 'Rate limit exceeded' }, 429, secHeaders, {
            'retry-after': String(batchLimit.retryAfterSec),
          });
        }
        const responses: Record<string, unknown>[] = [];
        let sessionId: string | undefined;
        for (const item of parsed) {
          const res = await dispatchSingleRpc(item);
          if (res.isInitialize && !sessionId) sessionId = crypto.randomUUID();
          if (res.response) responses.push(res.response);
        }
        const extra = sessionId ? { 'mcp-session-id': sessionId } : undefined;
        if (responses.length === 0) {
          emitLog(request, url, 202, startedAt, clientTag, 'batch-notification');
          return new Response(null, { status: 202, headers: secHeaders });
        }
        emitLog(request, url, 200, startedAt, clientTag, 'batch');
        return jsonResponse(responses, 200, secHeaders, extra);
      }

      const blocked = enforceSingleCost();
      if (blocked) return blocked;
      const single = await dispatchSingleRpc(parsed);
      if (!single.response) {
        emitLog(request, url, 202, startedAt, clientTag, single.rpcMethod, single.toolName);
        return new Response(null, { status: 202, headers: secHeaders });
      }
      const extraHeaders = single.isInitialize
        ? { 'mcp-session-id': crypto.randomUUID() }
        : undefined;
      emitLog(request, url, 200, startedAt, clientTag, single.rpcMethod, single.toolName);
      return jsonResponse(single.response, 200, secHeaders, extraHeaders);
    } catch {
      try {
        emitLog(request, url, 500, startedAt, clientTag);
      } catch {
        // Never allow logging failures to mask the sanitized 500 response.
      }
      return jsonResponse({ error: 'Internal Server Error' }, 500, secHeaders);
    }
  };

  return {
    fetch,
    allowedTools: allowedToolsList,
    requireCfAccess,
    rateBucketCount: () => buckets.size,
    preAuthBucketCount: () => preAuthFailureBuckets.size,
  };
}

/**
 * Starts the local Windows / loopback Streamable HTTP MCP server using `Bun.serve`.
 * Refuses non-loopback hostnames unless `allowNonLoopback: true` is passed explicitly.
 */
export async function startAuditMcpHttpServer(
  options: RemoteAuditMcpHttpOptions = {},
): Promise<RunningRemoteAuditMcpHttpServer> {
  const env = options.env ?? process.env;
  const hostname = options.hostname ?? env.REMOTE_MCP_HOST?.trim() ?? DEFAULT_REMOTE_MCP_HOST;
  const port = options.port ?? Number(env.REMOTE_MCP_PORT ?? DEFAULT_REMOTE_MCP_PORT);
  const allowNonLoopback = options.allowNonLoopback ?? false;

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(
      `Invalid Remote MCP HTTP port "${String(port)}". Expected an integer between 0 and 65535.`,
    );
  }

  if (!isLoopbackHostname(hostname) && !allowNonLoopback) {
    throw new Error(
      `Refusing to bind Remote MCP HTTP server to non-loopback host "${hostname}". Bind to 127.0.0.1 and front with a named Cloudflare Tunnel + Access.`,
    );
  }

  let bearerTokens = (
    options.bearerTokens ?? parseRemoteBearerTokens(env.REMOTE_MCP_BEARER_TOKENS)
  ).filter((t) => t.length >= 24);
  if (bearerTokens.length === 0) {
    const tokenFile = env.REMOTE_MCP_TOKEN_FILE?.trim() || DEFAULT_REMOTE_MCP_TOKEN_FILE;
    const persisted = await loadOrCreateMiniAppApiKey(tokenFile);
    bearerTokens = [persisted];
  }

  const handler = createAuditMcpHttpFetchHandler({
    ...options,
    bearerTokens,
  });

  const server = Bun.serve({
    hostname,
    port,
    fetch: handler.fetch,
  });

  const resolvedPort = server.port ?? port;
  return {
    hostname,
    port: resolvedPort,
    url: `http://${hostname}:${resolvedPort}/mcp`,
    allowedTools: handler.allowedTools,
    stop: () => Promise.resolve(server.stop(true)).then(() => undefined),
  };
}
