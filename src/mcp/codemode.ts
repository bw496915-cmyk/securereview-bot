import { join } from 'node:path';

import type { AuditBotStore } from '../bot/store.ts';
import { isPlainRecord as isRecord } from '../core/coerce.ts';
import { elapsedMsSince, startMonotonicTimer } from '../core/monotonic-timer.ts';
import { createAuditMcpRequestHandler } from './audit-server.ts';
import {
  executeCloudflareApi,
  executePortalCode,
  McpError,
  type McpToolOptions,
  searchCloudflareApi,
  searchPortalTools,
} from './client.ts';

/**
 * Typed Code Mode recipe registry, validator, and runner for both:
 *   - `bookdeskops-portal` (`portal_codemode_search` / `portal_codemode_execute`)
 *   - `cloudflare` (`search` / `execute`)
 *
 * All user parameters are serialized through `JSON.stringify` before interpolation
 * to eliminate script-injection bugs. Read-only guards flag mutating HTTP verbs or
 * portal write/toggle helpers when `readOnly: true` is enforced.
 */

export const CODE_MODE_TARGETS = ['portal', 'cloudflare', 'customer', 'audit', 'domains'] as const;
export type CodeModeTarget = (typeof CODE_MODE_TARGETS)[number];
export type CodeModeKind = 'search' | 'execute';
export type LocalAuditCodeModeTarget = 'customer' | 'audit' | 'domains';

export interface CodeModeRecipeParams {
  query?: string;
  name?: string;
  accountId?: string;
  limit?: number;
  zone?: string;
  zoneId?: string;
  recordType?: string;
  prefix?: string;
  playerId?: string;
  tier?: string;
  rule?: string;
  agent?: string;
  minScore?: number;
  minDomains?: number;
  policyProfile?: string;
  includeSiblings?: boolean;
  includeRules?: boolean;
  includeSessions?: boolean;
  unflaggedOnly?: boolean;
  simulate?: boolean;
  category?: string;
  domain?: string;
  channel?: string;
  betType?: string;
  subSport?: string;
  marketId?: string;
  eventId?: string;
  ip?: string;
  code?: string;
  minSeverity?: string;
  minConfidence?: number;
  severity?: string;
  dimension?: string;
  scopeDomain?: string;
  sortBy?: string;
  sortOrder?: string;
  minCount?: number;
  offset?: number;
  sport?: string;
  period?: string;
  market?: string;
  marketKind?: string;
  profile?: string;
  staleAfterHours?: number;
  sessionAction?: string;
  permissionKey?: string;
  permissionKeys?: string[];
  topic?: string;
  mode?: string;
  live?: boolean;
}

export interface CodeModeRecipe {
  readonly id: string;
  readonly target: CodeModeTarget;
  readonly mode: CodeModeKind;
  readonly readOnly: boolean;
  readonly description: string;
  /** Local audit MCP tool invoked for customer/audit/domains recipes. */
  readonly tool?: string;
  buildCode(params?: CodeModeRecipeParams): string;
  buildArgs?(params?: CodeModeRecipeParams): Record<string, unknown>;
}

export interface CodeModeRunOptions extends McpToolOptions {
  /** Optional preloaded audit store for in-process local audit MCP recipes/tests. */
  store?: AuditBotStore;
  /** Optional reports/audit/latest directory override for local audit MCP recipes. */
  outDir?: string;
}

export interface CodeModeValidationResult {
  ok: boolean;
  readOnlyViolation: boolean;
  issues: string[];
  code: string;
}

export interface CodeModeRunResult {
  ok: boolean;
  recipeId: string;
  target: CodeModeTarget;
  mode: CodeModeKind;
  durationMs: number;
  data: unknown;
  error: string | null;
  errorCode: string | null;
}

const PORTAL_UNWRAP_DIRECTIVE = '/* @codemode unwrap-mcp-results */';

const READ_ONLY_MUTATION_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: 'mutating HTTP method in cloudflare.request()',
    pattern: /method\s*:\s*['"`](?:POST|PUT|PATCH|DELETE)['"`]/i,
  },
  {
    label: 'mutating portal toggle call',
    pattern: /\bportal_toggle_single_server\b/i,
  },
  {
    label: 'mutating filesystem or shell call',
    pattern:
      /\b(?:writeFile|writeFileSync|unlink|rmSync|mkdirSync|appendFile|child_process|Bun\.spawn)\b/,
  },
  {
    label: 'mutating Bun.write or Bun.file(...).delete call',
    pattern: /\bBun\.write\b|\bBun\.file\s*\([^)]*\)\s*\.delete\s*\(/,
  },
  {
    label: 'dynamic code evaluation',
    pattern: /\b(?:eval|Function)\s*\(/,
  },
];

function safeLimit(value: number | undefined, fallback = 50, max = 500): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

function safeString(value: string | undefined): string {
  return (value ?? '').trim();
}

function safeNumber(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(max, Math.max(min, parsed));
}

function safeBool(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1' || value === 1) return true;
  if (value === 'false' || value === '0' || value === 0) return false;
  return undefined;
}

function safeEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  return allowed.find((item) => item.toLowerCase() === normalized);
}

function compactArgs(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(
      ([, value]) => value !== undefined && value !== null && value !== '',
    ),
  );
}

function isLocalAuditTarget(target: CodeModeTarget): target is LocalAuditCodeModeTarget {
  return target === 'customer' || target === 'audit' || target === 'domains';
}

interface LocalAuditRecipeSpec {
  readonly id: string;
  readonly target: LocalAuditCodeModeTarget;
  readonly tool: string;
  readonly description: string;
  readonly mode?: CodeModeKind;
  buildArgs(params?: CodeModeRecipeParams): Record<string, unknown>;
}

function localAuditRecipe(spec: LocalAuditRecipeSpec): CodeModeRecipe {
  return {
    id: spec.id,
    target: spec.target,
    mode: spec.mode ?? 'execute',
    readOnly: true,
    description: spec.description,
    tool: spec.tool,
    buildArgs(params) {
      return spec.buildArgs(params);
    },
    buildCode(params) {
      const args = spec.buildArgs(params);
      return `async () => audit.call(${JSON.stringify(spec.tool)}, ${JSON.stringify(args)})`;
    },
  };
}

export function wrapPortalCodeMode(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) throw new McpError('Provide a Portal Code Mode script', 'rpc_error');
  return trimmed.startsWith(PORTAL_UNWRAP_DIRECTIVE)
    ? trimmed
    : `${PORTAL_UNWRAP_DIRECTIVE} ${trimmed}`;
}

export function validateCodeModeScript(
  code: string,
  options: { target?: CodeModeTarget; readOnly?: boolean } = {},
): CodeModeValidationResult {
  const trimmed = code.trim();
  const issues: string[] = [];
  let readOnlyViolation = false;

  if (!trimmed) {
    return {
      ok: false,
      readOnlyViolation: false,
      issues: ['Code Mode script cannot be empty.'],
      code: '',
    };
  }
  if (trimmed.length > 16_000) {
    issues.push(`Script exceeds 16,000 character limit (${trimmed.length}).`);
  }

  if (options.readOnly !== false) {
    for (const rule of READ_ONLY_MUTATION_PATTERNS) {
      if (rule.pattern.test(trimmed)) {
        readOnlyViolation = true;
        issues.push(`Read-only guard blocked: ${rule.label}.`);
      }
    }
    const cfRequestCount = trimmed.match(/\bcloudflare\.request\s*\(/g)?.length ?? 0;
    const cfGetMethodCount = trimmed.match(/method\s*:\s*['"`]GET['"`]/gi)?.length ?? 0;
    if (cfRequestCount > cfGetMethodCount) {
      readOnlyViolation = true;
      issues.push(
        'Read-only guard blocked: every cloudflare.request() call must use a literal method: "GET".',
      );
    }
  }

  const normalized =
    options.target === 'portal' && !trimmed.startsWith(PORTAL_UNWRAP_DIRECTIVE)
      ? `${PORTAL_UNWRAP_DIRECTIVE} ${trimmed}`
      : trimmed;

  return {
    ok: issues.length === 0,
    readOnlyViolation,
    issues,
    code: normalized,
  };
}

export function normalizeCodeModeResult(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

export const CODEMODE_RECIPES: readonly CodeModeRecipe[] = [
  {
    id: 'portal.list_tools',
    target: 'portal',
    mode: 'search',
    readOnly: true,
    description:
      'List all tools exposed by BookDeskOps MCP Portal with raw names and descriptions.',
    buildCode(params) {
      const limit = safeLimit(params?.limit, 100);
      return `async () => { const t = await codemode.tools(); return t.slice(0, ${limit}).map(x => ({ name: x.name, rawName: x.rawName, description: x.description || "" })); }`;
    },
  },
  {
    id: 'portal.search_tools',
    target: 'portal',
    mode: 'search',
    readOnly: true,
    description:
      'Filter BookDeskOps MCP Portal tools by substring query across name and description.',
    buildCode(params) {
      const q = JSON.stringify(safeString(params?.query).toLowerCase());
      const limit = safeLimit(params?.limit, 50);
      return `async () => { const q = ${q}; const t = await codemode.tools(); return t.filter(x => !q || String(x.name || "").toLowerCase().includes(q) || String(x.rawName || "").toLowerCase().includes(q) || String(x.description || "").toLowerCase().includes(q)).slice(0, ${limit}).map(x => ({ name: x.name, rawName: x.rawName, description: x.description || "" })); }`;
    },
  },
  {
    id: 'portal.describe_tool',
    target: 'portal',
    mode: 'search',
    readOnly: true,
    description: 'Return full metadata and inputSchema for one BookDeskOps MCP Portal tool.',
    buildCode(params) {
      const name = safeString(params?.name);
      if (!name) throw new McpError('portal.describe_tool requires params.name', 'rpc_error');
      const target = JSON.stringify(name);
      return `async () => { const name = ${target}; const t = await codemode.tools(); return t.find(x => x.name === name || x.rawName === name) || null; }`;
    },
  },
  {
    id: 'cf.search_api',
    target: 'cloudflare',
    mode: 'search',
    readOnly: true,
    description: 'Search the Cloudflare OpenAPI spec by keyword across path and summary.',
    buildCode(params) {
      const q = JSON.stringify(safeString(params?.query).toLowerCase());
      const limit = safeLimit(params?.limit, 25);
      return `async () => { const q = ${q}; const out = []; for (const [path, methods] of Object.entries(spec.paths)) { for (const [method, op] of Object.entries(methods)) { const hay = (path + " " + (op.summary || "")).toLowerCase(); if (!q || hay.includes(q)) { out.push({ method: method.toUpperCase(), path, summary: op.summary || "" }); if (out.length >= ${limit}) return out; } } } return out; }`;
    },
  },
  {
    id: 'cf.list_zones',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare zones (id, name, status).',
    buildCode(params) {
      const limit = safeLimit(params?.limit, 50);
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/zones", query: { per_page: ${limit} } }); return (res.result || []).map(z => ({ id: z.id, name: z.name, status: z.status })); }`;
    },
  },
  {
    id: 'cf.get_zone',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description:
      'Read one Cloudflare zone by params.zone name or params.zoneId (id, name, status).',
    buildCode(params) {
      const zoneId = safeString(params?.zoneId);
      const zoneName = safeString(params?.zone);
      if (!zoneId && !zoneName) {
        throw new McpError('cf.get_zone requires params.zone or params.zoneId', 'rpc_error');
      }
      const mapZone =
        'z => ({ id: z.id, name: z.name, status: z.status, plan: z.plan ? z.plan.name : null, type: z.type || null })';
      if (zoneId) {
        const idExpr = JSON.stringify(zoneId);
        return `async () => { const zoneId = ${idExpr}; const res = await cloudflare.request({ method: "GET", path: "/zones/" + zoneId }); return res.result ? (${mapZone})(res.result) : null; }`;
      }
      const nameExpr = JSON.stringify(zoneName);
      const lowerName = JSON.stringify(zoneName.toLowerCase());
      return `async () => { const name = ${nameExpr}; const res = await cloudflare.request({ method: "GET", path: "/zones", query: { name, per_page: 50 } }); const z = (res.result || []).find(x => String(x.name || "").toLowerCase() === ${lowerName}) || null; return z ? (${mapZone})(z) : null; }`;
    },
  },
  {
    id: 'cf.list_dns_records',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description:
      'Read-only list of DNS records for params.zone or params.zoneId, optional recordType and name prefix.',
    buildCode(params) {
      const zoneId = safeString(params?.zoneId);
      const zoneName = safeString(params?.zone);
      if (!zoneId && !zoneName) {
        throw new McpError(
          'cf.list_dns_records requires params.zone or params.zoneId',
          'rpc_error',
        );
      }
      const limit = safeLimit(params?.limit, 100, 500);
      const recordType = safeString(params?.recordType).toUpperCase();
      const prefix = safeString(params?.prefix).toLowerCase();
      const resolveZone = zoneId
        ? `let zoneId = ${JSON.stringify(zoneId)};`
        : `let zoneId = null; const zones = await cloudflare.request({ method: "GET", path: "/zones", query: { name: ${JSON.stringify(zoneName)}, per_page: 50 } }); const zone = (zones.result || []).find(z => String(z.name || "").toLowerCase() === ${JSON.stringify(zoneName.toLowerCase())}); if (!zone) throw new Error("Zone not found: " + ${JSON.stringify(zoneName)}); zoneId = zone.id;`;
      const queryParts = [`per_page: 500`];
      if (recordType) queryParts.push(`type: ${JSON.stringify(recordType)}`);
      return `async () => { ${resolveZone} const res = await cloudflare.request({ method: "GET", path: "/zones/" + zoneId + "/dns_records", query: { ${queryParts.join(', ')} } }); const prefix = ${JSON.stringify(prefix)}; return (res.result || []).filter(r => !prefix || String(r.name || "").toLowerCase().startsWith(prefix)).slice(0, ${limit}).map(r => ({ zone: r.zone_name || null, type: r.type, name: r.name, content: r.content, proxied: Boolean(r.proxied), ttl: r.ttl || null })); }`;
    },
  },
  {
    id: 'cf.list_tunnels',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare Tunnels for the configured account.',
    buildCode(params) {
      const acct = safeString(params?.accountId);
      const acctExpr = acct ? JSON.stringify(acct) : 'accountId';
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/accounts/" + ${acctExpr} + "/cfd_tunnel" }); return (res.result || []).map(t => ({ id: t.id, name: t.name, status: t.status, deleted_at: t.deleted_at || null })); }`;
    },
  },
  {
    id: 'cf.list_worker_domains',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Workers custom domains for the configured account.',
    buildCode(params) {
      const acct = safeString(params?.accountId);
      const acctExpr = acct ? JSON.stringify(acct) : 'accountId';
      const limit = safeLimit(params?.limit, 100, 500);
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/accounts/" + ${acctExpr} + "/workers/domains" }); return (res.result || []).slice(0, ${limit}).map(d => ({ hostname: d.hostname, service: d.service, environment: d.environment || null, zoneId: d.zone_id || null })); }`;
    },
  },
  {
    id: 'cf.list_pages_projects',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare Pages projects for the configured account.',
    buildCode(params) {
      const acct = safeString(params?.accountId);
      const acctExpr = acct ? JSON.stringify(acct) : 'accountId';
      const limit = safeLimit(params?.limit, 100, 500);
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/accounts/" + ${acctExpr} + "/pages/projects" }); return (res.result || []).slice(0, ${limit}).map(p => ({ name: p.name, subdomain: p.subdomain, domains: Array.isArray(p.domains) ? p.domains.filter(x => typeof x === "string") : [] })); }`;
    },
  },
  {
    id: 'cf.list_r2_buckets',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare R2 buckets for the configured account.',
    buildCode(params) {
      const acct = safeString(params?.accountId);
      const acctExpr = acct ? JSON.stringify(acct) : 'accountId';
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/accounts/" + ${acctExpr} + "/r2/buckets" }); const list = res.result?.buckets || res.result || []; return list.map(b => ({ name: b.name, creation_date: b.creation_date || null, location: b.location || null })); }`;
    },
  },
  {
    id: 'cf.list_access_apps',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare Access applications for the configured account.',
    buildCode(params) {
      const acct = safeString(params?.accountId);
      const acctExpr = acct ? JSON.stringify(acct) : 'accountId';
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/accounts/" + ${acctExpr} + "/access/apps" }); return (res.result || []).map(a => ({ id: a.id, name: a.name, domain: a.domain, type: a.type, aud: a.aud })); }`;
    },
  },
  localAuditRecipe({
    id: 'customer.triage',
    target: 'customer',
    tool: 'customer_base',
    description:
      'Audit prioritized customers via MCP customer_base: tier, rule, agent, score, domain count, policy profile and limit.',
    buildArgs(params = {}) {
      return compactArgs({
        tier: safeEnum(params.tier, ['high', 'medium', 'watch', 'none', 'flagged'] as const),
        rule: safeString(params.rule) || undefined,
        agent: safeString(params.agent) || undefined,
        query: safeString(params.query) || undefined,
        minScore: safeNumber(params.minScore, 0, 100_000),
        minDomains: safeNumber(params.minDomains, 1, 4),
        limit: safeLimit(params.limit, 25, 200),
        policyProfile: safeEnum(params.policyProfile, [
          'balanced',
          'conservative',
          'aggressive',
        ] as const),
      });
    },
  }),
  localAuditRecipe({
    id: 'customer.profile',
    target: 'customer',
    tool: 'player_profile',
    description:
      'Fetch canonical cross-domain/sibling MCP player profile by params.playerId or params.name.',
    buildArgs(params = {}) {
      const playerId = safeString(params.playerId) || safeString(params.name);
      if (!playerId) {
        throw new McpError('customer.profile requires params.playerId or params.name', 'rpc_error');
      }
      return compactArgs({
        playerId,
        includeSiblings: safeBool(params.includeSiblings),
      });
    },
  }),
  localAuditRecipe({
    id: 'customer.lookalikes',
    target: 'customer',
    tool: 'lookalikes',
    description:
      'Find sharp lookalike accounts via MCP lookalikes for gslive or gsbuilder, optionally anchored on params.playerId.',
    buildArgs(params = {}) {
      const domain = safeString(params.domain) || 'gslive';
      if (domain !== 'gslive' && domain !== 'gsbuilder') {
        throw new McpError(
          'customer.lookalikes params.domain must be gslive or gsbuilder',
          'rpc_error',
        );
      }
      return compactArgs({
        domain,
        anchorPlayerId: safeString(params.playerId) || safeString(params.name) || undefined,
        unflaggedOnly: safeBool(params.unflaggedOnly),
        limit: safeLimit(params.limit, 25, 500),
      });
    },
  }),
  localAuditRecipe({
    id: 'customer.policy',
    target: 'customer',
    tool: 'audit_policy',
    description:
      'Inspect MCP audit policy presets and simulate customer tier transitions under balanced/conservative/aggressive policy.',
    buildArgs(params = {}) {
      return compactArgs({
        profile:
          safeEnum(params.policyProfile, ['balanced', 'conservative', 'aggressive'] as const) ??
          safeEnum(params.tier, ['balanced', 'conservative', 'aggressive'] as const),
        simulate: safeBool(params.simulate),
      });
    },
  }),
  localAuditRecipe({
    id: 'customer.management_contract',
    target: 'customer',
    tool: 'manager_tools_contract',
    mode: 'search',
    description:
      'Read the verified MCP Manager Tools customer-management contract: usersList profile kinds, playerRatings groupId/rating, and group SLE fields.',
    buildArgs(params = {}) {
      return compactArgs({
        topic: 'customer_management',
        domain: safeEnum(params.domain, [
          'all',
          'gslive',
          'gsbuilder',
          'plive',
          'ppm',
          'live',
          'prematch',
        ] as const),
      });
    },
  }),
  localAuditRecipe({
    id: 'customer.manager_session',
    target: 'customer',
    tool: 'manager_tools_session',
    mode: 'search',
    description:
      'Inspect read-only Manager Tools session/permission/registry/profile data or dry-run apply plan (status|permissions|registry|profiles|apply_plan).',
    buildArgs(params = {}) {
      const allowed = ['status', 'permissions', 'registry', 'profiles', 'apply_plan'] as const;
      const rawAction = safeString(params.sessionAction || params.topic || params.query);
      const action = rawAction ? safeEnum(rawAction, allowed) : 'status';
      if (!action) {
        throw new McpError(
          'customer.manager_session read-only action must be status, permissions, registry, profiles or apply_plan',
          'rpc_error',
        );
      }
      return compactArgs({
        action,
        domain: safeEnum(params.domain, [
          'all',
          'gslive',
          'gsbuilder',
          'plive',
          'ppm',
          'live',
          'prematch',
        ] as const),
        permissionKey: safeString(params.permissionKey) || undefined,
        permissionKeys: Array.isArray(params.permissionKeys)
          ? params.permissionKeys.filter((k): k is string => typeof k === 'string')
          : undefined,
        limit: safeLimit(params.limit, 25, 200),
      });
    },
  }),
  localAuditRecipe({
    id: 'audit.overview',
    target: 'audit',
    tool: 'overview',
    mode: 'search',
    description:
      'Start here: MCP audit snapshot freshness, domain KPIs, customer tiers, winner cards, signal totals and backend health.',
    buildArgs(params = {}) {
      return compactArgs({ includeRules: safeBool(params.includeRules) });
    },
  }),
  localAuditRecipe({
    id: 'audit.wager_issues',
    target: 'audit',
    tool: 'wager_issues',
    description:
      'Find MCP wager integrity issues across past_posting, sharp_copy, ip_match, slow_feed, system_error and other_flags categories.',
    buildArgs(params = {}) {
      return compactArgs({
        category: safeEnum(params.category, [
          'all',
          'past_posting',
          'sharp_copy',
          'ip_match',
          'slow_feed',
          'system_error',
          'other_flags',
        ] as const),
        playerId: safeString(params.playerId) || undefined,
        ip: safeString(params.ip) || undefined,
        eventId: safeString(params.eventId) || undefined,
        agent: safeString(params.agent) || undefined,
        domain: safeEnum(params.domain, [
          'all',
          'gslive',
          'gsbuilder',
          'fantasy402',
          'cross-domain',
        ] as const),
        minSeverity: safeEnum(params.minSeverity, [
          'all',
          'critical',
          'high',
          'medium',
          'low',
          'info',
        ] as const),
        minConfidence: safeNumber(params.minConfidence, 0, 100),
        code: safeString(params.code) || undefined,
        query: safeString(params.query) || undefined,
        limit: safeLimit(params.limit, 25, 200),
      });
    },
  }),
  localAuditRecipe({
    id: 'audit.connection_health',
    target: 'audit',
    tool: 'connection_health',
    mode: 'search',
    description:
      'MCP backend/bridge/settlement-oracle/Cloudflare connection health (cached read-only; live cache-mutating probes disabled).',
    buildArgs(params = {}) {
      if (safeBool(params.live) === true) {
        throw new McpError(
          'audit.connection_health is read-only in Code Mode; live probes are disabled',
          'rpc_error',
        );
      }
      return compactArgs({
        live: false,
        severity: safeEnum(params.severity ?? params.minSeverity, [
          'all',
          'critical',
          'high',
          'medium',
          'info',
        ] as const),
        limit: safeLimit(params.limit, 25, 200),
      });
    },
  }),
  localAuditRecipe({
    id: 'audit.slices',
    target: 'audit',
    tool: 'slice_analytics',
    mode: 'search',
    description:
      'MCP 19-dimension cross-domain slice analytics (sport/subSport/period/market/betType/profile/player) with latency, slippage, EV, CLV and hold metrics.',
    buildArgs(params = {}) {
      return compactArgs({
        dimension: safeString(params.dimension) || undefined,
        scopeDomain: safeEnum(params.scopeDomain ?? params.domain, [
          'all',
          'gslive',
          'gsbuilder',
          'fantasy402',
        ] as const),
        playerId: safeString(params.playerId) || undefined,
        agent: safeString(params.agent) || undefined,
        sport: safeString(params.sport) || undefined,
        subSport: safeString(params.subSport) || undefined,
        period: safeString(params.period) || undefined,
        market: safeString(params.market) || undefined,
        marketKind: safeString(params.marketKind) || undefined,
        marketId: safeString(params.marketId) || undefined,
        betType: safeString(params.betType) || undefined,
        profile: safeString(params.profile) || undefined,
        includeSiblings: safeBool(params.includeSiblings),
        minCount: safeNumber(params.minCount, 1, 10_000),
        sortBy: safeString(params.sortBy) || undefined,
        sortOrder: safeEnum(params.sortOrder, ['desc', 'asc'] as const),
        limit: safeLimit(params.limit, 25, 5000),
        offset: safeNumber(params.offset, 0, 10_000_000),
      });
    },
  }),
  localAuditRecipe({
    id: 'audit.winners',
    target: 'audit',
    tool: 'winners',
    mode: 'search',
    description:
      'MCP winners, win rate, hold and player net P&L breakdown by domain/channel/betType/subSport/marketId with explicit metric scope and basis.',
    buildArgs(params = {}) {
      return compactArgs({
        dimension: safeString(params.dimension) || undefined,
        domain: safeString(params.domain) || undefined,
        channel: safeString(params.channel) || undefined,
        betType: safeString(params.betType) || undefined,
        subSport: safeString(params.subSport) || undefined,
        marketId: safeString(params.marketId) || undefined,
        sortBy: safeString(params.sortBy) || undefined,
        sortOrder: safeEnum(params.sortOrder, ['desc', 'asc'] as const),
        minCount: safeNumber(params.minCount, 0, 100_000),
        limit: safeLimit(params.limit, 25, 200),
      });
    },
  }),
  localAuditRecipe({
    id: 'audit.data_inventory',
    target: 'audit',
    tool: 'data_inventory',
    mode: 'search',
    description:
      'MCP data-inventory/pipeline freshness, report skew, intake counts and optional Manager Tools session readiness.',
    buildArgs(params = {}) {
      return compactArgs({
        includeRollup: true,
        includeSessions: safeBool(params.includeSessions),
        staleAfterHours: safeNumber(params.staleAfterHours, 0.1, 720),
      });
    },
  }),
  localAuditRecipe({
    id: 'domains.breakdown',
    target: 'domains',
    tool: 'channel_domain',
    mode: 'search',
    description:
      'MCP domain rollup across gslive/gsbuilder/fantasy402: domain KPIs, channel winners, PPM qualification channels and profile/SLE slices.',
    buildArgs(params = {}) {
      return compactArgs({
        domain:
          safeEnum(params.domain, ['all', 'gslive', 'gsbuilder', 'fantasy402'] as const) ?? 'all',
        channel: safeString(params.channel) || undefined,
        limit: safeLimit(params.limit, 20, 100),
      });
    },
  }),
  localAuditRecipe({
    id: 'domains.winners',
    target: 'domains',
    tool: 'winners',
    mode: 'search',
    description:
      'MCP domain-scoped winners/hold breakdown by channel, betType, subSport or marketId.',
    buildArgs(params = {}) {
      return compactArgs({
        dimension: safeString(params.dimension) || 'channel',
        domain: safeString(params.domain) || undefined,
        channel: safeString(params.channel) || undefined,
        betType: safeString(params.betType) || undefined,
        subSport: safeString(params.subSport) || undefined,
        marketId: safeString(params.marketId) || undefined,
        sortBy: safeString(params.sortBy) || undefined,
        sortOrder: safeEnum(params.sortOrder, ['desc', 'asc'] as const),
        minCount: safeNumber(params.minCount, 0, 100_000),
        limit: safeLimit(params.limit, 25, 200),
      });
    },
  }),
  localAuditRecipe({
    id: 'domains.channel_contract',
    target: 'domains',
    tool: 'manager_tools_contract',
    mode: 'search',
    description:
      'MCP verified Manager Tools channel/domain mapping contract: canonical LinePros Live, LinePros Props & SGP labels, hosts, flavors and aliases.',
    buildArgs(params = {}) {
      return compactArgs({
        topic: 'channels',
        domain: safeEnum(params.domain, [
          'all',
          'gslive',
          'gsbuilder',
          'plive',
          'ppm',
          'live',
          'prematch',
        ] as const),
      });
    },
  }),
];

export function listCodeModeRecipes(target?: CodeModeTarget): readonly CodeModeRecipe[] {
  return target ? CODEMODE_RECIPES.filter((r) => r.target === target) : CODEMODE_RECIPES;
}

export function findCodeModeRecipe(id: string): CodeModeRecipe | undefined {
  const key = id.trim().toLowerCase();
  return CODEMODE_RECIPES.find((r) => r.id.toLowerCase() === key);
}

export function codeModeErrorCode(error: unknown): string {
  return error instanceof McpError ? error.code : 'runtime_error';
}

async function callLocalAuditMcpTool(
  toolName: string,
  args: Record<string, unknown>,
  options: CodeModeRunOptions = {},
): Promise<unknown> {
  const outDir =
    options.outDir ??
    options.env?.AUDIT_OUT_DIR?.trim() ??
    join(import.meta.dirname, '..', '..', 'reports', 'audit', 'latest');
  const handler = createAuditMcpRequestHandler({
    outDir,
    ...(options.env ? { env: options.env } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.store ? { getStore: () => options.store! } : {}),
  });
  const response = await handler.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: toolName, arguments: args },
  });
  if (!isRecord(response) || !isRecord(response.result)) {
    throw new McpError(`Audit MCP tool "${toolName}" returned an invalid response`, 'rpc_error');
  }
  const result = response.result;
  const content = Array.isArray(result.content) ? result.content.filter(isRecord) : [];
  const text = content
    .map((entry) => (typeof entry.text === 'string' ? entry.text : ''))
    .filter(Boolean)
    .join('\n');
  if (result.isError) {
    throw new McpError(text || `Audit MCP tool "${toolName}" failed`, 'rpc_error');
  }
  if (isRecord(result.structuredContent)) return result.structuredContent;
  return normalizeCodeModeResult(text);
}

export async function runCodeModeRecipe(
  id: string,
  params: CodeModeRecipeParams = {},
  options: CodeModeRunOptions = {},
): Promise<CodeModeRunResult> {
  const start = startMonotonicTimer();
  const recipe = findCodeModeRecipe(id);
  if (!recipe) {
    return {
      ok: false,
      recipeId: id,
      target: 'portal',
      mode: 'search',
      durationMs: Math.round(elapsedMsSince(start)),
      data: null,
      error: `Unknown Code Mode recipe "${id}". Available: ${CODEMODE_RECIPES.map((r) => r.id).join(', ')}`,
      errorCode: 'unknown_recipe',
    };
  }

  try {
    const code = recipe.buildCode(params);
    const validation = validateCodeModeScript(code, {
      target: recipe.target,
      readOnly: recipe.readOnly,
    });
    if (!validation.ok) {
      return {
        ok: false,
        recipeId: recipe.id,
        target: recipe.target,
        mode: recipe.mode,
        durationMs: Math.round(elapsedMsSince(start)),
        data: null,
        error: validation.issues.join(' '),
        errorCode: validation.readOnlyViolation ? 'read_only_violation' : 'invalid_script',
      };
    }

    let raw: unknown;
    if (isLocalAuditTarget(recipe.target)) {
      if (!recipe.tool) {
        throw new McpError(`Recipe ${recipe.id} is missing an audit tool`, 'rpc_error');
      }
      const args = recipe.buildArgs ? recipe.buildArgs(params) : {};
      raw = await callLocalAuditMcpTool(recipe.tool, args, options);
    } else if (recipe.target === 'portal') {
      raw =
        recipe.mode === 'search'
          ? await searchPortalTools(validation.code, options)
          : await executePortalCode(validation.code, options);
    } else {
      raw =
        recipe.mode === 'search'
          ? await searchCloudflareApi(validation.code, options)
          : await executeCloudflareApi(validation.code, {
              ...options,
              accountId: params.accountId,
            });
    }

    return {
      ok: true,
      recipeId: recipe.id,
      target: recipe.target,
      mode: recipe.mode,
      durationMs: Math.round(elapsedMsSince(start)),
      data: normalizeCodeModeResult(raw),
      error: null,
      errorCode: null,
    };
  } catch (error) {
    return {
      ok: false,
      recipeId: recipe.id,
      target: recipe.target,
      mode: recipe.mode,
      durationMs: Math.round(elapsedMsSince(start)),
      data: null,
      error: error instanceof Error ? error.message : String(error),
      errorCode: codeModeErrorCode(error),
    };
  }
}
