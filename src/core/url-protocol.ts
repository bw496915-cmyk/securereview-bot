/**
 * Canonical, zero-dependency URL scheme and HTTP transport protocol primitives.
 *
 * Leaf module: zero imports so the module graph keeps `dependencyCycles = 0`.
 */

export const HTTP_PROTOCOLS = ['http', 'https'] as const;
export type HttpProtocol = (typeof HTTP_PROTOCOLS)[number];

export const WS_PROTOCOLS = ['ws', 'wss'] as const;
export type WebSocketProtocol = (typeof WS_PROTOCOLS)[number];

export const NETWORK_PROTOCOLS = ['http', 'https', 'ws', 'wss'] as const;
export type NetworkProtocol = (typeof NETWORK_PROTOCOLS)[number];

export const STORAGE_PROTOCOLS = ['r2', 's3'] as const;
export type StorageProtocol = (typeof STORAGE_PROTOCOLS)[number];

export const LOCAL_PROTOCOLS = ['file'] as const;
export type LocalProtocol = (typeof LOCAL_PROTOCOLS)[number];

export const CANONICAL_PROTOCOLS = ['http', 'https', 'ws', 'wss', 'r2', 's3', 'file'] as const;
export type CanonicalProtocol = (typeof CANONICAL_PROTOCOLS)[number];

export const HTTP_TRANSPORT_VERSIONS = ['http/1.1', 'h2', 'h3'] as const;
export type HttpTransportVersion = (typeof HTTP_TRANSPORT_VERSIONS)[number];

export type ProtocolFamily = 'http' | 'websocket' | 'storage' | 'local';

export interface ProtocolSpec<P extends CanonicalProtocol = CanonicalProtocol> {
  readonly name: P;
  readonly urlProtocol: `${P}:`;
  readonly family: ProtocolFamily;
  readonly secure: boolean;
  readonly defaultPort: number | null;
  readonly hasAuthority: boolean;
}

export const PROTOCOL_SPECS = {
  http: {
    name: 'http',
    urlProtocol: 'http:',
    family: 'http',
    secure: false,
    defaultPort: 80,
    hasAuthority: true,
  },
  https: {
    name: 'https',
    urlProtocol: 'https:',
    family: 'http',
    secure: true,
    defaultPort: 443,
    hasAuthority: true,
  },
  ws: {
    name: 'ws',
    urlProtocol: 'ws:',
    family: 'websocket',
    secure: false,
    defaultPort: 80,
    hasAuthority: true,
  },
  wss: {
    name: 'wss',
    urlProtocol: 'wss:',
    family: 'websocket',
    secure: true,
    defaultPort: 443,
    hasAuthority: true,
  },
  r2: {
    name: 'r2',
    urlProtocol: 'r2:',
    family: 'storage',
    secure: false,
    defaultPort: null,
    hasAuthority: true,
  },
  s3: {
    name: 's3',
    urlProtocol: 's3:',
    family: 'storage',
    secure: false,
    defaultPort: null,
    hasAuthority: true,
  },
  file: {
    name: 'file',
    urlProtocol: 'file:',
    family: 'local',
    secure: false,
    defaultPort: null,
    hasAuthority: false,
  },
} as const satisfies Readonly<{ [P in CanonicalProtocol]: ProtocolSpec<P> }>;

const PROTOCOL_SCHEME_RE = /^[a-z][a-z0-9+.-]*$/;
const CANONICAL_SET: ReadonlySet<string> = new Set(CANONICAL_PROTOCOLS);

/** Normalizes a URL scheme (lowercase, no trailing `:`) and validates RFC 3986 syntax. */
export function normalizeProtocol(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const normalized = trimmed.endsWith(':') ? trimmed.slice(0, -1) : trimmed;
  if (!normalized || !PROTOCOL_SCHEME_RE.test(normalized)) {
    throw new TypeError(`Invalid URL protocol: ${JSON.stringify(raw)}`);
  }
  return normalized;
}

/** Converts a protocol name (e.g. `'https'` or `'https:'`) into canonical WHATWG `URL.protocol` form (`'https:'`). */
export function toUrlProtocol<P extends CanonicalProtocol>(protocol: P): `${P}:`;
export function toUrlProtocol(protocol: string): `${string}:`;
export function toUrlProtocol(protocol: string): `${string}:` {
  return `${normalizeProtocol(protocol)}:`;
}

function extractRawScheme(raw: string | URL | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof URL) {
    return raw.protocol.endsWith(':')
      ? raw.protocol.slice(0, -1).toLowerCase()
      : raw.protocol.toLowerCase();
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('://')) {
    const parsed = URL.parse(trimmed);
    if (!parsed) return null;
    return parsed.protocol.endsWith(':')
      ? parsed.protocol.slice(0, -1).toLowerCase()
      : parsed.protocol.toLowerCase();
  }
  try {
    return normalizeProtocol(trimmed);
  } catch {
    return null;
  }
}

/** Parses any canonical protocol from a `URL`, protocol name (`'https'` / `'https:'`), or full URL string. */
export function parseCanonicalProtocol(
  raw: string | URL | null | undefined,
): CanonicalProtocol | null {
  const scheme = extractRawScheme(raw);
  if (!scheme || !CANONICAL_SET.has(scheme)) return null;
  return scheme as CanonicalProtocol;
}

/** Parses an HTTP protocol (`http` | `https`), or returns `null`. */
export function parseHttpProtocol(raw: string | URL | null | undefined): HttpProtocol | null {
  const proto = parseCanonicalProtocol(raw);
  return proto === 'http' || proto === 'https' ? proto : null;
}

/** Parses a network protocol (`http` | `https` | `ws` | `wss`), or returns `null`. */
export function parseNetworkProtocol(raw: string | URL | null | undefined): NetworkProtocol | null {
  const proto = parseCanonicalProtocol(raw);
  return proto === 'http' || proto === 'https' || proto === 'ws' || proto === 'wss' ? proto : null;
}

/** Parses an object-storage protocol (`r2` | `s3`), or returns `null`. */
export function parseStorageProtocol(raw: string | URL | null | undefined): StorageProtocol | null {
  const proto = parseCanonicalProtocol(raw);
  return proto === 'r2' || proto === 's3' ? proto : null;
}

/** Requires a protocol to match one of `allowed`, throwing a descriptive `TypeError` otherwise. */
export function requireProtocol<P extends CanonicalProtocol>(
  raw: string | URL,
  allowed: readonly P[],
  label = 'URL',
): P {
  const proto = parseCanonicalProtocol(raw);
  if (proto !== null && (allowed as readonly CanonicalProtocol[]).includes(proto)) {
    return proto as P;
  }
  const expected = allowed.map((p) => `${p}:`).join(' or ');
  throw new TypeError(`Invalid ${label}: expected ${expected} protocol`);
}

/** Returns the static `ProtocolSpec` metadata for a canonical protocol. */
export function getProtocolSpec<P extends CanonicalProtocol>(
  protocol: P,
): (typeof PROTOCOL_SPECS)[P] {
  return PROTOCOL_SPECS[protocol];
}

/** Returns the default TCP port for a network protocol (`80` or `443`). */
export function getDefaultPort(protocol: NetworkProtocol): number {
  return PROTOCOL_SPECS[protocol].defaultPort;
}

/** True only for TLS-encrypted canonical protocols (`https` or `wss`). */
export function isSecureProtocol(raw: string | URL | null | undefined): boolean {
  const proto = parseCanonicalProtocol(raw);
  return proto !== null && PROTOCOL_SPECS[proto].secure;
}

/** Maps `http`/`ws` -> `'ws'` and `https`/`wss` -> `'wss'`. */
export function toWebSocketProtocol(protocol: HttpProtocol | WebSocketProtocol): WebSocketProtocol {
  return PROTOCOL_SPECS[protocol].secure ? 'wss' : 'ws';
}

/** Maps `ws`/`http` -> `'http'` and `wss`/`https` -> `'https'`. */
export function toHttpProtocol(protocol: HttpProtocol | WebSocketProtocol): HttpProtocol {
  return PROTOCOL_SPECS[protocol].secure ? 'https' : 'http';
}

export interface ResolvedHttpTransportProtocol {
  readonly protocol: HttpProtocol;
  readonly urlProtocol: 'http:' | 'https:';
  readonly wsProtocol: WebSocketProtocol;
  readonly transport: HttpTransportVersion;
  readonly secure: boolean;
}

/**
 * Validates and resolves `Bun.serve` HTTP transport protocol options (`tls`, `http2`, `http3`, `unix`).
 * Fails closed on invalid combinations (`unix` + TLS/H2/H3, or `http3` without TLS).
 */
export function resolveHttpTransportProtocol(input: {
  readonly tls?: boolean;
  readonly http2?: boolean;
  readonly http3?: boolean;
  readonly unix?: string;
}): ResolvedHttpTransportProtocol {
  const hasTls = input.tls === true;
  const http2 = input.http2 === true;
  const http3 = input.http3 === true;
  if (input.unix && (hasTls || http2 || http3)) {
    throw new Error(
      'Bun.serve Unix domain sockets cannot be combined with tls, http2, or http3 options',
    );
  }
  if (http3 && !hasTls) {
    throw new Error('Bun.serve HTTP/3 requires tls options');
  }
  const protocol: HttpProtocol = hasTls ? 'https' : 'http';
  const transport: HttpTransportVersion = http3 ? 'h3' : http2 ? 'h2' : 'http/1.1';
  return {
    protocol,
    urlProtocol: PROTOCOL_SPECS[protocol].urlProtocol,
    wsProtocol: toWebSocketProtocol(protocol),
    transport,
    secure: hasTls,
  };
}
