import { isPlainRecord } from '../core/coerce.ts';

/**
 * Pure normalizer for `/manager-tools/fixedOddsParlays/index.php`.
 *
 * INTENTIONAL DIVERGENCE FROM UPSTREAM `hun()`:
 * Upstream's UI bundle merges `leagues[]` entries using `${leagueId}-${periodId}-${points}`,
 * omitting `sportId`. That collides two distinct sport-scoped rules (`leagueId === -1`)
 * for different sports (e.g. basketball vs soccer) into a single bucket.
 *
 * We intentionally key by `${sportId}|${leagueId}|${periodId}|${points === null ? '' : String(points)}`
 * and apply deterministic most-specific-wins precedence (Tiers 1–5) so results never depend
 * on array iteration order. Do NOT collapse the merge key back to omit `sportId` unless
 * explicitly mirroring upstream UI bug behavior.
 */

export interface MarketIdSet {
  readonly wildcard: boolean;
  readonly ids: readonly number[];
}

export interface NormalizedFixedOddsLeagueRule {
  readonly key: string;
  readonly sportId: number;
  readonly leagueId: number;
  readonly periodId: number;
  readonly points: number | null;
  readonly marketIds: MarketIdSet;
}

export interface NormalizedFixedOddsLeg {
  readonly count: number;
  readonly price: number;
}

export type FixedOddsParlayType = 'teaser' | 'parlay';

export interface NormalizedFixedOddsParlay {
  readonly fixedParlayId: number | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly type: FixedOddsParlayType;
  readonly legs: readonly NormalizedFixedOddsLeg[];
  readonly leagues: readonly NormalizedFixedOddsLeagueRule[];
  readonly leaguesByKey: ReadonlyMap<string, NormalizedFixedOddsLeagueRule>;
  readonly blockedGroups: readonly number[];
  readonly allowedGroups: readonly number[];
  readonly onPush: unknown;
  readonly droppedRows: number;
}

export interface FixedOddsParlayQuery {
  readonly sportId: number;
  readonly leagueId: number;
  readonly periodId: number;
  readonly marketId: number;
  readonly points?: number | null;
}

export type FixedOddsMatchTier = 1 | 2 | 3 | 4 | 5;

export interface FixedOddsLeagueMatch {
  readonly tier: FixedOddsMatchTier;
  readonly rule: NormalizedFixedOddsLeagueRule;
}

const INT_RE = /^-?\d+$/;

/**
 * Strictly parses finite integers and `/^-?\d+$/` integer strings.
 * Rejects `"12abc"`, `"12.5"`, `12.5`, `""`, `NaN`, booleans, and objects.
 */
export function parseIntStrict(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!INT_RE.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function parseFiniteStrict(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Builds the canonical merge key. Keeps `sportId` explicitly (diverging from upstream `hun()`)
 * and keeps `points: 0` distinct from `null` (`"0"` vs `""`).
 */
export function fixedOddsLeagueMergeKey(
  sportId: number,
  leagueId: number,
  periodId: number,
  points: number | null,
): string {
  return `${sportId}|${leagueId}|${periodId}|${points === null ? '' : String(points)}`;
}

function parseMarketIdSet(raw: unknown): MarketIdSet | null {
  // Upstream HF() accepts scalar or array (NOT comma-separated strings).
  if (raw === null || raw === undefined) {
    return { wildcard: true, ids: [] };
  }
  const items = Array.isArray(raw) ? raw : [raw];
  let wildcard = false;
  const ids = new Set<number>();
  for (const item of items) {
    const parsed = parseIntStrict(item);
    if (parsed === null) return null;
    if (parsed === -1) {
      wildcard = true;
    } else {
      ids.add(parsed);
    }
  }
  return {
    wildcard,
    ids: [...ids].sort((a, b) => a - b),
  };
}

function mergeMarketIdSets(a: MarketIdSet, b: MarketIdSet): MarketIdSet {
  const merged = new Set<number>(a.ids);
  for (const id of b.ids) merged.add(id);
  return {
    wildcard: a.wildcard || b.wildcard,
    ids: [...merged].sort((x, y) => x - y),
  };
}

function isNullish(value: unknown): boolean {
  return value === null || value === undefined;
}

function parseGroupIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<number>();
  for (const item of raw) {
    const n = parseIntStrict(item);
    if (n !== null) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Normalizes a single `fixedOddsParlays` rule payload.
 * Any malformed `leagues[]` or `legs[]` entry increments `droppedRows` without dropping valid rows.
 */
export function normalizeFixedOddsParlay(raw: unknown): NormalizedFixedOddsParlay | null {
  if (!isPlainRecord(raw)) return null;

  let droppedRows = 0;
  const leaguesByKey = new Map<string, NormalizedFixedOddsLeagueRule>();
  const rawLeagues = Array.isArray(raw.leagues) ? raw.leagues : [];

  for (const entry of rawLeagues) {
    if (!isPlainRecord(entry)) {
      droppedRows += 1;
      continue;
    }

    const sportId = isNullish(entry.sportId) ? -1 : parseIntStrict(entry.sportId);
    if (sportId === null) {
      droppedRows += 1;
      continue;
    }

    // Null/undefined leagueId maps to -1 unconditionally:
    //   - non-null sportId + null leagueId -> sport-scoped (Tier 4)
    //   - null sportId + null leagueId     -> global wildcard (-1, -1; Tier 5)
    const leagueId = isNullish(entry.leagueId) ? -1 : parseIntStrict(entry.leagueId);
    if (leagueId === null) {
      droppedRows += 1;
      continue;
    }

    const periodId = isNullish(entry.periodId) ? -1 : parseIntStrict(entry.periodId);
    if (periodId === null) {
      droppedRows += 1;
      continue;
    }

    const points = isNullish(entry.points) ? null : parseFiniteStrict(entry.points);
    if (!isNullish(entry.points) && points === null) {
      droppedRows += 1;
      continue;
    }

    const marketIds = parseMarketIdSet(entry.marketId);
    if (marketIds === null) {
      droppedRows += 1;
      continue;
    }

    const key = fixedOddsLeagueMergeKey(sportId, leagueId, periodId, points);
    const existing = leaguesByKey.get(key);
    if (existing) {
      leaguesByKey.set(key, {
        ...existing,
        marketIds: mergeMarketIdSets(existing.marketIds, marketIds),
      });
    } else {
      leaguesByKey.set(key, { key, sportId, leagueId, periodId, points, marketIds });
    }
  }

  const legs: NormalizedFixedOddsLeg[] = [];
  const rawLegs = Array.isArray(raw.legs) ? raw.legs : [];
  for (const leg of rawLegs) {
    if (!isPlainRecord(leg)) {
      droppedRows += 1;
      continue;
    }
    const count = parseIntStrict(leg.count);
    const price = parseFiniteStrict(leg.price);
    if (count === null || price === null) {
      droppedRows += 1;
      continue;
    }
    legs.push({ count, price });
  }

  const type: FixedOddsParlayType = raw.type === 'teaser' ? 'teaser' : 'parlay';
  return {
    fixedParlayId: isNullish(raw.fixedParlayId) ? null : parseIntStrict(raw.fixedParlayId),
    name: typeof raw.name === 'string' ? raw.name : '',
    enabled: raw.enabled === true,
    type,
    legs,
    leagues: [...leaguesByKey.values()],
    leaguesByKey,
    blockedGroups: parseGroupIds(raw.blockedGroups),
    allowedGroups: parseGroupIds(raw.allowedGroups),
    onPush: type === 'teaser' ? (raw.onPush ?? null) : null,
    droppedRows,
  };
}

function marketMatches(
  rule: NormalizedFixedOddsLeagueRule,
  marketId: number,
): 'concrete' | 'wildcard' | 'none' {
  if (rule.marketIds.ids.includes(marketId)) return 'concrete';
  if (rule.marketIds.wildcard) return 'wildcard';
  return 'none';
}

function pointsMatches(
  rule: NormalizedFixedOddsLeagueRule,
  queryPoints: number | null | undefined,
): boolean {
  if (queryPoints === undefined || queryPoints === null) return rule.points === null;
  return rule.points === queryPoints;
}

/**
 * Resolves the single highest-precedence matching league rule regardless of array order:
 *   Tier 1: concrete league + concrete period + concrete market
 *   Tier 2: concrete league + concrete period + wildcard market (-1)
 *   Tier 3: concrete league + wildcard period (-1)
 *   Tier 4: sport-scoped (`sportId !== -1 && leagueId === -1 && rule.sportId === query.sportId`)
 *   Tier 5: global wildcard (`sportId === -1 && leagueId === -1`)
 */
export function resolveFixedOddsLeagueRule(
  leagues: readonly NormalizedFixedOddsLeagueRule[],
  query: FixedOddsParlayQuery,
): FixedOddsLeagueMatch | null {
  let best: FixedOddsLeagueMatch | null = null;
  const candidate = (tier: FixedOddsMatchTier, rule: NormalizedFixedOddsLeagueRule) => {
    if (!best || tier < best.tier) {
      best = { tier, rule };
    }
  };

  for (const rule of leagues) {
    if (!pointsMatches(rule, query.points)) continue;

    // Tiers 1–3: concrete league match
    if (rule.leagueId !== -1 && rule.leagueId === query.leagueId) {
      if (rule.sportId !== -1 && rule.sportId !== query.sportId) continue;
      if (rule.periodId !== -1 && rule.periodId === query.periodId) {
        const m = marketMatches(rule, query.marketId);
        if (m === 'concrete') candidate(1, rule);
        else if (m === 'wildcard') candidate(2, rule);
      } else if (rule.periodId === -1 && marketMatches(rule, query.marketId) !== 'none') {
        candidate(3, rule);
      }
      continue;
    }

    // Tier 4: sport-scoped wildcard (`sportId !== -1` prevents global (-1,-1) rows from entering Tier 4)
    if (rule.sportId !== -1 && rule.leagueId === -1 && rule.sportId === query.sportId) {
      const periodOk = rule.periodId === -1 || rule.periodId === query.periodId;
      if (periodOk && marketMatches(rule, query.marketId) !== 'none') {
        candidate(4, rule);
      }
      continue;
    }

    // Tier 5: global wildcard (`sportId === -1 && leagueId === -1`) only
    if (rule.sportId === -1 && rule.leagueId === -1) {
      const periodOk = rule.periodId === -1 || rule.periodId === query.periodId;
      if (periodOk && marketMatches(rule, query.marketId) !== 'none') {
        candidate(5, rule);
      }
    }
  }

  return best;
}
