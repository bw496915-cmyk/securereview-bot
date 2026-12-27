/**
 * Canonical server-address, hostname, port, loopback, origin, and `Bun.serve`
 * bind-property utilities.
 *
 * Leaf module: imports only `node:net` (`isIP`) so the module graph keeps
 * `dependencyCycles = 0`.
 */
import { isIP } from 'node:net';
import { domainToASCII, domainToUnicode, urlToHttpOptions } from 'node:url';

import {
  getDefaultPort,
  type HttpProtocol,
  isSecureProtocol,
  parseHttpProtocol,
  toWebSocketProtocol,
  type WebSocketProtocol,
} from './url-protocol.ts';

export type ServerProtocol = HttpProtocol;

export const DEFAULT_PORTS: Readonly<Record<ServerProtocol, number>> = {
  http: getDefaultPort('http'),
  https: getDefaultPort('https'),
};

export interface ServerAddress {
  readonly protocol: ServerProtocol;
  /** Canonical WHATWG `URL.protocol` (`http:` | `https:`). */
  readonly urlProtocol: `${ServerProtocol}:`;
  /** Paired WebSocket scheme (`ws` | `wss`). */
  readonly wsProtocol: WebSocketProtocol;
  /** True when the protocol uses TLS (`https`). */
  readonly isSecure: boolean;
  /** Canonical unbracketed hostname (`127.0.0.1`, `::1`, `acct.r2.cloudflarestorage.com`). */
  readonly hostname: string;
  /** Hostname formatted for URLs (`[::1]` for IPv6, otherwise `hostname`). */
  readonly urlHostname: string;
  /** Effective TCP port (`80`/`443` for default ports, or explicit port). */
  readonly port: number;
  /** Non-default port number, or `null` when using the protocol default port. */
  readonly explicitPort: number | null;
  /** Canonical WHATWG `URL.host` (`hostname` or `urlHostname:port`). */
  readonly host: string;
  /** Canonical WHATWG `URL.origin` (`protocol://host`). */
  readonly origin: string;
  readonly isLoopback: boolean;
  readonly isIpLiteral: boolean;
  readonly isIpv6: boolean;
}

export interface ServerBindConfig {
  readonly protocol: ServerProtocol;
  readonly hostname: string;
  readonly port: number;
  readonly allowNonLoopback: boolean;
  readonly isLoopback: boolean;
  /** Pre-bind address when port > 0; `null` for ephemeral port `0` until bound. */
  readonly address: ServerAddress | null;
}

export type ServerQueryValue = string | number | boolean | null | undefined;

// eslint-disable-next-line no-control-regex -- intentionally rejecting ASCII control chars in hostnames
const HOST_FORBIDDEN_RE = /[\s/?#@\x00-\x1f\x7f]/;
const IPV4_MAPPED_HEX_LOOPBACK_RE = /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/;

/** Normalizes a hostname (unbracketed, lowercased) and rejects embedded paths, ports, or control chars. */
export function normalizeHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) throw new TypeError('Hostname must be non-empty');
  if (HOST_FORBIDDEN_RE.test(trimmed)) {
    throw new TypeError(`Invalid hostname: ${JSON.stringify(raw)}`);
  }
  const hasBrackets = trimmed.startsWith('[') && trimmed.endsWith(']');
  if ((trimmed.startsWith('[') || trimmed.endsWith(']')) && !hasBrackets) {
    throw new TypeError(`Malformed bracketed hostname: ${JSON.stringify(raw)}`);
  }
  const stripped = hasBrackets ? trimmed.slice(1, -1) : trimmed;
  if (!stripped) throw new TypeError(`Invalid hostname: ${JSON.stringify(raw)}`);
  if (stripped.includes(':') && isIP(stripped) !== 6) {
    throw new TypeError(
      `Hostname must not include a port (use the separate port field): ${JSON.stringify(raw)}`,
    );
  }
  return stripped;
}

/** Formats a hostname for inclusion in a WHATWG URL authority (brackets IPv6 literals). */
export function formatUrlHostname(hostname: string): string {
  const normalized = normalizeHostname(hostname);
  return isIP(normalized) === 6 ? `[${normalized}]` : normalized;
}

/** Converts an internationalized hostname to ASCII punycode via `node:url` (`domainToASCII`). */
export function toAsciiHostname(hostname: string): string {
  const normalized = normalizeHostname(hostname);
  if (isIP(normalized) !== 0) return normalized;
  return domainToASCII(normalized) || normalized;
}

/** Converts a punycode hostname back to Unicode via `node:url` (`domainToUnicode`). */
export function toUnicodeHostname(hostname: string): string {
  const normalized = normalizeHostname(hostname);
  if (isIP(normalized) !== 0) return normalized;
  return domainToUnicode(normalized) || normalized;
}

/** True when `hostname` is an IPv4 or IPv6 literal (bracketed or unbracketed). */
export function isIpLiteralHostname(hostname: string | undefined | null): boolean {
  if (!hostname) return false;
  const stripped = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!stripped) return false;
  return isIP(stripped) !== 0;
}

/**
 * True only for loopback IP literals (`127.0.0.0/8`, `::1`, `::ffff:127.0.0.0/8`).
 * Intentionally does NOT match `'localhost'` — use `isLoopbackHostname` for bind checks.
 */
export function isLoopbackIpAddress(address: string | undefined | null): boolean {
  if (!address) return false;
  const normalized = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!normalized) return false;
  if (normalized === '::1') return true;
  if (isIP(normalized) === 4 && normalized.startsWith('127.')) return true;
  if (normalized.startsWith('::ffff:')) {
    const tail = normalized.slice('::ffff:'.length);
    if (isIP(tail) === 4 && tail.startsWith('127.')) return true;
    if (IPV4_MAPPED_HEX_LOOPBACK_RE.test(normalized)) return true;
  }
  return false;
}

/** True for `localhost` (case-insensitive, optional trailing dot) or any loopback IP literal. */
export function isLoopbackHostname(hostname: string | undefined | null): boolean {
  if (!hostname) return false;
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!normalized) return false;
  if (normalized === 'localhost') return true;
  return isLoopbackIpAddress(normalized);
}

/** Parses a TCP port number (`1..65535`, or `0..65535` when `allowZero: true`). */
export function parsePort(
  raw: number | string | undefined | null,
  options?: { allowZero?: boolean },
): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!/^\d+$/.test(trimmed)) return null;
    const numeric = Number(trimmed);
    const min = options?.allowZero ? 0 : 1;
    return Number.isInteger(numeric) && numeric >= min && numeric <= 65_535 ? numeric : null;
  }
  const min = options?.allowZero ? 0 : 1;
  return Number.isInteger(raw) && raw >= min && raw <= 65_535 ? raw : null;
}

/** Resolves a TCP port from an explicit value, returning `fallback` when absent or invalid. */
export function resolvePort(
  explicit: number | string | undefined | null,
  fallback: number,
  options?: { allowZero?: boolean },
): number {
  return parsePort(explicit, options) ?? fallback;
}

/** Resolves `Bun.serve`'s port precedence: explicit -> BUN_PORT -> PORT -> NODE_PORT -> 3000. */
export function resolveBunServePort(
  explicit?: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const direct = parsePort(explicit, { allowZero: true });
  if (direct !== null) return direct;
  for (const key of ['BUN_PORT', 'PORT', 'NODE_PORT'] as const) {
    const parsed = parsePort(env[key], { allowZero: true });
    if (parsed !== null) return parsed;
  }
  return 3000;
}

/** Throws if `hostname` is non-loopback unless `allowNonLoopback` is explicitly true. */
export function assertBindHostAllowed(
  hostname: string,
  allowNonLoopback: boolean,
  label = 'server',
): void {
  if (!isLoopbackHostname(hostname) && !allowNonLoopback) {
    throw new Error(
      `Refusing to bind ${label} to non-loopback host "${hostname}". Bind to 127.0.0.1 and front with a named Cloudflare Tunnel + Access.`,
    );
  }
}

function finalizeServerAddress(
  protocol: ServerProtocol,
  hostname: string,
  explicitPort: number | null,
): ServerAddress {
  const ipVersion = isIP(hostname);
  const isIpv6 = ipVersion === 6;
  const isIpLiteral = ipVersion !== 0;
  const urlHostname = isIpv6 ? `[${hostname}]` : hostname;
  const url = new URL(`${protocol}://${urlHostname}`);
  if (explicitPort !== null) {
    url.port = String(explicitPort);
  }
  const normalizedExplicitPort = url.port ? Number(url.port) : null;
  const effectivePort = normalizedExplicitPort ?? DEFAULT_PORTS[protocol];
  return {
    protocol,
    urlProtocol: `${protocol}:`,
    wsProtocol: toWebSocketProtocol(protocol),
    isSecure: isSecureProtocol(protocol),
    hostname,
    urlHostname,
    port: effectivePort,
    explicitPort: normalizedExplicitPort,
    host: url.host,
    origin: url.origin,
    isLoopback: isLoopbackHostname(hostname),
    isIpLiteral,
    isIpv6,
  };
}

/** Builds a canonical `ServerAddress` strictly from separate protocol, hostname, and port fields. */
export function buildServerAddress(input: {
  protocol?: ServerProtocol;
  hostname: string;
  port?: number | string | null;
}): ServerAddress {
  const protocol: ServerProtocol = input.protocol ?? 'http';
  const hostname = normalizeHostname(input.hostname);
  let explicitPort: number | null = null;
  if (input.port !== undefined && input.port !== null && input.port !== '') {
    const parsed = parsePort(input.port, { allowZero: false });
    if (parsed === null) {
      throw new TypeError(`Invalid TCP port: ${JSON.stringify(input.port)}`);
    }
    explicitPort = parsed;
  }
  return finalizeServerAddress(protocol, hostname, explicitPort);
}

/** Parses an `http:` or `https:` URL into a separated `ServerAddress` using `URL.parse`. */
export function parseServerAddress(raw: string | URL): ServerAddress | null {
  const trimmed = raw instanceof URL ? raw.href : raw.trim();
  if (!trimmed) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed) return null;
  const protocol = parseHttpProtocol(parsed);
  if (!protocol) return null;
  let hostname: string;
  try {
    hostname = normalizeHostname(parsed.hostname);
  } catch {
    return null;
  }
  const explicitPort = parsed.port ? parsePort(parsed.port, { allowZero: false }) : null;
  return finalizeServerAddress(protocol, hostname, explicitPort);
}

/** Builds a canonical `ServerAddress` from a bound `Bun.Server` instance. */
export function serverAddressFromBunServer(
  server: Pick<Bun.Server<unknown>, 'url' | 'hostname' | 'port'>,
  fallback?: { protocol?: ServerProtocol; hostname?: string; port?: number },
): ServerAddress {
  const fromUrl = parseServerAddress(server.url);
  if (fromUrl) return fromUrl;
  const protocol: ServerProtocol = fallback?.protocol ?? 'http';
  const hostname = server.hostname || fallback?.hostname || '127.0.0.1';
  const port = server.port ?? fallback?.port ?? DEFAULT_PORTS[protocol];
  return buildServerAddress({ protocol, hostname, port });
}

/** Builds a `URL` from a canonical `ServerAddress`, optional pathname, and optional query params. */
export function buildServerUrl(
  address: ServerAddress,
  pathname?: string,
  query?: Readonly<Record<string, ServerQueryValue>>,
): URL {
  const url = new URL(address.origin);
  if (pathname !== undefined && pathname !== '') {
    url.pathname = pathname.startsWith('/') ? pathname : `/${pathname}`;
  }
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

/** Builds a WebSocket `URL` (`ws:` / `wss:`) paired to a canonical `ServerAddress`. */
export function buildWebSocketUrl(
  address: ServerAddress,
  pathname = '/ws',
  query?: Readonly<Record<string, ServerQueryValue>>,
): URL {
  const url = new URL(`${toWebSocketProtocol(address.protocol)}://${address.host}`);
  if (pathname) {
    url.pathname = pathname.startsWith('/') ? pathname : `/${pathname}`;
  }
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

/**
 * Builds a strict `URLPattern` bound to a canonical `ServerAddress` via `baseURL`.
 * Automatically escapes IPv6 colons (e.g. `[::1]` -> `[\:\:1]`), pins protocol/hostname/port,
 * and explicitly forbids embedded credentials (`username: ''`, `password: ''`).
 */
export function buildServerUrlPattern(
  address: ServerAddress,
  options?: {
    readonly pathname?: string;
    readonly search?: string;
    readonly hash?: string;
    readonly ignoreCase?: boolean;
  },
): URLPattern {
  return new URLPattern(
    {
      baseURL: address.origin,
      username: '',
      password: '',
      pathname: options?.pathname ?? '/*',
      ...(options?.search !== undefined ? { search: options.search } : {}),
      ...(options?.hash !== undefined ? { hash: options.hash } : {}),
    },
    options?.ignoreCase ? { ignoreCase: true } : undefined,
  );
}

/** Converts a `ServerAddress` (+ optional path/query) into Node `http`/`https` options via `node:url`. */
export function toNodeHttpOptions(
  address: ServerAddress,
  pathname?: string,
  query?: Readonly<Record<string, ServerQueryValue>>,
) {
  return urlToHttpOptions(buildServerUrl(address, pathname, query));
}

/**
 * Validates and normalizes an explicitly configured HTTP(S) CORS origin.
 * Returns `null` for empty values, wildcard `*`, `'null'`, non-http(s) URLs, or malformed input.
 */
export function normalizeAllowedOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === '*') return null;
  const parsed = URL.parse(trimmed);
  if (!parsed) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.origin === 'null') return null;
  return parsed.origin;
}

/** Resolves and validates `Bun.serve` bind properties (protocol, hostname, port, loopback policy). */
export function resolveServerBindConfig(input: {
  protocol?: ServerProtocol;
  hostname?: string;
  defaultHostname?: string;
  port?: number | string;
  defaultPort: number;
  allowZeroPort?: boolean;
  allowNonLoopback?: boolean;
  label?: string;
}): ServerBindConfig {
  const protocol: ServerProtocol = input.protocol ?? 'http';
  const rawHost = input.hostname?.trim() || input.defaultHostname?.trim() || '127.0.0.1';
  const hostname = normalizeHostname(rawHost);
  const allowZero = input.allowZeroPort === true;
  const rawPort = input.port ?? input.defaultPort;
  const parsedPort = parsePort(rawPort, { allowZero });
  if (parsedPort === null) {
    throw new Error(
      `Invalid ${input.label ?? 'server'} port "${String(rawPort)}". Expected an integer between ${allowZero ? 0 : 1} and 65535.`,
    );
  }
  const allowNonLoopback = input.allowNonLoopback === true;
  assertBindHostAllowed(hostname, allowNonLoopback, input.label ?? 'server');
  return {
    protocol,
    hostname,
    port: parsedPort,
    allowNonLoopback,
    isLoopback: isLoopbackHostname(hostname),
    address: parsedPort > 0 ? buildServerAddress({ protocol, hostname, port: parsedPort }) : null,
  };
}
