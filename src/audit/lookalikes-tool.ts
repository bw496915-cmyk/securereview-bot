import type { AuditBotStore } from '../bot/store.ts';
import { findSharpLookalikes, explainWhySharp } from './lookalikes.ts';
import { classifyPatternVariants, jaccardBps, type PatternVariant } from './pattern-variants.ts';
import { asExactPValue, asTopWinShareBps, asUserGroupId, type TopWinShareBps } from './branded.ts';

export type LookalikeDomain = 'gslive' | 'gsbuilder';
export type LookalikeSortField = 'lookalikeScore' | 'exTopWin' | 'nextPosProb' | 'exactP';
export type ConfidenceIntervalStatus = 'ok' | 'insufficient_sample';

export interface LookalikeMatch {
  readonly playerId: string;
  readonly agentId: string;
  readonly variants: readonly PatternVariant[];
  readonly similarityBps: number; // integer 0..10000 via jaccardBps
  readonly sharedFlags: readonly string[];
  readonly exTopWinUsd: number;
  readonly topWinShareBps: number;
  readonly reconDirty: boolean;
}

export interface IncludeLookalikesOptions {
  limit?: number; // default 5, max 25
  excludeSameGroup?: boolean;
  maxTopWinShare?: number;
  excludeSingleWinDependent?: boolean;
  domain?: LookalikeDomain;
}
export type IncludeLookalikesInput = boolean | IncludeLookalikesOptions;

export type AttributionFeature =
  | 'winZ'
  | 'profitZ'
  | 'cusum'
  | 'exactP'
  | 'nextPositiveProb'
  | 'marketConcentration'
  | 'sharedPatterns';

export interface FeatureAttribution {
  readonly feature: AttributionFeature;
  readonly value: number | null;
  readonly contribution: number;
  readonly weight: number;
  readonly direction: 'supports_sharp' | 'against_sharp' | 'context';
  readonly detail: string;
}

export interface RoiConfidenceInterval {
  readonly low: number | null;
  readonly high: number | null;
  readonly sampleSize: number;
  readonly ciStatus: ConfidenceIntervalStatus;
}

export interface LookalikeExplanation {
  readonly found: boolean;
  readonly playerId: string;
  readonly summary: string;
  readonly reasons: string[];
  readonly domain: LookalikeDomain;
  readonly attributions: readonly FeatureAttribution[];
  readonly patternFlags: readonly string[];
  readonly ci: RoiConfidenceInterval;
}

function rec(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}
function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}
function flagSet(v: unknown): Set<string> {
  return new Set(
    str(v)
      .split(/[;,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}
function optStr(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new Error(`"${key}" must be a string`);
  const s = v.trim();
  return s || undefined;
}
function optNum(
  input: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw new Error(`"${key}" must be a number between ${min} and ${max}`);
  }
  return v;
}
function optBool(input: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = input[key];
  if (v === undefined) return fallback;
  if (typeof v !== 'boolean') throw new Error(`"${key}" must be a boolean`);
  return v;
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function buildIssueIndex(store: AuditBotStore): Map<string, string[]> {
  const m = new Map<string, Set<string>>();
  for (const r of store.issues) {
    const pid = str(rec(r).playerId).toUpperCase();
    if (!pid) continue;
    const code = str(rec(r).code) || 'ISSUE';
    const set = m.get(pid) ?? new Set<string>();
    set.add(code);
    m.set(pid, set);
  }
  const out = new Map<string, string[]>();
  for (const [k, set] of m) out.set(k, [...set].sort());
  return out;
}

function predictionMap(store: AuditBotStore): Map<string, number> {
  const m = new Map<string, number>();
  for (const row of store.playerPredictions) {
    const pid = str(field(row, 'playerId')).toUpperCase();
    if (pid) m.set(pid, num(field(row, 'predictedPositiveProb')));
  }
  return m;
}

function field(obj: unknown, key: string): unknown {
  return rec(obj)[key];
}

function groupsForPlayer(store: AuditBotStore, key: string): Set<string> {
  return flagSet(field(store.gsForensicById.get(key), 'userGroupIds'));
}

function patternFlagsFor(store: AuditBotStore, key: string, fallbackFlags?: unknown): string[] {
  const set = new Set<string>();
  const pat = store.gsPatternById.get(key);
  for (const f of flagSet(pat ? field(pat, 'patterns') : undefined)) set.add(f);
  for (const f of flagSet(fallbackFlags)) set.add(f);
  return [...set].sort();
}

function buildCi(store: AuditBotStore, key: string, sampleSize: number): RoiConfidenceInterval {
  const st = store.gsStatById.get(key);
  const rawLow = st ? field(st, 'roiCiLow') : null;
  const rawHigh = st ? field(st, 'roiCiHigh') : null;
  const low = rawLow === null || rawLow === undefined ? null : num(rawLow);
  const high = rawHigh === null || rawHigh === undefined ? null : num(rawHigh);
  const ok =
    sampleSize >= 20 && low !== null && high !== null && high > low && !(low === 0 && high === 0);
  return ok
    ? { low, high, sampleSize, ciStatus: 'ok' }
    : { low: null, high: null, sampleSize, ciStatus: 'insufficient_sample' };
}

function buildAttributions(
  store: AuditBotStore,
  key: string,
  flagsCount: number,
  nextProb: number | null,
): FeatureAttribution[] {
  const p = store.gsPlayerById.get(key);
  const stat = store.gsStatById.get(key);
  const micro = store.gsMicroById?.get(key);
  const winZ = p ? num(p.winZ) : null;
  const profitZ = p ? num(p.profitZ) : null;
  const cusum = p ? num(p.cusumWinRatio) : null;
  const exactP =
    stat && field(stat, 'exactWinP') !== undefined ? num(field(stat, 'exactWinP')) : null;
  const mktConc = micro
    ? field(micro, 'marketConcentration') !== undefined
      ? num(field(micro, 'marketConcentration'))
      : field(micro, 'hhi') !== undefined
        ? num(field(micro, 'hhi'))
        : null
    : null;

  const mk = (
    feature: AttributionFeature,
    value: number | null,
    weight: number,
    contribution: number,
    detail: string,
  ): FeatureAttribution => ({
    feature,
    value: value !== null ? round2(value) : null,
    contribution: round2(contribution),
    weight,
    direction:
      feature === 'sharedPatterns' || mktConc !== null
        ? contribution > 0.5
          ? 'supports_sharp'
          : contribution < -0.5
            ? 'against_sharp'
            : 'context'
        : contribution > 0.25
          ? 'supports_sharp'
          : contribution < -0.25
            ? 'against_sharp'
            : 'context',
    detail,
  });

  return [
    mk(
      'winZ',
      winZ,
      0.18,
      winZ !== null ? clamp(winZ * 4, -18, 18) : 0,
      'Win-rate Z vs break-even expectation',
    ),
    mk(
      'profitZ',
      profitZ,
      0.18,
      profitZ !== null ? clamp(profitZ * 4, -18, 18) : 0,
      'Profit Z-score contribution',
    ),
    mk(
      'cusum',
      cusum,
      0.14,
      cusum !== null ? clamp((cusum - 1.8) * 5, -12, 14) : 0,
      'CUSUM persistence ratio',
    ),
    mk(
      'exactP',
      exactP,
      0.12,
      exactP !== null ? clamp((0.05 - exactP) * 200, -12, 12) : 0,
      'Exact binomial p-value (lower strengthens sharp signal)',
    ),
    mk(
      'nextPositiveProb',
      nextProb,
      0.1,
      nextProb !== null ? clamp((nextProb - 0.5) * 30, -10, 10) : 0,
      'Model next-window positive P&L probability',
    ),
    mk(
      'marketConcentration',
      mktConc,
      0.08,
      mktConc !== null ? clamp((mktConc - 0.25) * 10, -4, 8) : 0,
      'Market concentration / HHI context',
    ),
    mk(
      'sharedPatterns',
      flagsCount,
      0.1,
      clamp(flagsCount * 0.5, 0, 6),
      'Distinct deduplicated pattern flag coverage',
    ),
  ];
}

export function buildLookalikeExplanation(
  store: AuditBotStore,
  domain: LookalikeDomain,
  rawPlayerId: string,
): LookalikeExplanation {
  const key = rawPlayerId.trim().toUpperCase();
  if (domain === 'gsbuilder') {
    const pool = gsBuilderPool(store);
    const p = pool.find((r) => str(field(r, 'playerId')).toUpperCase() === key);
    const issues = buildIssueIndex(store).get(key) ?? [];
    const profit = p ? num(field(p, 'profit') ?? field(p, 'evSum')) : 0;
    const legs = p ? num(field(p, 'tickets') ?? field(p, 'legs')) : 0;
    const patternFlags = patternFlagsFor(store, key, p ? field(p, 'flags') : undefined);
    const baseFound = Boolean(p);
    const summary = baseFound
      ? `${key} (gsBuilder): ${legs} legs, net/EV $${Math.round(profit).toLocaleString('en-US')}, issues=${issues.length}`
      : `No gsBuilder sharp-pool row found for ${key}.`;
    return {
      found: baseFound,
      playerId: key,
      summary,
      reasons: [summary],
      domain,
      attributions: buildAttributions(store, key, patternFlags.length, null),
      patternFlags,
      ci: { low: null, high: null, sampleSize: legs, ciStatus: 'insufficient_sample' },
    };
  }

  const base = explainWhySharp(store, key);
  const patFlags = patternFlagsFor(store, key);
  const preds = predictionMap(store);
  const nextP = preds.has(key) ? preds.get(key)! : null;
  const tickets = num(field(store.gsPlayerById.get(key), 'tickets'));
  return {
    found: base.found,
    playerId: key,
    summary: base.summary,
    reasons: base.reasons,
    domain,
    attributions: buildAttributions(store, key, patFlags.length, nextP),
    patternFlags: patFlags,
    ci: buildCi(store, key, tickets),
  };
}

function gsBuilderPool(store: AuditBotStore): readonly unknown[] {
  const direct: unknown = store.ppmSharps;
  return Array.isArray(direct) ? (direct as readonly unknown[]) : [];
}

export interface LookalikeToolQueryResult {
  readonly domain: LookalikeDomain;
  readonly totalMatched: number;
  readonly returned: number;
  readonly limit: number;
  readonly sortBy: LookalikeSortField;
  readonly anchorPlayerId: string | null;
  readonly domainBasis: string;
  readonly filters: Record<string, unknown>;
  readonly explanation: LookalikeExplanation | null;
  readonly matches: LookalikeMatch[];
}

export function queryLookalikesTool(
  store: AuditBotStore,
  input: Record<string, unknown> = {},
): LookalikeToolQueryResult {
  const domainRaw = input.domain;
  if (domainRaw !== 'gslive' && domainRaw !== 'gsbuilder') {
    throw new Error(
      '"domain" is required and must be "gslive" or "gsbuilder" (cohorts never mix).',
    );
  }
  const domain: LookalikeDomain = domainRaw;
  const limit = optNum(input, 'limit', 1, 500) ?? 25;
  const sortByRaw = optStr(input, 'sortBy') ?? 'lookalikeScore';
  if (!['lookalikeScore', 'exTopWin', 'nextPosProb', 'exactP'].includes(sortByRaw)) {
    throw new Error('"sortBy" must be lookalikeScore, exTopWin, nextPosProb or exactP');
  }
  const sortBy = sortByRaw as LookalikeSortField;

  const anchorPlayerId = optStr(input, 'anchorPlayerId')?.toUpperCase();
  const focusPlayerId = optStr(input, 'playerId')?.toUpperCase();
  const effectiveAnchor = anchorPlayerId ?? focusPlayerId;
  const unflaggedOnly = optBool(input, 'unflaggedOnly', domain === 'gslive');
  const excludeSingleWinDependent = optBool(input, 'excludeSingleWinDependent', false);
  const ringAware = optBool(input, 'ringAware', false);
  const excludeSameGroup = optBool(input, 'excludeSameGroup', false);
  const maxTopWinShare = optNum(input, 'maxTopWinShare', 0, 1);
  const minExTopWinRoi = optNum(input, 'minExTopWinRoi', -10, 1000);
  const minTickets = optNum(input, 'minTickets', 0, 100_000);
  const minProfit = optNum(input, 'minProfit', -1e9, 1e9);
  const minZOrCusum = optNum(input, 'minZOrCusum', -100, 1000);

  const excludedGroups = new Set<string>();
  if (effectiveAnchor && excludeSameGroup) {
    for (const g of groupsForPlayer(store, effectiveAnchor)) excludedGroups.add(g);
  }
  const explicitGroup = optStr(input, 'anchorUserGroupId');
  if (explicitGroup) excludedGroups.add(str(asUserGroupId(explicitGroup)));

  const anchorFlags = new Set<string>();
  if (effectiveAnchor) {
    for (const f of patternFlagsFor(store, effectiveAnchor)) anchorFlags.add(f);
  }

  const issuesByPlayer = buildIssueIndex(store);
  const preds = predictionMap(store);

  interface Scored {
    match: LookalikeMatch;
    score: number;
    exTop: number;
    nextP: number | null;
    exactP: number;
    groups: string[];
  }
  const scored: Scored[] = [];

  if (domain === 'gslive') {
    const poolLimit = Math.min(1500, Math.max(Math.ceil(limit) * 8, 200));
    const raw = findSharpLookalikes(store, {
      anchorPlayerId: effectiveAnchor,
      unflaggedOnly,
      limit: poolLimit,
      ...(maxTopWinShare !== undefined ? { maxTopWinShare } : {}),
      ...(minTickets !== undefined ? { minTickets } : {}),
      ...(minProfit !== undefined ? { minProfit } : {}),
      ...(minZOrCusum !== undefined ? { minZOrCusum } : {}),
    });

    for (const r of raw) {
      const key = str(r.playerId).toUpperCase();
      const groups = groupsForPlayer(store, key);
      if (excludeSameGroup && [...groups].some((g) => excludedGroups.has(g))) continue;
      const flags = new Set(
        patternFlagsFor(store, key, field(store.gsPlayerById.get(key), 'flags')),
      );
      if (excludeSingleWinDependent && flags.has('single_win_dependent')) continue;

      const exTop = num(r.profitExcludingTopWin);
      const topBps = Math.round(num(r.topWinSharePct) * 100);
      const stat = store.gsStatById.get(key);
      const exactP =
        stat && field(stat, 'exactWinP') !== undefined
          ? clamp(num(field(stat, 'exactWinP')), 0, 1)
          : 1;
      const nextP = preds.has(key) ? preds.get(key)! : null;
      const nextBps = nextP !== null ? Math.round(nextP * 10000) : 0;
      const issuesCount = (issuesByPlayer.get(key) ?? []).length;
      const pRow = store.gsPlayerById.get(key);
      const risk = pRow ? num(field(pRow, 'risk')) : 0;
      const exTopRoi = risk > 0 ? exTop / risk : 0;
      if (minExTopWinRoi !== undefined && exTopRoi < minExTopWinRoi) continue;

      const topWinShareBps: TopWinShareBps = asTopWinShareBps(topBps);
      const variants = classifyPatternVariants([...flags], {
        topWinShareBps: Number(topWinShareBps),
        exactP: Number(asExactPValue(exactP)),
        nextPosProbBps: nextBps,
        issuesCount,
        exTopWinUsd: exTop,
        groupPeers: num(field(store.gsForensicById.get(key), 'sameGroupFlaggedPeers')),
        sampleSize: num(r.tickets),
      });

      const candFlagsArr = [...flags];
      const sharedFlags = effectiveAnchor
        ? candFlagsArr.filter((f) => anchorFlags.has(f)).sort()
        : [];
      const similarityBps = effectiveAnchor ? jaccardBps(anchorFlags, flags) : 0;

      scored.push({
        match: {
          playerId: key,
          agentId: str(r.agent),
          variants,
          similarityBps,
          sharedFlags,
          exTopWinUsd: exTop,
          topWinShareBps: Number(topWinShareBps),
          reconDirty: issuesCount > 0,
        },
        score: num(r.lookalikeScore),
        exTop,
        nextP,
        exactP,
        groups: ringAware ? [...groups].sort() : [],
      });
    }
  } else {
    // gsBuilder domain: ONLY draw from the PPM/gsBuilder pool — never playerScores.
    for (const row of gsBuilderPool(store)) {
      const key = str(field(row, 'playerId')).toUpperCase();
      if (!key || key === effectiveAnchor) continue;
      const sev = str(field(row, 'severity')).toLowerCase();
      if (unflaggedOnly && sev && sev !== 'none') continue;
      const tix = num(field(row, 'tickets') ?? field(row, 'legs'));
      if (minTickets !== undefined && tix < minTickets) continue;
      const profit = num(field(row, 'profit') ?? field(row, 'evSum'));
      if (minProfit !== undefined && profit < minProfit) continue;

      const topShareRaw = field(row, 'topWinShare');
      const topBps = topShareRaw !== undefined ? Math.round(num(topShareRaw) * 10000) : 0;
      const exTopRaw = field(row, 'profitExcludingTopWin');
      const exTop = exTopRaw !== undefined ? num(exTopRaw) : 0;
      if (maxTopWinShare !== undefined && topBps > maxTopWinShare * 10000) continue;
      if (minExTopWinRoi !== undefined && exTop > 0) {
        const risk = num(field(row, 'risk') ?? field(row, 'stake'));
        if (risk > 0 && exTop / risk < minExTopWinRoi) continue;
      }

      const baseFlags = new Set<string>(flagSet(field(row, 'flags')));
      for (const f of patternFlagsFor(store, key, undefined)) baseFlags.add(f);
      if (profit > 0) baseFlags.add('profit_above_break_even');
      if (excludeSingleWinDependent && baseFlags.has('single_win_dependent')) continue;

      const groups = flagSet(field(row, 'userGroupIds') ?? field(row, 'userGroups'));
      if (excludeSameGroup && [...groups].some((g) => excludedGroups.has(g))) continue;
      const issuesCount = (issuesByPlayer.get(key) ?? []).length;
      const nextP = preds.has(key) ? preds.get(key)! : null;
      const exactP = 1;
      const variants = classifyPatternVariants([...baseFlags], {
        topWinShareBps: topBps,
        exactP,
        nextPosProbBps: nextP !== null ? Math.round(nextP * 10000) : 0,
        issuesCount,
        exTopWinUsd: exTop,
        groupPeers: groups.size,
        sampleSize: tix,
      });
      const sharedFlags = effectiveAnchor
        ? [...baseFlags].filter((f) => anchorFlags.has(f)).sort()
        : [];
      scored.push({
        match: {
          playerId: key,
          agentId: str(field(row, 'agent') ?? field(row, 'agentId')),
          variants,
          similarityBps: effectiveAnchor ? jaccardBps(anchorFlags, baseFlags) : 0,
          sharedFlags,
          exTopWinUsd: exTop,
          topWinShareBps: Number(asTopWinShareBps(topBps)),
          reconDirty: issuesCount > 0,
        },
        score: profit > 0 ? Math.min(100, Math.round(profit / 100)) : 0,
        exTop,
        nextP,
        exactP,
        groups: ringAware ? [...groups].sort() : [],
      });
    }
  }

  scored.sort((a, b) => {
    if (sortBy === 'exTopWin') return b.exTop - a.exTop || b.score - a.score;
    if (sortBy === 'nextPosProb') {
      return (b.nextP ?? -1) - (a.nextP ?? -1) || b.score - a.score;
    }
    if (sortBy === 'exactP') return a.exactP - b.exactP || b.score - a.score;
    return b.score - a.score || b.exTop - a.exTop;
  });

  const top = scored.slice(0, Math.floor(limit));
  return {
    domain,
    totalMatched: scored.length,
    returned: top.length,
    limit: Math.floor(limit),
    sortBy,
    anchorPlayerId: effectiveAnchor ?? null,
    domainBasis:
      domain === 'gslive'
        ? 'gsLive playerScores + gsLive forensic rows (strictly gsLive cohort)'
        : 'gsBuilder/PPM sharp-pool rows only (gsLive playerScores excluded; exTop/topWin fields 0 when absent upstream)',
    filters: {
      unflaggedOnly,
      maxTopWinShare: maxTopWinShare ?? null,
      minExTopWinRoi: minExTopWinRoi ?? null,
      excludeSingleWinDependent,
      ringAware,
      excludeSameGroup,
      excludedGroupCount: excludedGroups.size,
    },
    explanation: focusPlayerId ? buildLookalikeExplanation(store, domain, focusPlayerId) : null,
    matches: top.map((s) => s.match),
  };
}
