import { mkdir } from 'node:fs/promises';
import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';

import * as BunDns from '@effect/platform-bun/BunDns';
import * as Effect from 'effect/Effect';
import * as Dns from 'effect/net/Dns';

import { isFantasy402Host, isFantasy402LivePaused } from '../audit/fantasy402.ts';
import { parseRetryAfterMs, UpstreamRateLimitError } from '../core/api-rate-limit.ts';
import { isPlainRecord as isRecord } from '../core/coerce.ts';
import {
  buildQueryParams,
  buildRemoteTlsFetchOptions,
  isCloudflareAccessRedirectUrl,
} from '../core/remote-url.ts';
import { isLiveNetworkAllowed } from '../tools/live-network-policy.ts';
import { callBookdeskOpsTool, callMcpTool, extractMcpText } from './client.ts';
import { findMcpServer, requireMcpServer } from './registry.ts';
import type { McpEnv } from './types.ts';

function strOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

export interface CloudflareInventoryDnsRecord {
  zone: string;
  type: string;
  name: string;
  content: string;
  proxied?: boolean;
}

export interface CloudflareInventoryTunnel {
  id: string;
  name: string;
  status: string;
  ingress: Array<{
    hostname?: string;
    service: string;
    audTag?: string | string[];
    accessRequired?: boolean;
  }>;
}

export interface CloudflareInventoryAccessApp {
  id?: string;
  name: string;
  domain?: string;
  type?: string;
  aud?: string;
  policies: Array<{ name?: string; decision: string }>;
}

export interface CloudflareInventory {
  fetchedAt: string;
  source: string;
  accountId?: string;
  zones: Array<{ id: string; name: string; status: string }>;
  dnsRecords: CloudflareInventoryDnsRecord[];
  workerDomains: Array<{ hostname: string; service: string }>;
  tunnels: CloudflareInventoryTunnel[];
  accessApps: CloudflareInventoryAccessApp[];
  pagesProjects: Array<{ name: string; subdomain: string; domains: string[] }>;
  /** Sub-endpoints that failed while building this inventory (empty sections are not authoritative). */
  warnings?: string[];
}

export interface ConnectionFinding {
  id: string;
  category: 'dns' | 'cname' | 'tunnel' | 'access' | 'http' | 'mcp' | 'r2';
  severity: 'critical' | 'high' | 'medium' | 'info';
  domain: string;
  title: string;
  detail: string;
  recommendation: string;
}

export interface HostProbeResult {
  host: string;
  url: string;
  dnsOk: boolean;
  httpStatus: number | null;
  cfAccess: boolean;
  authChallenge: boolean;
  rateLimited?: boolean;
  latencyMs: number;
  error?: string;
}

export interface ConnectionAuditSummary {
  generatedAt: string;
  durationMs: number;
  inventorySource: string;
  hostsProbed: number;
  dnsOkCount: number;
  cfAccessProtectedCount: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  infoCount: number;
  zonesChecked: number;
  tunnelsChecked: number;
  accessAppsChecked: number;
  workerDomainsChecked: number;
  dnsRecordCount: number;
  r2SlaSummary?: { fresh: number; stale: number; missing: number };
}

export interface ConnectionAuditReport {
  summary: ConnectionAuditSummary;
  findings: ConnectionFinding[];
  hostProbes: HostProbeResult[];
}

export interface ProbeTarget {
  host: string;
  url?: string;
  expectedPublic?: boolean;
}

const OPS_HOST_PREFIX_RE =
  /^(dashboard|ops|desk|mcp|admin|api|portal|feeds|ticker|ticks|doc-proxy|staging)(?:[.-]|$)/i;

export const DEFAULT_CONNECTION_PROBE_TARGETS: readonly ProbeTarget[] = [
  { host: 'fantasy402.com', expectedPublic: true },
  { host: 'plive.sportswidgets.pro', expectedPublic: true },
  { host: 'ppm.sportswidgets.pro', expectedPublic: true },
  { host: 'bookdeskops.com', expectedPublic: true },
  { host: 'www.bookdeskops.com', expectedPublic: true },
  { host: 'mcp.bookdeskops.com', url: 'https://mcp.bookdeskops.com/mcp' },
  { host: 'mcp-portal.bookdeskops.com', url: 'https://mcp-portal.bookdeskops.com/mcp' },
  { host: 'dashboard.bookdeskops.com' },
  { host: 'desk.bookdeskops.com', url: 'https://desk.bookdeskops.com/health' },
  { host: 'desk-ws.bookdeskops.com', url: 'https://desk-ws.bookdeskops.com/readyz' },
  { host: 'ticker.bookdeskops.com', url: 'https://ticker.bookdeskops.com/status' },
  { host: 'feeds.bookdeskops.com' },
  { host: 'app.bookdeskops.com' },
  { host: 'ops.bookdeskops.com' },
  { host: 'api.bookdeskops.com' },
  { host: 'staging.bookdeskops.com' },
];

export const DEFAULT_CORS_ORIGIN_HOSTS: readonly string[] = [
  'app.bookdeskops.com',
  'ops.bookdeskops.com',
  'staging.bookdeskops.com',
  'bookdeskops.com',
  'www.bookdeskops.com',
];

const CLOUDFLARE_AUDIT_META = import.meta as { dir?: string; dirname?: string; url?: string };
const CLOUDFLARE_AUDIT_DIR =
  CLOUDFLARE_AUDIT_META.dir ??
  CLOUDFLARE_AUDIT_META.dirname ??
  (CLOUDFLARE_AUDIT_META.url
    ? dirname(Bun.fileURLToPath(CLOUDFLARE_AUDIT_META.url))
    : process.cwd());

export const DEFAULT_CACHED_INVENTORY_PATH = resolve(
  CLOUDFLARE_AUDIT_DIR,
  '..',
  '..',
  'data',
  'cloudflare-inventory.json',
);

export function defaultConnectionAuditReportPath(outDir: string): string {
  return resolve(outDir, 'cloudflare_connection_audit.json');
}

function normHost(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]!
    .split(':')[0]!
    .replace(/\.$/, '');
}

function hostInZones(host: string, zoneNames: readonly string[]): string | null {
  let best: string | null = null;
  for (const z of zoneNames) {
    if ((host === z || host.endsWith('.' + z)) && (!best || z.length > best.length)) best = z;
  }
  return best;
}

export type DnsLookup = (hostname: string) => Promise<readonly unknown[]>;

const BUN_DNS_LAYER = BunDns.layer;

/**
 * Resolves a hostname through Effect's BunDns service (`Bun.dns.lookup`
 * system backend). IP literals resolve to themselves because Effect's
 * `Dns.lookup` rejects them as `BadName`, matching direct `Bun.dns.lookup`.
 */
export function lookupHostWithBunDns(hostname: string): Promise<readonly unknown[]> {
  const bare =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (isIP(bare) !== 0) return Promise.resolve([hostname]);
  return Effect.runPromise(
    Effect.gen(function* () {
      const dns = yield* Dns.Dns;
      return yield* dns.lookup(hostname);
    }).pipe(Effect.provide(BUN_DNS_LAYER)),
  );
}

export async function probeConnectionHost(
  target: ProbeTarget,
  options: { fetch?: typeof fetch; timeoutMs?: number; dnsLookup?: DnsLookup; env?: McpEnv } = {},
): Promise<HostProbeResult> {
  const started = Date.now();
  const url = target.url ?? `https://${target.host}/`;
  const env = options.env ?? process.env;
  if (!isLiveNetworkAllowed(env)) {
    return {
      host: target.host,
      url,
      dnsOk: false,
      httpStatus: null,
      cfAccess: false,
      authChallenge: false,
      latencyMs: 0,
      error:
        '[PAUSED] Live network probes are disabled by default (set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in)',
    };
  }
  if (
    isFantasy402LivePaused(env) &&
    (isFantasy402Host(target.host, env) || isFantasy402Host(url, env))
  ) {
    return {
      host: target.host,
      url,
      dnsOk: true,
      httpStatus: null,
      cfAccess: false,
      authChallenge: false,
      latencyMs: 0,
      error: '[PAUSED] Fantasy402 probing paused (set FANTASY402_ALLOW_LIVE=1 to re-enable)',
    };
  }
  const lookup: DnsLookup = options.dnsLookup ?? lookupHostWithBunDns;
  const dnsOk = await lookup(target.host).then(
    (records) => records.length > 0,
    () => false,
  );
  if (!dnsOk) {
    return {
      host: target.host,
      url,
      dnsOk: false,
      httpStatus: null,
      cfAccess: false,
      authChallenge: false,
      latencyMs: Date.now() - started,
      error: 'DNS lookup failed (NXDOMAIN / unresolvable)',
    };
  }
  const fetchImpl = options.fetch ?? fetch;
  try {
    const method = url.includes('/mcp') ? 'POST' : 'GET';
    const res = await fetchImpl(url, {
      method,
      headers:
        method === 'POST'
          ? {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            }
          : { accept: 'application/json, text/html;q=0.8' },
      body:
        method === 'POST'
          ? JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'initialize',
              params: {
                protocolVersion: '2025-03-26',
                capabilities: {},
                clientInfo: { name: 'connection-audit', version: '1' },
              },
            })
          : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
      ...buildRemoteTlsFetchOptions(url, { serverName: target.host }),
    });
    const location = res.headers.get('location') ?? '';
    const wwwAuth = res.headers.get('www-authenticate') ?? '';
    const cfAccess =
      isCloudflareAccessRedirectUrl(location, url) ||
      wwwAuth.toLowerCase().startsWith('cloudflare-access');
    const authChallenge = res.status === 401 && wwwAuth.toLowerCase().startsWith('bearer');
    const rateLimited = res.status === 429;
    // Drain body without keeping large payloads.
    await res.body?.cancel().catch(() => {});
    return {
      host: target.host,
      url,
      dnsOk: true,
      httpStatus: res.status,
      cfAccess,
      authChallenge,
      ...(rateLimited ? { rateLimited: true } : {}),
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      host: target.host,
      url,
      dnsOk: true,
      httpStatus: null,
      cfAccess: false,
      authChallenge: false,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface AnalyzeConnectionsInput {
  inventory?: CloudflareInventory | null;
  probes?: readonly HostProbeResult[];
  corsOriginHosts?: readonly string[];
  extraMissingDnsHosts?: readonly string[];
}

export function analyzeCloudflareConnections(input: AnalyzeConnectionsInput): ConnectionFinding[] {
  const inventory = input.inventory ?? null;
  const probes = input.probes ?? [];
  const findings = new Map<string, ConnectionFinding>();
  const severityRank = { info: 0, medium: 1, high: 2, critical: 3 };

  const push = (f: ConnectionFinding): void => {
    const existing = findings.get(f.id);
    if (!existing || severityRank[f.severity] > severityRank[existing.severity]) {
      findings.set(f.id, f);
    }
  };

  const zoneNames = (inventory?.zones ?? []).map((z) => z.name.toLowerCase());
  const dnsByName = new Map<string, CloudflareInventoryDnsRecord[]>();
  for (const r of inventory?.dnsRecords ?? []) {
    const name = r.name.toLowerCase().replace(/\.$/, '');
    const arr = dnsByName.get(name) ?? [];
    arr.push(r);
    dnsByName.set(name, arr);
  }
  const addressOrCname = (host: string): CloudflareInventoryDnsRecord[] =>
    (dnsByName.get(host.toLowerCase()) ?? []).filter((r) =>
      ['A', 'AAAA', 'CNAME'].includes(r.type),
    );

  const accessApps = inventory?.accessApps ?? [];
  const accessHosts = new Set<string>();
  const accessAudsByHost = new Map<string, Set<string>>();
  for (const app of accessApps) {
    const rawDomain = (app.domain ?? '').trim();
    if (!rawDomain) continue;
    const host = normHost(rawDomain);
    if (!host || host.endsWith('.cloudflareaccess.com')) continue;
    accessHosts.add(host);
    const set = accessAudsByHost.get(host) ?? new Set<string>();
    if (app.aud) set.add(app.aud);
    accessAudsByHost.set(host, set);
  }

  // Collect reasons why a managed host is referenced yet missing DNS.
  const missingDnsReasons = new Map<string, string[]>();
  const noteMissing = (host: string, reason: string): void => {
    const clean = normHost(host);
    if (!clean) return;
    const zone = hostInZones(clean, zoneNames);
    // Only claim "no DNS record" when we have authoritative zone inventory to verify it.
    if (!zone) return;
    if (addressOrCname(clean).length > 0) return;
    const arr = missingDnsReasons.get(clean) ?? [];
    if (!arr.includes(reason)) arr.push(reason);
    missingDnsReasons.set(clean, arr);
  };

  for (const app of accessApps) {
    const rawDomain = (app.domain ?? '').trim();
    if (!rawDomain || (app.type !== 'self_hosted' && app.type !== 'mcp_portal')) continue;
    const host = normHost(rawDomain);
    if (host.endsWith('.cloudflareaccess.com')) continue;
    noteMissing(host, `Cloudflare Access app "${app.name}"`);
  }
  for (const h of input.corsOriginHosts ?? DEFAULT_CORS_ORIGIN_HOSTS) {
    noteMissing(h, 'Worker CORS allowlist');
  }
  for (const h of input.extraMissingDnsHosts ?? []) {
    noteMissing(h, 'domain/bridge reference');
  }

  if (inventory) {
    const tunnelById = new Map(inventory.tunnels.map((t) => [t.id, t]));
    const pagesNames = new Set<string>();
    for (const p of inventory.pagesProjects) {
      pagesNames.add(p.name.toLowerCase());
      pagesNames.add(p.subdomain.toLowerCase().replace(/\.pages\.dev$/, ''));
    }

    // CNAME target checks
    for (const r of inventory.dnsRecords) {
      if (r.type !== 'CNAME') continue;
      const name = r.name.toLowerCase().replace(/\.$/, '');
      const target = r.content.toLowerCase().replace(/\.$/, '');
      if (target.endsWith('.cfargotunnel.com')) {
        const tid = target.slice(0, target.indexOf('.'));
        const tunnel = tunnelById.get(tid);
        if (!tunnel) {
          push({
            id: `missing-tunnel-${name}`,
            category: 'cname',
            severity: 'high',
            domain: name,
            title: 'CNAME points to a non-existent tunnel',
            detail: `${name} CNAME → ${target}, but tunnel ${tid} is not in the account.`,
            recommendation: 'Repoint the CNAME to a live tunnel or create the referenced tunnel.',
          });
        } else if (tunnel.status !== 'healthy') {
          push({
            id: `down-tunnel-${name}`,
            category: 'tunnel',
            severity: 'high',
            domain: name,
            title: `DNS routes to tunnel "${tunnel.name}" with status "${tunnel.status}"`,
            detail: `${name} → ${tunnel.name} (${target}); tunnel status is ${tunnel.status} and origin service will not be reachable.`,
            recommendation: `Restart cloudflared for tunnel ${tunnel.name} or repoint ${name} to a healthy origin.`,
          });
        }
      } else if (target.endsWith('.pages.dev')) {
        const labels = target.replace(/\.pages\.dev$/, '').split('.');
        const projectLabel = labels[labels.length - 1] ?? '';
        if (projectLabel && !pagesNames.has(projectLabel)) {
          push({
            id: `dangling-pages-${name}`,
            category: 'cname',
            severity: 'high',
            domain: name,
            title: `Dangling Pages CNAME → ${target}`,
            detail: `${name} points to Pages subdomain ${target}, which is not an existing Pages project in this Cloudflare account.`,
            recommendation:
              'Remove the stale CNAME or deploy/re-link the Pages project; dangling Pages CNAMEs risk subdomain takeover.',
          });
        }
      } else if (hostInZones(target, zoneNames) && addressOrCname(target).length === 0) {
        push({
          id: `internal-cname-target-${name}`,
          category: 'cname',
          severity: 'high',
          domain: name,
          title: `CNAME points to non-existent host ${target}`,
          detail: `${name} CNAME → ${target}, which has no A/AAAA/CNAME record in zone DNS.`,
          recommendation: `Create DNS/Worker route for ${target} or update ${name} to point at an existing hostname.`,
        });
      }
    }

    // Tunnel ingress conflicts and stale Access audTag bindings
    const ingressByHost = new Map<
      string,
      Array<{
        tunnel: CloudflareInventoryTunnel;
        rule: CloudflareInventoryTunnel['ingress'][number];
      }>
    >();
    for (const t of inventory.tunnels) {
      for (const rule of t.ingress) {
        const host = (rule.hostname ?? '').trim().toLowerCase();
        if (!host) continue;
        noteMissing(host, `Tunnel "${t.name}" ingress rule`);
        const arr = ingressByHost.get(host) ?? [];
        arr.push({ tunnel: t, rule });
        ingressByHost.set(host, arr);
      }
    }
    for (const [host, entries] of ingressByHost) {
      if (entries.length > 1) {
        const cnames = (dnsByName.get(host) ?? []).filter((r) => r.type === 'CNAME');
        const dnsTunnelIds = new Set(
          cnames.map((c) => c.content.split('.')[0] ?? '').filter(Boolean),
        );
        const activeNames = entries
          .map(
            (e) =>
              `${e.tunnel.name}${dnsTunnelIds.has(e.tunnel.id) ? ' (DNS target)' : ' (shadowed)'}`,
          )
          .join(', ');
        push({
          id: `tunnel-conflict-${host}`,
          category: 'tunnel',
          severity: 'high',
          domain: host,
          title: `Hostname claimed by ${entries.length} tunnel ingress configs`,
          detail: `${host} appears in ingress of: ${activeNames}.`,
          recommendation:
            'Consolidate hostname routing into a single tunnel and update DNS CNAME to that tunnel.',
        });
      }
      for (const { tunnel, rule } of entries) {
        if (!rule.accessRequired) continue;
        const tags = Array.isArray(rule.audTag)
          ? rule.audTag.filter((t) => typeof t === 'string' && t.length > 0)
          : typeof rule.audTag === 'string' && rule.audTag
            ? [rule.audTag]
            : [];
        if (tags.length === 0) continue;
        const hostAuds = accessAudsByHost.get(host) ?? new Set<string>();
        const unmatched = tags.filter((t) => !hostAuds.has(t));
        if (unmatched.length > 0) {
          push({
            id: `aud-mismatch-${tunnel.name}-${host}`,
            category: 'access',
            severity: 'high',
            domain: host,
            title: `Tunnel "${tunnel.name}" enforces Access with an unmatched audTag`,
            detail: `Ingress for ${host} sets originRequest.access.audTag=${unmatched[0]!.slice(0, 12)}…, which matches no Cloudflare Access application for ${host}${hostAuds.size === 0 ? ' (host has no Access app at all)' : ''}.`,
            recommendation:
              'Align tunnel originRequest.access with the real Access app AUD tag, or disable stale originRequest.access on that ingress.',
          });
        }
      }
    }

    // Flag MCP Portals with no machine-to-machine service-token policy
    for (const app of accessApps) {
      if (app.type !== 'mcp_portal') continue;
      const nonIdentity = app.policies.filter((p) => p.decision === 'non_identity').length;
      if (nonIdentity === 0) {
        push({
          id: `mcp-no-service-token-${app.name}`,
          category: 'mcp',
          severity: 'info',
          domain: app.domain || app.name,
          title: `MCP Access app "${app.name}" has no service-token policy`,
          detail:
            'Only interactive user/OAuth login is allowed; headless Telegram bot or CLI calls need a non_identity service token policy or OAuth token.',
          recommendation:
            'Add a least-privilege Cloudflare Access service token for the bot if machine-to-machine MCP calls are desired.',
        });
      }
    }
  }

  // Emit consolidated missing-DNS findings
  for (const [host, reasons] of missingDnsReasons) {
    push({
      id: `dns-missing-${host}`,
      category: 'dns',
      severity: 'medium',
      domain: host,
      title: `Host "${host}" has no DNS record`,
      detail: `Referenced by: ${reasons.join(', ')}. No A/AAAA/CNAME record exists in zone DNS, so it cannot resolve.`,
      recommendation: `Add an AAAA 100:: Worker custom domain or CNAME record for ${host}, or remove stale references.`,
    });
  }

  // HTTP/DNS probe checks
  const coreDomainHosts = new Set([
    'fantasy402.com',
    'plive.sportswidgets.pro',
    'ppm.sportswidgets.pro',
  ]);
  const cnameOrTunnelHosts = new Set(
    [...findings.values()]
      .filter((f) => f.category === 'cname' || f.category === 'tunnel')
      .map((f) => f.domain),
  );
  for (const p of probes) {
    if (p.httpStatus === 429 || p.rateLimited === true) {
      push({
        id: `probe-rate-limited-${p.host}`,
        category: 'http',
        severity: 'high',
        domain: p.host,
        title: `Host "${p.host}" rate limited probe (HTTP 429)`,
        detail: `Live probe to ${p.url} returned HTTP 429; pause probes/polls against this host until rate-limit window resets.`,
        recommendation:
          'Back off polling frequency and respect Retry-After headers before probing this host again.',
      });
    }
    if (!p.dnsOk) {
      const alreadyMissing = [...findings.values()].some(
        (f) => f.category === 'dns' && f.domain === p.host,
      );
      if (!alreadyMissing && !cnameOrTunnelHosts.has(p.host)) {
        push({
          id: `probe-dns-${p.host}`,
          category: 'dns',
          severity: coreDomainHosts.has(p.host) ? 'high' : 'medium',
          domain: p.host,
          title: `Host "${p.host}" fails DNS resolution`,
          detail: `Live DNS lookup failed (${p.error ?? 'NXDOMAIN'}) for ${p.url}.`,
          recommendation:
            'Verify CNAME/A records and target hostnames exist and are correctly delegated.',
        });
      }
      continue;
    }
    if (p.cfAccess) continue;
    if (p.httpStatus === 401 || p.authChallenge) continue; // OAuth challenge = healthy auth boundary

    if (p.httpStatus !== null && p.httpStatus >= 500) {
      push({
        id: `probe-5xx-${p.host}`,
        category: 'http',
        severity: 'high',
        domain: p.host,
        title: `${p.host} returns HTTP ${p.httpStatus}`,
        detail: `${p.url} responded HTTP ${p.httpStatus} without Cloudflare Access.`,
        recommendation: 'Check origin service health and tunnel connectivity.',
      });
      continue;
    }
    if (p.httpStatus === null) {
      push({
        id: `probe-unreachable-${p.host}`,
        category: 'http',
        severity: 'medium',
        domain: p.host,
        title: `${p.host} DNS resolves but HTTP probe failed`,
        detail: `${p.url} did not return an HTTP response: ${p.error ?? 'timeout/connection error'}`,
        recommendation: 'Inspect origin listener, tunnel ingress service URL, and firewall rules.',
      });
      continue;
    }

    const isOpsHost = OPS_HOST_PREFIX_RE.test(p.host);
    const coveredByAccess = accessHosts.has(p.host);
    const accessInventoryAuthoritative =
      Boolean(inventory) &&
      !(inventory?.warnings ?? []).some((warning) => warning.includes('access/apps'));
    // Never claim a host is unprotected when inventory was unavailable or the Access app fetch failed.
    if (
      isOpsHost &&
      accessInventoryAuthoritative &&
      !coveredByAccess &&
      p.httpStatus >= 200 &&
      p.httpStatus < 400
    ) {
      push({
        id: `open-ops-${p.host}`,
        category: 'access',
        severity: 'critical',
        domain: p.host,
        title: `Ops/infra host ${p.host} is publicly reachable without Cloudflare Access`,
        detail: `${p.url} returned HTTP ${p.httpStatus} to an unauthenticated request with no Cloudflare Access redirect and no Access application for this hostname.`,
        recommendation: `Attach a Cloudflare Access self-hosted application + restrictive policy to ${p.host} (and any sub-path API routes).`,
      });
    }
  }

  const order = { critical: 0, high: 1, medium: 2, info: 3 };
  return [...findings.values()].sort(
    (a, b) => order[a.severity] - order[b.severity] || a.domain.localeCompare(b.domain),
  );
}

export function summarizeConnectionAudit(
  findings: readonly ConnectionFinding[],
  probes: readonly HostProbeResult[],
  inventory: CloudflareInventory | null,
  durationMs: number,
  inventorySource: string,
  r2SlaSummary?: ConnectionAuditSummary['r2SlaSummary'],
): ConnectionAuditSummary {
  return {
    generatedAt: new Date().toISOString(),
    durationMs,
    inventorySource,
    hostsProbed: probes.length,
    dnsOkCount: probes.filter((p) => p.dnsOk).length,
    cfAccessProtectedCount: probes.filter((p) => p.cfAccess || p.authChallenge).length,
    criticalCount: findings.filter((f) => f.severity === 'critical').length,
    highCount: findings.filter((f) => f.severity === 'high').length,
    mediumCount: findings.filter((f) => f.severity === 'medium').length,
    infoCount: findings.filter((f) => f.severity === 'info').length,
    zonesChecked: inventory?.zones.length ?? 0,
    tunnelsChecked: inventory?.tunnels.length ?? 0,
    accessAppsChecked: inventory?.accessApps.length ?? 0,
    workerDomainsChecked: inventory?.workerDomains.length ?? 0,
    dnsRecordCount: inventory?.dnsRecords.length ?? 0,
    ...(r2SlaSummary ? { r2SlaSummary } : {}),
  };
}

const CORE_R2_KEYS_RE =
  /^(live-wagers|f402-bet-ticker|wagers-by-state|gslive-tally|f402-weblog)\//i;

export function analyzeR2OpsFreshness(raw: unknown): ConnectionFinding[] {
  if (!isRecord(raw)) return [];
  const keys = Array.isArray(raw.keys) ? raw.keys.filter(isRecord) : [];
  const out: ConnectionFinding[] = [];
  for (const item of keys) {
    const key = typeof item.key === 'string' ? item.key.trim() : '';
    if (!key) continue;
    const status = (typeof item.status === 'string' ? item.status : '').trim().toUpperCase();
    if (status === 'FRESH' || status === 'OK') continue;
    const ageMinutes = Number(item.ageMinutes);
    const isMissingStatus = status === 'MISSING' || status === 'NOT_FOUND' || status === '';
    const ageText = isMissingStatus
      ? 'not present in R2'
      : Number.isFinite(ageMinutes)
        ? ageMinutes >= 1440
          ? `${ageMinutes.toFixed(0)} min (~${(ageMinutes / 1440).toFixed(1)} days) old`
          : `${ageMinutes.toFixed(1)} min old`
        : 'no timestamp';
    const isMissing = status === 'MISSING' || status === 'NOT_FOUND' || status === '';
    const statusLabel = isMissing ? 'MISSING' : 'STALE';
    let recommendation = `Check the bridge/collector job that publishes ${key} into sportsdesk-ops-reports R2.`;
    if (key.includes('customer-patterns')) {
      recommendation =
        'Restart/fix the customer-pattern producer job; bookdeskops-mcp customer_pattern_search reads this stale file and will return outdated patterns.';
    } else if (key.includes('ppm-live-ticks')) {
      recommendation =
        'Investigate why the PPM live-ticks publisher is not writing ppm-live-ticks/latest.json to R2 (producer job disabled or failing).';
    }
    out.push({
      id: `r2-sla-${key.replace(/[^a-z0-9]+/gi, '-')}`,
      category: 'r2',
      severity:
        statusLabel === 'STALE' || statusLabel === 'MISSING'
          ? CORE_R2_KEYS_RE.test(key)
            ? 'high'
            : 'medium'
          : 'medium',
      domain: key,
      title: `R2 ops key ${statusLabel}: ${key}`,
      detail: `${key} status is ${statusLabel} (${ageText}) in sportsdesk-ops-reports SLA check.`,
      recommendation,
    });
  }
  return out;
}

function buildMcpInventoryCode(accountId?: string): string {
  const accLiteral = accountId ? JSON.stringify(accountId) : 'null';
  return `async () => {
  const accId = ${accLiteral} || accountId;
  const req = (path, query) => cloudflare.request({ method: 'GET', path, query });
  const warnings = [];
  const zonesRes = await req('/zones', { per_page: 50 });
  const zones = zonesRes.result || [];
  const dnsRecords = [];
  for (const z of zones) {
    const dr = await req('/zones/' + z.id + '/dns_records', { per_page: 500 });
    for (const r of (dr.result || [])) {
      dnsRecords.push({ zone: z.name, type: r.type, name: r.name, content: r.content, proxied: Boolean(r.proxied) });
    }
  }
  const wdRes = await req('/accounts/' + accId + '/workers/domains').catch(() => { warnings.push('workers/domains'); return { result: [] }; });
  const tunRes = await req('/accounts/' + accId + '/cfd_tunnel').catch(() => { warnings.push('cfd_tunnel'); return { result: [] }; });
  const tunnels = [];
  for (const t of (tunRes.result || [])) {
    const cfg = await req('/accounts/' + accId + '/cfd_tunnel/' + t.id + '/configurations').catch(() => { warnings.push('cfd_tunnel/configurations'); return null; });
    const ingress = ((cfg && cfg.result && cfg.result.config && cfg.result.config.ingress) || []).map((r) => {
      const ac = (r.originRequest && r.originRequest.access) || null;
      const rawAud = ac ? ac.audTag : undefined;
      const aud = Array.isArray(rawAud) ? rawAud.filter((t) => typeof t === 'string') : rawAud;
      return { hostname: r.hostname || '', service: r.service || '', ...(aud !== undefined ? { audTag: aud } : {}), accessRequired: Boolean(ac && (ac.required === true || ac.audTag)) };
    });
    tunnels.push({ id: t.id, name: t.name, status: t.status, ingress });
  }
  const appsRes = await req('/accounts/' + accId + '/access/apps', { per_page: 100 }).catch(() => { warnings.push('access/apps'); return { result: [] }; });
  const accessApps = (appsRes.result || []).map((a) => ({
    id: a.id, name: a.name, domain: a.domain || '', type: a.type || '', aud: a.aud || '',
    policies: (a.policies || []).map((p) => ({ name: p.name, decision: p.decision })),
  }));
  const pagesRes = await req('/accounts/' + accId + '/pages/projects').catch(() => { warnings.push('pages/projects'); return { result: [] }; });
  const pagesProjects = (pagesRes.result || []).map((p) => ({ name: p.name, subdomain: p.subdomain, domains: p.domains || [] }));
  return {
    fetchedAt: new Date().toISOString(),
    source: 'cloudflare-mcp',
    accountId: accId,
    zones: zones.map((z) => ({ id: z.id, name: z.name, status: z.status })),
    dnsRecords,
    workerDomains: (wdRes.result || []).map((d) => ({ hostname: d.hostname, service: d.service })),
    tunnels,
    accessApps,
    pagesProjects,
    warnings,
  };
}`;
}

export async function fetchCloudflareInventoryViaMcp(
  options: { env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<CloudflareInventory | null> {
  try {
    const server = requireMcpServer('cloudflare', options.env);
    if (server.status !== 'ready') return null;
    const result = await callMcpTool(
      server,
      'execute',
      {
        code: buildMcpInventoryCode(options.env?.CLOUDFLARE_ACCOUNT_ID?.trim()),
        truncate: false,
      },
      options,
    );
    if (result.isError) return null;
    const text = extractMcpText(result);
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed.zones)) return null;
    return parsed as unknown as CloudflareInventory;
  } catch {
    return null;
  }
}

export async function fetchCloudflareInventoryViaRest(options: {
  token: string;
  accountId: string;
  env?: McpEnv;
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<CloudflareInventory> {
  const env = options.env ?? process.env;
  if (!isLiveNetworkAllowed(env)) {
    throw new Error(
      '[PAUSED] Cloudflare REST API calls are disabled by default. Set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in.',
    );
  }
  const fetchImpl = options.fetch ?? fetch;
  const base = 'https://api.cloudflare.com/client/v4';
  const headers = { Authorization: 'Bearer ' + options.token, accept: 'application/json' };
  const abortController = new AbortController();
  const fatal: { error: UpstreamRateLimitError | null } = { error: null };
  const makeRequestSignal = (): AbortSignal => {
    const signals: AbortSignal[] = [
      abortController.signal,
      AbortSignal.timeout(options.timeoutMs ?? 15_000),
    ];
    if (options.signal) signals.push(options.signal);
    return AbortSignal.any(signals);
  };
  const request = async (
    path: string,
    query?: Record<string, string | number>,
  ): Promise<Record<string, unknown>> => {
    let qs = '';
    if (query) {
      const encoded = buildQueryParams(query).toString();
      if (encoded) qs = '?' + encoded;
    }
    const res = await fetchImpl(base + path + qs, {
      headers,
      signal: makeRequestSignal(),
      ...buildRemoteTlsFetchOptions(base),
    });
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      await res.text().catch(() => '');
      const err = new UpstreamRateLimitError(path, retryAfterMs);
      fatal.error ??= err;
      if (!abortController.signal.aborted) abortController.abort(err);
      throw err;
    }
    const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || parsed.success !== true) {
      throw new Error(`Cloudflare API ${path} failed (HTTP ${res.status})`);
    }
    return parsed;
  };
  const resultArray = (env: Record<string, unknown>): Record<string, unknown>[] =>
    Array.isArray(env.result) ? env.result.filter(isRecord) : [];

  const warnings: string[] = [];
  let zonesEnv: Record<string, unknown>;
  let wdEnv: Record<string, unknown>;
  let tunEnv: Record<string, unknown>;
  let appsEnv: Record<string, unknown>;
  let pagesEnv: Record<string, unknown>;
  try {
    ({ zonesEnv, wdEnv, tunEnv, appsEnv, pagesEnv } = await Promise.allKeyed({
      zonesEnv: request('/zones', { per_page: 50 }),
      wdEnv: request(`/accounts/${options.accountId}/workers/domains`).catch((err: unknown) => {
        if (err instanceof UpstreamRateLimitError) throw err;
        warnings.push('workers/domains');
        return { result: [] };
      }),
      tunEnv: request(`/accounts/${options.accountId}/cfd_tunnel`).catch((err: unknown) => {
        if (err instanceof UpstreamRateLimitError) throw err;
        warnings.push('cfd_tunnel');
        return { result: [] };
      }),
      appsEnv: request(`/accounts/${options.accountId}/access/apps`, { per_page: 100 }).catch(
        (err: unknown) => {
          if (err instanceof UpstreamRateLimitError) throw err;
          warnings.push('access/apps');
          return { result: [] };
        },
      ),
      pagesEnv: request(`/accounts/${options.accountId}/pages/projects`).catch((err: unknown) => {
        if (err instanceof UpstreamRateLimitError) throw err;
        warnings.push('pages/projects');
        return { result: [] };
      }),
    }));
  } catch (err) {
    if (fatal.error) throw fatal.error;
    throw err;
  }

  const zones = resultArray(zonesEnv).map((z) => ({
    id: strOf(z.id),
    name: strOf(z.name),
    status: strOf(z.status),
  }));
  const dnsRecords: CloudflareInventoryDnsRecord[] = [];
  for (const z of zones) {
    const drEnv = await request(`/zones/${z.id}/dns_records`, { per_page: 500 });
    for (const r of resultArray(drEnv)) {
      dnsRecords.push({
        zone: z.name,
        type: strOf(r.type),
        name: strOf(r.name),
        content: strOf(r.content),
        proxied: Boolean(r.proxied),
      });
    }
  }
  const tunnels: CloudflareInventoryTunnel[] = [];
  for (const t of resultArray(tunEnv)) {
    const cfgEnv = await request(
      `/accounts/${options.accountId}/cfd_tunnel/${strOf(t.id)}/configurations`,
    ).catch((err: unknown) => {
      if (err instanceof UpstreamRateLimitError) throw err;
      warnings.push('cfd_tunnel/configurations');
      return null;
    });
    const cfgResult = cfgEnv && isRecord(cfgEnv.result) ? cfgEnv.result : {};
    const config: Record<string, unknown> = isRecord(cfgResult.config) ? cfgResult.config : {};
    const ingressRaw = Array.isArray(config.ingress) ? config.ingress.filter(isRecord) : [];
    tunnels.push({
      id: strOf(t.id),
      name: strOf(t.name),
      status: strOf(t.status),
      ingress: ingressRaw.map((r) => {
        const access =
          isRecord(r.originRequest) && isRecord(r.originRequest.access)
            ? r.originRequest.access
            : null;
        const rawAud = access ? access.audTag : undefined;
        const audTag: string | string[] | undefined = Array.isArray(rawAud)
          ? rawAud.filter((t): t is string => typeof t === 'string')
          : typeof rawAud === 'string'
            ? rawAud
            : undefined;
        return {
          hostname: typeof r.hostname === 'string' ? r.hostname : '',
          service: strOf(r.service),
          ...(audTag ? { audTag } : {}),
          accessRequired: Boolean(access && (access.required === true || audTag)),
        };
      }),
    });
  }
  const accessApps: CloudflareInventoryAccessApp[] = resultArray(appsEnv).map((a) => ({
    ...(typeof a.id === 'string' ? { id: a.id } : {}),
    name: strOf(a.name),
    domain: typeof a.domain === 'string' ? a.domain : '',
    type: typeof a.type === 'string' ? a.type : '',
    ...(typeof a.aud === 'string' ? { aud: a.aud } : {}),
    policies: Array.isArray(a.policies)
      ? a.policies.filter(isRecord).map((p) => ({
          ...(typeof p.name === 'string' ? { name: p.name } : {}),
          decision: strOf(p.decision),
        }))
      : [],
  }));

  return {
    fetchedAt: new Date().toISOString(),
    source: 'cloudflare-api',
    accountId: options.accountId,
    zones,
    dnsRecords,
    workerDomains: resultArray(wdEnv).map((d) => ({
      hostname: strOf(d.hostname),
      service: strOf(d.service),
    })),
    tunnels,
    accessApps,
    pagesProjects: resultArray(pagesEnv).map((p) => ({
      name: strOf(p.name),
      subdomain: strOf(p.subdomain),
      domains: Array.isArray(p.domains)
        ? p.domains.filter((d): d is string => typeof d === 'string')
        : [],
    })),
    ...(warnings.length > 0 ? { warnings: [...new Set(warnings)] } : {}),
  };
}

export async function loadCachedCloudflareInventory(
  path = DEFAULT_CACHED_INVENTORY_PATH,
): Promise<CloudflareInventory | null> {
  try {
    const file = Bun.file(path);
    if (!(await file.exists())) return null;
    const parsed: unknown = await file.json();
    if (!isRecord(parsed) || !Array.isArray(parsed.zones)) return null;
    return parsed as unknown as CloudflareInventory;
  } catch {
    return null;
  }
}

export async function saveCachedCloudflareInventory(
  inventory: CloudflareInventory,
  path = DEFAULT_CACHED_INVENTORY_PATH,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(inventory, null, 2)}\n`);
}

export async function runCloudflareConnectionAudit(
  options: {
    env?: McpEnv;
    fetch?: typeof fetch;
    timeoutMs?: number;
    targets?: readonly ProbeTarget[];
    inventory?: CloudflareInventory | null;
    cachedInventoryPath?: string;
    /** Optional pre-fetched ops_freshness_summary payload (null disables R2 SLA lookup). */
    r2Freshness?: unknown;
    /** Optional DNS lookup override (tests / offline environments). */
    dnsLookup?: DnsLookup;
  } = {},
): Promise<ConnectionAuditReport> {
  const started = Date.now();
  const env = options.env ?? process.env;
  const cachedInventoryPath = options.cachedInventoryPath ?? DEFAULT_CACHED_INVENTORY_PATH;
  let inventory: CloudflareInventory | null =
    options.inventory !== undefined ? options.inventory : null;
  let inventorySource = inventory ? inventory.source : 'none';
  if (options.inventory === undefined) {
    const viaMcp = await fetchCloudflareInventoryViaMcp(options);
    if (viaMcp) {
      inventory = viaMcp;
      inventorySource = 'cloudflare-mcp';
      await saveCachedCloudflareInventory(viaMcp, cachedInventoryPath).catch(() => {});
    } else {
      const token = env.CLOUDFLARE_API_TOKEN?.trim() || env.MCP_CLOUDFLARE_TOKEN?.trim();
      const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
      if (token && accountId) {
        try {
          inventory = await fetchCloudflareInventoryViaRest({
            token,
            accountId,
            env,
            fetch: options.fetch,
            timeoutMs: options.timeoutMs ?? 15_000,
          });
          inventorySource = 'cloudflare-api';
          await saveCachedCloudflareInventory(inventory, cachedInventoryPath).catch(() => {});
        } catch {
          inventory = null;
          inventorySource = 'none';
        }
      }
      if (!inventory) {
        inventory = await loadCachedCloudflareInventory(cachedInventoryPath);
        inventorySource = inventory ? `cached (${inventory.fetchedAt})` : 'probes-only';
      }
    }
  }

  const baseTargets = options.targets ?? DEFAULT_CONNECTION_PROBE_TARGETS;
  const targets = [...baseTargets];
  const seenHosts = new Set(targets.map((t) => t.host.toLowerCase()));
  // Only auto-expand inventory CNAME targets when caller uses the default target set.
  if (inventory && options.targets === undefined) {
    for (const r of inventory.dnsRecords) {
      if (r.type !== 'CNAME') continue;
      const name = r.name.toLowerCase().replace(/\.$/, '');
      const target = r.content.toLowerCase();
      if (
        !seenHosts.has(name) &&
        (target.endsWith('.pages.dev') ||
          target.endsWith('.cfargotunnel.com') ||
          name.endsWith('.misson-control.com'))
      ) {
        seenHosts.add(name);
        targets.push({ host: name });
      }
    }
  }

  const probes: HostProbeResult[] = [];
  const PROBE_CONCURRENCY = 3;
  for (let i = 0; i < targets.length; i += PROBE_CONCURRENCY) {
    const batch = await Promise.all(
      targets.slice(i, i + PROBE_CONCURRENCY).map((t) =>
        probeConnectionHost(t, {
          fetch: options.fetch,
          timeoutMs: options.timeoutMs ?? 8000,
          dnsLookup: options.dnsLookup,
          env: options.env,
        }),
      ),
    );
    probes.push(...batch);
  }
  const baseFindings = analyzeCloudflareConnections({ inventory, probes });

  // Live R2 ops pipeline SLA audit via bookdeskops MCP (when ready or explicitly injected)
  let r2Data: unknown = options.r2Freshness ?? null;
  if (options.r2Freshness === undefined) {
    const r2Server = findMcpServer('bookdeskops', options.env);
    if (r2Server?.status === 'ready') {
      try {
        r2Data = await callBookdeskOpsTool(
          'ops_freshness_summary',
          {},
          {
            env: options.env,
            fetch: options.fetch,
            timeoutMs: options.timeoutMs ?? 12_000,
          },
        );
      } catch {
        r2Data = null;
      }
    }
  }
  const r2Findings = analyzeR2OpsFreshness(r2Data);
  let r2SlaSummary: ConnectionAuditSummary['r2SlaSummary'];
  if (isRecord(r2Data)) {
    const c = isRecord(r2Data.counts) ? r2Data.counts : null;
    const keys = Array.isArray(r2Data.keys) ? r2Data.keys.filter(isRecord) : [];
    if (c || keys.length > 0) {
      r2SlaSummary = {
        fresh: c ? Number(c.fresh ?? 0) : keys.filter((k) => k.status === 'FRESH').length,
        stale: c
          ? Number(c.stale ?? 0)
          : r2Findings.filter((f) => f.title.includes('STALE')).length,
        missing: c
          ? Number(c.missing ?? 0)
          : r2Findings.filter((f) => f.title.includes('MISSING')).length,
      };
    }
  }

  const mergedById = new Map<string, ConnectionFinding>();
  for (const f of [...baseFindings, ...r2Findings]) {
    if (!mergedById.has(f.id)) mergedById.set(f.id, f);
  }
  const severityOrder = { critical: 0, high: 1, medium: 2, info: 3 };
  const findings = [...mergedById.values()].sort(
    (a, b) =>
      severityOrder[a.severity] - severityOrder[b.severity] || a.domain.localeCompare(b.domain),
  );
  const summary = summarizeConnectionAudit(
    findings,
    probes,
    inventory,
    Date.now() - started,
    inventorySource,
    r2SlaSummary,
  );
  return { summary, findings, hostProbes: probes };
}
