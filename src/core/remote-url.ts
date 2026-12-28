/**
 * Canonical, zero-dependency Bun 1.5 global URL, `URLPattern`, and per-remote
 * TLS `serverName` helpers shared across all outbound HTTP callers.
 *
 * Leaf module: imports only `node:net` (`isIP`) so the module graph keeps
 * `dependencyCycles = 0`.
 */
import { isIP } from 'node:net';

import { classifyIpAddress, isBlockedEgressHost } from './server-address.ts';
import { isSecureProtocol, normalizeProtocol, parseHttpProtocol } from './url-protocol.ts';

/** Pins empty `username` and `password` so `URLPattern` never defaults them to `"*"`. */
export const URL_PATTERN_NO_CREDS = {
  username: '',
  password: '',
} as const;

/** Pins empty `username`, `password`, and `port` for fixed-origin HTTPS `URLPattern` entries. */
export const URL_PATTERN_STRICT_ORIGIN = {
  username: '',
  password: '',
  port: '',
} as const;

const LITERAL_PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:?$/;
// eslint-disable-next-line no-control-regex -- intentionally rejecting ASCII control chars in hostnames
const URL_HOST_FORBIDDEN_RE = /[\s/?#@\x00-\x1f\x7f]/;

/**
 * Constructs a strict `URLPattern` from a `URLPatternInit` object:
 * - Rejects non-empty `username` / `password` loudly (including `'*'` wildcards).
 * - Defaults omitted `username` / `password` to `''` so they never become `'*'`.
 * - Rejects `protocol` values containing `'://'` or malformed literal colons.
 * - Normalizes literal `protocol` strings (e.g. `'HTTPS:'` -> `'https'`) so default
 *   ports (`443`/`80`) strip reliably on Bun v1.5.0, while leaving `'*'` and pattern
 *   syntax (e.g. `':scheme(r2|s3)'`) intact.
 * - Canonicalizes and escapes bracketed IPv6 literal hostnames (e.g. `'[::1]'` -> `'[\:\:1]'`).
 */
export function createStrictUrlPattern(
  init: URLPatternInit,
  options?: { readonly ignoreCase?: boolean },
): URLPattern {
  if (init.username !== undefined && init.username !== '') {
    throw new TypeError(
      `createStrictUrlPattern forbids non-empty username (${JSON.stringify(init.username)})`,
    );
  }
  if (init.password !== undefined && init.password !== '') {
    throw new TypeError(
      `createStrictUrlPattern forbids non-empty password (${JSON.stringify(init.password)})`,
    );
  }
  let normalizedProtocol = init.protocol;
  if (typeof init.protocol === 'string') {
    const trimmedProto = init.protocol.trim();
    if (trimmedProto.includes('://')) {
      throw new TypeError(
        `createStrictUrlPattern protocol must be a scheme name without "://" (got ${JSON.stringify(init.protocol)})`,
      );
    }
    if (LITERAL_PROTOCOL_RE.test(trimmedProto)) {
      normalizedProtocol = normalizeProtocol(trimmedProto);
    } else if (
      !trimmedProto.startsWith(':') &&
      !/[*(){}?+]/.test(trimmedProto) &&
      trimmedProto.includes(':')
    ) {
      throw new TypeError(
        `createStrictUrlPattern invalid protocol ${JSON.stringify(init.protocol)}`,
      );
    }
  }
  let normalizedHostname = init.hostname;
  if (
    typeof init.hostname === 'string' &&
    init.hostname.startsWith('[') &&
    init.hostname.endsWith(']')
  ) {
    const inner = init.hostname.slice(1, -1);
    if (isIP(inner) === 6) {
      const canonical = URL.parse(`http://[${inner}]`)?.hostname ?? `[${inner}]`;
      const canonicalInner =
        canonical.startsWith('[') && canonical.endsWith(']') ? canonical.slice(1, -1) : canonical;
      normalizedHostname = `[${canonicalInner.replaceAll(':', '\\:')}]`;
    }
  }
  return new URLPattern(
    {
      ...init,
      ...(normalizedProtocol !== undefined ? { protocol: normalizedProtocol } : {}),
      ...(normalizedHostname !== undefined ? { hostname: normalizedHostname } : {}),
      username: '',
      password: '',
    },
    options,
  );
}

export const REMOTE_URL_PATTERNS = {
  telegramBotApi: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: 'api.telegram.org',
    pathname: '/bot:token/:method',
  }),
  fantasy402Bridge: createStrictUrlPattern({
    protocol: 'https',
    pathname: '/api/:endpoint(live-wagers|live-bets|kpis)',
  }),
  fantasy402BridgeV1: createStrictUrlPattern({
    protocol: 'https',
    pathname: '/api/v1/:endpoint(live-wagers|live-bets|kpis)',
  }),
  managerToolsApi: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: ':sub(plive|ppm).sportswidgets.pro',
    pathname: '/api/v3/manager-tools/*',
  }),
  managerToolsApp: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: ':sub(plive|ppm).sportswidgets.pro',
    pathname: '/manager-tools/*',
  }),
  bookdeskOpsMcp: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: ':sub(mcp|mcp-portal).bookdeskops.com',
    pathname: '/mcp',
  }),
  bookdeskOpsRoot: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: 'bookdeskops.com',
    pathname: '/*',
  }),
  bookdeskOpsSub: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: ':sub.bookdeskops.com',
    pathname: '/*',
  }),
  cloudflareApi: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: 'api.cloudflare.com',
    pathname: '/client/v4/*',
  }),
  cloudflareMcp: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: '{docs.}?mcp.cloudflare.com',
    pathname: '/mcp',
  }),
  deepwikiMcp: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: 'mcp.deepwiki.com',
    pathname: '/mcp',
  }),
  githubCopilotMcp: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: 'api.githubcopilot.com',
    pathname: '/mcp{/}?',
  }),
  r2S3Endpoint: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: ':account.{:jurisdiction(eu|fedramp).}?r2.cloudflarestorage.com',
    pathname: '/:bucket?{/:key(.*)}?',
  }),
  r2S3VirtualHosted: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: ':bucket.:account.{:jurisdiction(eu|fedramp).}?r2.cloudflarestorage.com',
    pathname: '/:key(.*)',
  }),
  r2PublicDev: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: ':subdomain.r2.dev',
    pathname: '/:key(.*)',
  }),
  r2CanonicalUri: createStrictUrlPattern({
    protocol: ':scheme(r2|s3)',
    port: '',
    hostname: ':bucket',
    pathname: '{/:key(.*)}?',
    search: '',
    hash: '',
  }),
  cloudflareAccessRedirect: createStrictUrlPattern({
    protocol: 'https',
    port: '',
    hostname: ':team.cloudflareaccess.com',
    pathname: '/*',
  }),
  cloudflareAccessPath: createStrictUrlPattern({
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
  | 'r2_public'
  | 'r2_uri'
  | 'cloudflare_access'
  | 'other';

export interface RemoteTlsOptions {
  readonly tls?: { readonly serverName: string };
}

export interface RequireRemoteHttpUrlOptions {
  readonly base?: string;
  readonly allowHttp?: boolean;
  readonly allowCredentials?: boolean;
  /** Reject loopback, RFC1918 LAN, CGNAT, link-local, cloud metadata, and reserved hosts/IPs. */
  readonly forbidPrivateHosts?: boolean;
  /** Optional exact or parent-domain suffix allowlist (trailing dots ignored; empty array denies all). */
  readonly allowedHosts?: readonly string[];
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

export interface UrlPartsInput {
  readonly protocol: string;
  readonly hostname: string;
  readonly port?: number | string | null;
  readonly pathname?: string;
  readonly query?: Readonly<Record<string, QueryParamValue>>;
  readonly hash?: string;
}

/** Builds a `URL` cleanly from separate protocol, hostname, port, pathname, query, and hash fields. */
export function buildUrlFromParts(parts: UrlPartsInput): URL {
  const rawProto = normalizeProtocol(parts.protocol);
  const rawHost = parts.hostname.trim().toLowerCase();
  if (!rawHost) throw new TypeError('URL hostname must be non-empty');
  if (URL_HOST_FORBIDDEN_RE.test(rawHost)) {
    throw new TypeError(`Invalid URL hostname: ${JSON.stringify(parts.hostname)}`);
  }
  const hasBrackets = rawHost.startsWith('[') && rawHost.endsWith(']');
  if ((rawHost.startsWith('[') || rawHost.endsWith(']')) && !hasBrackets) {
    throw new TypeError(`Malformed bracketed URL hostname: ${JSON.stringify(parts.hostname)}`);
  }
  const strippedHost = hasBrackets ? rawHost.slice(1, -1) : rawHost;
  if (!strippedHost) {
    throw new TypeError(`Invalid URL hostname: ${JSON.stringify(parts.hostname)}`);
  }
  if (strippedHost.includes(':') && isIP(strippedHost) !== 6) {
    throw new TypeError(
      `URL hostname must not include a port (use the separate port field): ${JSON.stringify(parts.hostname)}`,
    );
  }
  const urlHost = isIP(strippedHost) === 6 ? `[${strippedHost}]` : strippedHost;
  const url = new URL(`${rawProto}://${urlHost}`);
  if (parts.port !== undefined && parts.port !== null && parts.port !== '') {
    const portStr = String(parts.port).trim();
    if (portStr) {
      if (!/^\d+$/.test(portStr)) {
        throw new TypeError(`Invalid URL port: ${JSON.stringify(parts.port)}`);
      }
      const portNum = Number(portStr);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65_535) {
        throw new TypeError(`Invalid URL port: ${JSON.stringify(parts.port)}`);
      }
      url.port = String(portNum);
    }
  }
  if (parts.pathname !== undefined && parts.pathname !== '') {
    url.pathname = parts.pathname.startsWith('/') ? parts.pathname : `/${parts.pathname}`;
  }
  if (parts.query) {
    const search = buildQueryParams(parts.query).toString();
    if (search) url.search = `?${search}`;
  }
  if (parts.hash !== undefined && parts.hash !== '') {
    url.hash = parts.hash.startsWith('#') ? parts.hash : `#${parts.hash}`;
  }
  return url;
}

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

/** Replaces values of the named query parameters with `replacement` (default `REDACTED`). */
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

/** Escapes WHATWG `URLPattern` syntax metacharacters so literals match verbatim (e.g. `+`, `:`, `?`, `[::1]`). */
export function escapeUrlPatternText(raw: string): string {
  return raw.replace(/[\\:?*+(){}]/g, '\\$&');
}

/**
 * Builds an order-independent, boundary-safe `URLPattern` matching a single query parameter
 * inside `URL.search` (works around `URLPattern`'s lack of an `&` delimiter in `search`).
 */
export function buildQueryParamPattern(
  paramName: string,
  options?: { readonly valuePattern?: string; readonly ignoreCase?: boolean },
): URLPattern {
  const trimmed = paramName.trim();
  if (!trimmed) throw new TypeError('Query parameter name must be non-empty');
  const escaped = escapeUrlPatternText(trimmed);
  const valuePattern = options?.valuePattern ?? '[^&]+';
  const search = `{*&}?${escaped}=:value(${valuePattern}){&*}?`;
  return createStrictUrlPattern({ search }, options?.ignoreCase ? { ignoreCase: true } : undefined);
}

/**
 * Builds a `URLPattern` matching an empty query string (`search: ''`) or exact escaped `k=v` pairs.
 */
export function buildExactQueryPattern(
  params: Readonly<Record<string, string>>,
  options?: { readonly allowExtraParams?: boolean; readonly ignoreCase?: boolean },
): URLPattern {
  const entries = Object.entries(params);
  let search: string;
  if (entries.length === 0) {
    search = options?.allowExtraParams ? '*' : '';
  } else {
    const joined = entries
      .map(([k, v]) => `${escapeUrlPatternText(k)}=${escapeUrlPatternText(v)}`)
      .join('&');
    search = options?.allowExtraParams ? `{*&}?${joined}{&*}?` : joined;
  }
  return createStrictUrlPattern({ search }, options?.ignoreCase ? { ignoreCase: true } : undefined);
}

export interface UrlPatternComponents {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly port: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly hasRegExpGroups: boolean;
  readonly allowsCredentials: boolean;
  readonly allowsAnyPort: boolean;
  readonly allowsAnySearch: boolean;
  readonly allowsAnyHash: boolean;
}

/** Inspects all 8 canonical WHATWG `URLPattern` components and wildcard security flags. */
export function inspectUrlPattern(pattern: URLPattern): UrlPatternComponents {
  return {
    protocol: pattern.protocol,
    username: pattern.username,
    password: pattern.password,
    hostname: pattern.hostname,
    port: pattern.port,
    pathname: pattern.pathname,
    search: pattern.search,
    hash: pattern.hash,
    hasRegExpGroups: pattern.hasRegExpGroups,
    allowsCredentials: pattern.username !== '' || pattern.password !== '',
    allowsAnyPort: pattern.port === '*',
    allowsAnySearch: pattern.search === '*',
    allowsAnyHash: pattern.hash === '*',
  };
}

/** Parses a URL's query string into a fresh `URLSearchParams` instance without throwing. */
export function parseUrlSearch(rawUrl: string | URL): URLSearchParams | null {
  const parsed = rawUrl instanceof URL ? URL.parse(rawUrl.href) : parseRemoteUrl(rawUrl);
  if (!parsed) return null;
  return new URLSearchParams(parsed.search);
}

/** Reads the first value of a query parameter via `URLSearchParams` (decoded, order-independent). */
export function readQueryParam(
  rawUrl: string | URL,
  name: string,
  options?: { readonly caseInsensitive?: boolean },
): string | null {
  const params = parseUrlSearch(rawUrl);
  if (!params) return null;
  if (!options?.caseInsensitive) return params.get(name);
  const target = name.toLowerCase();
  for (const [k, v] of params.entries()) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

/** Reads all values of a query parameter via `URLSearchParams` (duplicate-safe, decoded). */
export function readQueryParamAll(
  rawUrl: string | URL,
  name: string,
  options?: { readonly caseInsensitive?: boolean },
): string[] {
  const params = parseUrlSearch(rawUrl);
  if (!params) return [];
  if (!options?.caseInsensitive) return params.getAll(name);
  const target = name.toLowerCase();
  const out: string[] = [];
  for (const [k, v] of params.entries()) {
    if (k.toLowerCase() === target) out.push(v);
  }
  return out;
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
  const proto = parseHttpProtocol(parsed);
  if (proto !== 'https' && !(allowHttp && proto === 'http')) {
    throw new TypeError(
      `Invalid ${label}: expected ${allowHttp ? 'http: or https:' : 'https:'} protocol`,
    );
  }
  if (options.allowCredentials !== true && (parsed.username || parsed.password)) {
    throw new TypeError(`Invalid ${label}: embedded URL credentials are not allowed`);
  }
  if (options.allowedHosts !== undefined) {
    const host = parsed.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
    const allowed = options.allowedHosts.some((entry) => {
      const normalized = entry
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '')
        .replace(/\.+$/, '');
      return normalized.length > 0 && (host === normalized || host.endsWith(`.${normalized}`));
    });
    if (!allowed) {
      throw new TypeError(`Invalid ${label}: host "${parsed.hostname}" is not on allowedHosts`);
    }
  }
  if (options.forbidPrivateHosts === true && isBlockedEgressHost(parsed.hostname)) {
    throw new TypeError(
      `Invalid ${label}: private/non-public host "${parsed.hostname}" is blocked`,
    );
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
  // RFC 6066 and Bun 1.5 TLS SNI contract: never pass an IP literal (including obfuscated forms) as serverName.
  if (isIP(normalized) !== 0 || classifyIpAddress(normalized) !== null) return null;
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
  if (!parsed || !isSecureProtocol(parsed)) return null;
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
  if (next.username || next.password) return null;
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
    const jurisdiction = r2Exec.hostname.groups.jurisdiction;
    const bucket = r2Exec.pathname.groups.bucket;
    const key = r2Exec.pathname.groups.key;
    return {
      ...base,
      kind: 'r2_s3',
      groups: {
        account: r2Exec.hostname.groups.account,
        style: 'path',
        ...(jurisdiction ? { jurisdiction } : {}),
        ...(bucket ? { bucket } : {}),
        ...(key ? { key } : {}),
      },
    };
  }

  const r2VhostExec = REMOTE_URL_PATTERNS.r2S3VirtualHosted.exec(parsed);
  if (
    r2VhostExec &&
    r2VhostExec.hostname.groups.account !== 'eu' &&
    r2VhostExec.hostname.groups.account !== 'fedramp'
  ) {
    const jurisdiction = r2VhostExec.hostname.groups.jurisdiction;
    const key = r2VhostExec.pathname.groups.key;
    return {
      ...base,
      kind: 'r2_s3',
      groups: {
        account: r2VhostExec.hostname.groups.account,
        bucket: r2VhostExec.hostname.groups.bucket,
        style: 'virtual_hosted',
        ...(jurisdiction ? { jurisdiction } : {}),
        ...(key ? { key } : {}),
      },
    };
  }

  const r2DevExec = REMOTE_URL_PATTERNS.r2PublicDev.exec(parsed);
  if (r2DevExec) {
    const key = r2DevExec.pathname.groups.key;
    return {
      ...base,
      kind: 'r2_public',
      groups: {
        subdomain: r2DevExec.hostname.groups.subdomain,
        ...(key ? { key } : {}),
      },
    };
  }

  const r2UriExec = REMOTE_URL_PATTERNS.r2CanonicalUri.exec(parsed);
  if (r2UriExec) {
    const key = r2UriExec.pathname.groups.key;
    return {
      ...base,
      kind: 'r2_uri',
      groups: {
        scheme: r2UriExec.protocol.groups.scheme,
        bucket: r2UriExec.hostname.groups.bucket,
        ...(key ? { key } : {}),
      },
    };
  }

  return { ...base, kind: 'other', groups: {} };
}
