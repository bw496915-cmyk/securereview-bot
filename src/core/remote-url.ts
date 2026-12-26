/**
 * Canonical, zero-dependency Bun 1.5 global URL, `URLPattern`, and per-remote
 * TLS `serverName` helpers shared across all outbound HTTP callers.
 *
 * Leaf module: imports only `node:net` (`isIP`) so the module graph keeps
 * `dependencyCycles = 0`.
 */
import { isIP } from 'node:net';

export const REMOTE_URL_PATTERNS = {
  telegramBotApi: new URLPattern({
    protocol: 'https',
    hostname: 'api.telegram.org',
    pathname: '/bot:token/:method',
  }),
  fantasy402Bridge: new URLPattern({
    protocol: 'https',
    pathname: '/api/:endpoint(live-wagers|live-bets|kpis)',
  }),
  fantasy402BridgeV1: new URLPattern({
    protocol: 'https',
    pathname: '/api/v1/:endpoint(live-wagers|live-bets|kpis)',
  }),
  managerToolsApi: new URLPattern({
    protocol: 'https',
    hostname: ':sub(plive|ppm).sportswidgets.pro',
    pathname: '/api/v3/manager-tools/*',
  }),
  managerToolsApp: new URLPattern({
    protocol: 'https',
    hostname: ':sub(plive|ppm).sportswidgets.pro',
    pathname: '/manager-tools/*',
  }),
  bookdeskOpsMcp: new URLPattern({
    protocol: 'https',
    hostname: ':sub(mcp|mcp-portal).bookdeskops.com',
    pathname: '/mcp',
  }),
  bookdeskOpsRoot: new URLPattern({
    protocol: 'https',
    hostname: 'bookdeskops.com',
    pathname: '/*',
  }),
  bookdeskOpsSub: new URLPattern({
    protocol: 'https',
    hostname: ':sub.bookdeskops.com',
    pathname: '/*',
  }),
  cloudflareApi: new URLPattern({
    protocol: 'https',
    hostname: 'api.cloudflare.com',
    pathname: '/client/v4/*',
  }),
  cloudflareMcp: new URLPattern({
    protocol: 'https',
    hostname: '{docs.}?mcp.cloudflare.com',
    pathname: '/mcp',
  }),
  deepwikiMcp: new URLPattern({
    protocol: 'https',
    hostname: 'mcp.deepwiki.com',
    pathname: '/mcp',
  }),
  githubCopilotMcp: new URLPattern({
    protocol: 'https',
    hostname: 'api.githubcopilot.com',
    pathname: '/mcp{/}?',
  }),
  r2S3Endpoint: new URLPattern({
    protocol: 'https',
    hostname: ':account.r2.cloudflarestorage.com',
    pathname: '/*',
  }),
  cloudflareAccessRedirect: new URLPattern({
    protocol: 'https',
    hostname: ':team.cloudflareaccess.com',
    pathname: '/*',
  }),
  cloudflareAccessPath: new URLPattern({
    pathname: '/cdn-cgi/access/*',
  }),
} as const;

export type RemoteEndpointKind =
  | 'telegram_bot_api'
  | 'fantasy402_bridge'
  | 'manager_tools'
  | 'bookdeskops_mcp'
  | 'bookdeskops_host'
  | 'cloudflare_api'
  | 'cloudflare_mcp'
  | 'deepwiki_mcp'
  | 'github_copilot_mcp'
  | 'r2_s3'
  | 'cloudflare_access'
  | 'other';

export interface RemoteTlsOptions {
  readonly tls?: { readonly serverName: string };
}

export interface RequireRemoteHttpUrlOptions {
  readonly base?: string;
  readonly allowHttp?: boolean;
  readonly allowCredentials?: boolean;
  readonly label?: string;
}

export interface ClassifiedRemoteUrl {
  readonly kind: RemoteEndpointKind;
  readonly serverName: string | null;
  readonly origin: string | null;
  readonly pathname: string | null;
  readonly groups: Record<string, string | undefined>;
}

/** Parses a URL string using Bun's global `URL.parse` without throwing. */
export function parseRemoteUrl(raw: string, base?: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return base !== undefined ? URL.parse(trimmed, base) : URL.parse(trimmed);
}

/** Validates whether a URL string parses using Bun's global `URL.canParse`. */
export function canParseRemoteUrl(raw: string, base?: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return base !== undefined ? URL.canParse(trimmed, base) : URL.canParse(trimmed);
}

/** Valid scalar values accepted by the URL query helpers (null/undefined delete/skip). */
export type QueryParamValue = string | number | boolean | null | undefined;

/** Builds `URLSearchParams` from a record, skipping null/undefined entries. */
export function buildQueryParams(
  params: Readonly<Record<string, QueryParamValue>>,
): URLSearchParams {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.set(key, String(value));
  }
  return search;
}

/**
 * Clones `rawUrl` and sets/deletes query parameters. `null`/`undefined` delete the key.
 * Returns `null` when the URL cannot be parsed; never mutates a caller-owned URL.
 */
export function withUrlQuery(
  rawUrl: string | URL,
  updates: Readonly<Record<string, QueryParamValue>>,
  base?: string,
): URL | null {
  const url = rawUrl instanceof URL ? new URL(rawUrl.href) : parseRemoteUrl(rawUrl, base);
  if (!url) return null;
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined || value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, String(value));
  }
  return url;
}

/**
 * Replaces values of the named query parameters with `replacement` (default `REDACTED`).
 * Returns the input unchanged when it cannot be parsed or contains none of the keys.
 */
export function redactUrlQueryParams(
  rawUrl: string | URL,
  keys: Iterable<string>,
  replacement = 'REDACTED',
): string {
  const raw = rawUrl instanceof URL ? rawUrl.href : rawUrl;
  const url = rawUrl instanceof URL ? new URL(rawUrl.href) : parseRemoteUrl(rawUrl);
  if (!url) return raw;
  let changed = false;
  for (const key of keys) {
    if (url.searchParams.has(key)) {
      url.searchParams.set(key, replacement);
      changed = true;
    }
  }
  return changed ? url.toString() : raw;
}

/**
 * Parses and enforces HTTP(S) rules for a configured remote URL.
 * Rejects embedded credentials and plain HTTP unless explicitly opted in.
 */
export function requireRemoteHttpUrl(raw: string, options: RequireRemoteHttpUrlOptions = {}): URL {
  const label = options.label ?? 'remote URL';
  const parsed = parseRemoteUrl(raw, options.base);
  if (!parsed) {
    throw new TypeError(`Invalid ${label}: unable to parse URL`);
  }
  const allowHttp = options.allowHttp === true;
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new TypeError(
      `Invalid ${label}: expected ${allowHttp ? 'http: or https:' : 'https:'} protocol`,
    );
  }
  if (options.allowCredentials !== true && (parsed.username || parsed.password)) {
    throw new TypeError(`Invalid ${label}: embedded URL credentials are not allowed`);
  }
  return parsed;
}

function normalizeSniHostname(rawHostname: string): string | null {
  const normalized = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!normalized) return null;
  // RFC 6066 and Bun 1.5 TLS SNI contract: never pass an IP literal as serverName.
  if (isIP(normalized) !== 0) return null;
  return normalized;
}

/**
 * Resolves the canonical TLS SNI `serverName` for an HTTPS URL.
 * Returns `null` for plain HTTP, invalid URLs, or IP-literal hosts unless an explicit DNS
 * `overrideServerName` is provided (for DNS-pinned fetches).
 */
export function resolveRemoteTlsServerName(
  url: URL | string,
  overrideServerName?: string,
): string | null {
  const parsed = typeof url === 'string' ? parseRemoteUrl(url) : url;
  if (!parsed || parsed.protocol !== 'https:') return null;
  const candidate =
    overrideServerName !== undefined && overrideServerName.trim() !== ''
      ? overrideServerName
      : parsed.hostname;
  return normalizeSniHostname(candidate);
}

/**
 * Builds Bun 1.5 `fetch` / `Bun.FetchSession` TLS options carrying an explicit `serverName`
 * for HTTPS DNS hostnames.
 */
export function buildRemoteTlsFetchOptions(
  url: URL | string,
  options: { serverName?: string } = {},
): RemoteTlsOptions {
  const serverName = resolveRemoteTlsServerName(url, options.serverName);
  return serverName ? { tls: { serverName } } : {};
}

/** Reads `init.tls.serverName` from a fetch init object without unsafe type assertions. */
export function readTlsServerName(init: object | null | undefined): string | undefined {
  if (!init || !('tls' in init)) return undefined;
  const tls = (init as { tls?: unknown }).tls;
  if (!tls || typeof tls !== 'object' || !('serverName' in tls)) return undefined;
  const name = (tls as { serverName?: unknown }).serverName;
  return typeof name === 'string' ? name : undefined;
}

/** Returns true when a redirect target points to Cloudflare Access login or `/cdn-cgi/access/*`. */
export function isCloudflareAccessRedirectUrl(location: string, baseUrl: string): boolean {
  const resolved = parseRemoteUrl(location, baseUrl);
  if (!resolved) return false;
  return (
    REMOTE_URL_PATTERNS.cloudflareAccessRedirect.test(resolved) ||
    REMOTE_URL_PATTERNS.cloudflareAccessPath.test(resolved)
  );
}

/**
 * Resolves a redirect target strictly within `expectedOrigin` and outside Cloudflare Access paths.
 * Returns `null` for malformed, cross-origin, or Access login redirects.
 */
export function resolveSameOriginSafeRedirect(
  location: string,
  currentUrl: string,
  expectedOrigin: string,
): URL | null {
  const next = parseRemoteUrl(location, currentUrl);
  if (!next) return null;
  if (next.origin !== expectedOrigin) return null;
  if (isCloudflareAccessRedirectUrl(next.href, currentUrl)) return null;
  return next;
}

/** Classifies a remote URL via `REMOTE_URL_PATTERNS` and redacts any Telegram bot token group. */
export function classifyRemoteUrl(url: URL | string): ClassifiedRemoteUrl {
  const parsed = typeof url === 'string' ? parseRemoteUrl(url) : url;
  if (!parsed) {
    return { kind: 'other', serverName: null, origin: null, pathname: null, groups: {} };
  }
  const serverName = resolveRemoteTlsServerName(parsed);
  const base = { serverName, origin: parsed.origin, pathname: parsed.pathname };

  if (
    REMOTE_URL_PATTERNS.cloudflareAccessRedirect.test(parsed) ||
    REMOTE_URL_PATTERNS.cloudflareAccessPath.test(parsed)
  ) {
    const teamExec = REMOTE_URL_PATTERNS.cloudflareAccessRedirect.exec(parsed);
    return {
      ...base,
      kind: 'cloudflare_access',
      groups: teamExec ? { team: teamExec.hostname.groups.team } : {},
    };
  }

  const tgExec = REMOTE_URL_PATTERNS.telegramBotApi.exec(parsed);
  if (tgExec) {
    return {
      ...base,
      kind: 'telegram_bot_api',
      groups: { token: '[REDACTED]', method: tgExec.pathname.groups.method },
    };
  }

  const mtApiExec = REMOTE_URL_PATTERNS.managerToolsApi.exec(parsed);
  if (mtApiExec) {
    return {
      ...base,
      kind: 'manager_tools',
      groups: { sub: mtApiExec.hostname.groups.sub, path: mtApiExec.pathname.groups['0'] },
    };
  }

  const mtAppExec = REMOTE_URL_PATTERNS.managerToolsApp.exec(parsed);
  if (mtAppExec) {
    return {
      ...base,
      kind: 'manager_tools',
      groups: { sub: mtAppExec.hostname.groups.sub, path: mtAppExec.pathname.groups['0'] },
    };
  }

  const bdoMcpExec = REMOTE_URL_PATTERNS.bookdeskOpsMcp.exec(parsed);
  if (bdoMcpExec) {
    return {
      ...base,
      kind: 'bookdeskops_mcp',
      groups: { sub: bdoMcpExec.hostname.groups.sub },
    };
  }

  const f402V1Exec = REMOTE_URL_PATTERNS.fantasy402BridgeV1.exec(parsed);
  if (f402V1Exec) {
    return {
      ...base,
      kind: 'fantasy402_bridge',
      groups: { endpoint: f402V1Exec.pathname.groups.endpoint, version: 'v1' },
    };
  }

  const f402Exec = REMOTE_URL_PATTERNS.fantasy402Bridge.exec(parsed);
  if (f402Exec) {
    return {
      ...base,
      kind: 'fantasy402_bridge',
      groups: { endpoint: f402Exec.pathname.groups.endpoint },
    };
  }

  if (REMOTE_URL_PATTERNS.bookdeskOpsRoot.test(parsed)) {
    return { ...base, kind: 'bookdeskops_host', groups: {} };
  }

  const bdoSubExec = REMOTE_URL_PATTERNS.bookdeskOpsSub.exec(parsed);
  if (bdoSubExec) {
    return {
      ...base,
      kind: 'bookdeskops_host',
      groups: { sub: bdoSubExec.hostname.groups.sub },
    };
  }

  const cfApiExec = REMOTE_URL_PATTERNS.cloudflareApi.exec(parsed);
  if (cfApiExec) {
    return {
      ...base,
      kind: 'cloudflare_api',
      groups: { path: cfApiExec.pathname.groups['0'] },
    };
  }

  if (REMOTE_URL_PATTERNS.cloudflareMcp.test(parsed)) {
    return { ...base, kind: 'cloudflare_mcp', groups: {} };
  }

  if (REMOTE_URL_PATTERNS.deepwikiMcp.test(parsed)) {
    return { ...base, kind: 'deepwiki_mcp', groups: {} };
  }

  if (REMOTE_URL_PATTERNS.githubCopilotMcp.test(parsed)) {
    return { ...base, kind: 'github_copilot_mcp', groups: {} };
  }

  const r2Exec = REMOTE_URL_PATTERNS.r2S3Endpoint.exec(parsed);
  if (r2Exec) {
    return {
      ...base,
      kind: 'r2_s3',
      groups: { account: r2Exec.hostname.groups.account },
    };
  }

  return { ...base, kind: 'other', groups: {} };
}
