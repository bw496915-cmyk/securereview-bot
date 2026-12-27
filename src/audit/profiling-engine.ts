import { isEnvLiveNetworkDisabled } from '../core/api-rate-limit.ts';
import { isPlainRecord as isRecord } from '../core/coerce.ts';
import { callBookdeskOpsTool } from '../mcp/client.ts';
import type { McpEnv } from '../mcp/types.ts';
import { buildClvReport, type ClvRow } from './clv.ts';
import { type CustomerPatternsCache, loadCustomerAuditCaches } from './customer-audit.ts';
import { type Fantasy402Bundle, loadFantasy402Bundle } from './fantasy402.ts';
import { loadInput } from './load.ts';
import { round, round2 } from './math.ts';
import { buildMarketContext, normalizeTickets } from './normalize.ts';
import { loadPpmLegs, type PpmLeg } from './ppm.ts';
import {
  baseStemOf,
  type CachedLegsEnvelope,
  decodeCachedProfileLegsEnvelope,
  extractCustomerProfilesHarvest,
  f402BundleToProfileLegs,
  fingerprintProfilingSources,
  gsLiveTicketsToProfileLegs,
  harvestCachePath,
  type HarvestProfile,
  legsCachePath,
  type PipelineClvLeg,
  ppmLegsToProfileLegs,
  type ProfileDomain,
  type ProfileLeg,
  readCachedHarvest,
  resolveProfilingPaths,
  writeCachedHarvest,
  writeCachedProfileLegs,
} from './profiling-data.ts';
import {
  aggregateSliceDimensions,
  aggregateSlices,
  type AggregateSlicesArgs,
  customerClvMaps,
  type LatencySummary,
  type PriceValueSummary,
  type SliceBreakdownRow,
  type SliceDimension,
  summarizeLatency,
  summarizePriceValue,
} from './slice-analytics.ts';
import type { MarketTemplate, NormalizedTicket } from './types.ts';

export interface ProfilingWindow {
  fromSec: number | null;
  toSec: number | null;
  fromIso: string | null;
  toIso: string | null;
}

export interface ProfilingDataset {
  legs: ProfileLeg[];
  legsByExactId: Map<string, ProfileLeg[]>;
  legsByCanonical: Map<string, ProfileLeg[]>;
  exactByCanonical: Map<string, string>;
  canonicalIdentityIds: Map<string, string[]>;
  canonicalDisplayId: Map<string, string>;
  pipelineClvByBetId: Map<string, number>;
  pipelineClvLegs: PipelineClvLeg[];
  customerClv: { byId: Map<string, number>; byStem: Map<string, number[]> };
  customerPatternsByExactId: Map<string, Record<string, unknown>>;
  customerPatternsByStem: Map<string, Array<Record<string, unknown>>>;
  customerPatternsMeta: { generatedAt: string | null; uploadedAt: string | null; rowCount: number };
  harvestByExactId: Map<string, HarvestProfile>;
  harvestByStem: Map<string, HarvestProfile[]>;
  harvestRows: HarvestProfile[];
  harvestMeta: {
    fetchedAt: string | null;
    generatedAt: string | null;
    sourceKey: string | null;
  } | null;
  fingerprint: string;
  builtAt: string;
  window: ProfilingWindow;
  warnings: string[];
  sourceCounts: {
    gsTickets: number;
    gsLegs: number;
    ppmLegs: number;
    f402Legs: number;
    pipelineClvRows: number;
  };
}

export interface BuildProfilingDatasetInput {
  gsTickets: readonly NormalizedTicket[];
  ppmLegs?: readonly PpmLeg[];
  fantasyBundle?: Fantasy402Bundle | null;
  templates?: Record<string, MarketTemplate>;
  clvRows?: readonly ClvRow[];
  pipelineClvLegs?: readonly PipelineClvLeg[];
  customerPatterns?: CustomerPatternsCache | null;
  customerPatternRows?: readonly Record<string, unknown>[];
  harvestRows?: readonly HarvestProfile[];
  harvestMeta?: ProfilingDataset['harvestMeta'];
  fingerprint?: string;
  builtAt?: string;
  window?: ProfilingWindow;
}

export interface PlayerProfileRow {
  playerId: string;
  canonicalKey: string;
  playerIds: string[];
  agents: string[];
  domains: ProfileDomain[];
  domainCount: number;
  legs: number;
  settledLegs: number;
  openLegs: number;
  gsLegs: number;
  ppmLegs: number;
  f402Legs: number;
  wins: number;
  losses: number;
  pushes: number;
  winRate: number | null;
  settledRiskUsd: number;
  openRiskUsd: number;
  playerNetUsd: number;
  roi: number | null;
  bookHoldPct: number | null;
  avgOdds: number | null;
  gsLatency: LatencySummary;
  ppmLatency: LatencySummary;
  f402Latency: LatencySummary;
  gsPrice: PriceValueSummary;
  ppmPrice: PriceValueSummary;
  pipelineClvLegs: number;
  pipelineClvBpsAvg: number | null;
  customerPatternsClvBps: number | null;
  customerPatternsBetCount: number | null;
  harvestClvBps: number | null;
  harvestContextType: string;
  harvestSharpScore: number | null;
  harvestDelaySec: number | null;
  harvestWagerLimitUsd: number | null;
  topSport: string;
  topSubSport: string;
  topPeriod: string;
  topMarket: string;
  topBetType: string;
  topProfile: string;
}

export interface DomainProfileSummary {
  domain: ProfileDomain;
  legs: number;
  settledLegs: number;
  openLegs: number;
  wins: number;
  losses: number;
  pushes: number;
  winRate: number | null;
  settledRiskUsd: number;
  openRiskUsd: number;
  playerNetUsd: number;
  roi: number | null;
  bookHoldPct: number | null;
  avgOdds: number | null;
  latency: LatencySummary;
  price: PriceValueSummary;
}

export interface CrossDomainPlayerProfile {
  found: boolean;
  query: string;
  canonicalKey: string | null;
  includeSiblings: boolean;
  identityIds: string[];
  identities: Array<{
    playerId: string;
    agents: string[];
    profiles: string[];
    legs: number;
    gsLegs: number;
    ppmLegs: number;
    f402Legs: number;
    settledLegs: number;
    openLegs: number;
    playerNetUsd: number;
    openRiskUsd: number;
  }>;
  agents: string[];
  profile: PlayerProfileRow | null;
  domains: DomainProfileSummary[];
  latency: {
    overall: LatencySummary;
    gsLive: LatencySummary;
    gsBuilder: LatencySummary;
    fantasy402: LatencySummary;
  };
  price: {
    gsLive: PriceValueSummary;
    gsBuilder: PriceValueSummary;
    pipelineClvLegs: number;
    pipelineClvBpsAvg: number | null;
    customerPatternsClvBps: number | null;
    customerPatternsBetCount: number | null;
    customerPatternsAsOf: string | null;
    harvestClvBps: number | null;
  };
  measuredClv: {
    customerPatternsClvBps: number | null;
    customerPatternsBetCount: number | null;
    customerPatternsAsOf: string | null;
    harvestClvBps: number | null;
    harvestContextType: string;
    harvestSharpScore: number | null;
    harvestDelaySec: number | null;
    harvestWagerLimitUsd: number | null;
  };
  customerPatternMatches: Array<Record<string, unknown>>;
  harvestMatches: HarvestProfile[];
  breakdowns: Partial<Record<SliceDimension, SliceBreakdownRow[]>>;
  sourceMeta: {
    fingerprint: string;
    builtAt: string;
    window: ProfilingWindow;
    warnings: string[];
  };
}

export interface ProfilingSummary {
  generatedAt: string;
  fingerprint: string;
  window: ProfilingWindow;
  legs: number;
  gsLegs: number;
  ppmLegs: number;
  f402Legs: number;
  tickets: number;
  exactPlayers: number;
  canonicalPlayers: number;
  multiDomainPlayers: number;
  settledLegs: number;
  openLegs: number;
  outcomes: Record<string, number>;
  latency: {
    gsLive: LatencySummary;
    gsBuilder: LatencySummary;
    fantasy402: LatencySummary;
    overall: LatencySummary;
  };
  price: {
    gsLive: PriceValueSummary;
    gsBuilder: PriceValueSummary;
  };
  clvCoverage: {
    pipelineMatchedLegs: number;
    pipelineEligibleGsLegs: number;
    pipelineCoverageRate: number | null;
    profilesWithCustomerClv: number;
    profilesWithHarvestClv: number;
    customerPatternsRows: number;
    harvestProfiles: number;
    harvestMeasuredClvProfiles: number;
  };
  harvestMeta: ProfilingDataset['harvestMeta'];
  customerPatternsMeta: ProfilingDataset['customerPatternsMeta'];
  warnings: string[];
  topSlices: Partial<Record<SliceDimension, SliceBreakdownRow[]>>;
}

export interface ProfilingReport {
  summary: ProfilingSummary;
  playerProfiles: PlayerProfileRow[];
  sliceRows: SliceBreakdownRow[];
  dataset: ProfilingDataset;
}

const SETTLED = new Set(['win', 'loss', 'push', 'cashout', 'other']);

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function strOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function upperId(id: string): string {
  return id.trim().toUpperCase();
}

export function canonicalKeyOf(playerId: string): string {
  return baseStemOf(playerId) || upperId(playerId);
}

function clvLegsFromRows(rows: readonly ClvRow[]): PipelineClvLeg[] {
  return rows.map((r) => ({
    betId: r.betId,
    playerId: r.playerId,
    eventId: r.eventId,
    marketId: r.marketId,
    period: r.period,
    offeredOdds: r.offeredOdds,
    closingOdds: r.closingOdds,
    clvBps: round2(r.clv * 10_000),
  }));
}

function normalizePatternRows(input: BuildProfilingDatasetInput): Array<Record<string, unknown>> {
  if (input.customerPatternRows) return input.customerPatternRows.filter(isRecord);
  if (input.customerPatterns) return input.customerPatterns.rows.filter(isRecord);
  return [];
}

export function datasetFromProfileLegs(args: {
  legs: readonly ProfileLeg[];
  pipelineClvLegs?: readonly PipelineClvLeg[];
  pipelineClvByBetId?: ReadonlyMap<string, number>;
  customerPatternRows?: readonly Record<string, unknown>[];
  customerPatternsMeta?: ProfilingDataset['customerPatternsMeta'];
  harvestRows?: readonly HarvestProfile[];
  harvestMeta?: ProfilingDataset['harvestMeta'];
  fingerprint?: string;
  builtAt?: string;
  window?: ProfilingWindow;
  sourceCounts?: ProfilingDataset['sourceCounts'];
  warnings?: string[];
}): ProfilingDataset {
  const legs = [...args.legs];
  const legsByExactId = new Map<string, ProfileLeg[]>();
  const legsByCanonical = new Map<string, ProfileLeg[]>();
  const exactByCanonical = new Map<string, string>();
  const identitySets = new Map<string, Set<string>>();
  const counts = new Map<string, number>();

  const touchId = (rawId: string): string => {
    const id = upperId(rawId);
    if (!id) return '';
    const canon = canonicalKeyOf(id);
    exactByCanonical.set(id, canon);
    const set = identitySets.get(canon) ?? new Set<string>();
    set.add(id);
    identitySets.set(canon, set);
    return canon;
  };

  for (const leg of legs) {
    const id = upperId(leg.playerId);
    if (!id) continue;
    const canon = touchId(id);
    counts.set(id, (counts.get(id) ?? 0) + 1);
    const exact = legsByExactId.get(id) ?? [];
    exact.push(leg);
    legsByExactId.set(id, exact);
    const group = legsByCanonical.get(canon) ?? [];
    group.push(leg);
    legsByCanonical.set(canon, group);
  }

  const patternRows = args.customerPatternRows ?? [];
  for (const row of patternRows) touchId(strOf(row.customerId));
  const harvestRows = args.harvestRows ?? [];
  for (const h of harvestRows) touchId(h.customerId);

  const canonicalDisplayId = new Map<string, string>();
  const canonicalIdentityIds = new Map<string, string[]>();
  for (const [canon, ids] of identitySets.entries()) {
    const sorted = [...ids].sort((a, b) => a.localeCompare(b));
    canonicalIdentityIds.set(canon, sorted);
    const display =
      [...sorted].sort(
        (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b),
      )[0] ?? canon;
    canonicalDisplayId.set(canon, display);
  }

  const pipelineClvLegs = [...(args.pipelineClvLegs ?? [])];
  const pipelineClvByBetId = new Map<string, number>(args.pipelineClvByBetId ?? []);
  for (const row of pipelineClvLegs) {
    if (row.betId) pipelineClvByBetId.set(row.betId, row.clvBps);
  }

  const customerPatternsByExactId = new Map<string, Record<string, unknown>>();
  const customerPatternsByStem = new Map<string, Array<Record<string, unknown>>>();
  for (const row of patternRows) {
    const id = upperId(strOf(row.customerId));
    if (!id) continue;
    // Exact lookup prefers the first row for an ID (customer-patterns is one row per customer).
    if (!customerPatternsByExactId.has(id)) customerPatternsByExactId.set(id, row);
    const stem = canonicalKeyOf(id);
    const list = customerPatternsByStem.get(stem) ?? [];
    list.push(row);
    customerPatternsByStem.set(stem, list);
  }

  const harvestByExactId = new Map<string, HarvestProfile>();
  const harvestByStem = new Map<string, HarvestProfile[]>();
  for (const h of harvestRows) {
    const id = upperId(h.customerId);
    if (!id) continue;
    if (!harvestByExactId.has(id)) harvestByExactId.set(id, h);
    const stem = canonicalKeyOf(id);
    const list = harvestByStem.get(stem) ?? [];
    list.push(h);
    harvestByStem.set(stem, list);
  }

  const gsLegs = legs.filter((l) => l.domain === 'gslive').length;
  const warnings = [...(args.warnings ?? [])];
  if (pipelineClvLegs.length === 0) {
    warnings.push(
      'No price-snapshot CLV legs matched (clvSnapshots=0 in current exports). gsLive slippage below is opening→accepted movement, NOT closing CLV.',
    );
  }
  if (legs.some((l) => l.domain === 'fantasy402')) {
    warnings.push(
      'Fantasy402 legs are OPEN ticker allocations only; settled W/L is never fabricated.',
    );
  }
  const harvestMeasured = harvestRows.filter((h) => h.measuredClvBps !== null).length;
  if (harvestRows.length > 0 && harvestMeasured === 0) {
    warnings.push(
      'customer-profiles harvest clvBps is 0 (unmeasured placeholder) for every profile in cache.',
    );
  }

  return {
    legs,
    legsByExactId,
    legsByCanonical,
    exactByCanonical,
    canonicalIdentityIds,
    canonicalDisplayId,
    pipelineClvByBetId,
    pipelineClvLegs,
    customerClv: customerClvMaps(patternRows),
    customerPatternsByExactId,
    customerPatternsByStem,
    customerPatternsMeta: args.customerPatternsMeta ?? {
      generatedAt: null,
      uploadedAt: null,
      rowCount: patternRows.length,
    },
    harvestByExactId,
    harvestByStem,
    harvestRows: [...harvestRows],
    harvestMeta: args.harvestMeta ?? null,
    fingerprint: args.fingerprint ?? '',
    builtAt: args.builtAt ?? new Date().toISOString(),
    window: args.window ?? { fromSec: null, toSec: null, fromIso: null, toIso: null },
    warnings: [...new Set(warnings)],
    sourceCounts: args.sourceCounts ?? {
      gsTickets: 0,
      gsLegs,
      ppmLegs: legs.filter((l) => l.domain === 'gsbuilder').length,
      f402Legs: legs.filter((l) => l.domain === 'fantasy402').length,
      pipelineClvRows: pipelineClvLegs.length,
    },
  };
}

export function buildProfilingDataset(input: BuildProfilingDatasetInput): ProfilingDataset {
  const legs = [
    ...gsLiveTicketsToProfileLegs(input.gsTickets),
    ...ppmLegsToProfileLegs(input.ppmLegs ?? [], input.templates ?? {}),
    ...f402BundleToProfileLegs(input.fantasyBundle ?? null),
  ];
  const pipelineClvLegs = input.pipelineClvLegs ?? clvLegsFromRows(input.clvRows ?? []);
  const patternRows = normalizePatternRows(input);
  return datasetFromProfileLegs({
    legs,
    pipelineClvLegs,
    customerPatternRows: patternRows,
    customerPatternsMeta: input.customerPatterns
      ? {
          generatedAt: input.customerPatterns.generatedAt,
          uploadedAt: input.customerPatterns.uploadedAt,
          rowCount: input.customerPatterns.rowCount,
        }
      : undefined,
    harvestRows: input.harvestRows ?? [],
    harvestMeta: input.harvestMeta,
    fingerprint: input.fingerprint ?? '',
    builtAt: input.builtAt,
    window: input.window,
    sourceCounts: {
      gsTickets: input.gsTickets.length,
      gsLegs: legs.filter((l) => l.domain === 'gslive').length,
      ppmLegs: legs.filter((l) => l.domain === 'gsbuilder').length,
      f402Legs: legs.filter((l) => l.domain === 'fantasy402').length,
      pipelineClvRows: pipelineClvLegs.length,
    },
  });
}

function withinWindow(value: number | null, from: number | null, to: number | null): boolean {
  if (value === null) return false;
  if (from !== null && value < from) return false;
  if (to !== null && value > to) return false;
  return true;
}

export function filterTicketWindow(
  tickets: readonly NormalizedTicket[],
  fromSec: number | null,
  toSec: number | null,
): NormalizedTicket[] {
  if (fromSec === null && toSec === null) return [...tickets];
  return tickets.filter((t) =>
    t.legs.some(
      (leg) =>
        withinWindow(leg.eventStartTime, fromSec, toSec) ||
        withinWindow(leg.calcTime, fromSec, toSec),
    ),
  );
}

export type HarvestFetcher = (options: {
  env?: McpEnv;
  fetch?: typeof fetch;
  timeoutMs?: number;
}) => Promise<unknown>;

export async function fetchCustomerProfilesHarvest(options: {
  env?: McpEnv;
  fetch?: typeof fetch;
  timeoutMs?: number;
  fetcher?: HarvestFetcher;
}): Promise<{ generatedAt: string | null; rows: HarvestProfile[] }> {
  const fetcher: HarvestFetcher =
    options.fetcher ??
    (async (opts) => {
      return callBookdeskOpsTool(
        'r2_get_json_report',
        { key: 'customer-profiles/latest.json', maxBytes: 16_000_000 },
        { env: opts.env, fetch: opts.fetch, timeoutMs: opts.timeoutMs ?? 30_000 },
      );
    });
  const payload = await fetcher(options);
  const extracted = extractCustomerProfilesHarvest(payload);
  if (extracted.rows.length === 0) {
    throw new Error('bookdeskops customer-profiles/latest.json returned no usable profiles');
  }
  return extracted;
}

export interface LoadProfilingDatasetOptions {
  paths?: {
    dataDir: string;
    ppmDir: string;
    fantasy402Dir: string;
    r2Dir?: string;
    outDir: string;
  };
  env?: McpEnv;
  fetch?: typeof fetch;
  fromSec?: number | null;
  toSec?: number | null;
  refreshHarvest?: boolean;
  harvestMaxAgeMs?: number;
  harvestFetcher?: HarvestFetcher;
  now?: () => number;
}

interface ExtendedLegCache extends CachedLegsEnvelope {
  pipelineClvEntries?: [string, number][];
}

async function readExtendedLegCache(
  outDir: string,
  fingerprint: string,
): Promise<{
  legs: ProfileLeg[];
  pipeline: Map<string, number>;
  pipelineClvLegs: PipelineClvLeg[];
} | null> {
  const path = legsCachePath(outDir);
  try {
    const file = Bun.file(path);
    if (!(await file.exists())) return null;
    const parsed = decodeCachedProfileLegsEnvelope(await file.json());
    if (!parsed || parsed.fingerprint !== fingerprint) return null;
    const pipeline = new Map<string, number>(
      Array.isArray(parsed.pipelineClvEntries) ? parsed.pipelineClvEntries : [],
    );
    const pipelineClvLegs = Array.isArray(parsed.pipelineClvLegs)
      ? parsed.pipelineClvLegs
      : [...pipeline.entries()].map(([betId, clvBps]) => ({
          betId,
          playerId: '',
          eventId: '',
          marketId: '',
          period: '',
          offeredOdds: 0,
          closingOdds: 0,
          clvBps,
        }));
    return { legs: parsed.legs, pipeline, pipelineClvLegs };
  } catch {
    return null;
  }
}

export async function loadProfilingDataset(
  options: LoadProfilingDatasetOptions = {},
): Promise<ProfilingDataset> {
  const env = options.env ?? process.env;
  const paths = options.paths ?? resolveProfilingPaths({ env });
  const fromSec = options.fromSec ?? null;
  const toSec = options.toSec ?? null;
  const now = options.now ?? (() => Date.now());
  const fingerprint = await fingerprintProfilingSources(paths, fromSec, toSec);
  const window: ProfilingWindow = {
    fromSec,
    toSec,
    fromIso: fromSec !== null ? new Date(fromSec * 1000).toISOString() : null,
    toIso: toSec !== null ? new Date(toSec * 1000).toISOString() : null,
  };
  const warnings: string[] = [];

  const r2PrimaryDir = paths.r2Dir ?? paths.fantasy402Dir;
  const r2FallbackDir = paths.r2Dir ? paths.fantasy402Dir : undefined;
  const harvestPrimaryDir = paths.r2Dir ?? paths.outDir;
  const harvestFallbackDir = paths.r2Dir ? paths.outDir : undefined;
  const { customerCaches, cachedHarvest } = await Promise.allKeyed({
    customerCaches: loadCustomerAuditCaches(r2PrimaryDir, r2FallbackDir).catch(() => ({
      customerPatterns: null,
      wagersByState: null,
    })),
    cachedHarvest: readCachedHarvest(harvestPrimaryDir, harvestFallbackDir).catch(() => null),
  });

  let harvestRows: HarvestProfile[] = cachedHarvest?.rows ?? [];
  let harvestMeta: ProfilingDataset['harvestMeta'] = cachedHarvest
    ? {
        fetchedAt: cachedHarvest.fetchedAt,
        generatedAt: cachedHarvest.generatedAt,
        sourceKey: cachedHarvest.sourceKey,
      }
    : null;
  const harvestMaxAgeMs = options.harvestMaxAgeMs ?? 15 * 60_000;
  const harvestAgeMs = cachedHarvest?.fetchedAt
    ? now() - Date.parse(cachedHarvest.fetchedAt)
    : Number.NaN;
  const liveNetworkDisabled = isEnvLiveNetworkDisabled(env);
  const harvestStaleOrMissing =
    options.refreshHarvest === true ||
    harvestRows.length === 0 ||
    !Number.isFinite(harvestAgeMs) ||
    harvestAgeMs > harvestMaxAgeMs;
  const needsHarvestRefresh =
    options.refreshHarvest !== false && !liveNetworkDisabled && harvestStaleOrMissing;
  if (options.refreshHarvest === true && liveNetworkDisabled) {
    warnings.push(
      `Live customer-profiles harvest skipped (AUDIT_TOOLS_LIVE_NETWORK disables live access); using cached harvest rows (${harvestRows.length}).`,
    );
  }
  if (needsHarvestRefresh) {
    try {
      const fetched = await fetchCustomerProfilesHarvest({
        env,
        fetch: options.fetch,
        fetcher: options.harvestFetcher,
      });
      harvestRows = fetched.rows;
      const fetchedAt = new Date(now()).toISOString();
      harvestMeta = {
        fetchedAt,
        generatedAt: fetched.generatedAt,
        sourceKey: 'customer-profiles/latest.json',
      };
      await writeCachedHarvest(harvestPrimaryDir, {
        fetchedAt,
        generatedAt: fetched.generatedAt,
        sourceKey: 'customer-profiles/latest.json',
        rows: fetched.rows,
      }).catch(() => undefined);
    } catch (error) {
      warnings.push(
        `Live customer-profiles harvest unavailable (${error instanceof Error ? error.message : String(error)}); using cached harvest rows (${harvestRows.length}).`,
      );
    }
  }

  const cachedLegs = await readExtendedLegCache(paths.outDir, fingerprint).catch(() => null);
  if (cachedLegs) {
    return datasetFromProfileLegs({
      legs: cachedLegs.legs,
      pipelineClvByBetId: cachedLegs.pipeline,
      pipelineClvLegs: cachedLegs.pipelineClvLegs,
      customerPatternRows: customerCaches.customerPatterns?.rows ?? [],
      customerPatternsMeta: customerCaches.customerPatterns
        ? {
            generatedAt: customerCaches.customerPatterns.generatedAt,
            uploadedAt: customerCaches.customerPatterns.uploadedAt,
            rowCount: customerCaches.customerPatterns.rowCount,
          }
        : undefined,
      harvestRows,
      harvestMeta,
      fingerprint,
      window,
      warnings,
    });
  }

  const { loaded, ppmLoaded, fantasyBundle } = await Promise.allKeyed({
    loaded: loadInput(paths.dataDir),
    ppmLoaded: loadPpmLegs(paths.ppmDir),
    fantasyBundle: loadFantasy402Bundle(paths.fantasy402Dir),
  });
  const context = buildMarketContext(loaded.metadata, loaded.eventMap);
  const allTickets = normalizeTickets(loaded.rawBets, context);
  const tickets = filterTicketWindow(allTickets, fromSec, toSec);
  const clvReport = buildClvReport(tickets, loaded.priceSnapshots);
  const dataset = buildProfilingDataset({
    gsTickets: tickets,
    ppmLegs: ppmLoaded.legs,
    fantasyBundle,
    templates: loaded.metadata.marketTemplatesById ?? {},
    clvRows: clvReport.rows,
    customerPatterns: customerCaches.customerPatterns,
    harvestRows,
    harvestMeta,
    fingerprint,
    window,
  });
  dataset.warnings = [...new Set([...warnings, ...dataset.warnings])];

  const envelope: ExtendedLegCache = {
    version: 1,
    fingerprint,
    builtAt: dataset.builtAt,
    legs: dataset.legs,
    pipelineClvEntries: [...dataset.pipelineClvByBetId.entries()],
    pipelineClvLegs: dataset.pipelineClvLegs,
  };
  await writeCachedProfileLegs(paths.outDir, envelope).catch(() => undefined);
  return dataset;
}

function domainSummaryFor(
  legList: readonly ProfileLeg[],
  domain: ProfileDomain,
  pipelineClvByBetId: ReadonlyMap<string, number>,
): DomainProfileSummary {
  const mine = legList.filter((l) => l.domain === domain);
  let wins = 0;
  let losses = 0;
  let pushes = 0;
  let settled = 0;
  let open = 0;
  let risk = 0;
  let net = 0;
  let openRisk = 0;
  const odds: number[] = [];
  for (const l of mine) {
    if (SETTLED.has(l.outcome)) {
      settled += 1;
      risk += l.riskUsd;
      net += l.netUsd;
      if (l.outcome === 'win') wins += 1;
      else if (l.outcome === 'loss') losses += 1;
      else if (l.outcome === 'push') pushes += 1;
    } else {
      open += 1;
      openRisk += l.riskUsd;
    }
    if (l.odds > 1) odds.push(l.odds);
  }
  return {
    domain,
    legs: mine.length,
    settledLegs: settled,
    openLegs: open,
    wins,
    losses,
    pushes,
    winRate: wins + losses > 0 ? round4(wins / (wins + losses)) : null,
    settledRiskUsd: round2(risk),
    openRiskUsd: round2(openRisk),
    playerNetUsd: round2(net),
    roi: risk > 0 ? round4(net / risk) : null,
    bookHoldPct: risk > 0 ? round4((-net / risk) * 100) : null,
    avgOdds: odds.length ? round(odds.reduce((a, b) => a + b, 0) / odds.length, 3) : null,
    latency: summarizeLatency(mine),
    price: summarizePriceValue(mine, pipelineClvByBetId),
  };
}

function average(nums: readonly number[]): number | null {
  return nums.length ? round2(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
}

function measuredCustomerClv(
  dataset: ProfilingDataset,
  identityIds: readonly string[],
  canonicalKey: string,
  allowStemFallback = true,
): {
  clvBps: number | null;
  betCount: number | null;
  asOf: string | null;
  rows: Array<Record<string, unknown>>;
} {
  const rows: Array<Record<string, unknown>> = [];
  for (const id of identityIds) {
    const row = dataset.customerPatternsByExactId.get(upperId(id));
    if (row) rows.push(row);
  }
  if (rows.length === 0 && allowStemFallback) {
    rows.push(...(dataset.customerPatternsByStem.get(canonicalKey) ?? []));
  }
  const clvs: number[] = [];
  let bets = 0;
  for (const row of rows) {
    const c = numOrNull(row.clvBps);
    if (c !== null) clvs.push(c);
    bets += Math.max(0, Math.floor(numOrNull(row.betCount) ?? 0));
  }
  return {
    clvBps: average(clvs),
    betCount: rows.length ? bets : null,
    asOf: dataset.customerPatternsMeta.generatedAt ?? dataset.customerPatternsMeta.uploadedAt,
    rows: rows.slice(0, 10),
  };
}

function harvestForIdentities(
  dataset: ProfilingDataset,
  identityIds: readonly string[],
  canonicalKey: string,
  allowStemFallback = true,
): { rows: HarvestProfile[]; clvBps: number | null } {
  const rows: HarvestProfile[] = [];
  for (const id of identityIds) {
    const h = dataset.harvestByExactId.get(upperId(id));
    if (h) rows.push(h);
  }
  if (rows.length === 0 && allowStemFallback) {
    rows.push(...(dataset.harvestByStem.get(canonicalKey) ?? []));
  }
  const clvs = rows.map((r) => r.measuredClvBps).filter((v): v is number => v !== null);
  return { rows: rows.slice(0, 10), clvBps: average(clvs) };
}

function bumpLabelCount(
  counts: Map<string, { n: number; net: number }>,
  rawKey: string,
  settled: boolean,
  netUsd: number,
): void {
  const key = rawKey || 'UNKNOWN';
  let e = counts.get(key);
  if (!e) {
    e = { n: 0, net: 0 };
    counts.set(key, e);
  }
  e.n += 1;
  if (settled) e.net += netUsd;
}

function pickTopLabel(counts: ReadonlyMap<string, { n: number; net: number }>): string {
  let bestKey = '';
  let bestN = -1;
  let bestAbsNet = -1;
  for (const [key, v] of counts.entries()) {
    if (v.n > bestN || (v.n === bestN && Math.abs(v.net) > bestAbsNet)) {
      bestKey = key;
      bestN = v.n;
      bestAbsNet = Math.abs(v.net);
    }
  }
  return bestKey;
}

function emptyLatencySummary(): LatencySummary {
  return {
    legs: 0,
    acceptSample: 0,
    delaySample: 0,
    latencySampleLegs: 0,
    medianAcceptSec: null,
    p90AcceptSec: null,
    maxAcceptSec: null,
    medianDelaySec: null,
    medianAcceptMinusDelaySec: null,
    overrun5sCount: 0,
    overrun5sRate: null,
    overrun20sCount: 0,
    delayBypassCount: 0,
    acceptAnyMoveCount: 0,
    acceptAnyMoveRate: null,
    suppTriggerCount: 0,
    suppRejectCount: 0,
    nonOmegaCount: 0,
    feedSources: {},
    acceptCodes: {},
    delaySampleLegs: 0,
    medianGradeAfterResultSec: null,
    p90GradeAfterResultSec: null,
    negativeGradeLagCount: 0,
    betToGradeSampleLegs: 0,
    betToGradeMedianHours: null,
    betToGradeP90Hours: null,
  };
}

function emptyPriceValueSummary(): PriceValueSummary {
  return {
    legs: 0,
    slippageSample: 0,
    evSample: 0,
    uncorrelatedSample: 0,
    slippageLegs: 0,
    slippageAvgBps: null,
    slippageMedianBps: null,
    slippagePositiveShare: null,
    evLegs: 0,
    evSumUsd: null,
    evEdgeBps: null,
    positiveEvLegShare: null,
    uncorrelatedLegs: 0,
    uncorrelatedEdgeBpsAvg: null,
    clvLegs: 0,
    clvBpsAvg: null,
  };
}

function buildPlayerProfileFromLegs(
  dataset: ProfilingDataset,
  canonicalKey: string,
  identityIds: readonly string[],
  display: string,
  legs: readonly ProfileLeg[],
  allowStemFallback = true,
): PlayerProfileRow {
  const agentSet = new Set<string>();
  const gsLegs: ProfileLeg[] = [];
  const ppmLegs: ProfileLeg[] = [];
  const f402Legs: ProfileLeg[] = [];
  const sportCounts = new Map<string, { n: number; net: number }>();
  const subSportCounts = new Map<string, { n: number; net: number }>();
  const periodCounts = new Map<string, { n: number; net: number }>();
  const marketCounts = new Map<string, { n: number; net: number }>();
  const betTypeCounts = new Map<string, { n: number; net: number }>();
  const profileCounts = new Map<string, { n: number; net: number }>();

  let wins = 0;
  let losses = 0;
  let pushes = 0;
  let settled = 0;
  let open = 0;
  let risk = 0;
  let net = 0;
  let openRisk = 0;
  let oddsSum = 0;
  let oddsCount = 0;
  let pipelineSum = 0;
  let pipelineCount = 0;
  const hasPipelineClv = dataset.pipelineClvByBetId.size > 0;

  for (const l of legs) {
    if (l.agent) agentSet.add(l.agent);
    if (l.domain === 'gslive') gsLegs.push(l);
    else if (l.domain === 'gsbuilder') ppmLegs.push(l);
    else if (l.domain === 'fantasy402') f402Legs.push(l);

    const isSettled = SETTLED.has(l.outcome);
    if (isSettled) {
      settled += 1;
      risk += l.riskUsd;
      net += l.netUsd;
      if (l.outcome === 'win') wins += 1;
      else if (l.outcome === 'loss') losses += 1;
      else if (l.outcome === 'push') pushes += 1;
    } else {
      open += 1;
      openRisk += l.riskUsd;
    }
    if (l.odds > 1) {
      oddsSum += l.odds;
      oddsCount += 1;
    }
    if (hasPipelineClv) {
      const c = dataset.pipelineClvByBetId.get(l.legId);
      if (c !== undefined) {
        pipelineSum += c;
        pipelineCount += 1;
      }
    }
    bumpLabelCount(sportCounts, l.sport, isSettled, l.netUsd);
    bumpLabelCount(subSportCounts, l.subSport, isSettled, l.netUsd);
    bumpLabelCount(periodCounts, l.canonicalPeriod, isSettled, l.netUsd);
    bumpLabelCount(marketCounts, l.canonicalMarket, isSettled, l.netUsd);
    bumpLabelCount(betTypeCounts, l.betType, isSettled, l.netUsd);
    bumpLabelCount(profileCounts, l.profile, isSettled, l.netUsd);
  }

  const agents = [...agentSet].sort((a, b) => a.localeCompare(b));
  const domains: ProfileDomain[] = [];
  if (gsLegs.length > 0) domains.push('gslive');
  if (ppmLegs.length > 0) domains.push('gsbuilder');
  if (f402Legs.length > 0) domains.push('fantasy402');

  const gsPrice = gsLegs.length
    ? summarizePriceValue(gsLegs, dataset.pipelineClvByBetId)
    : emptyPriceValueSummary();
  const ppmPrice = ppmLegs.length
    ? summarizePriceValue(ppmLegs, dataset.pipelineClvByBetId)
    : emptyPriceValueSummary();
  const custClv = measuredCustomerClv(dataset, identityIds, canonicalKey, allowStemFallback);
  const harvest = harvestForIdentities(dataset, identityIds, canonicalKey, allowStemFallback);
  const harvestPrimary = harvest.rows[0] ?? null;

  return {
    playerId: display,
    canonicalKey,
    playerIds: [...identityIds],
    agents,
    domains,
    domainCount: domains.length,
    legs: legs.length,
    settledLegs: settled,
    openLegs: open,
    gsLegs: gsLegs.length,
    ppmLegs: ppmLegs.length,
    f402Legs: f402Legs.length,
    wins,
    losses,
    pushes,
    winRate: wins + losses > 0 ? round4(wins / (wins + losses)) : null,
    settledRiskUsd: round2(risk),
    openRiskUsd: round2(openRisk),
    playerNetUsd: round2(net),
    roi: risk > 0 ? round4(net / risk) : null,
    bookHoldPct: risk > 0 ? round4((-net / risk) * 100) : null,
    avgOdds: oddsCount > 0 ? round(oddsSum / oddsCount, 3) : null,
    gsLatency: gsLegs.length ? summarizeLatency(gsLegs) : emptyLatencySummary(),
    ppmLatency: ppmLegs.length ? summarizeLatency(ppmLegs) : emptyLatencySummary(),
    f402Latency: f402Legs.length ? summarizeLatency(f402Legs) : emptyLatencySummary(),
    gsPrice,
    ppmPrice,
    pipelineClvLegs: pipelineCount,
    pipelineClvBpsAvg: pipelineCount > 0 ? round2(pipelineSum / pipelineCount) : null,
    customerPatternsClvBps: custClv.clvBps,
    customerPatternsBetCount: custClv.betCount,
    harvestClvBps: harvest.clvBps,
    harvestContextType: harvestPrimary?.contextType ?? '',
    harvestSharpScore: harvestPrimary?.sharpScore ?? null,
    harvestDelaySec: harvestPrimary?.measuredDelaySec ?? null,
    harvestWagerLimitUsd: harvestPrimary?.wagerLimitUsd ?? null,
    topSport: pickTopLabel(sportCounts),
    topSubSport: pickTopLabel(subSportCounts),
    topPeriod: pickTopLabel(periodCounts),
    topMarket: pickTopLabel(marketCounts),
    topBetType: pickTopLabel(betTypeCounts),
    topProfile: pickTopLabel(profileCounts),
  };
}

export function buildPlayerProfileRow(
  dataset: ProfilingDataset,
  canonicalKey: string,
): PlayerProfileRow | null {
  const legs = dataset.legsByCanonical.get(canonicalKey);
  if (!legs || legs.length === 0) return null;
  const identityIds = dataset.canonicalIdentityIds.get(canonicalKey) ?? [canonicalKey];
  const display = dataset.canonicalDisplayId.get(canonicalKey) ?? identityIds[0] ?? canonicalKey;
  return buildPlayerProfileFromLegs(dataset, canonicalKey, identityIds, display, legs, true);
}
const playerRowsCache = new WeakMap<ProfilingDataset, PlayerProfileRow[]>();

export function buildPlayerProfileRows(dataset: ProfilingDataset): PlayerProfileRow[] {
  const hit = playerRowsCache.get(dataset);
  if (hit) return hit;
  const rows: PlayerProfileRow[] = [];
  for (const canon of dataset.legsByCanonical.keys()) {
    const row = buildPlayerProfileRow(dataset, canon);
    if (row) rows.push(row);
  }
  rows.sort((a, b) => b.legs - a.legs || a.playerId.localeCompare(b.playerId));
  playerRowsCache.set(dataset, rows);
  return rows;
}

export function resolveProfileIdentity(
  dataset: ProfilingDataset,
  query: string,
  includeSiblings = true,
): { canonicalKey: string | null; identityIds: string[]; legs: ProfileLeg[] } {
  const q = upperId(query);
  if (!q) return { canonicalKey: null, identityIds: [], legs: [] };
  let canon: string | null = dataset.exactByCanonical.get(q) ?? null;
  if (!canon) {
    const stem = canonicalKeyOf(q);
    if (dataset.legsByCanonical.has(stem)) canon = stem;
  }
  // Bare stem query (e.g. a handle stem with no numeric suffix in the query itself).
  if (!canon && dataset.legsByCanonical.has(q)) canon = q;
  if (!canon) return { canonicalKey: null, identityIds: [], legs: [] };
  const allIds = dataset.canonicalIdentityIds.get(canon) ?? [canon];
  const identityIds = includeSiblings ? allIds : [q];
  const legs = includeSiblings
    ? (dataset.legsByCanonical.get(canon) ?? [])
    : (dataset.legsByExactId.get(q) ?? []);
  return { canonicalKey: canon, identityIds, legs };
}

export function buildCrossDomainPlayerProfile(
  dataset: ProfilingDataset,
  query: string,
  options: { includeSiblings?: boolean } = {},
): CrossDomainPlayerProfile {
  const includeSiblings = options.includeSiblings ?? true;
  const resolved = resolveProfileIdentity(dataset, query, includeSiblings);
  const baseMeta = {
    fingerprint: dataset.fingerprint,
    builtAt: dataset.builtAt,
    window: dataset.window,
    warnings: dataset.warnings,
  };
  if (!resolved.canonicalKey || resolved.legs.length === 0) {
    return {
      found: false,
      query,
      canonicalKey: resolved.canonicalKey,
      includeSiblings,
      identityIds: resolved.identityIds,
      identities: [],
      agents: [],
      profile: null,
      domains: [],
      latency: {
        overall: summarizeLatency([]),
        gsLive: summarizeLatency([]),
        gsBuilder: summarizeLatency([]),
        fantasy402: summarizeLatency([]),
      },
      price: {
        gsLive: summarizePriceValue([], dataset.pipelineClvByBetId),
        gsBuilder: summarizePriceValue([], dataset.pipelineClvByBetId),
        pipelineClvLegs: 0,
        pipelineClvBpsAvg: null,
        customerPatternsClvBps: null,
        customerPatternsBetCount: null,
        customerPatternsAsOf: null,
        harvestClvBps: null,
      },
      measuredClv: {
        customerPatternsClvBps: null,
        customerPatternsBetCount: null,
        customerPatternsAsOf: null,
        harvestClvBps: null,
        harvestContextType: '',
        harvestSharpScore: null,
        harvestDelaySec: null,
        harvestWagerLimitUsd: null,
      },
      customerPatternMatches: [],
      harvestMatches: [],
      breakdowns: {},
      sourceMeta: baseMeta,
    };
  }

  const legs = resolved.legs;
  const exactId = upperId(query);
  const exactLegs = dataset.legsByExactId.get(exactId) ?? [];
  const profile = includeSiblings
    ? buildPlayerProfileRow(dataset, resolved.canonicalKey)
    : buildPlayerProfileFromLegs(dataset, exactId, [exactId], exactId, exactLegs, false);
  const effectiveProfile = profile;

  const identities = resolved.identityIds.map((id) => {
    const mine = dataset.legsByExactId.get(id) ?? [];
    return {
      playerId: id,
      agents: [...new Set(mine.map((l) => l.agent).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
      profiles: [...new Set(mine.map((l) => l.profile).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
      legs: mine.length,
      gsLegs: mine.filter((l) => l.domain === 'gslive').length,
      ppmLegs: mine.filter((l) => l.domain === 'gsbuilder').length,
      f402Legs: mine.filter((l) => l.domain === 'fantasy402').length,
      settledLegs: mine.filter((l) => SETTLED.has(l.outcome)).length,
      openLegs: mine.filter((l) => !SETTLED.has(l.outcome)).length,
      playerNetUsd: round2(
        mine.filter((l) => SETTLED.has(l.outcome)).reduce((s, l) => s + l.netUsd, 0),
      ),
      openRiskUsd: round2(
        mine.filter((l) => !SETTLED.has(l.outcome)).reduce((s, l) => s + l.riskUsd, 0),
      ),
    };
  });

  const custClv = measuredCustomerClv(
    dataset,
    resolved.identityIds,
    resolved.canonicalKey,
    includeSiblings,
  );
  const harvest = harvestForIdentities(
    dataset,
    resolved.identityIds,
    resolved.canonicalKey,
    includeSiblings,
  );
  const harvestPrimary = harvest.rows[0] ?? null;
  const pipelineVals = legs
    .map((l) => dataset.pipelineClvByBetId.get(l.legId))
    .filter((v): v is number => v !== undefined);
  const pipelineAvg = pipelineVals.length
    ? round2(pipelineVals.reduce((a, b) => a + b, 0) / pipelineVals.length)
    : null;

  const dims: SliceDimension[] = [
    'sport',
    'subSport',
    'period',
    'market',
    'marketKind',
    'betType',
    'profile',
    'sport_period',
    'subSport_period',
    'market_period',
    'market_subSport',
    'subSport_market_period',
  ];
  const breakdowns: Partial<Record<SliceDimension, SliceBreakdownRow[]>> = {};
  for (const dim of dims) {
    breakdowns[dim] = aggregateSlices(
      legs,
      dataset.pipelineClvByBetId,
      {
        byId: new Map(),
        byStem: new Map(),
      },
      {
        dimension: dim,
        sortBy: 'legs',
        sortOrder: 'desc',
        minCount: 1,
        limit: 5,
      },
    ).rows;
  }

  const gsLegs = legs.filter((l) => l.domain === 'gslive');
  const ppmLegs = legs.filter((l) => l.domain === 'gsbuilder');
  const f402Legs = legs.filter((l) => l.domain === 'fantasy402');

  return {
    found: true,
    query,
    canonicalKey: resolved.canonicalKey,
    includeSiblings,
    identityIds: resolved.identityIds,
    identities,
    agents: [...new Set(legs.map((l) => l.agent).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b),
    ),
    profile: effectiveProfile,
    domains: [
      domainSummaryFor(legs, 'gslive', dataset.pipelineClvByBetId),
      domainSummaryFor(legs, 'gsbuilder', dataset.pipelineClvByBetId),
      domainSummaryFor(legs, 'fantasy402', dataset.pipelineClvByBetId),
    ],
    latency: {
      overall: summarizeLatency(legs),
      gsLive: summarizeLatency(gsLegs),
      gsBuilder: summarizeLatency(ppmLegs),
      fantasy402: summarizeLatency(f402Legs),
    },
    price: {
      gsLive: summarizePriceValue(gsLegs, dataset.pipelineClvByBetId),
      gsBuilder: summarizePriceValue(ppmLegs, dataset.pipelineClvByBetId),
      pipelineClvLegs: pipelineVals.length,
      pipelineClvBpsAvg: pipelineAvg,
      customerPatternsClvBps: custClv.clvBps,
      customerPatternsBetCount: custClv.betCount,
      customerPatternsAsOf: custClv.asOf,
      harvestClvBps: harvest.clvBps,
    },
    measuredClv: {
      customerPatternsClvBps: custClv.clvBps,
      customerPatternsBetCount: custClv.betCount,
      customerPatternsAsOf: custClv.asOf,
      harvestClvBps: harvest.clvBps,
      harvestContextType: harvestPrimary?.contextType ?? '',
      harvestSharpScore: harvestPrimary?.sharpScore ?? null,
      harvestDelaySec: harvestPrimary?.measuredDelaySec ?? null,
      harvestWagerLimitUsd: harvestPrimary?.wagerLimitUsd ?? null,
    },
    customerPatternMatches: custClv.rows,
    harvestMatches: harvest.rows,
    breakdowns,
    sourceMeta: baseMeta,
  };
}

export function filterProfileLegs(
  legs: readonly ProfileLeg[],
  args: AggregateSlicesArgs,
): ProfileLeg[] {
  const scope = args.scopeDomain ?? 'all';
  const playerSet =
    args.playerIds && args.playerIds.length > 0 ? new Set(args.playerIds.map(upperId)) : null;
  return legs.filter((l) => {
    if (scope !== 'all' && l.domain !== scope) return false;
    if (playerSet && !playerSet.has(upperId(l.playerId))) return false;
    if (args.agent && !l.agent.toLowerCase().includes(args.agent.toLowerCase())) return false;
    if (
      args.sport &&
      !(upperId(l.sport) === upperId(args.sport) || upperId(l.sport).includes(upperId(args.sport)))
    )
      return false;
    if (args.subSport && !upperId(l.subSport).includes(upperId(args.subSport))) return false;
    if (
      args.period &&
      !(l.canonicalPeriod === upperId(args.period) || upperId(l.period) === upperId(args.period))
    )
      return false;
    if (
      args.market &&
      !(
        l.canonicalMarket === upperId(args.market) ||
        l.canonicalMarket.includes(upperId(args.market))
      )
    )
      return false;
    if (args.marketKind && l.marketKind.toLowerCase() !== args.marketKind.toLowerCase())
      return false;
    if (args.marketId && l.marketId !== args.marketId) return false;
    if (args.betType && l.betType.toLowerCase() !== args.betType.toLowerCase()) return false;
    if (args.profile && !l.profile.toLowerCase().includes(args.profile.toLowerCase())) return false;
    return true;
  });
}

export const REPORT_SLICE_DIMENSIONS: readonly SliceDimension[] = [
  'sport',
  'subSport',
  'period',
  'periodGroup',
  'market',
  'marketKind',
  'marketId',
  'betType',
  'profile',
  'agent',
  'sport_period',
  'subSport_period',
  'market_period',
  'marketKind_period',
  'market_subSport',
  'subSport_market_period',
];

export function buildProfilingReport(dataset: ProfilingDataset): ProfilingReport {
  const playerProfiles = buildPlayerProfileRows(dataset);
  const sliceRows: SliceBreakdownRow[] = [];
  const dimResults = aggregateSliceDimensions(
    dataset.legs,
    dataset.pipelineClvByBetId,
    dataset.customerClv,
    REPORT_SLICE_DIMENSIONS,
    {
      sortBy: 'legs',
      sortOrder: 'desc',
      minCount: 1,
      limit: 2000,
      skipMatchedPlayers: true,
    },
  );
  for (const dim of REPORT_SLICE_DIMENSIONS) {
    const res = dimResults.get(dim);
    if (res) sliceRows.push(...res.rows);
  }

  const outcomes: Record<string, number> = {};
  const ticketKeys = new Set<string>();
  const gsLegs: ProfileLeg[] = [];
  const ppmLegs: ProfileLeg[] = [];
  const f402Legs: ProfileLeg[] = [];
  let settledLegs = 0;
  let openLegs = 0;
  let pipelineEligible = 0;
  for (const l of dataset.legs) {
    outcomes[l.outcome] = (outcomes[l.outcome] ?? 0) + 1;
    ticketKeys.add(`${l.domain}:${l.ticketId}`);
    if (SETTLED.has(l.outcome)) settledLegs += 1;
    else openLegs += 1;
    if (l.domain === 'gslive') {
      gsLegs.push(l);
      if (l.odds > 1) pipelineEligible += 1;
    } else if (l.domain === 'gsbuilder') {
      ppmLegs.push(l);
    } else if (l.domain === 'fantasy402') {
      f402Legs.push(l);
    }
  }
  const profilesWithCustomerClv = playerProfiles.filter(
    (p) => p.customerPatternsClvBps !== null,
  ).length;
  const profilesWithHarvestClv = playerProfiles.filter((p) => p.harvestClvBps !== null).length;

  const topSlices: Partial<Record<SliceDimension, SliceBreakdownRow[]>> = {};
  for (const dim of [
    'sport',
    'subSport',
    'period',
    'market',
    'market_period',
  ] as SliceDimension[]) {
    const cached = dimResults.get(dim);
    const rows =
      cached && cached.totalSlices <= 2000
        ? [...cached.rows]
            .sort(
              (a, b) =>
                b.playerNetUsd - a.playerNetUsd ||
                b.legs - a.legs ||
                a.sliceKey.localeCompare(b.sliceKey),
            )
            .slice(0, 3)
        : aggregateSlices(dataset.legs, dataset.pipelineClvByBetId, dataset.customerClv, {
            dimension: dim,
            sortBy: 'netUsd',
            sortOrder: 'desc',
            limit: 3,
          }).rows;
    if (rows.length) topSlices[dim] = rows;
  }

  const summary: ProfilingSummary = {
    generatedAt: dataset.builtAt,
    fingerprint: dataset.fingerprint,
    window: dataset.window,
    legs: dataset.legs.length,
    gsLegs: gsLegs.length,
    ppmLegs: ppmLegs.length,
    f402Legs: f402Legs.length,
    tickets: ticketKeys.size,
    exactPlayers: dataset.legsByExactId.size,
    canonicalPlayers: dataset.legsByCanonical.size,
    multiDomainPlayers: playerProfiles.filter((p) => p.domainCount > 1).length,
    settledLegs,
    openLegs,
    outcomes,
    latency: {
      gsLive: summarizeLatency(gsLegs),
      gsBuilder: summarizeLatency(ppmLegs),
      fantasy402: summarizeLatency(f402Legs),
      overall: summarizeLatency(dataset.legs),
    },
    price: {
      gsLive: summarizePriceValue(gsLegs, dataset.pipelineClvByBetId),
      gsBuilder: summarizePriceValue(ppmLegs, dataset.pipelineClvByBetId),
    },
    clvCoverage: {
      pipelineMatchedLegs: dataset.pipelineClvLegs.length,
      pipelineEligibleGsLegs: pipelineEligible,
      pipelineCoverageRate:
        pipelineEligible > 0 ? round4(dataset.pipelineClvLegs.length / pipelineEligible) : null,
      profilesWithCustomerClv,
      profilesWithHarvestClv,
      customerPatternsRows: dataset.customerPatternsMeta.rowCount,
      harvestProfiles: dataset.harvestRows.length,
      harvestMeasuredClvProfiles: dataset.harvestRows.filter((h) => h.measuredClvBps !== null)
        .length,
    },
    harvestMeta: dataset.harvestMeta,
    customerPatternsMeta: dataset.customerPatternsMeta,
    warnings: dataset.warnings,
    topSlices,
  };

  return { summary, playerProfiles, sliceRows, dataset };
}

export function profilingCachePath(outDir: string): string {
  return legsCachePath(outDir);
}

export function harvestCacheFilePath(outDir: string): string {
  return harvestCachePath(outDir);
}
