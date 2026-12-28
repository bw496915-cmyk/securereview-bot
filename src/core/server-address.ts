/**
 * Canonical server-address, hostname, port, loopback, origin, and `Bun.serve`
 * bind-property utilities.
 *
 * Leaf module: imports only `node:net` (`isIP`), `node:url`, and
 * `./url-protocol.ts` so the module graph keeps `dependencyCycles = 0`.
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

export type NetworkScope =
  | 'loopback'
  | 'lan_private'
  | 'cgnat'
  | 'link_local'
  | 'cloud_metadata'
  | 'unspecified'
  | 'multicast'
  | 'benchmarking'
  | 'documentation'
  | 'reserved'
  | 'internal_domain'
  | 'public';

export type IpEmbeddedFormat =
  | 'none'
  | 'ipv4_mapped'
  | 'ipv4_translated'
  | 'nat64_well_known'
  | 'nat64_local'
  | '6to4'
  | 'teredo'
  | 'ipv4_compatible';

export interface ClassifiedIpAddress {
  /** Canonical normalized IP string (e.g. `127.0.0.1`, `::1`, `::ffff:7f00:1`). */
  readonly canonical: string;
  readonly family: 4 | 6;
  readonly scope: NetworkScope;
  /** True only for globally routable public unicast (`scope === 'public'`). */
  readonly isGloballyReachable: boolean;
  /**
   * True when the address must be blocked by SSRF / egress guards (loopback, LAN/ULA,
   * CGNAT, link-local, cloud metadata, unspecified, multicast, benchmarking, reserved,
   * or tunneled/embedded non-public IPv4). Excludes RFC 5737/3849 documentation examples.
   */
  readonly isBlockedForEgress: boolean;
  readonly embeddedFormat: IpEmbeddedFormat;
  /** Decoded embedded IPv4 dotted-quad when IPv6 carries an embedded IPv4 address. */
  readonly embeddedIpv4: string | null;
  /** Optional IPv6 zone identifier stripped during parsing (e.g. `eth0` from `fe80::1%eth0`). */
  readonly zoneId: string | null;
}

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
  readonly networkScope: NetworkScope;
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
const HOST_FORBIDDEN_RE = /[\s/?#@%\x00-\x1f\x7f]/;
const IPV4_OBFUSCATED_CANDIDATE_RE = /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}\.?$/;

const CLOUD_METADATA_HOSTNAMES: ReadonlySet<string> = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

const LAN_PRIVATE_DOMAIN_SUFFIXES = ['.local', '.lan', '.home.arpa'] as const;
const INTERNAL_DOMAIN_SUFFIXES = ['.internal', '.localdomain', '.corp', '.intranet'] as const;

function parseStrictDottedIpv4(raw: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    !Number.isInteger(c) ||
    !Number.isInteger(d) ||
    a > 255 ||
    b > 255 ||
    c > 255 ||
    d > 255
  ) {
    return null;
  }
  return [a, b, c, d];
}

function parseIpv4Canonical(
  raw: string,
): { octets: [number, number, number, number]; canonical: string } | null {
  if (isIP(raw) === 4) {
    const octets = parseStrictDottedIpv4(raw);
    if (octets) return { octets, canonical: octets.join('.') };
  }
  // Canonicalize WHATWG IPv4 shorthand, octal, hex, and 32-bit integer literals
  // (e.g. `127.1`, `0177.0.0.1`, `0x7f000001`, `2130706433`, `2852039166`).
  if (!IPV4_OBFUSCATED_CANDIDATE_RE.test(raw)) return null;
  const parsed = URL.parse(`http://${raw}`);
  if (!parsed || isIP(parsed.hostname) !== 4) return null;
  const octets = parseStrictDottedIpv4(parsed.hostname);
  if (!octets) return null;
  return { octets, canonical: octets.join('.') };
}

function parseIpv6Groups(raw: string): number[] | null {
  let s = raw;
  if (!s.includes(':')) return null;
  const v4tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (v4tail) {
    const v4 = parseStrictDottedIpv4(v4tail[1]!);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = s.slice(0, -v4tail[1]!.length) + hi + ':' + lo;
  }
  if (s.split('::').length > 2) return null;
  const hasDouble = s.includes('::');
  const [leftRaw, rightRaw] = hasDouble ? s.split('::') : [s, ''];
  if (leftRaw === undefined || rightRaw === undefined) return null;
  const left = leftRaw ? leftRaw.split(':') : [];
  const right = rightRaw ? rightRaw.split(':') : [];
  if (left.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  if (right.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const total = left.length + right.length;
  if (hasDouble ? total > 7 : total !== 8) return null;
  const groups = [
    ...left.map((g) => Number.parseInt(g, 16)),
    ...Array.from({ length: 8 - total }, () => 0),
    ...right.map((g) => Number.parseInt(g, 16)),
  ];
  return groups.length === 8 ? groups : null;
}

function embeddedIpv4FromGroups(
  g: readonly number[],
  offset: number,
  xorMask = 0,
): [number, number, number, number] {
  const hi = (g[offset] ?? 0) ^ xorMask;
  const lo = (g[offset + 1] ?? 0) ^ xorMask;
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

function classifyIpv4Octets(a: number, b: number, c: number, d: number): NetworkScope {
  if (a === 0) return 'unspecified'; // 0.0.0.0/8 "this network" (RFC 1122 / 6890)
  if (a === 127) return 'loopback'; // 127.0.0.0/8 (RFC 1122)
  // Cloud metadata endpoints (checked before link-local and CGNAT so metadata is distinguished):
  // - 169.254.169.254 (AWS/GCP/Azure/DO/Oracle IMDS)
  // - 169.254.170.2 (AWS ECS task metadata), 169.254.169.253 (AWS DNS), 169.254.169.123 (AWS Time)
  // - 100.100.100.200 (Alibaba Cloud ECS metadata)
  if (
    (a === 169 &&
      b === 254 &&
      ((c === 169 && (d === 254 || d === 253 || d === 123)) || (c === 170 && d === 2))) ||
    (a === 100 && b === 100 && c === 100 && d === 200)
  ) {
    return 'cloud_metadata';
  }
  if (a === 10) return 'lan_private'; // 10.0.0.0/8 (RFC 1918)
  if (a === 172 && b >= 16 && b <= 31) return 'lan_private'; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 168) return 'lan_private'; // 192.168.0.0/16 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat'; // 100.64.0.0/10 (RFC 6598 / Tailscale)
  if (a === 169 && b === 254) return 'link_local'; // 169.254.0.0/16 (RFC 3927)
  if (a === 198 && (b === 18 || b === 19)) return 'benchmarking'; // 198.18.0.0/15 (RFC 2544)
  // RFC 5737 documentation ranges:
  if (
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  ) {
    return 'documentation';
  }
  if (a === 192 && b === 0 && c === 0) return 'reserved'; // 192.0.0.0/24 IETF protocol assignments (RFC 6890)
  if (a === 192 && b === 88 && c === 99) return 'reserved'; // 192.88.99.0/24 deprecated 6to4 relay (RFC 7526)
  if (a >= 224 && a <= 239) return 'multicast'; // 224.0.0.0/4 (RFC 5771)
  if (a >= 240) return 'reserved'; // 240.0.0.0/4 reserved + 255.255.255.255 broadcast
  return 'public';
}

function isEgressBlockedScope(scope: NetworkScope, blockDocumentation = false): boolean {
  if (scope === 'public') return false;
  if (scope === 'documentation') return blockDocumentation;
  return true;
}

function canonicalizeIpv6String(rawWithoutZone: string): string {
  const parsed = URL.parse(`http://[${rawWithoutZone}]`);
  if (!parsed) return rawWithoutZone;
  return parsed.hostname.replace(/^\[|\]$/g, '');
}

/**
 * Classifies any IPv4 or IPv6 address (including RFC 6890 special ranges, cloud metadata,
 * CGNAT/Tailscale, obfuscated IPv4 literals, IPv6 zone IDs, and embedded IPv4 tunnels:
 * IPv4-mapped, IPv4-translated, NAT64 well-known & local-use, 6to4, Teredo, IPv4-compatible).
 * Returns `null` when the input is not an IP address literal.
 */
export function classifyIpAddress(
  rawAddress: string | undefined | null,
): ClassifiedIpAddress | null {
  if (!rawAddress) return null;
  let stripped = rawAddress.trim().toLowerCase();
  if (!stripped) return null;
  const hasBrackets = stripped.startsWith('[') && stripped.endsWith(']');
  if ((stripped.startsWith('[') || stripped.endsWith(']')) && !hasBrackets) return null;
  if (hasBrackets) stripped = stripped.slice(1, -1);
  if (!stripped) return null;

  let zoneId: string | null = null;
  const zoneIdx = stripped.indexOf('%');
  if (zoneIdx >= 0) {
    // Reject empty zone ID or zone IDs on non-IPv6 inputs.
    if (!stripped.includes(':')) return null;
    const rawZone = stripped.slice(zoneIdx + 1);
    if (!rawZone) return null;
    zoneId = rawZone.startsWith('25') && rawZone.length > 2 ? rawZone.slice(2) : rawZone;
    stripped = stripped.slice(0, zoneIdx);
  }

  if (!stripped.includes(':')) {
    const v4 = parseIpv4Canonical(stripped);
    if (!v4) return null;
    const scope = classifyIpv4Octets(v4.octets[0], v4.octets[1], v4.octets[2], v4.octets[3]);
    return {
      canonical: v4.canonical,
      family: 4,
      scope,
      isGloballyReachable: scope === 'public',
      isBlockedForEgress: isEgressBlockedScope(scope),
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId: null,
    };
  }

  const g = parseIpv6Groups(stripped);
  if (!g) return null;
  const canonical = canonicalizeIpv6String(stripped);

  // :: (unspecified)
  if (g.every((x) => x === 0)) {
    return {
      canonical,
      family: 6,
      scope: 'unspecified',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // ::1 (loopback)
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) {
    return {
      canonical,
      family: 6,
      scope: 'loopback',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // IPv4-mapped ::ffff:0:0/96 (RFC 4291) — classify by embedded IPv4.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const v4 = embeddedIpv4FromGroups(g, 6);
    const scope = classifyIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
    return {
      canonical,
      family: 6,
      scope,
      isGloballyReachable: scope === 'public',
      isBlockedForEgress: isEgressBlockedScope(scope),
      embeddedFormat: 'ipv4_mapped',
      embeddedIpv4: v4.join('.'),
      zoneId,
    };
  }
  // IPv4-translated ::ffff:0:0:0/96 (RFC 2765 SIIT) — non-globally-reachable; surface embedded scope.
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) {
    const v4 = embeddedIpv4FromGroups(g, 6);
    const embeddedScope = classifyIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
    const scope: NetworkScope = embeddedScope === 'public' ? 'reserved' : embeddedScope;
    return {
      canonical,
      family: 6,
      scope,
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'ipv4_translated',
      embeddedIpv4: v4.join('.'),
      zoneId,
    };
  }
  // Deprecated IPv4-compatible ::/96 (RFC 4291) — always blocked for egress.
  if (g.slice(0, 6).every((x) => x === 0)) {
    const v4 = embeddedIpv4FromGroups(g, 6);
    const embeddedScope = classifyIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
    const scope: NetworkScope = embeddedScope === 'public' ? 'reserved' : embeddedScope;
    return {
      canonical,
      family: 6,
      scope,
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'ipv4_compatible',
      embeddedIpv4: v4.join('.'),
      zoneId,
    };
  }
  // NAT64 Well-Known Prefix 64:ff9b::/96 (RFC 6052).
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    const v4 = embeddedIpv4FromGroups(g, 6);
    const scope = classifyIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
    return {
      canonical,
      family: 6,
      scope,
      isGloballyReachable: scope === 'public',
      isBlockedForEgress: isEgressBlockedScope(scope),
      embeddedFormat: 'nat64_well_known',
      embeddedIpv4: v4.join('.'),
      zoneId,
    };
  }
  // NAT64 Local-Use Prefix 64:ff9b:1::/48 (RFC 8215) — never globally reachable.
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) {
    const v4 = embeddedIpv4FromGroups(g, 6);
    const embeddedScope = classifyIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
    const scope: NetworkScope = embeddedScope === 'public' ? 'reserved' : embeddedScope;
    return {
      canonical,
      family: 6,
      scope,
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'nat64_local',
      embeddedIpv4: v4.join('.'),
      zoneId,
    };
  }
  // Teredo 2001:0000::/32 (RFC 4380) — client IPv4 is XORed with 0xffff in groups 6-7.
  if (g[0] === 0x2001 && g[1] === 0x0000) {
    const clientV4 = embeddedIpv4FromGroups(g, 6, 0xffff);
    const serverV4 = embeddedIpv4FromGroups(g, 2);
    const clientScope = classifyIpv4Octets(clientV4[0], clientV4[1], clientV4[2], clientV4[3]);
    const serverScope = classifyIpv4Octets(serverV4[0], serverV4[1], serverV4[2], serverV4[3]);
    const scope: NetworkScope =
      clientScope !== 'public' ? clientScope : serverScope !== 'public' ? serverScope : 'reserved';
    return {
      canonical,
      family: 6,
      scope,
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'teredo',
      embeddedIpv4: clientV4.join('.'),
      zoneId,
    };
  }
  // 6to4 2002::/16 (RFC 3056 / deprecated RFC 7526) — embeds IPv4 in groups 1-2.
  if (g[0] === 0x2002) {
    const v4 = embeddedIpv4FromGroups(g, 1);
    const embeddedScope = classifyIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
    const scope: NetworkScope = embeddedScope === 'public' ? 'reserved' : embeddedScope;
    return {
      canonical,
      family: 6,
      scope,
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: '6to4',
      embeddedIpv4: v4.join('.'),
      zoneId,
    };
  }
  // AWS IPv6 IMDSv2 endpoint fd00:ec2::254 (checked before fc00::/7 ULA).
  if (
    g[0] === 0xfd00 &&
    g[1] === 0x0ec2 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0 &&
    g[6] === 0 &&
    g[7] === 0x0254
  ) {
    return {
      canonical,
      family: 6,
      scope: 'cloud_metadata',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // Discard-Only 100::/64 (RFC 6666).
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
    return {
      canonical,
      family: 6,
      scope: 'reserved',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // Benchmarking 2001:2::/48 (RFC 5180).
  if (g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0) {
    return {
      canonical,
      family: 6,
      scope: 'benchmarking',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // Documentation 2001:db8::/32 (RFC 3849).
  if (g[0] === 0x2001 && g[1] === 0x0db8) {
    return {
      canonical,
      family: 6,
      scope: 'documentation',
      isGloballyReachable: false,
      isBlockedForEgress: false,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // IETF Protocol Assignments 2001::/23 (RFC 6890, incl. ORCHID 2001:10::/28 & ORCHIDv2 2001:20::/28).
  if (g[0] === 0x2001 && (g[1]! & 0xfe00) === 0x0000) {
    return {
      canonical,
      family: 6,
      scope: 'reserved',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // Unique Local fc00::/7 (RFC 4193).
  if ((g[0]! & 0xfe00) === 0xfc00) {
    return {
      canonical,
      family: 6,
      scope: 'lan_private',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // Link-Local fe80::/10 (RFC 4291).
  if ((g[0]! & 0xffc0) === 0xfe80) {
    return {
      canonical,
      family: 6,
      scope: 'link_local',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // Deprecated Site-Local fec0::/10 (RFC 3879).
  if ((g[0]! & 0xffc0) === 0xfec0) {
    return {
      canonical,
      family: 6,
      scope: 'reserved',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }
  // Multicast ff00::/8 (RFC 4291).
  if ((g[0]! & 0xff00) === 0xff00) {
    return {
      canonical,
      family: 6,
      scope: 'multicast',
      isGloballyReachable: false,
      isBlockedForEgress: true,
      embeddedFormat: 'none',
      embeddedIpv4: null,
      zoneId,
    };
  }

  return {
    canonical,
    family: 6,
    scope: 'public',
    isGloballyReachable: true,
    isBlockedForEgress: false,
    embeddedFormat: 'none',
    embeddedIpv4: null,
    zoneId,
  };
}

/**
 * Classifies a hostname or IP literal into its `NetworkScope`, handling trailing DNS dots,
 * bracketed IPv6, obfuscated IPv4 literals, cloud metadata names, and internal suffixes.
 */
export function classifyHostnameNetworkScope(hostname: string | undefined | null): NetworkScope {
  if (!hostname) return 'reserved';
  const raw = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!raw) return 'reserved';
  const stripped = raw.replace(/\.+$/, '');
  if (!stripped) return 'reserved';

  const ip = classifyIpAddress(stripped);
  if (ip) return ip.scope;
  // Malformed IPv6-looking input fails closed as reserved.
  if (stripped.includes(':')) return 'reserved';

  if (stripped === 'localhost' || stripped.endsWith('.localhost')) return 'loopback';
  if (CLOUD_METADATA_HOSTNAMES.has(stripped)) return 'cloud_metadata';
  if (LAN_PRIVATE_DOMAIN_SUFFIXES.some((suffix) => stripped.endsWith(suffix))) {
    return 'lan_private';
  }
  if (INTERNAL_DOMAIN_SUFFIXES.some((suffix) => stripped.endsWith(suffix))) {
    return 'internal_domain';
  }
  return 'public';
}

/**
 * CIDR- and tunnel-accurate SSRF egress check for IP addresses.
 * Handles RFC 6890 ranges, cloud metadata, obfuscated IPv4, IPv6 zone IDs, and
 * embedded IPv4 tunnels (IPv4-mapped, IPv4-translated, NAT64, 6to4, Teredo).
 * Malformed IPv6-looking input fails closed (`true`).
 */
export function isPrivateOrSpecialIpAddress(
  rawAddress: string,
  options?: { readonly blockDocumentation?: boolean },
): boolean {
  const trimmed = rawAddress
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!trimmed) return false;
  const classified = classifyIpAddress(trimmed);
  if (classified) {
    return (
      isEgressBlockedScope(classified.scope, options?.blockDocumentation === true) ||
      classified.isBlockedForEgress
    );
  }
  // Fail closed on malformed IPv6-looking inputs (e.g. `2001::1::2`).
  return trimmed.includes(':');
}

/** True when `hostname` (DNS name or IP literal, with or without trailing dot) is blocked for public egress. */
export function isBlockedEgressHost(
  hostname: string,
  options?: { readonly blockDocumentation?: boolean },
): boolean {
  const trimmed = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!trimmed) return true;
  const ip = classifyIpAddress(trimmed);
  if (ip) {
    return (
      ip.isBlockedForEgress ||
      (options?.blockDocumentation === true && ip.scope === 'documentation')
    );
  }
  if (trimmed.includes(':')) return true;
  const scope = classifyHostnameNetworkScope(trimmed);
  return isEgressBlockedScope(scope, options?.blockDocumentation === true);
}

/**
 * Canonicalizes a client IP for rate-limit bucketing: unwraps IPv4-mapped IPv6 to its
 * dotted-quad IPv4 form and normalizes IPv6 compression so formatting variants cannot evade
 * rate limits. Returns `null` for non-IP inputs.
 */
export function canonicalizeClientIp(rawAddress: string | undefined | null): string | null {
  const classified = classifyIpAddress(rawAddress);
  if (!classified) return null;
  if (classified.embeddedFormat === 'ipv4_mapped' && classified.embeddedIpv4) {
    return classified.embeddedIpv4;
  }
  return classified.canonical;
}

/**
 * Extracts and canonicalizes a client IP from a proxy forwarding header (`cf-connecting-ip`
 * or `x-forwarded-for`). Rejects non-IP / control-char garbage tokens.
 * - `strategy: 'rightmost'` (default for `x-forwarded-for` behind a single trusted proxy)
 *   picks the rightmost valid IP so attacker-prepended leftmost entries cannot spoof rate limits.
 * - `strategy: 'leftmost'` picks the first valid IP (for proxies that strip/rewrite the chain).
 */
export function extractForwardedClientIp(
  rawHeader: string | null | undefined,
  options?: { readonly strategy?: 'rightmost' | 'leftmost'; readonly singleValue?: boolean },
): string | null {
  if (!rawHeader) return null;
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;
  if (options?.singleValue) {
    return canonicalizeClientIp(trimmed);
  }
  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  if (options?.strategy === 'leftmost') {
    for (const part of parts) {
      const canonical = canonicalizeClientIp(part);
      if (canonical) return canonical;
    }
    return null;
  }
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const canonical = canonicalizeClientIp(parts[i]);
    if (canonical) return canonical;
  }
  return null;
}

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
 * True only for native loopback TCP peer IP literals (`127.0.0.0/8`, `::1`, `::ffff:127.0.0.0/8`).
 * Intentionally excludes `'localhost'` (use `isLoopbackHostname` for bind checks) and tunneled
 * IPv6 formats (Teredo/6to4/NAT64/IPv4-translated) or zone-scoped inputs so trust checks fail closed.
 */
export function isLoopbackIpAddress(address: string | undefined | null): boolean {
  const classified = classifyIpAddress(address);
  if (!classified || classified.zoneId !== null) return false;
  if (classified.embeddedFormat !== 'none' && classified.embeddedFormat !== 'ipv4_mapped') {
    return false;
  }
  return classified.scope === 'loopback';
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
  const inputHost = isIP(hostname) === 6 ? `[${hostname}]` : hostname;
  const url = new URL(`${protocol}://${inputHost}`);
  if (explicitPort !== null) {
    url.port = String(explicitPort);
  }
  const urlHostname = url.hostname;
  const canonicalHostname =
    urlHostname.startsWith('[') && urlHostname.endsWith(']')
      ? urlHostname.slice(1, -1)
      : urlHostname;
  const ipVersion = isIP(canonicalHostname);
  const isIpv6 = ipVersion === 6;
  const isIpLiteral = ipVersion !== 0;
  const normalizedExplicitPort = url.port ? Number(url.port) : null;
  const effectivePort = normalizedExplicitPort ?? DEFAULT_PORTS[protocol];
  return {
    protocol,
    urlProtocol: `${protocol}:`,
    wsProtocol: toWebSocketProtocol(protocol),
    isSecure: isSecureProtocol(protocol),
    hostname: canonicalHostname,
    urlHostname,
    port: effectivePort,
    explicitPort: normalizedExplicitPort,
    host: url.host,
    origin: url.origin,
    isLoopback: isLoopbackHostname(canonicalHostname),
    isIpLiteral,
    isIpv6,
    networkScope: classifyHostnameNetworkScope(canonicalHostname),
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
