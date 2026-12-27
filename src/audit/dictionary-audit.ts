import { AUDIT_DOMAIN_ADAPTER_LIST, AUDIT_DOMAIN_BRANDING } from './domains.ts';
import type { Fantasy402Report } from './fantasy402.ts';
import { MANAGER_TOOLS_PROFILE_KINDS } from './manager-tools-contract.ts';
import { MANAGER_TOOLS_CORE_MARKET_LABELS } from './manager-tools-contracts.ts';
import type { MarketRegistryRow, MarketRegistrySummary } from './market-registry.ts';
import { PPM_QUALIFICATION_CHANNELS, type PpmReport } from './ppm.ts';
import { canonicalSportOf } from './profiling-data.ts';
import type { ProfilingReport } from './profiling-engine.ts';
import { canonicalSportForLeague, LEAGUE_TO_SPORT } from './sport-league.ts';
import type { MarketScore, PlayerScore, ReportingMetadata } from './types.ts';
import type { WinnerBreakdownReport } from './winner-breakdowns.ts';

export type DictionaryScope = 'global' | 'domain' | 'brand';

export type DictionaryTermKind =
  | 'sport'
  | 'sport_alias'
  | 'sport_group'
  | 'league'
  | 'market'
  | 'market_kind'
  | 'market_id_scope'
  | 'league_scope'
  | 'profile_kind'
  | 'market_category'
  | 'period'
  | 'channel'
  | 'wager_type'
  | 'domain'
  | 'brand';

export type DictionaryStatus =
  'canonical' | 'domain-specific' | 'conflict' | 'misdefined' | 'missing' | 'unsupported';

export interface DictionaryAuditRow {
  readonly term: string;
  readonly kind: DictionaryTermKind;
  readonly scope: DictionaryScope;
  /** Domain ids where the observed variant appears; empty for global-only definitions. */
  readonly domains: readonly string[];
  readonly canonical: string;
  readonly variants: readonly string[];
  readonly definedIn: string;
  readonly status: DictionaryStatus;
  readonly note: string;
}

export interface DictionaryAuditSummary {
  readonly totalRows: number;
  readonly byScope: Record<DictionaryScope, number>;
  readonly byStatus: Record<DictionaryStatus, number>;
  readonly byKind: Record<string, number>;
}

export interface DictionaryAuditReport {
  readonly generatedAt: string | null;
  readonly summary: DictionaryAuditSummary;
  readonly rows: readonly DictionaryAuditRow[];
}

export interface DictionaryAuditInput {
  readonly generatedAt?: string | null;
  readonly metadata?: ReportingMetadata;
  readonly marketRegistry?: {
    readonly rows: readonly MarketRegistryRow[];
    readonly summary: MarketRegistrySummary;
  };
  readonly ppmReport?: PpmReport | null;
  readonly marketScores?: readonly MarketScore[];
  readonly playerScores?: readonly PlayerScore[];
  readonly winnerBreakdownReport?: WinnerBreakdownReport;
  readonly fantasy402Report?: Fantasy402Report;
  readonly profilingReport?: ProfilingReport;
}

const STATUS_ORDER: readonly DictionaryStatus[] = [
  'misdefined',
  'conflict',
  'missing',
  'unsupported',
  'domain-specific',
  'canonical',
];

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set([...values].map((value) => value.trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
}

function normalizedLabel(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');
}

function canonicalSportLabel(value: string): string {
  const raw = value.trim();
  if (!raw) return 'UNKNOWN';
  return canonicalSportOf(raw);
}

function isCompositeSport(value: string): boolean {
  return /[/,;&|]/.test(value);
}

function prettyDomainList(domains: Iterable<string>): string {
  const list = sortedUnique(domains);
  return list.length > 0 ? list.join(', ') : 'global';
}

/**
 * Audits the report taxonomy and classifies each dictionary surface as global,
 * domain-scoped, or brand-scoped. This is intentionally descriptive: it exposes
 * conflicts and misdefinitions instead of silently rewriting report data.
 */
export function buildDictionaryAudit(input: DictionaryAuditInput): DictionaryAuditReport {
  const rows: DictionaryAuditRow[] = [];
  const add = (row: DictionaryAuditRow): void => {
    rows.push(row);
  };

  const metadata = input.metadata;
  const metadataSportsById = new Map<string, string>();
  for (const [id, entry] of Object.entries(metadata?.eventsMetadata?.sports ?? {})) {
    if (entry?.n?.trim()) metadataSportsById.set(id, entry.n.trim());
  }
  const metadataSyntheticSportsById = new Map<string, string>();
  for (const [id, entry] of Object.entries(metadata?.eventsMetadata?.syntheticSports ?? {})) {
    if (entry?.n?.trim()) metadataSyntheticSportsById.set(id, entry.n.trim());
  }
  const countryNameById = new Map<string, string>();
  for (const [id, entry] of Object.entries(metadata?.eventsMetadata?.countries ?? {})) {
    const label = entry?.n?.trim() || entry?.code?.trim() || '';
    if (label) countryNameById.set(id, label);
  }
  const countryIdByLeagueId = new Map<string, string>();
  for (const decl of metadata?.leagueDeclarations ?? []) {
    const lid = decl.leagueId !== undefined ? String(decl.leagueId).trim() : '';
    const cid = decl.countryId !== undefined ? String(decl.countryId).trim() : '';
    if (lid && cid && !countryIdByLeagueId.has(lid)) countryIdByLeagueId.set(lid, cid);
  }

  interface MetadataLeague {
    readonly id: string;
    readonly name: string;
    readonly sportId: string;
    readonly sportName: string;
    readonly canonicalSport: string;
    readonly countryName: string;
  }
  const metadataLeaguesById = new Map<string, MetadataLeague>();
  const metadataLeaguesByExactName = new Map<string, MetadataLeague[]>();
  const metadataLeaguesByNormalized = new Map<string, MetadataLeague[]>();
  const pushLeagueIndex = (
    index: Map<string, MetadataLeague[]>,
    key: string,
    league: MetadataLeague,
  ): void => {
    if (!key) return;
    const list = index.get(key) ?? [];
    if (!list.some((entry) => entry.id === league.id)) list.push(league);
    index.set(key, list);
  };
  for (const [id, entry] of Object.entries(metadata?.eventsMetadata?.leagues ?? {})) {
    const name = entry?.n?.trim();
    if (!name) continue;
    const sportId = String(entry.platformSport ?? entry.s ?? '');
    const sportName =
      metadataSportsById.get(sportId) ?? metadataSyntheticSportsById.get(sportId) ?? '';
    const canonicalSport = sportName ? canonicalSportLabel(sportName) : '';
    const countryId =
      (entry.c !== undefined ? String(entry.c).trim() : '') || countryIdByLeagueId.get(id) || '';
    const countryName = countryId ? (countryNameById.get(countryId) ?? '') : '';
    const league: MetadataLeague = { id, name, sportId, sportName, canonicalSport, countryName };
    metadataLeaguesById.set(id, league);
    pushLeagueIndex(metadataLeaguesByExactName, name.toUpperCase(), league);
    pushLeagueIndex(metadataLeaguesByNormalized, normalizedLabel(name), league);
    if (entry.sn?.trim()) {
      pushLeagueIndex(metadataLeaguesByNormalized, normalizedLabel(entry.sn), league);
    }
  }
  const findMetadataLeagues = (league: string): MetadataLeague[] =>
    metadataLeaguesByExactName.get(league.trim().toUpperCase()) ??
    metadataLeaguesByNormalized.get(normalizedLabel(league)) ??
    [];
  const resolveMetadataLeague = (
    league: string,
    observedSport?: string,
    observedLeagueId?: string,
  ): { league?: MetadataLeague; ambiguous?: MetadataLeague[]; matchedIds?: string[] } => {
    if (observedLeagueId) {
      const direct = metadataLeaguesById.get(observedLeagueId.trim());
      if (direct) return { league: direct };
    }
    const candidates = findMetadataLeagues(league);
    if (candidates.length === 1) return { league: candidates[0] };
    if (candidates.length === 0) return {};
    if (observedSport) {
      const sport = canonicalSportLabel(observedSport);
      const matching = candidates.filter((entry) => entry.canonicalSport === sport);
      if (matching.length >= 1) {
        return {
          league: matching[0],
          ambiguous: candidates,
          matchedIds: matching.map((entry) => entry.id),
        };
      }
    }
    const distinctSports = sortedUnique(candidates.map((entry) => entry.canonicalSport));
    if (distinctSports.length === 1) {
      return {
        league: candidates[0],
        ambiguous: candidates,
        matchedIds: candidates.map((entry) => entry.id),
      };
    }
    return { ambiguous: candidates };
  };

  interface MarketOverrideMeta {
    readonly context: string;
    readonly label: string;
  }
  const metadataMarketOverrides = new Map<string, MarketOverrideMeta[]>();
  const addMarketOverride = (marketId: string, context: string, label: string): void => {
    const cleanId = String(marketId ?? '').trim();
    const cleanLabel = String(label ?? '').trim();
    if (!cleanId || !cleanLabel) return;
    const list = metadataMarketOverrides.get(cleanId) ?? [];
    if (!list.some((entry) => entry.context === context && entry.label === cleanLabel)) {
      list.push({ context, label: cleanLabel });
    }
    metadataMarketOverrides.set(cleanId, list);
  };
  for (const [leagueId, markets] of Object.entries(metadata?.leagueMarkets?.markets ?? {})) {
    const leagueName =
      metadata?.eventsMetadata?.leagues?.[leagueId]?.n ??
      metadata?.eventsMetadata?.leagues?.[leagueId]?.sn ??
      leagueId;
    for (const [marketId, label] of Object.entries(markets ?? {})) {
      addMarketOverride(marketId, 'league:' + leagueName, label);
    }
  }
  for (const [sportId, markets] of Object.entries(metadata?.sportOverrideMarkets?.markets ?? {})) {
    const sportName = metadataSportsById.get(sportId) ?? sportId;
    for (const [marketId, label] of Object.entries(markets ?? {})) {
      addMarketOverride(marketId, 'sport:' + sportName, label);
    }
  }
  for (const [sportId, sport] of Object.entries(metadata?.eventsMetadata?.sports ?? {})) {
    const sportName = sport?.n?.trim() || sportId;
    for (const [marketId, label] of Object.entries(sport?.mn ?? {})) {
      addMarketOverride(marketId, 'sportMeta:' + sportName, label);
    }
  }
  for (const [sportId, sport] of Object.entries(metadata?.eventsMetadata?.syntheticSports ?? {})) {
    const sportName = sport?.n?.trim() || sportId;
    for (const [marketId, label] of Object.entries(sport?.mn ?? {})) {
      addMarketOverride(marketId, 'syntheticSport:' + sportName, label);
    }
  }

  const metadataPeriodSuggestion = new Map<
    string,
    { code: string; canonical: string; scopeKey: string }
  >();
  const suggestionForPeriodCode = (code: string): string => {
    const normalized = code.trim().toLowerCase();
    if (normalized === 'm') return 'FULL_GAME';
    if (normalized === 'h1') return '1H';
    if (normalized === 'h2') return '2H';
    if (normalized === 'ht') return 'HALF';
    if (/^s\d+$/.test(normalized)) return 'PERIOD_' + normalized.slice(1);
    return '';
  };
  const registerMetadataPeriods = (
    periods: Record<string, string> | undefined,
    scopeKey: string,
  ): void => {
    for (const [code, name] of Object.entries(periods ?? {})) {
      if (!name || code.startsWith('L_')) continue;
      const key = name.trim().toUpperCase();
      if (!key) continue;
      const candidate = { code, canonical: suggestionForPeriodCode(code), scopeKey };
      if (!metadataPeriodSuggestion.has(key) || candidate.canonical) {
        metadataPeriodSuggestion.set(key, candidate);
      }
    }
  };
  for (const [sportId, periods] of Object.entries(metadata?.sportPeriods?.periods ?? {})) {
    registerMetadataPeriods(periods, 'sport:' + (metadataSportsById.get(sportId) ?? sportId));
  }
  for (const [sportId, periods] of Object.entries(metadata?.sportOverridePeriods?.periods ?? {})) {
    registerMetadataPeriods(
      periods,
      'sportOverride:' + (metadataSportsById.get(sportId) ?? sportId),
    );
  }
  for (const [leagueId, periods] of Object.entries(metadata?.leaguePeriods?.periods ?? {})) {
    registerMetadataPeriods(
      periods,
      'league:' + (metadata?.eventsMetadata?.leagues?.[leagueId]?.n ?? leagueId),
    );
  }
  for (const [sportId, sport] of Object.entries(metadata?.eventsMetadata?.sports ?? {})) {
    registerMetadataPeriods(sport?.pn, 'sportMeta:' + (sport?.n?.trim() || sportId));
  }
  for (const [sportId, sport] of Object.entries(metadata?.eventsMetadata?.syntheticSports ?? {})) {
    registerMetadataPeriods(sport?.pn, 'syntheticSport:' + (sport?.n?.trim() || sportId));
  }

  // -------------------------------------------------------------------------
  // Domain and brand registry (business scope vs presentation scope)
  // -------------------------------------------------------------------------
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    const id = adapter.spec.id;
    const brand = AUDIT_DOMAIN_BRANDING[id];
    add({
      term: id,
      kind: 'domain',
      scope: 'domain',
      domains: [id],
      canonical: adapter.spec.longLabel,
      variants: sortedUnique([
        adapter.spec.label,
        adapter.spec.shortLabel,
        ...adapter.spec.aliases,
        ...adapter.bot.commandAliases,
      ]),
      definedIn:
        'src/audit/domain-adapters/' +
        id +
        '.ts AuditDomainSpec + src/audit/domains.ts AUDIT_DOMAIN_ADAPTERS',
      status: 'domain-specific',
      note:
        'Business scope key. Brand: ' +
        brand.emoji +
        ' ' +
        brand.label +
        ' (' +
        brand.shortLabel +
        '). Bot commands: ' +
        adapter.bot.commandAliases.map((c) => '/' + c).join(', ') +
        '.',
    });
    add({
      term: brand.wordmark,
      kind: 'brand',
      scope: 'brand',
      domains: [id],
      canonical: brand.label,
      variants: sortedUnique([brand.shortLabel, brand.emoji + ' ' + brand.label, brand.wordmark]),
      definedIn:
        'src/audit/domain-adapters/' +
        id +
        '.ts branding + src/audit/domains.ts AUDIT_DOMAIN_BRANDING',
      status: 'domain-specific',
      note: 'Presentation-only brand identity. The brand layer owns wordmark, emoji, accent and surface tokens; it does not define sport, market, period or channel semantics.',
    });
  }

  // -------------------------------------------------------------------------
  // Sports and sport/league compatibility
  // -------------------------------------------------------------------------
  const canonicalSports = new Set<string>();
  const observedSportVariants = new Map<string, Set<string>>();
  const observedSportDomains = new Map<string, Set<string>>();
  const sportVariantSurfaces = new Map<string, Set<string>>();
  const sportVariantDomains = new Map<string, Set<string>>();
  const noteSport = (
    raw: string,
    domain: string,
    surface: string,
    canonical = canonicalSportLabel(raw),
  ): void => {
    if (!raw.trim()) return;
    canonicalSports.add(canonical);
    if (!observedSportVariants.has(canonical)) observedSportVariants.set(canonical, new Set());
    observedSportVariants.get(canonical)!.add(raw.trim());
    if (!observedSportDomains.has(canonical)) observedSportDomains.set(canonical, new Set());
    observedSportDomains.get(canonical)!.add(domain);
    if (raw.trim().toUpperCase() !== canonical) {
      if (!sportVariantSurfaces.has(raw.trim())) sportVariantSurfaces.set(raw.trim(), new Set());
      sportVariantSurfaces.get(raw.trim())!.add(surface);
      if (!sportVariantDomains.has(raw.trim())) sportVariantDomains.set(raw.trim(), new Set());
      sportVariantDomains.get(raw.trim())!.add(domain);
    }
  };

  for (const mappedSport of Object.values(LEAGUE_TO_SPORT)) {
    canonicalSports.add(canonicalSportOf(mappedSport));
  }

  for (const leg of input.profilingReport?.dataset.legs ?? []) {
    noteSport(leg.sport, leg.domain, 'profiling slice/leg', leg.sport || 'UNKNOWN');
  }
  for (const market of input.ppmReport?.markets ?? []) {
    noteSport(market.sport, 'gsbuilder', 'ppm_market_ev.csv');
  }
  for (const event of input.ppmReport?.events ?? []) {
    noteSport(event.sport, 'gsbuilder', 'ppm_event_ev.csv');
  }
  for (const score of input.playerScores ?? []) {
    noteSport(score.topSport, 'gslive', 'player_scores.topSport');
  }
  for (const wager of input.fantasy402Report?.wagers ?? []) {
    const raw = String(wager.sport ?? '').trim();
    if (!raw) continue;
    if (raw === 'MULTI_SPORT' && Array.isArray(wager.sports) && wager.sports.length > 0) {
      const sportsList: readonly unknown[] = wager.sports;
      for (const component of sportsList) {
        if (typeof component === 'string' && component.trim()) {
          noteSport(component, 'fantasy402', 'fantasy402_wagers.sports');
        }
      }
      continue;
    }
    if (isCompositeSport(raw)) {
      const parts = raw.split(/[/,;&|]+/).map((part) => canonicalSportLabel(part));
      add({
        term: raw,
        kind: 'sport_alias',
        scope: 'domain',
        domains: ['fantasy402'],
        canonical: sortedUnique(parts).join('+'),
        variants: [raw],
        definedIn:
          'src/audit/fantasy402.ts Fantasy402WagerRow.sport + src/audit/fantasy402.ts bundle normalization',
        status: 'misdefined',
        note: 'F402 raw wager sport concatenates multiple sports instead of storing a single canonical sport (or an explicit sport mix).',
      });
    } else {
      noteSport(raw, 'fantasy402', 'fantasy402_wagers.sport');
    }
  }

  const metadataSportIdsByCanonical = new Map<string, string[]>();
  for (const [id, name] of metadataSportsById.entries()) {
    const canonical = canonicalSportLabel(name);
    const ids = metadataSportIdsByCanonical.get(canonical) ?? [];
    ids.push(id);
    metadataSportIdsByCanonical.set(canonical, ids);
  }

  for (const sport of sortedUnique(canonicalSports)) {
    const metadataIds = metadataSportIdsByCanonical.get(sport) ?? [];
    const variants = sortedUnique([
      ...(observedSportVariants.get(sport) ?? []),
      ...metadataIds.map((id) => 'sportId:' + id),
    ]);
    const domains = sortedUnique(observedSportDomains.get(sport) ?? []);
    add({
      term: sport,
      kind: 'sport',
      scope: 'global',
      domains,
      canonical: sport,
      variants,
      definedIn:
        metadataIds.length > 0
          ? 'metadata.eventsMetadata.sports (Manager Tools /live/data) + src/audit/profiling-data.ts canonicalSportOf'
          : 'src/audit/sport-league.ts LEAGUE_TO_SPORT + src/audit/profiling-data.ts canonicalSportOf',
      status: 'canonical',
      note:
        'Global canonical sport family' +
        (variants.length > 1 ? '. Observed/source variants: ' + variants.join(' | ') + '.' : '.') +
        (domains.length > 0 ? ' Observed in: ' + domains.join(', ') + '.' : ''),
    });
  }

  for (const [id, name] of metadataSportsById.entries()) {
    const canonical = canonicalSportLabel(name);
    if (canonicalSports.has(canonical)) continue;
    add({
      term: canonical,
      kind: 'sport',
      scope: 'global',
      domains: [],
      canonical,
      variants: sortedUnique([name, 'sportId:' + id]),
      definedIn: 'metadata.eventsMetadata.sports (Manager Tools /live/data)',
      status: 'canonical',
      note: 'Server-defined Manager Tools sport dictionary entry; not observed in the current report window.',
    });
  }
  for (const [id, name] of metadataSyntheticSportsById.entries()) {
    add({
      term: name,
      kind: 'sport_group',
      scope: 'global',
      domains: [],
      canonical: name,
      variants: ['syntheticSportId:' + id],
      definedIn: 'metadata.eventsMetadata.syntheticSports (Manager Tools /live/data)',
      status: 'domain-specific',
      note: 'Manager Tools synthetic sport/event bucket, not a canonical sport family.',
    });
  }

  for (const [variant, surfaces] of [...sportVariantSurfaces.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const canonical = canonicalSportLabel(variant);
    add({
      term: variant,
      kind: 'sport_alias',
      scope: 'global',
      domains: sortedUnique(sportVariantDomains.get(variant) ?? []),
      canonical,
      variants: [variant],
      definedIn:
        surfaces.has('ppm_market_ev.csv') || surfaces.has('ppm_event_ev.csv')
          ? 'src/audit/ppm.ts splitSportLeague (raw sport passed through) vs src/audit/profiling-data.ts canonicalSportOf'
          : 'src/audit/scoring.ts / src/audit/normalize.ts raw sportName vs src/audit/profiling-data.ts canonicalSportOf',
      status: 'misdefined',
      note:
        'Non-canonical sport alias observed in final report surfaces (' +
        [...surfaces].join(', ') +
        ') while the global canonical spelling is ' +
        canonical +
        '.',
    });
  }

  for (const profileKind of MANAGER_TOOLS_PROFILE_KINDS) {
    add({
      term: profileKind.kind,
      kind: 'profile_kind',
      scope: 'global',
      domains: [],
      canonical: profileKind.label,
      variants: [profileKind.kind],
      definedIn:
        'src/audit/manager-tools-contract.ts MANAGER_TOOLS_PROFILE_KINDS (upstream Ua/Psn)',
      status: 'canonical',
      note: profileKind.assignableSharedProfile
        ? 'Upstream Manager Tools profile kind (assignable shared profile: kind !== "player").'
        : 'Upstream Manager Tools profile kind for player-specific overrides (excluded from shared allGroups).',
    });
  }

  for (const [marketCategory, marketIds] of Object.entries(
    metadata?.marketIdsByCategory ?? {},
  ).sort(([a], [b]) => a.localeCompare(b))) {
    add({
      term: marketCategory,
      kind: 'market_category',
      scope: 'global',
      domains: [],
      canonical: marketCategory,
      variants: ['marketIds:' + (Array.isArray(marketIds) ? marketIds.length : 0)],
      definedIn: 'metadata.marketIdsByCategory (Manager Tools getMarketIdsByCategory)',
      status: 'canonical',
      note: 'Manager Tools market category from metadata.marketIdsByCategory (distinct from upstream profile kinds agent | custom | line-type | player).',
    });
  }

  for (const [league, canonicalSport] of Object.entries(LEAGUE_TO_SPORT).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    add({
      term: league,
      kind: 'league',
      scope: 'global',
      domains: [],
      canonical: canonicalSport,
      variants: [],
      definedIn: 'src/audit/sport-league.ts LEAGUE_TO_SPORT',
      status: 'canonical',
      note: 'Global league-to-sport compatibility rule.',
    });
  }

  interface ObservedLeagueBucket {
    readonly league: string;
    readonly domains: Set<string>;
    readonly sports: Set<string>;
    readonly leagueIds: Set<string>;
    readonly perSport: Map<string, { domains: Set<string>; leagueIds: Set<string> }>;
  }
  const observedLeagues = new Map<string, ObservedLeagueBucket>();
  const noteLeague = (league: string, domain: string, sport = '', leagueId = ''): void => {
    const clean = league.trim().toUpperCase();
    if (!clean || clean === 'UNKNOWN' || clean === '—') return;
    let bucket = observedLeagues.get(clean);
    if (!bucket) {
      bucket = {
        league: clean,
        domains: new Set(),
        sports: new Set(),
        leagueIds: new Set(),
        perSport: new Map(),
      };
      observedLeagues.set(clean, bucket);
    }
    bucket.domains.add(domain);
    const cleanSport = sport.trim() ? canonicalSportLabel(sport) : '';
    const cleanLeagueId = leagueId.trim();
    if (cleanSport) {
      bucket.sports.add(cleanSport);
      let sportEntry = bucket.perSport.get(cleanSport);
      if (!sportEntry) {
        sportEntry = { domains: new Set(), leagueIds: new Set() };
        bucket.perSport.set(cleanSport, sportEntry);
      }
      sportEntry.domains.add(domain);
      if (cleanLeagueId) sportEntry.leagueIds.add(cleanLeagueId);
    }
    if (cleanLeagueId) bucket.leagueIds.add(cleanLeagueId);
  };
  for (const leg of input.profilingReport?.dataset.legs ?? []) {
    noteLeague(leg.subSport, leg.domain, leg.sport, leg.leagueId ?? '');
  }
  for (const score of input.playerScores ?? []) {
    noteLeague(score.topLeague, 'gslive', score.topSport);
  }
  for (const market of input.ppmReport?.markets ?? []) {
    noteLeague(market.league, 'gsbuilder', market.sport);
  }
  for (const event of input.ppmReport?.events ?? []) {
    noteLeague(event.league, 'gsbuilder', event.sport);
  }

  const emitObservedLeagueRow = (
    league: string,
    domains: readonly string[],
    observedSport: string | undefined,
    leagueIds: readonly string[],
  ): void => {
    const resolvedMetadata = resolveMetadataLeague(
      league,
      observedSport,
      leagueIds.length === 1 ? leagueIds[0] : undefined,
    );
    const metadataLeague = resolvedMetadata.league;
    const ambiguousLeagues = resolvedMetadata.ambiguous ?? [];
    const matchedIds = sortedUnique([
      ...(metadataLeague ? [metadataLeague.id] : []),
      ...(resolvedMetadata.matchedIds ?? []),
      ...leagueIds,
    ]);
    const localExpected = canonicalSportForLeague(league);
    if (!metadataLeague && ambiguousLeagues.length === 0 && LEAGUE_TO_SPORT[league]) return;
    const ambiguous = !metadataLeague && ambiguousLeagues.length > 1;
    const canonical = metadataLeague?.canonicalSport || localExpected || '';
    add({
      term: league,
      kind: 'league',
      scope: 'global',
      domains: sortedUnique(domains),
      canonical: ambiguous
        ? sortedUnique(ambiguousLeagues.map((entry) => entry.canonicalSport)).join(' | ')
        : canonical,
      variants: metadataLeague
        ? sortedUnique([
            ...matchedIds.map((id) => 'leagueId:' + id),
            metadataLeague.sportId ? 'sportId:' + metadataLeague.sportId : '',
            metadataLeague.sportName,
            metadataLeague.countryName ? 'country:' + metadataLeague.countryName : '',
          ])
        : ambiguous
          ? sortedUnique(
              ambiguousLeagues.map(
                (entry) => 'leagueId:' + entry.id + ' / sportId:' + entry.sportId,
              ),
            )
          : localExpected
            ? sortedUnique(['local-map:' + league, ...leagueIds.map((id) => 'leagueId:' + id)])
            : leagueIds.map((id) => 'leagueId:' + id),
      definedIn: metadataLeague
        ? 'metadata.eventsMetadata.leagues (Manager Tools /live/data) leagueId=' +
          metadataLeague.id +
          ' sportId=' +
          metadataLeague.sportId
        : ambiguous
          ? 'metadata.eventsMetadata.leagues (Manager Tools /live/data)'
          : localExpected
            ? 'src/audit/sport-league.ts LEAGUE_TO_SPORT (local fallback)'
            : 'src/audit/sport-league.ts LEAGUE_TO_SPORT',
      status: ambiguous ? 'conflict' : canonical ? 'canonical' : 'missing',
      note: metadataLeague
        ? 'Server-defined league dictionary entry mapped to sport ' +
          (metadataLeague.sportName || metadataLeague.sportId || 'UNKNOWN') +
          (metadataLeague.countryName ? ' (' + metadataLeague.countryName + ')' : '') +
          '.' +
          (ambiguousLeagues.length > 1
            ? ' League name appears under ' +
              ambiguousLeagues.length +
              ' Manager Tools league IDs; resolved by observed sport/leagueId.'
            : '')
        : ambiguous
          ? 'League name is ambiguous across ' +
            ambiguousLeagues.length +
            ' Manager Tools league IDs/sports (' +
            sortedUnique(ambiguousLeagues.map((entry) => entry.canonicalSport)).join(', ') +
            '). The report stores only the display name in subSport and drops leagueId, so sport/league identity cannot be resolved uniquely.'
          : localExpected
            ? 'Observed league is absent from Manager Tools metadata; local LEAGUE_TO_SPORT fallback maps it to ' +
              localExpected +
              '.'
            : 'Observed league has no entry in Manager Tools metadata or the local LEAGUE_TO_SPORT fallback. isLeagueSportCompatible() treats unmapped leagues as compatible/pass-through.',
    });
  };

  for (const [league, bucket] of [...observedLeagues.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const observedSports = sortedUnique(bucket.sports);
    const leagueIds = sortedUnique(bucket.leagueIds);
    // When the same display name legitimately spans multiple sports in this window (e.g. Italy Serie B
    // in both Soccer and Basketball), resolve each (league, sport) pair independently if every sport
    // resolves cleanly against Manager Tools metadata.
    if (
      observedSports.length > 1 &&
      observedSports.every((sport) => {
        const entry = bucket.perSport.get(sport);
        const ids = sortedUnique(entry?.leagueIds ?? []);
        return Boolean(
          resolveMetadataLeague(league, sport, ids.length === 1 ? ids[0] : undefined).league,
        );
      })
    ) {
      for (const sport of observedSports) {
        const entry = bucket.perSport.get(sport);
        emitObservedLeagueRow(
          league,
          sortedUnique(entry?.domains ?? bucket.domains),
          sport,
          sortedUnique(entry?.leagueIds ?? []),
        );
      }
      continue;
    }
    emitObservedLeagueRow(
      league,
      sortedUnique(bucket.domains),
      observedSports.length === 1 ? observedSports[0] : undefined,
      leagueIds,
    );
  }

  // Detect explicit sport/league contradictions where a mapping exists.
  for (const leg of input.profilingReport?.dataset.legs ?? []) {
    const league = leg.subSport.trim().toUpperCase();
    if (!league) continue;
    const resolved = resolveMetadataLeague(league, leg.sport, leg.leagueId);
    const metadataLeague = resolved.league;
    const expected =
      metadataLeague?.canonicalSport ??
      (resolved.ambiguous ? undefined : canonicalSportForLeague(league));
    const sport = canonicalSportLabel(leg.sport);
    if (expected && expected !== sport) {
      add({
        term: league,
        kind: 'league',
        scope: 'global',
        domains: [leg.domain],
        canonical: expected,
        variants: [sport],
        definedIn: metadataLeague
          ? 'metadata.eventsMetadata.leagues (Manager Tools /live/data) + src/audit/profiling-data.ts'
          : 'src/audit/sport-league.ts + src/audit/profiling-data.ts',
        status: 'conflict',
        note:
          'Observed league with sport ' +
          sport +
          ', but ' +
          (metadataLeague ? 'Manager Tools metadata' : 'LEAGUE_TO_SPORT') +
          ' resolves it to ' +
          expected +
          '.',
      });
    }
  }

  const gsliveLeagueLegs = (input.profilingReport?.dataset.legs ?? []).filter(
    (leg) => leg.domain === 'gslive' && leg.subSport.trim().length > 0,
  );
  const leagueScopeHasIds =
    gsliveLeagueLegs.length > 0 && gsliveLeagueLegs.every((leg) => Boolean(leg.leagueId?.trim()));
  add({
    term: 'leagueId scope',
    kind: 'league_scope',
    scope: 'global',
    domains: ['gslive', 'gsbuilder'],
    canonical: '(sportId, leagueId)',
    variants: ['subSport / league display name', 'leagueId', 'sportId'],
    definedIn:
      'metadata.eventsMetadata.leagues (Manager Tools /live/data, keyed by numeric leagueId) + src/audit/profiling-data.ts ProfileLeg.{sportId,leagueId}',
    status: leagueScopeHasIds ? 'canonical' : 'misdefined',
    note: leagueScopeHasIds
      ? 'ProfileLeg preserves numeric (sportId, leagueId) from NormalizedLeg alongside display subSport, allowing unique resolution against metadata.eventsMetadata.leagues.'
      : 'Manager Tools league identity is keyed by numeric leagueId and sportId; the same league name can exist under multiple sports. Raw NormalizedLeg retains sportId/leagueId, but ProfileLeg and report dimensions retain only the display name (subSport), so name-only resolution is ambiguous and loses the authoritative sport mapping.',
  });

  // marketScores.sport is populated from leg.sportGroup (league for major leagues).
  const canonicalSportSet = new Set(sortedUnique(canonicalSports));
  const marketScoreSports = new Map<string, Set<string>>();
  for (const score of input.marketScores ?? []) {
    const raw = score.sport.trim();
    if (!raw) continue;
    const metadataLeague = resolveMetadataLeague(raw).league;
    const expectedSport =
      metadataLeague?.canonicalSport ??
      LEAGUE_TO_SPORT[raw.toUpperCase()] ??
      canonicalSportLabel(raw);
    if (!canonicalSportSet.has(raw.toUpperCase()) || raw.toUpperCase() !== expectedSport) {
      if (!marketScoreSports.has(raw)) marketScoreSports.set(raw, new Set());
      marketScoreSports.get(raw)!.add(expectedSport);
    }
  }
  for (const [raw, expected] of [...marketScoreSports.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const expectedSport = [...expected][0] ?? canonicalSportLabel(raw);
    add({
      term: raw,
      kind: 'sport_group',
      scope: 'global',
      domains: ['gslive'],
      canonical: expectedSport,
      variants: [raw],
      definedIn:
        'src/audit/scoring.ts scoreMarketSegments ({ sport: leg.sportGroup }) → market_pricing_scores.csv',
      status: 'misdefined',
      note:
        'market_pricing_scores.csv labels this column "sport", but scoring.ts fills it from leg.sportGroup. For major leagues sportGroup is the league (e.g. NFL/NBA), so sport and league are mixed in one dictionary column. Canonical sport should be ' +
        expectedSport +
        '.',
    });
  }

  // -------------------------------------------------------------------------
  // Markets and market rules
  // -------------------------------------------------------------------------
  interface MarketObservation {
    readonly id: string;
    registry?: MarketRegistryRow;
    readonly domains: Set<string>;
    readonly names: Set<string>;
    readonly kinds: Set<string>;
    ppmLegs: number;
    ppmRows: number;
  }
  const marketObs = new Map<string, MarketObservation>();
  const ensureMarket = (id: string): MarketObservation => {
    let entry = marketObs.get(id);
    if (!entry) {
      entry = {
        id,
        domains: new Set(),
        names: new Set(),
        kinds: new Set(),
        ppmLegs: 0,
        ppmRows: 0,
      };
      marketObs.set(id, entry);
    }
    return entry;
  };

  for (const row of input.marketRegistry?.rows ?? []) {
    if (row.observedLegs <= 0) continue;
    const entry = ensureMarket(row.marketId);
    entry.registry = row;
    entry.domains.add('gslive');
    if (row.description) entry.names.add(row.description);
    if (row.ruleFamily) entry.kinds.add(row.ruleFamily);
  }
  for (const row of input.ppmReport?.markets ?? []) {
    const entry = ensureMarket(row.marketId);
    entry.domains.add('gsbuilder');
    entry.ppmLegs += Number(row.legs ?? 0);
    entry.ppmRows += 1;
    if (row.market) entry.names.add(row.market);
    if (row.marketKind) entry.kinds.add(row.marketKind);
  }
  for (const score of input.playerScores ?? []) {
    const id = String(score.topMarketId ?? '').trim();
    if (!id || id === 'UNKNOWN') continue;
    const entry = ensureMarket(id);
    entry.domains.add('gslive');
    if (score.topMarket) entry.names.add(score.topMarket);
  }
  for (const row of input.winnerBreakdownReport?.rows ?? []) {
    if (!row.marketId || row.domain === 'fantasy402') continue;
    const entry = ensureMarket(row.marketId);
    entry.domains.add(row.domain);
  }

  for (const entry of [...marketObs.values()].sort((a, b) => {
    const an = Number(a.id);
    const bn = Number(b.id);
    if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
    return a.id.localeCompare(b.id);
  })) {
    if (!/^\d+$/.test(entry.id)) continue;
    const registry = entry.registry;
    const names = sortedUnique(entry.names);
    const normalized = sortedUnique(names.map(normalizedLabel));
    const metadataTemplate = metadata?.marketTemplatesById?.[entry.id];
    const fallbackLabel = MANAGER_TOOLS_CORE_MARKET_LABELS[entry.id];
    const templateLabel = metadataTemplate?.description ?? registry?.description;
    const overrides = metadataMarketOverrides.get(entry.id) ?? [];
    const allowedNorm = new Set<string>();
    for (const label of [
      fallbackLabel,
      templateLabel,
      ...overrides.map((override) => override.label),
    ]) {
      if (label) allowedNorm.add(normalizedLabel(String(label)));
    }
    const unexplained = metadata
      ? names.filter((name) => !allowedNorm.has(normalizedLabel(name)))
      : [];
    const labelConflict = metadata ? unexplained.length > 0 : normalized.length > 1;
    const fallbackConflict = Boolean(
      fallbackLabel &&
      templateLabel &&
      normalizedLabel(fallbackLabel) !== normalizedLabel(templateLabel),
    );
    const kinds = sortedUnique(entry.kinds);
    const kindConflict = kinds.length > 1;
    const observed = Boolean(registry && registry.observedLegs > 0) || entry.ppmLegs > 0;
    let status: DictionaryStatus = 'canonical';
    if (!registry && !metadataTemplate && names.length === 0) status = 'missing';
    else if (labelConflict || kindConflict || fallbackConflict) status = 'conflict';
    else if (registry && !registry.supported && observed) status = 'unsupported';
    const domains = sortedUnique(entry.domains);
    const overrideLabels = sortedUnique(overrides.map((override) => override.label));
    const statName =
      metadata?.statIds?.[entry.id]?.name?.trim() || registry?.statName?.trim() || '';
    const variants = sortedUnique([
      ...names,
      ...overrideLabels,
      ...(fallbackLabel ? [fallbackLabel] : []),
      ...(templateLabel ? [templateLabel] : []),
      ...(statName ? ['stat:' + statName] : []),
    ]);
    add({
      term: entry.id,
      kind: 'market',
      scope: 'global',
      domains,
      canonical: fallbackLabel || templateLabel || names[0] || 'MARKET_' + entry.id,
      variants,
      definedIn:
        'Manager Tools price-display core fallback + metadata.marketTemplatesById + metadata.leagueMarkets/sportOverrideMarkets (Manager Tools /live/data + getMarketTemplates) + src/audit/market-registry.ts SPECIFIC_RULES',
      status,
      note:
        'Numeric market id resolved through the global market registry/template universe; gsLive and gsBuilder both observe this id. ' +
        (registry
          ? 'Registry family=' +
            registry.ruleFamily +
            ', supported=' +
            String(registry.supported) +
            '. '
          : 'No registry template matched. ') +
        (statName ? 'Upstream stat feed: ' + statName + '. ' : '') +
        (fallbackConflict
          ? 'Manager Tools price-display fallback label "' +
            fallbackLabel +
            '" differs from collector template label "' +
            templateLabel +
            '"; the report registry currently uses the template label. '
          : '') +
        (overrides.length > 0
          ? 'Context label overrides in Manager Tools metadata (' +
            overrides.length +
            ' contexts): ' +
            overrideLabels.join(' | ') +
            '. '
          : '') +
        (labelConflict
          ? 'Unexplained labels not present in fallback, template or context overrides: ' +
            (metadata ? unexplained.join(' | ') : names.join(' | ')) +
            '. '
          : '') +
        (kindConflict ? 'Conflicting market kinds: ' + kinds.join(' | ') + '. ' : '') +
        (entry.ppmLegs > 0 ? 'PPM legs observed: ' + entry.ppmLegs + '. ' : '') +
        'Domains: ' +
        prettyDomainList(domains) +
        '.',
    });
  }

  // F402 wager types are a separate domain dictionary, not numeric market ids.
  const f402Types = new Map<string, { count: number; sample: string }>();
  for (const wager of input.fantasy402Report?.wagers ?? []) {
    const code = String(wager.wagerType ?? '')
      .trim()
      .toUpperCase();
    if (!code) continue;
    const entry = f402Types.get(code) ?? { count: 0, sample: wager.summary ?? '' };
    entry.count += 1;
    if (!entry.sample && wager.summary) entry.sample = wager.summary;
    f402Types.set(code, entry);
  }
  for (const [code, entry] of [...f402Types.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    add({
      term: 'F402 wagerType ' + code,
      kind: 'wager_type',
      scope: 'domain',
      domains: ['fantasy402'],
      canonical: 'f402_' + code.toLowerCase(),
      variants: sortedUnique([code, 'F402_' + code, 'f402_' + code.toLowerCase()]),
      definedIn:
        'src/audit/fantasy402.ts wagerType + src/audit/profiling-data.ts (marketKind=f402_<code>, canonicalMarket=F402_<CODE>)',
      status: 'domain-specific',
      note:
        'F402 single-letter wagerType code. There is no centralized code-to-market-label map; profiling prefixes it as f402_' +
        code.toLowerCase() +
        '. Observed ' +
        entry.count +
        ' wagers' +
        (entry.sample ? ' (e.g. ' + entry.sample.slice(0, 100) + ')' : '') +
        '.',
    });
  }

  add({
    term: 'marketId scope',
    kind: 'market_id_scope',
    scope: 'global',
    domains: ['gslive', 'gsbuilder', 'fantasy402'],
    canonical: 'domain-scoped key',
    variants: ['numeric market ids', 'F402 letter wagerType codes'],
    definedIn:
      'src/audit/winner-breakdowns.ts + src/audit/slice-analytics.ts (domain:marketId keys)',
    status: 'canonical',
    note: 'Both winner breakdowns and slice analytics scope marketId keys by domain (domain:marketId) so numeric IDs and F402 letter wagerType codes never collide across books.',
  });

  // Market-kind dictionary from profiling legs (global rule families vs F402 pseudo-kinds).
  const kindDomains = new Map<string, Set<string>>();
  const kindCanonical = new Map<string, Set<string>>();
  for (const leg of input.profilingReport?.dataset.legs ?? []) {
    if (!leg.marketKind) continue;
    if (!kindDomains.has(leg.marketKind)) kindDomains.set(leg.marketKind, new Set());
    kindDomains.get(leg.marketKind)!.add(leg.domain);
    if (!kindCanonical.has(leg.marketKind)) kindCanonical.set(leg.marketKind, new Set());
    if (leg.canonicalMarket) kindCanonical.get(leg.marketKind)!.add(leg.canonicalMarket);
  }
  for (const [kind, domains] of [...kindDomains.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const canonicals = sortedUnique(kindCanonical.get(kind) ?? []);
    const isF402 = kind.startsWith('f402_');
    const casingConflict =
      isF402 &&
      canonicals.some((value) => value !== kind && value.toUpperCase() === kind.toUpperCase());
    let status: DictionaryStatus = isF402 ? 'domain-specific' : 'canonical';
    if (canonicals.length > 1) status = 'conflict';
    if (casingConflict) status = 'conflict';
    add({
      term: kind,
      kind: 'market_kind',
      scope: isF402 ? 'domain' : 'global',
      domains: sortedUnique(domains),
      canonical: canonicals[0] ?? kind,
      variants: sortedUnique([kind, ...canonicals]),
      definedIn:
        'src/audit/market-registry.ts resolveMarketKind + src/audit/profiling-data.ts canonicalMarketOf',
      status,
      note:
        (isF402
          ? 'F402 wager type pseudo-kind. It is domain-scoped and not a global canonical market family. '
          : 'Global canonical market family from resolveMarketKind / canonicalMarketOf. ') +
        (canonicals.length > 1
          ? 'Multiple canonicalMarket values observed: ' + canonicals.join(' | ') + '. '
          : '') +
        (casingConflict
          ? 'Casing mismatch: marketKind is lowercase while canonicalMarket is uppercase; report market vs marketKind dimensions expose both spellings.'
          : ''),
    });
  }

  // -------------------------------------------------------------------------
  // Period dictionary
  // -------------------------------------------------------------------------
  const periodRaw = new Map<string, Set<string>>();
  const periodDomains = new Map<string, Set<string>>();
  for (const leg of input.profilingReport?.dataset.legs ?? []) {
    const canonicalPeriod = leg.canonicalPeriod || 'UNKNOWN';
    if (!periodRaw.has(canonicalPeriod)) periodRaw.set(canonicalPeriod, new Set());
    if (leg.period) periodRaw.get(canonicalPeriod)!.add(leg.period);
    if (!periodDomains.has(canonicalPeriod)) periodDomains.set(canonicalPeriod, new Set());
    periodDomains.get(canonicalPeriod)!.add(leg.domain);
  }
  const canonicalPeriodPattern =
    /^(FULL_GAME|1H|2H|OT|Q[1-4]|PERIOD_\d+|HALF_OTHER|PERIOD_OTHER|FUTURES|UNKNOWN)$/;
  for (const [period, raws] of [...periodRaw.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const missing = period === 'UNKNOWN' || period.endsWith('_OTHER');
    const ordinalPeriod = /^(\d+)(?:ST|ND|RD|TH) PERIOD$/.exec(period);
    const metadataPeriod =
      metadataPeriodSuggestion.get(period.toUpperCase()) ??
      [...raws]
        .map((raw) => metadataPeriodSuggestion.get(raw.trim().toUpperCase()))
        .find((entry) => entry !== undefined);
    const misdefined = !missing && !canonicalPeriodPattern.test(period);
    const suggested = ordinalPeriod
      ? 'PERIOD_' + ordinalPeriod[1]
      : metadataPeriod?.canonical || '';
    add({
      term: period,
      kind: 'period',
      scope: 'global',
      domains: sortedUnique(periodDomains.get(period) ?? []),
      canonical: suggested || period,
      variants: sortedUnique([...raws].filter((raw) => raw.toUpperCase() !== period)),
      definedIn: metadataPeriod
        ? 'metadata.sportPeriods/sportOverridePeriods/leaguePeriods (Manager Tools) + src/audit/profiling-data.ts canonicalPeriodOf + src/audit/normalize.ts getPeriodGroup'
        : 'src/audit/profiling-data.ts canonicalPeriodOf + src/audit/normalize.ts getPeriodGroup',
      status: missing ? 'missing' : misdefined ? 'misdefined' : 'canonical',
      note: missing
        ? 'Fallback period bucket for raw periods that do not match the canonical period map; requires an explicit mapping.'
        : misdefined
          ? 'canonicalPeriodOf() fell through with the raw label instead of a canonical period.' +
            (suggested ? ' Suggested mapping: ' + suggested + '.' : '') +
            (metadataPeriod
              ? ' Manager Tools metadata defines this period code as ' +
                metadataPeriod.code +
                ' (' +
                metadataPeriod.scopeKey +
                ').'
              : '') +
            ' Non-game labels such as futures/season values (e.g. AFC, Championship) are also currently assigned periodGroup=PERIOD.'
          : metadataPeriod
            ? 'Global canonical period mapping; Manager Tools metadata defines this period code as ' +
              metadataPeriod.code +
              ' (' +
              metadataPeriod.scopeKey +
              ').'
            : 'Global canonical period mapping.',
    });
  }

  // -------------------------------------------------------------------------
  // Channel dictionary (explicitly domain-scoped)
  // -------------------------------------------------------------------------
  add({
    term: 'channel',
    kind: 'channel',
    scope: 'domain',
    domains: ['gslive', 'gsbuilder', 'fantasy402'],
    canonical: 'domain-specific',
    variants: ['in_play/pregame', 'PPM qualification channel', 'F402 writer channel'],
    definedIn:
      'src/audit/winner-breakdowns.ts domain notes + src/audit/fantasy402.ts writer + src/audit/ppm.ts PPM_QUALIFICATION_CHANNELS',
    status: 'domain-specific',
    note: 'Channel meaning is intentionally domain-scoped and never mixed: gsLive = betting stage (in_play/pregame); gsBuilder = primary qualification channel; F402 = ticket writer channel. Cross-domain pooling of channel labels is a misdefinition.',
  });

  const domainChannels = new Map<string, Set<string>>();
  const addChannel = (domain: string, channel: string): void => {
    const clean = channel.trim();
    if (!clean) return;
    if (!domainChannels.has(domain)) domainChannels.set(domain, new Set());
    domainChannels.get(domain)!.add(clean);
  };
  for (const row of input.winnerBreakdownReport?.rows ?? []) {
    if (row.channel) addChannel(row.domain, row.channel);
  }
  for (const wager of input.fantasy402Report?.wagers ?? []) {
    if (wager.writer) addChannel('fantasy402', wager.writer);
  }
  for (const [domain, channels] of [...domainChannels.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    for (const channel of sortedUnique(channels)) {
      const ppmMeta =
        domain === 'gsbuilder'
          ? PPM_QUALIFICATION_CHANNELS[channel as keyof typeof PPM_QUALIFICATION_CHANNELS]
          : undefined;
      const definition =
        domain === 'gslive'
          ? 'src/audit/winner-breakdowns.ts gsLive channel = in_play/pregame betting stage'
          : domain === 'gsbuilder'
            ? 'src/audit/ppm.ts PPM_QUALIFICATION_CHANNELS (primary qualification channel)'
            : 'src/audit/fantasy402.ts Fantasy402WagerRow.writer (ticket writer channel)';
      add({
        term: domain + ':' + channel,
        kind: 'channel',
        scope: 'domain',
        domains: [domain],
        canonical: ppmMeta?.label ?? channel,
        variants: sortedUnique([channel, ...(ppmMeta ? [ppmMeta.label] : [])]),
        definedIn: definition,
        status: 'domain-specific',
        note:
          (ppmMeta ? 'PPM qualification rule: ' + ppmMeta.rule + '. ' : '') +
          'Domain-scoped channel value; do not pool with another domain’s channel dictionary.',
      });
    }
  }

  // -------------------------------------------------------------------------
  // Summary and deterministic ordering
  // -------------------------------------------------------------------------
  const deduped = [
    ...new Map(
      rows.map((row) => [
        JSON.stringify([
          row.kind,
          row.scope,
          row.term,
          row.domains,
          row.canonical,
          row.variants,
          row.definedIn,
          row.status,
          row.note,
        ]),
        row,
      ]),
    ).values(),
  ];

  const byScope: Record<DictionaryScope, number> = { global: 0, domain: 0, brand: 0 };
  const byStatus: Record<DictionaryStatus, number> = {
    canonical: 0,
    'domain-specific': 0,
    conflict: 0,
    misdefined: 0,
    missing: 0,
    unsupported: 0,
  };
  const byKind: Record<string, number> = {};
  for (const row of deduped) {
    byScope[row.scope] += 1;
    byStatus[row.status] += 1;
    byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
  }

  deduped.sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      a.kind.localeCompare(b.kind) ||
      a.term.localeCompare(b.term) ||
      a.canonical.localeCompare(b.canonical),
  );

  return {
    generatedAt: input.generatedAt ?? null,
    summary: {
      totalRows: deduped.length,
      byScope,
      byStatus,
      byKind,
    },
    rows: deduped,
  };
}
