import type { AuditBotStore } from '../bot/store.ts';
import { AUDIT_DOMAINS, type AuditDomainId } from '../audit/domains.ts';
import { findSharpLookalikes } from '../audit/lookalikes.ts';
import { aggregateSlices } from '../audit/slice-analytics.ts';
import { getOrBuildStoreProfilingDataset } from '../bot/store.ts';
import type { McpEnv } from './types.ts';

export type ManagerToolsDomain = 'gslive' | 'gsbuilder';

export interface ManagerToolsAuthStatus {
  domain: ManagerToolsDomain;
  host: string;
  origin: string;
  applySettingsUrl: string;
  status: 'ready' | 'needs_session';
  authMode: 'cookie' | 'bearer' | 'none';
  cookieEnv: string;
  tokenEnv: string;
  configuredEnv: string | null;
}

const DOMAIN_AUTH_SPECS: Record<
  ManagerToolsDomain,
  { cookieEnvs: readonly string[]; tokenEnvs: readonly string[]; baseUrlEnv: string }
> = {
  gslive: {
    cookieEnvs: ['GSLIVE_MT_COOKIE', 'PLIVE_MT_COOKIE', 'MANAGER_TOOLS_COOKIE'],
    tokenEnvs: ['GSLIVE_MT_TOKEN', 'PLIVE_MT_TOKEN', 'MANAGER_TOOLS_TOKEN'],
    baseUrlEnv: 'GSLIVE_MT_BASE_URL',
  },
  gsbuilder: {
    cookieEnvs: ['GSBUILDER_MT_COOKIE', 'PPM_MT_COOKIE'],
    tokenEnvs: ['GSBUILDER_MT_TOKEN', 'PPM_MT_TOKEN'],
    baseUrlEnv: 'GSBUILDER_MT_BASE_URL',
  },
};

function firstEnv(
  env: McpEnv,
  names: readonly string[],
): { name: string; value: string } | null {
  for (const name of names) {
    const raw = env[name]?.trim();
    if (raw) return { name, value: raw };
  }
  return null;
}

export function getManagerToolsAuthStatus(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
): ManagerToolsAuthStatus {
  const spec = DOMAIN_AUTH_SPECS[domain];
  const domainMeta = AUDIT_DOMAINS[domain as AuditDomainId];
  const origin = (env[spec.baseUrlEnv]?.trim() || domainMeta.managerToolsOrigin).replace(/\/+$/, '');
  const cookie = firstEnv(env, spec.cookieEnvs);
  const token = firstEnv(env, spec.tokenEnvs);
  const authMode: ManagerToolsAuthStatus['authMode'] = cookie
    ? 'cookie'
    : token
      ? 'bearer'
      : 'none';
  return {
    domain,
    host: domainMeta.managerToolsHost,
    origin,
    applySettingsUrl: `${origin}/manager-tools/#/users/profiles/apply-settings`,
    status: authMode === 'none' ? 'needs_session' : 'ready',
    authMode,
    cookieEnv: spec.cookieEnvs[0]!,
    tokenEnv: spec.tokenEnvs[0]!,
    configuredEnv: cookie?.name ?? token?.name ?? null,
  };
}

export function buildManagerToolsAuthHeaders(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
): Record<string, string> | null {
  const spec = DOMAIN_AUTH_SPECS[domain];
  const cookie = firstEnv(env, spec.cookieEnvs);
  const token = firstEnv(env, spec.tokenEnvs);
  if (!cookie && !token) return null;
  const headers: Record<string, string> = {
    accept: 'application/json, text/plain, */*',
  };
  if (cookie) headers.cookie = cookie.value;
  if (token) {
    headers.authorization = token.value.toLowerCase().startsWith('bearer ')
      ? token.value
      : `Bearer ${token.value}`;
  }
  return headers;
}

export async function probeManagerToolsSession(
  domain: ManagerToolsDomain,
  options: { env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<{
  domain: ManagerToolsDomain;
  authenticated: boolean;
  httpStatus: number | null;
  detail: string;
}> {
  const env = options.env ?? process.env;
  const status = getManagerToolsAuthStatus(domain, env);
  const headers = buildManagerToolsAuthHeaders(domain, env);
  if (!headers) {
    return {
      domain,
      authenticated: false,
      httpStatus: null,
      detail: `No session configured. Set ${status.cookieEnv} or ${status.tokenEnv} in .env.local (gitignored) after signing in to ${status.origin}/manager-tools/.`,
    };
  }
  const fetchImpl = options.fetch ?? fetch;
  try {
    const res = await fetchImpl(`${status.origin}/manager-tools/`, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    });
    const ok = res.status >= 200 && res.status < 300;
    return {
      domain,
      authenticated: ok,
      httpStatus: res.status,
      detail: ok
        ? `Session headers accepted by ${status.host} (HTTP ${res.status}, mode=${status.authMode}).`
        : `Session rejected or redirected by ${status.host} (HTTP ${res.status}); refresh ${status.configuredEnv}.`,
    };
  } catch (error) {
    return {
      domain,
      authenticated: false,
      httpStatus: null,
      detail: `Probe failed for ${status.host}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function fetchManagerToolsJson(
  domain: ManagerToolsDomain,
  path: string,
  options: { env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<{
  ok: boolean;
  authExpired: boolean;
  httpStatus: number | null;
  url: string;
  data: unknown;
  error: string | null;
}> {
  const env = options.env ?? process.env;
  const status = getManagerToolsAuthStatus(domain, env);
  const cleanPath = path.startsWith('/') ? path : '/' + path;
  const url = `${status.origin}${cleanPath}`;
  const headers = buildManagerToolsAuthHeaders(domain, env);
  if (!headers) {
    return {
      ok: false,
      authExpired: true,
      httpStatus: null,
      url,
      data: null,
      error: `Missing ${status.cookieEnv} or ${status.tokenEnv} in .env.local`,
    };
  }
  const fetchImpl = options.fetch ?? fetch;
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
      return {
        ok: false,
        authExpired: true,
        httpStatus: res.status,
        url,
        data: null,
        error: `Session unauthorized or redirected (HTTP ${res.status}); refresh ${status.configuredEnv}.`,
      };
    }
    const text = await res.text();
    if (contentType.includes('text/html') || text.trimStart().startsWith('<!')) {
      return {
        ok: false,
        authExpired: true,
        httpStatus: res.status,
        url,
        data: null,
        error: `Received HTML login page instead of JSON from ${status.host}; refresh ${status.configuredEnv}.`,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        authExpired: false,
        httpStatus: res.status,
        url,
        data: null,
        error: `HTTP ${res.status}: ${text.slice(0, 200)}`,
      };
    }
    return {
      ok: true,
      authExpired: false,
      httpStatus: res.status,
      url,
      data: JSON.parse(text) as unknown,
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      authExpired: false,
      httpStatus: null,
      url,
      data: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function buildSportRoiPolicyMap(store: AuditBotStore): {
  sportPolicyTiers: Array<{
    sport: string;
    tier: 'bleed_tighten' | 'core_keep_open';
    legs: number;
    settledRiskUsd: number;
    bookProfitUsd: number;
    bookHoldPct: number | null;
    p90AcceptSec: number | null;
    recommendedAction: string;
  }>;
  bleedingMarkets: Array<{
    marketId: string;
    label: string;
    legs: number;
    players: number;
    settledRiskUsd: number;
    bookLossUsd: number;
    bookHoldPct: number | null;
    recommendedAction: string;
  }>;
} {
  const ds = getOrBuildStoreProfilingDataset(store);
  if (!ds) return { sportPolicyTiers: [], bleedingMarkets: [] };

  const sports = aggregateSlices(ds.legs, ds.pipelineClvByBetId, ds.customerClv, {
    dimension: 'sport',
    scopeDomain: 'gslive',
    minCount: 20,
    sortBy: 'netUsd',
    sortOrder: 'desc',
    limit: 20,
  }).rows;

  const sportPolicyTiers = sports.map((r) => {
    const bookProfitUsd = Math.round(-r.playerNetUsd);
    const bleeding = bookProfitUsd < 0;
    return {
      sport: r.sliceKey,
      tier: bleeding ? ('bleed_tighten' as const) : ('core_keep_open' as const),
      legs: r.legs,
      settledRiskUsd: Math.round(r.settledRiskUsd),
      bookProfitUsd,
      bookHoldPct: r.bookHoldPct,
      p90AcceptSec: r.p90AcceptSec,
      recommendedAction: bleeding
        ? `Tighten live collar & raise delay 5s -> 10-12s on ${r.sliceKey} (book hold ${r.bookHoldPct !== null ? r.bookHoldPct.toFixed(1) + '%' : 'neg'})`
        : `Keep AGENT_* defaults open on ${r.sliceKey}; override individual sharps via PLAYER_* only`,
    };
  });

  const markets = aggregateSlices(ds.legs, ds.pipelineClvByBetId, ds.customerClv, {
    dimension: 'marketId',
    scopeDomain: 'gslive',
    minCount: 5,
    sortBy: 'netUsd',
    sortOrder: 'desc',
    limit: 10,
  }).rows;

  const bleedingMarkets = markets
    .filter((r) => r.playerNetUsd > 500)
    .map((r) => ({
      marketId: r.sliceKey,
      label: r.label,
      legs: r.legs,
      players: r.customers,
      settledRiskUsd: Math.round(r.settledRiskUsd),
      bookLossUsd: Math.round(-r.playerNetUsd),
      bookHoldPct: r.bookHoldPct,
      recommendedAction: `Cap Market ID ${r.sliceKey} (${r.label}) live collar and audit top ${r.customers} player(s)`,
    }));

  return { sportPolicyTiers, bleedingMarkets };
}

export function buildManagerToolsApplyPlan(store: AuditBotStore, limit = 15): Record<string, unknown> {
  const immediateActions = store.traderActions
    .filter((a) => (a.urgency ?? '').toLowerCase() === 'immediate')
    .slice(0, limit)
    .map((a) => ({
      priorityRank: Number(a.priorityRank ?? 0),
      targetType: a.targetType ?? '',
      targetId: a.targetId ?? '',
      agent: a.agent ?? '',
      linkedAccounts: (a.linkedAccounts ?? '').split(';').filter(Boolean),
      currentProfile: a.gsliveProfile ?? '',
      currentCollarUsd: Number(a.currentCollar ?? 0),
      currentDelaySec: Number(a.currentDelaySec ?? 0),
      recommendedCollar: a.recommendedCollar ?? '',
      recommendedDelaySec: a.recommendedDelaySec ?? '',
      spec: a.recommendedActionSpec ?? '',
    }));

  const hiddenSharps = findSharpLookalikes(store, { unflaggedOnly: true, limit: Math.min(10, limit) }).map(
    (r) => ({
      playerId: r.playerId,
      canonicalStem: r.canonicalStem,
      agent: r.agent,
      lookalikeScore: r.lookalikeScore,
      profit: r.profit,
      profitExcludingTopWin: r.profitExcludingTopWin,
      maxLimitSharePct: r.maxLimitSharePct,
      topSport: r.topSport,
      topMarket: r.topMarket,
      recommendedAction: `Move ${r.playerId} to PLAYER_${r.playerId} override ($200-$250 collar, 12-15s live delay)`,
    }),
  );

  const { sportPolicyTiers, bleedingMarkets } = buildSportRoiPolicyMap(store);

  return {
    mode: 'dry_run',
    note: 'Read-only dry-run plan derived from trader_action_queue.csv, live lookalike screening, and gsLive Sport/Market ROI slices. Review before applying in Manager Tools.',
    sportPolicyTiers,
    bleedingMarkets,
    immediateActionsCount: immediateActions.length,
    immediateActions,
    hiddenSharpLookalikesCount: hiddenSharps.length,
    hiddenSharpLookalikes: hiddenSharps,
  };
}
