import { isPlainRecord } from '../core/coerce.ts';
import type { HarvestProfile } from './profiling-data.ts';

export type SourceCoverageStatus = 'fresh' | 'stale' | 'missing';

export const SOURCE_COVERAGE_SCHEMA_VERSION = 1 as const;
export type SourceCoverageSchemaVersion = typeof SOURCE_COVERAGE_SCHEMA_VERSION;

export type CanonicalFeedKey =
  'gslive' | 'ppm' | 'customerPatterns' | 'customerProfiles' | 'fantasy402' | 'wagersByState';
export type StreamCapabilityKey =
  'priceSnapshots' | 'eventLogs' | 'betLogs' | 'activityLogs' | 'systemPlayers' | 'collectorBundle';
export type SourceCoverageFeedKey = CanonicalFeedKey | 'clv' | `stream.${StreamCapabilityKey}`;

export interface SourceWindow {
  readonly from: string | null;
  readonly to: string | null;
}

export interface SourceCoverageFeed {
  /** Legacy feed id retained for existing readers; canonical key is in `feedKey`/`feedMap`. */
  readonly id: string;
  readonly feedKey: SourceCoverageFeedKey;
  readonly label: string;
  readonly status: SourceCoverageStatus;
  /** Actual max record timestamp (or generated timestamp) - never a file mtime. */
  readonly latestRecordAt: string | null;
  readonly ageHours: number | null;
  readonly staleThresholdHours: number;
  /** Debug-only: when the local artifact was last written/rebuilt. */
  readonly artifactMtime: string | null;
  /** Where the timestamp came from, e.g. `gslive.bets.logTime`. */
  readonly coverageSource: string;
  /** Raw upstream timestamp field used for `latestRecordAt` ('' for capability-only entries). */
  readonly recordTimeField: string;
  /** Canonical window object; `windowFrom`/`windowTo` remain as legacy aliases. */
  readonly sourceWindow: SourceWindow;
  readonly windowFrom: string | null;
  readonly windowTo: string | null;
  /** Whether the source actually reaches the report window end (null when not computable). */
  readonly coversReportWindow: boolean | null;
  readonly detail: string;
}

export interface ProfileFillCoverage {
  readonly harvestProfiles: number;
  readonly auditUniverse: number;
  readonly profilesMatched: number;
  readonly matchRatePct: number | null;
  readonly lifetimeNetNonZero: number;
  readonly lifetimeVolumeNonZero: number;
  readonly measuredClvBpsNonZero: number;
  readonly sharpScoreNonZero: number;
  readonly measuredDelaySecNonZero: number;
  readonly wagerLimitUsdNonZero: number;
  /** Zero lifetime fields are unmeasured placeholders, not $0 / 0 volume. */
  readonly lifetimeFieldsAreUnmeasuredPlaceholders: true;
  readonly missingByDomain: {
    readonly gsLiveOnly: number;
    readonly gsBuilderOnly: number;
    readonly both: number;
    readonly f402Only: number;
    readonly noDomain: number;
    readonly f402PlusOther: number;
  };
}

export interface MissingStreamsCoverage {
  readonly priceSnapshots: number;
  readonly eventLogs: number;
  readonly betLogs: number;
  readonly activityLogs: number;
  readonly systemPlayers: number;
  readonly collectorBundle: number;
  readonly missing: string[];
}

export interface SourceCoverageClv {
  readonly status: SourceCoverageStatus;
  readonly available: boolean;
  readonly priceSnapshots: number;
  readonly eventLogs: number;
  readonly message: string;
}

/** Canonical CLV capability entry; keeps the legacy fields as aliases. */
export interface SourceCoverageClvCapability extends SourceCoverageClv {
  readonly reason: string;
  readonly matchedLegs: number | null;
}

export interface SourceCoverageStreamCapability {
  readonly present: boolean;
  readonly rowCount: number;
}

export interface SourceCoverageCapabilities {
  readonly clv: SourceCoverageClvCapability;
  readonly streams: Readonly<Record<StreamCapabilityKey, SourceCoverageStreamCapability>>;
}

export interface SourceCoverageScoring {
  readonly status: 'allowed' | 'suppressed';
  readonly suppressedRules: string[];
  readonly reasons: string[];
}

export interface SourceCoverageReport {
  readonly schemaVersion: SourceCoverageSchemaVersion;
  readonly generatedAt: string;
  readonly status: SourceCoverageStatus;
  /** Legacy array (also contains capability-only compatibility entries for one release). */
  readonly feeds: SourceCoverageFeed[];
  /** Schema v1 canonical feed map keyed by canonical key + legacy aliases. */
  readonly feedMap: Readonly<Record<string, SourceCoverageFeed>>;
  readonly capabilities: SourceCoverageCapabilities;
  readonly freshFeeds: string[];
  readonly staleFeeds: string[];
  readonly missingFeeds: string[];
  readonly profiles: ProfileFillCoverage;
  /** @deprecated read `capabilities.streams`; retained as an alias for existing readers. */
  readonly missingStreams: MissingStreamsCoverage;
  /** @deprecated read `capabilities.clv`; retained as an alias for existing readers. */
  readonly clv: SourceCoverageClvCapability;
  readonly reportWindow: SourceWindow;
  readonly sourceWindowShortfalls: string[];
  readonly scoring: SourceCoverageScoring;
  readonly warnings: string[];
}

export interface SourceCoveragePresenceRow {
  readonly customerId?: unknown;
  readonly inGsLive?: unknown;
  readonly inGsBuilder?: unknown;
  readonly inF402Live?: unknown;
}

export interface SourceCoverageInput {
  nowMs?: number;
  /** Environment used to derive cadence-relative R2 thresholds (defaults to process.env). */
  env?: Readonly<Record<string, string | undefined>>;
  reportWindow?: { from?: string | null; to?: string | null };
  /** Optional matched-leg count to expose in capabilities.clv. */
  clvMatchedLegs?: number | null;
  gsLive?: {
    logTimes: readonly unknown[];
    priceSnapshots: number;
    eventLogs: number;
    betLogs: number;
    activityLogs: number;
    systemPlayers: number;
    collectorBundles: number;
    artifactMtime?: string | null;
  } | null;
  gsBuilder?: { betTimes: readonly unknown[]; artifactMtime?: string | null } | null;
  customerPatterns?: {
    generatedAt?: string | null;
    windowDays?: number | null;
    artifactMtime?: string | null;
  } | null;
  customerProfiles?: {
    generatedAt?: string | null;
    artifactMtime?: string | null;
    rows?: readonly HarvestProfile[];
  } | null;
  fantasy402?: {
    asOf?: string | null;
    source?: string | null;
    artifactMtime?: string | null;
    windowFrom?: string | null;
    windowTo?: string | null;
  } | null;
  wagersByState?: {
    capturedAt?: string | null;
    artifactMtime?: string | null;
    windowFrom?: string | null;
    windowTo?: string | null;
  } | null;
  auditRows?: readonly SourceCoveragePresenceRow[];
  harvestRows?: readonly HarvestProfile[];
  /** Optional audit-universe snapshot preserved when live coverage cannot recompute audit rows; harvest fill metrics still come from harvestRows. */
  profileFallback?: ProfileFillCoverage;
}

export type FeedKey = CanonicalFeedKey;

export interface FeedThresholdConfig {
  readonly feedKey: FeedKey;
  /** Seconds between upstream refreshes; null = manual/unknown cadence. */
  readonly upstreamCadenceSec: number | null;
  /** How many refresh cycles may be missed before fail-closed. */
  readonly missedRefreshesBeforeStale: number;
  readonly staleThresholdHours: number;
  /** Human-readable justification, shown in `data status --verbose`. */
  readonly rationale: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const REPORT_WINDOW_TOLERANCE_MS = 60 * 60_000;
export const PROFILE_MATCH_MIN_PCT = 80;
export const PROFILE_LIFETIME_FILL_MIN_PCT = 10;

export function deriveStaleThresholdHours(
  upstreamCadenceSec: number,
  missedRefreshesBeforeStale: number,
): number {
  return Math.round(((upstreamCadenceSec * missedRefreshesBeforeStale) / 3600) * 100) / 100;
}

/**
 * Stale thresholds carry their own rationale. Cadence-derived feeds assert
 * `upstreamCadenceSec × missedRefreshesBeforeStale / 3600 === staleThresholdHours`;
 * manual exports declare a policy value with `upstreamCadenceSec: null`.
 */
export const FEED_THRESHOLDS: Readonly<Record<FeedKey, FeedThresholdConfig>> = {
  gslive: {
    feedKey: 'gslive',
    upstreamCadenceSec: null,
    missedRefreshesBeforeStale: 0,
    staleThresholdHours: 6,
    rationale: 'Manual browser export; 6h tolerates a slow business day before fail-closed.',
  },
  ppm: {
    feedKey: 'ppm',
    upstreamCadenceSec: null,
    missedRefreshesBeforeStale: 0,
    staleThresholdHours: 6,
    rationale: 'Manual Manager Tools export; 6h policy.',
  },
  customerPatterns: {
    feedKey: 'customerPatterns',
    upstreamCadenceSec: 600,
    missedRefreshesBeforeStale: 6,
    staleThresholdHours: 1,
    rationale: 'R2 refresh every 10 min; 6 missed cycles = 1h.',
  },
  customerProfiles: {
    feedKey: 'customerProfiles',
    upstreamCadenceSec: 600,
    missedRefreshesBeforeStale: 6,
    staleThresholdHours: 1,
    rationale: 'Same 10-min R2 cycle as customerPatterns; 6 missed cycles = 1h.',
  },
  fantasy402: {
    feedKey: 'fantasy402',
    upstreamCadenceSec: 60,
    missedRefreshesBeforeStale: 60,
    staleThresholdHours: 1,
    rationale: 'Live ticker refreshes every 60s; 60 missed cycles = 1h tolerance.',
  },
  wagersByState: {
    feedKey: 'wagersByState',
    upstreamCadenceSec: 600,
    missedRefreshesBeforeStale: 6,
    staleThresholdHours: 1,
    rationale: '10-min R2 cycle; 6 missed cycles = 1h.',
  },
};

for (const config of Object.values(FEED_THRESHOLDS)) {
  if (config.upstreamCadenceSec === null) continue;
  const derived = deriveStaleThresholdHours(
    config.upstreamCadenceSec,
    config.missedRefreshesBeforeStale,
  );
  if (Math.abs(derived - config.staleThresholdHours) > 0.01) {
    throw new Error(
      `${config.feedKey}: staleThresholdHours=${config.staleThresholdHours} != derived ${derived}`,
    );
  }
}

/** R2 customer caches are refreshed by the bot on CUSTOMER_AUDIT_REFRESH_MS (default 10 min). */
export const DEFAULT_R2_REFRESH_MS =
  (FEED_THRESHOLDS.customerPatterns.upstreamCadenceSec ?? 600) * 1000;
export const R2_MISSED_REFRESHES_BEFORE_STALE =
  FEED_THRESHOLDS.customerPatterns.missedRefreshesBeforeStale;
export const STREAM_STALE_THRESHOLD_HOURS = 6;
export const CLV_STALE_THRESHOLD_HOURS = 24;
/** Derived thresholds never round below the assertion precision (0.01h = 36s). */
export const MIN_STALE_THRESHOLD_HOURS = 0.01;

export interface SourceCoverageThresholds {
  readonly gsLiveBets: number;
  readonly gsBuilderBets: number;
  readonly customerPatterns: number;
  readonly customerProfiles: number;
  readonly fantasy402Live: number;
  readonly wagersByState: number;
  readonly stream: number;
  readonly clv: number;
}

/**
 * Resolve the per-feed threshold config from env. R2 feeds follow
 * CUSTOMER_AUDIT_REFRESH_MS × missed refreshes (10 min × 6 = 1 h by default);
 * manual exports and the F402 ticker keep their declared policy thresholds.
 */
export function resolveFeedThresholds(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<FeedKey, FeedThresholdConfig>> {
  const raw = Number(env.CUSTOMER_AUDIT_REFRESH_MS);
  const cadenceMs = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_R2_REFRESH_MS;
  // Never let a tiny override round the derived threshold below the assertion floor.
  const minCadenceSec = (MIN_STALE_THRESHOLD_HOURS * 3600) / R2_MISSED_REFRESHES_BEFORE_STALE;
  const r2CadenceSec = Math.max(cadenceMs / 1000, minCadenceSec);
  const r2Hours = deriveStaleThresholdHours(r2CadenceSec, R2_MISSED_REFRESHES_BEFORE_STALE);
  const withCadence = (base: FeedThresholdConfig, thresholdHours: number): FeedThresholdConfig => ({
    ...base,
    upstreamCadenceSec: r2CadenceSec,
    staleThresholdHours: thresholdHours,
  });
  return {
    gslive: FEED_THRESHOLDS.gslive,
    ppm: FEED_THRESHOLDS.ppm,
    customerPatterns: withCadence(FEED_THRESHOLDS.customerPatterns, r2Hours),
    customerProfiles: withCadence(FEED_THRESHOLDS.customerProfiles, r2Hours),
    fantasy402: FEED_THRESHOLDS.fantasy402,
    wagersByState: withCadence(FEED_THRESHOLDS.wagersByState, r2Hours),
  };
}

export function resolveSourceCoverageThresholds(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SourceCoverageThresholds {
  const feedThresholds = resolveFeedThresholds(env);
  return {
    gsLiveBets: feedThresholds.gslive.staleThresholdHours,
    gsBuilderBets: feedThresholds.ppm.staleThresholdHours,
    customerPatterns: feedThresholds.customerPatterns.staleThresholdHours,
    customerProfiles: feedThresholds.customerProfiles.staleThresholdHours,
    fantasy402Live: feedThresholds.fantasy402.staleThresholdHours,
    wagersByState: feedThresholds.wagersByState.staleThresholdHours,
    stream: STREAM_STALE_THRESHOLD_HOURS,
    clv: CLV_STALE_THRESHOLD_HOURS,
  };
}

/** Defaults for documentation/tests; runtime builds resolve thresholds from env. */
export const SOURCE_COVERAGE_THRESHOLDS_HOURS = resolveSourceCoverageThresholds({});

/** Source timestamps only. Handles epoch seconds/ms (number or numeric string) and ISO strings. */
export function parseCoverageTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value < 1e12 ? value * 1000 : value);
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const n = Number(text);
    if (!Number.isFinite(n)) return null;
    return Math.round(n < 1e12 ? n * 1000 : n);
  }
  let probe = text;
  if (
    /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(probe) &&
    !/[zZ]$/.test(probe) &&
    !/[+-]\d{2}:?\d{2}$/.test(probe)
  ) {
    probe = probe.replace(' ', 'T') + 'Z';
  }
  const ms = Date.parse(probe);
  return Number.isFinite(ms) ? ms : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function isoOrNull(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function timeRange(values: readonly unknown[]): { minMs: number | null; maxMs: number | null } {
  let minMs: number | null = null;
  let maxMs: number | null = null;
  for (const value of values) {
    const ms = parseCoverageTimestampMs(value);
    if (ms === null) continue;
    if (minMs === null || ms < minMs) minMs = ms;
    if (maxMs === null || ms > maxMs) maxMs = ms;
  }
  return { minMs, maxMs };
}

function countNonZeroNumber(rows: readonly Record<string, unknown>[], field: string): number {
  let count = 0;
  for (const row of rows) {
    const value = row[field];
    if (typeof value === 'number' && Number.isFinite(value) && value !== 0) count += 1;
  }
  return count;
}

function presenceFlag(value: unknown): boolean {
  return value === true || value === 'true';
}

function coverageId(value: unknown): string {
  if (typeof value === 'string') return value.trim().toUpperCase();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export function emptyProfileCoverage(): ProfileFillCoverage {
  return {
    harvestProfiles: 0,
    auditUniverse: 0,
    profilesMatched: 0,
    matchRatePct: null,
    lifetimeNetNonZero: 0,
    lifetimeVolumeNonZero: 0,
    measuredClvBpsNonZero: 0,
    sharpScoreNonZero: 0,
    measuredDelaySecNonZero: 0,
    wagerLimitUsdNonZero: 0,
    lifetimeFieldsAreUnmeasuredPlaceholders: true,
    missingByDomain: {
      gsLiveOnly: 0,
      gsBuilderOnly: 0,
      both: 0,
      f402Only: 0,
      noDomain: 0,
      f402PlusOther: 0,
    },
  };
}

export function computeProfileFillCoverage(
  auditRows: readonly SourceCoveragePresenceRow[],
  harvestRows: readonly HarvestProfile[],
): ProfileFillCoverage {
  const harvestKeys = new Set<string>();
  for (const row of harvestRows) {
    const id = coverageId(row.customerId);
    if (id) harvestKeys.add(id);
  }
  let profilesMatched = 0;
  const missingByDomain = {
    gsLiveOnly: 0,
    gsBuilderOnly: 0,
    both: 0,
    f402Only: 0,
    noDomain: 0,
    f402PlusOther: 0,
  };
  for (const row of auditRows) {
    const id = coverageId(row.customerId);
    if (id && harvestKeys.has(id)) {
      profilesMatched += 1;
      continue;
    }
    const gs = presenceFlag(row.inGsLive);
    const ppm = presenceFlag(row.inGsBuilder);
    const f402 = presenceFlag(row.inF402Live);
    if (gs && ppm) missingByDomain.both += 1;
    else if (gs && !f402) missingByDomain.gsLiveOnly += 1;
    else if (ppm && !f402) missingByDomain.gsBuilderOnly += 1;
    else if (gs || ppm) missingByDomain.f402PlusOther += 1;
    else if (f402) missingByDomain.f402Only += 1;
    else missingByDomain.noDomain += 1;
  }
  const typedHarvest = harvestRows as unknown as readonly Record<string, unknown>[];
  return {
    harvestProfiles: harvestRows.length,
    auditUniverse: auditRows.length,
    profilesMatched,
    matchRatePct: auditRows.length > 0 ? round1((profilesMatched / auditRows.length) * 100) : null,
    lifetimeNetNonZero: countNonZeroNumber(typedHarvest, 'lifetimeNetUsd'),
    lifetimeVolumeNonZero: countNonZeroNumber(typedHarvest, 'lifetimeVolumeUsd'),
    measuredClvBpsNonZero: countNonZeroNumber(typedHarvest, 'measuredClvBps'),
    sharpScoreNonZero: countNonZeroNumber(typedHarvest, 'sharpScore'),
    measuredDelaySecNonZero: countNonZeroNumber(typedHarvest, 'measuredDelaySec'),
    wagerLimitUsdNonZero: countNonZeroNumber(typedHarvest, 'wagerLimitUsd'),
    lifetimeFieldsAreUnmeasuredPlaceholders: true,
    missingByDomain,
  };
}

interface FeedSeed {
  id: string;
  feedKey: SourceCoverageFeedKey;
  label: string;
  minMs: number | null;
  maxMs: number | null;
  thresholdHours: number;
  coverageSource: string;
  recordTimeField?: string;
  artifactMtime?: string | null;
  windowFrom?: string | null;
  windowTo?: string | null;
  detail: string;
  presentOverride?: boolean;
}

export const SOURCE_COVERAGE_FEED_ALIASES: Readonly<Record<CanonicalFeedKey, readonly string[]>> = {
  gslive: ['gslive', 'gsLive.bets'],
  ppm: ['ppm', 'gsBuilder.bets'],
  customerPatterns: ['customerPatterns', 'customer-patterns'],
  customerProfiles: ['customerProfiles', 'customer-profiles'],
  fantasy402: ['fantasy402', 'fantasy402.live'],
  wagersByState: ['wagersByState', 'wagers-by-state'],
};

function buildFeeds(
  seeds: readonly FeedSeed[],
  nowMs: number,
  reportToMs: number | null,
): SourceCoverageFeed[] {
  return seeds.map((seed) => {
    const present = seed.presentOverride ?? seed.maxMs !== null;
    const maxMs = seed.maxMs;
    const ageHours =
      present && maxMs !== null ? round1(Math.max(0, (nowMs - maxMs) / HOUR_MS)) : null;
    const status: SourceCoverageStatus = !present
      ? 'missing'
      : ageHours !== null && ageHours > seed.thresholdHours
        ? 'stale'
        : 'fresh';
    const coversReportWindow =
      reportToMs === null || maxMs === null
        ? null
        : maxMs >= reportToMs - REPORT_WINDOW_TOLERANCE_MS;
    const windowFrom = seed.windowFrom ?? isoOrNull(seed.minMs);
    const windowTo = seed.windowTo ?? isoOrNull(maxMs);
    return {
      id: seed.id,
      feedKey: seed.feedKey,
      label: seed.label,
      status,
      latestRecordAt: isoOrNull(maxMs),
      ageHours,
      staleThresholdHours: seed.thresholdHours,
      artifactMtime: seed.artifactMtime ?? null,
      coverageSource: seed.coverageSource,
      recordTimeField: seed.recordTimeField ?? '',
      sourceWindow: { from: windowFrom, to: windowTo },
      windowFrom,
      windowTo,
      coversReportWindow,
      detail: seed.detail,
    };
  });
}

function buildCanonicalFeedMap(
  feeds: readonly SourceCoverageFeed[],
): Readonly<Record<string, SourceCoverageFeed>> {
  const map: Record<string, SourceCoverageFeed> = {};
  for (const feed of feeds) {
    const canonical = feed.feedKey;
    if (!Object.hasOwn(SOURCE_COVERAGE_FEED_ALIASES, canonical)) continue;
    const keys = SOURCE_COVERAGE_FEED_ALIASES[canonical as CanonicalFeedKey];
    for (const key of keys) map[key] = feed;
    if (!map[feed.id]) map[feed.id] = feed;
  }
  return map;
}

function formatAge(feed: SourceCoverageFeed): string {
  if (feed.status === 'missing' || feed.ageHours === null) return 'missing';
  if (feed.ageHours >= 48) return `${(feed.ageHours / 24).toFixed(1)}d old`;
  return `${feed.ageHours.toFixed(1)}h old`;
}

function worstStatus(statuses: readonly SourceCoverageStatus[]): SourceCoverageStatus {
  if (statuses.length === 0) return 'missing';
  if (statuses.every((s) => s === 'fresh')) return 'fresh';
  if (statuses.some((s) => s === 'missing')) return 'missing';
  return 'stale';
}

function computeScoring(args: {
  feeds: readonly SourceCoverageFeed[];
  clv: SourceCoverageClv;
  shortfalls: readonly string[];
  reportWindow: { readonly from: string | null; readonly to: string | null };
  profiles: ProfileFillCoverage;
}): SourceCoverageScoring {
  const { feeds, clv, shortfalls, reportWindow, profiles } = args;
  const reasons: string[] = [];
  const rules: string[] = [];
  const cpFeed = feeds.find((f) => f.id === 'customerPatterns');
  if (cpFeed && cpFeed.status !== 'fresh') {
    reasons.push(
      `customer-patterns is ${cpFeed.status} (${formatAge(cpFeed)}) → closing_line_sharp and pattern-side ring_cluster_member scoring suppressed`,
    );
    rules.push(
      'closing_line_sharp',
      'ring_cluster_member:customer-patterns',
      'cross_domain_unthrottled:clv-sharp',
    );
  }
  if (!clv.available) {
    reasons.push(
      'CLV unavailable (priceSnapshots=0, eventLogs=0) → CLV-dependent closing_line_sharp cannot be scored',
    );
  }
  for (const feed of feeds) {
    if (!['gsLive.bets', 'gsBuilder.bets', 'fantasy402.live'].includes(feed.id)) continue;
    if (feed.status === 'fresh') continue;
    reasons.push(
      `${feed.label} is ${feed.status} (${formatAge(feed)}) → ${feed.id}-derived scoring is suppressed`,
    );
    rules.push(
      feed.id === 'gsLive.bets'
        ? 'gsLive.bets-derived scoring'
        : feed.id === 'gsBuilder.bets'
          ? 'gsBuilder.bets-derived scoring'
          : 'fantasy402.live-derived scoring',
    );
  }
  if (shortfalls.length > 0) {
    reasons.push(
      `source window shortfall: ${shortfalls.join(', ')} do not reach the report window end (${reportWindow.to ?? 'n/a'})`,
    );
    rules.push('window-shortfall:source-derived scoring');
  }
  if (profiles.auditUniverse > 0 && (profiles.matchRatePct ?? 0) < PROFILE_MATCH_MIN_PCT) {
    reasons.push(
      `profile match rate ${profiles.matchRatePct ?? 0}% (${profiles.profilesMatched}/${profiles.auditUniverse}) is below the ${PROFILE_MATCH_MIN_PCT}% threshold → profile-derived scoring suppressed`,
    );
    rules.push('profile_derived_signals');
  }
  if (profiles.harvestProfiles > 0) {
    const fillPct = round1((profiles.lifetimeNetNonZero / profiles.harvestProfiles) * 100);
    if (fillPct < PROFILE_LIFETIME_FILL_MIN_PCT) {
      reasons.push(
        `lifetimeNet fill ${fillPct}% (${profiles.lifetimeNetNonZero}/${profiles.harvestProfiles}) is below the ${PROFILE_LIFETIME_FILL_MIN_PCT}% threshold → lifetime profitability signals suppressed (unmeasured, not $0)`,
      );
      rules.push('lifetime_profitability_signals');
    }
  }
  return {
    status: reasons.length > 0 ? 'suppressed' : 'allowed',
    suppressedRules: [...new Set(rules)],
    reasons,
  };
}

function buildWarnings(
  feeds: readonly SourceCoverageFeed[],
  profiles: ProfileFillCoverage,
  clv: SourceCoverageClv,
  missingStreams: MissingStreamsCoverage,
  shortfalls: readonly string[],
): string[] {
  const warnings: string[] = [];
  for (const feed of feeds) {
    if (feed.status === 'fresh') continue;
    if (feed.id.startsWith('stream.') || feed.id === 'clv') continue;
    warnings.push(
      `${feed.label}: ${feed.status}, ${formatAge(feed)}` +
        (feed.latestRecordAt ? `, latest record ${feed.latestRecordAt}` : '') +
        ` (threshold ${feed.staleThresholdHours}h, source ${feed.coverageSource})`,
    );
  }
  if (shortfalls.length > 0) {
    warnings.push(
      `Report window ends ${feeds.find((f) => f.id === 'gsLive.bets')?.windowTo ?? 'n/a'}; source cutoff shortfall for: ${shortfalls.join(', ')}`,
    );
  }
  if (profiles.auditUniverse > 0 && profiles.profilesMatched < profiles.auditUniverse) {
    warnings.push(
      `Profiles sparse: ${profiles.profilesMatched}/${profiles.auditUniverse} audit customers have a harvest profile` +
        (profiles.matchRatePct !== null ? ` (${profiles.matchRatePct.toFixed(1)}%)` : '') +
        `; lifetimeNet fill ${profiles.lifetimeNetNonZero}/${profiles.harvestProfiles}, lifetimeVolume ${profiles.lifetimeVolumeNonZero}/${profiles.harvestProfiles}, CLV ${profiles.measuredClvBpsNonZero}/${profiles.harvestProfiles}, delay ${profiles.measuredDelaySecNonZero}/${profiles.harvestProfiles}, wagerLimit ${profiles.wagerLimitUsdNonZero}/${profiles.harvestProfiles}. Zero lifetime fields are unmeasured placeholders, not $0.`,
    );
  }
  if (!clv.available) {
    warnings.push(
      `CLV unavailable: ${clv.message} (priceSnapshots=${clv.priceSnapshots}, eventLogs=${clv.eventLogs}) — pricing is a price-movement proxy, not closing-line CLV`,
    );
  }
  if (missingStreams.missing.length > 0) {
    warnings.push(
      `Missing gsLive streams: ${missingStreams.missing.join(', ')} (priceSnapshots=${missingStreams.priceSnapshots}, eventLogs=${missingStreams.eventLogs}, betLogs=${missingStreams.betLogs}, activityLogs=${missingStreams.activityLogs}, systemPlayers=${missingStreams.systemPlayers}, collectorBundle=${missingStreams.collectorBundle})`,
    );
  }
  return warnings;
}

export function buildSourceCoverage(input: SourceCoverageInput): SourceCoverageReport {
  const nowMs = input.nowMs ?? Date.now();
  const thresholds = resolveSourceCoverageThresholds(input.env ?? process.env);
  const reportFromMs = parseCoverageTimestampMs(input.reportWindow?.from ?? null);
  const reportToMs = parseCoverageTimestampMs(input.reportWindow?.to ?? null);
  const reportWindow = {
    from: isoOrNull(reportFromMs),
    to: isoOrNull(reportToMs),
  };

  const gsLive = input.gsLive ?? null;
  const gsLiveRange = timeRange(gsLive?.logTimes ?? []);
  const gsBuilderRange = timeRange(input.gsBuilder?.betTimes ?? []);
  const cpMs = parseCoverageTimestampMs(input.customerPatterns?.generatedAt ?? null);
  const cpWindowDays =
    typeof input.customerPatterns?.windowDays === 'number' &&
    Number.isFinite(input.customerPatterns.windowDays) &&
    input.customerPatterns.windowDays > 0
      ? input.customerPatterns.windowDays
      : null;
  const cpWindowFromMs =
    cpMs !== null && cpWindowDays !== null ? cpMs - cpWindowDays * DAY_MS : null;
  const profilesMs = parseCoverageTimestampMs(input.customerProfiles?.generatedAt ?? null);
  const f402Ms = parseCoverageTimestampMs(input.fantasy402?.asOf ?? null);
  const wbsMs = parseCoverageTimestampMs(input.wagersByState?.capturedAt ?? null);

  const priceSnapshots = Math.max(0, Math.floor(gsLive?.priceSnapshots ?? 0));
  const eventLogs = Math.max(0, Math.floor(gsLive?.eventLogs ?? 0));
  const betLogs = Math.max(0, Math.floor(gsLive?.betLogs ?? 0));
  const activityLogs = Math.max(0, Math.floor(gsLive?.activityLogs ?? 0));
  const systemPlayers = Math.max(0, Math.floor(gsLive?.systemPlayers ?? 0));
  const collectorBundle = Math.max(0, Math.floor(gsLive?.collectorBundles ?? 0));

  const streamsCapabilities: Readonly<Record<StreamCapabilityKey, SourceCoverageStreamCapability>> =
    {
      priceSnapshots: { present: priceSnapshots > 0, rowCount: priceSnapshots },
      eventLogs: { present: eventLogs > 0, rowCount: eventLogs },
      betLogs: { present: betLogs > 0, rowCount: betLogs },
      activityLogs: { present: activityLogs > 0, rowCount: activityLogs },
      systemPlayers: { present: systemPlayers > 0, rowCount: systemPlayers },
      collectorBundle: { present: collectorBundle > 0, rowCount: collectorBundle },
    };
  const missingStreams: MissingStreamsCoverage = {
    priceSnapshots,
    eventLogs,
    betLogs,
    activityLogs,
    systemPlayers,
    collectorBundle,
    missing: (Object.keys(streamsCapabilities) as StreamCapabilityKey[]).filter(
      (key) => !streamsCapabilities[key].present,
    ),
  };

  const seeds: FeedSeed[] = [];
  if (gsLive) {
    seeds.push({
      id: 'gsLive.bets',
      feedKey: 'gslive',
      label: 'gsLive bets',
      minMs: gsLiveRange.minMs,
      maxMs: gsLiveRange.maxMs,
      thresholdHours: thresholds.gsLiveBets,
      coverageSource: 'gslive.bets.logTime',
      recordTimeField: 'logTime',
      artifactMtime: gsLive.artifactMtime ?? null,
      detail: `${gsLive.logTimes.length} raw bet record(s) loaded`,
    });
  } else {
    seeds.push({
      id: 'gsLive.bets',
      feedKey: 'gslive',
      label: 'gsLive bets',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.gsLiveBets,
      coverageSource: 'gslive.bets.logTime',
      recordTimeField: 'logTime',
      detail: 'no gsLive input supplied',
      presentOverride: false,
    });
  }
  if (input.gsBuilder) {
    seeds.push({
      id: 'gsBuilder.bets',
      feedKey: 'ppm',
      label: 'gsBuilder / PPM bets',
      minMs: gsBuilderRange.minMs,
      maxMs: gsBuilderRange.maxMs,
      thresholdHours: thresholds.gsBuilderBets,
      coverageSource: 'ppm.bet-report.betTime',
      recordTimeField: 'betTime',
      artifactMtime: input.gsBuilder.artifactMtime ?? null,
      detail: `${input.gsBuilder.betTimes.length} PPM leg(s) loaded`,
    });
  } else {
    seeds.push({
      id: 'gsBuilder.bets',
      feedKey: 'ppm',
      label: 'gsBuilder / PPM bets',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.gsBuilderBets,
      coverageSource: 'ppm.bet-report.betTime',
      recordTimeField: 'betTime',
      artifactMtime: null,
      detail: 'no gsBuilder input supplied',
      presentOverride: false,
    });
  }
  seeds.push({
    id: 'customerPatterns',
    feedKey: 'customerPatterns',
    label: 'customer-patterns',
    minMs: cpWindowFromMs,
    maxMs: cpMs,
    thresholdHours: thresholds.customerPatterns,
    coverageSource: 'customerPatterns.json.generatedAt',
    recordTimeField: 'generatedAt',
    artifactMtime: input.customerPatterns?.artifactMtime ?? null,
    windowFrom: isoOrNull(cpWindowFromMs),
    windowTo: isoOrNull(cpMs),
    detail: input.customerPatterns
      ? `generated ${isoOrNull(cpMs) ?? 'unknown'}${cpWindowDays !== null ? ` · window ${cpWindowDays}d` : ''}`
      : 'no customer-patterns snapshot cached',
    presentOverride: input.customerPatterns ? cpMs !== null : false,
  });
  seeds.push({
    id: 'customerProfiles',
    feedKey: 'customerProfiles',
    label: 'customer-profiles',
    minMs: null,
    maxMs: profilesMs,
    thresholdHours: thresholds.customerProfiles,
    coverageSource: 'customerProfiles.harvest.generatedAt',
    recordTimeField: 'generatedAt',
    artifactMtime: input.customerProfiles?.artifactMtime ?? null,
    detail: input.customerProfiles
      ? `generated ${isoOrNull(profilesMs) ?? 'unknown'} · profile book (sparse; see profiles fill)`
      : 'no customer-profiles harvest supplied',
    presentOverride: input.customerProfiles ? profilesMs !== null : false,
  });
  seeds.push({
    id: 'fantasy402.live',
    feedKey: 'fantasy402',
    label: 'Fantasy402 live ticker',
    minMs: null,
    maxMs: f402Ms,
    thresholdHours: thresholds.fantasy402Live,
    coverageSource: 'fantasy402.bundle.asOf',
    recordTimeField: 'asOf',
    artifactMtime: input.fantasy402?.artifactMtime ?? null,
    windowFrom: input.fantasy402?.windowFrom ?? null,
    windowTo: input.fantasy402?.windowTo ?? null,
    detail: input.fantasy402
      ? `asOf ${isoOrNull(f402Ms) ?? 'unknown'}` +
        (input.fantasy402.source ? ` from ${input.fantasy402.source}` : '')
      : 'no F402 report supplied',
    presentOverride: input.fantasy402 ? f402Ms !== null : false,
  });
  seeds.push({
    id: 'wagersByState',
    feedKey: 'wagersByState',
    label: 'wagers-by-state (R2)',
    minMs: null,
    maxMs: wbsMs,
    thresholdHours: thresholds.wagersByState,
    coverageSource: 'wagersByState.json.capturedAt',
    recordTimeField: 'capturedAt',
    artifactMtime: input.wagersByState?.artifactMtime ?? null,
    windowFrom: input.wagersByState?.windowFrom ?? null,
    windowTo: input.wagersByState?.windowTo ?? null,
    detail: input.wagersByState
      ? `capturedAt ${isoOrNull(wbsMs) ?? 'unknown'}`
      : 'no wagers-by-state snapshot cached',
    presentOverride: input.wagersByState ? wbsMs !== null : false,
  });
  seeds.push(
    {
      id: 'clv',
      feedKey: 'clv',
      label: 'CLV price snapshots / event logs',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.clv,
      coverageSource: 'gsLive.priceSnapshots + gsLive.eventLogs',
      detail: `priceSnapshots=${priceSnapshots}, eventLogs=${eventLogs}`,
      presentOverride: priceSnapshots > 0 || eventLogs > 0,
    },
    {
      id: 'stream.priceSnapshots',
      feedKey: 'stream.priceSnapshots',
      label: 'gsLive price snapshots',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.stream,
      coverageSource: 'gsLive.priceSnapshots.count',
      detail: `${priceSnapshots} price snapshot record(s)`,
      presentOverride: priceSnapshots > 0,
    },
    {
      id: 'stream.eventLogs',
      feedKey: 'stream.eventLogs',
      label: 'gsLive event logs',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.stream,
      coverageSource: 'gsLive.eventLogs.count',
      detail: `${eventLogs} event log record(s)`,
      presentOverride: eventLogs > 0,
    },
    {
      id: 'stream.betLogs',
      feedKey: 'stream.betLogs',
      label: 'gsLive betLogs',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.stream,
      coverageSource: 'gsLive.betLogs.count',
      detail: `${betLogs} betLog ticket(s)`,
      presentOverride: betLogs > 0,
    },
    {
      id: 'stream.activityLogs',
      feedKey: 'stream.activityLogs',
      label: 'gsLive activityLog',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.stream,
      coverageSource: 'gsLive.activityLogs.count',
      detail: `${activityLogs} activity log row(s)`,
      presentOverride: activityLogs > 0,
    },
    {
      id: 'stream.systemPlayers',
      feedKey: 'stream.systemPlayers',
      label: 'gsLive systemPlayers',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.stream,
      coverageSource: 'gsLive.systemPlayers.count',
      detail: `${systemPlayers} system player row(s)`,
      presentOverride: systemPlayers > 0,
    },
    {
      id: 'stream.collectorBundle',
      feedKey: 'stream.collectorBundle',
      label: 'gsLive collector bundle',
      minMs: null,
      maxMs: null,
      thresholdHours: thresholds.stream,
      coverageSource: 'gsLive.collectorBundles.count',
      detail: `${collectorBundle} collector bundle file(s)`,
      presentOverride: collectorBundle > 0,
    },
  );

  const feeds = buildFeeds(seeds, nowMs, reportToMs);
  const feedMap = buildCanonicalFeedMap(feeds);
  const coreIds = new Set<string>([
    'gsLive.bets',
    'gsBuilder.bets',
    'customerPatterns',
    'customerProfiles',
    'fantasy402.live',
    'wagersByState',
  ]);
  const core = feeds.filter((f) => coreIds.has(f.id));
  const status = worstStatus(core.map((f) => f.status));
  const shortfalls = feeds
    .filter((f) => f.coversReportWindow === false)
    .map((f) => f.id)
    .filter((id) => coreIds.has(id));

  const profilesSource = input.harvestRows ?? input.customerProfiles?.rows ?? [];
  const liveProfiles = computeProfileFillCoverage(input.auditRows ?? [], profilesSource);
  const profiles = input.profileFallback
    ? {
        ...liveProfiles,
        auditUniverse: input.profileFallback.auditUniverse,
        profilesMatched: input.profileFallback.profilesMatched,
        matchRatePct: input.profileFallback.matchRatePct,
        missingByDomain: input.profileFallback.missingByDomain,
      }
    : liveProfiles;
  const matchedLegs =
    typeof input.clvMatchedLegs === 'number' && Number.isFinite(input.clvMatchedLegs)
      ? input.clvMatchedLegs
      : null;

  const clv: SourceCoverageClvCapability =
    priceSnapshots > 0 || eventLogs > 0
      ? {
          status: 'fresh',
          available: true,
          priceSnapshots,
          eventLogs,
          message: `priceSnapshots=${priceSnapshots}, eventLogs=${eventLogs}`,
          reason: `priceSnapshots=${priceSnapshots}, eventLogs=${eventLogs}`,
          matchedLegs,
        }
      : {
          status: 'missing',
          available: false,
          priceSnapshots: 0,
          eventLogs: 0,
          message: 'no price snapshots / event logs',
          reason: 'no price snapshots / event logs',
          matchedLegs,
        };
  const capabilities: SourceCoverageCapabilities = { clv, streams: streamsCapabilities };

  const scoring = computeScoring({ feeds, clv, shortfalls, reportWindow, profiles });

  const freshFeeds = core.filter((f) => f.status === 'fresh').map((f) => f.id);
  const staleFeeds = core.filter((f) => f.status === 'stale').map((f) => f.id);
  const missingFeeds = core.filter((f) => f.status === 'missing').map((f) => f.id);

  const warnings = buildWarnings(feeds, profiles, clv, missingStreams, shortfalls);

  return {
    schemaVersion: SOURCE_COVERAGE_SCHEMA_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    status,
    feeds,
    feedMap,
    capabilities,
    freshFeeds,
    staleFeeds,
    missingFeeds,
    profiles,
    missingStreams,
    clv,
    reportWindow,
    sourceWindowShortfalls: shortfalls,
    scoring,
    warnings,
  };
}

/** Recompute the profile-fill section once the customer-audit universe exists. */
export function withProfileCoverage(
  report: SourceCoverageReport,
  auditRows: readonly SourceCoveragePresenceRow[],
  harvestRows: readonly HarvestProfile[],
): SourceCoverageReport {
  const profiles = computeProfileFillCoverage(auditRows, harvestRows);
  const shortfalls = report.sourceWindowShortfalls;
  const warnings = buildWarnings(
    report.feeds,
    profiles,
    report.clv,
    report.missingStreams,
    shortfalls,
  );
  const scoring = computeScoring({
    feeds: report.feeds,
    clv: report.clv,
    shortfalls,
    reportWindow: report.reportWindow,
    profiles,
  });
  return { ...report, profiles, warnings, scoring };
}

export function getSourceCoverageStatus(
  report: SourceCoverageReport,
  feedId: string,
): SourceCoverageStatus {
  return (
    report.feedMap?.[feedId]?.status ??
    report.feeds.find((f) => f.id === feedId || f.feedKey === feedId)?.status ??
    'missing'
  );
}

const STREAM_CAPABILITY_KEYS: readonly StreamCapabilityKey[] = [
  'priceSnapshots',
  'eventLogs',
  'betLogs',
  'activityLogs',
  'systemPlayers',
  'collectorBundle',
];

function stringArray(value: unknown, fallback: readonly string[] = []): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return value.filter((item): item is string => typeof item === 'string');
}

function inferFeedKey(id: string): SourceCoverageFeedKey {
  if (id === 'gsLive.bets') return 'gslive';
  if (id === 'gsBuilder.bets') return 'ppm';
  if (id === 'customerPatterns') return 'customerPatterns';
  if (id === 'customerProfiles') return 'customerProfiles';
  if (id === 'fantasy402.live') return 'fantasy402';
  if (id === 'wagersByState') return 'wagersByState';
  if (id === 'clv') return 'clv';
  if (id.startsWith('stream.')) return id as SourceCoverageFeedKey;
  return 'clv';
}

function defaultRecordTimeField(feedKey: SourceCoverageFeedKey): string {
  switch (feedKey) {
    case 'gslive':
      return 'logTime';
    case 'ppm':
      return 'betTime';
    case 'customerPatterns':
    case 'customerProfiles':
      return 'generatedAt';
    case 'fantasy402':
      return 'asOf';
    case 'wagersByState':
      return 'capturedAt';
    default:
      return '';
  }
}

function normalizeSourceWindow(raw: Record<string, unknown>): SourceWindow {
  const existing = raw.sourceWindow;
  if (isPlainRecord(existing)) {
    const from = typeof existing.from === 'string' ? existing.from : null;
    const to = typeof existing.to === 'string' ? existing.to : null;
    return { from, to };
  }
  return {
    from: typeof raw.windowFrom === 'string' ? raw.windowFrom : null,
    to: typeof raw.windowTo === 'string' ? raw.windowTo : null,
  };
}

/** Reads either a schema-v1 report or a legacy sourceCoverage snapshot and emits the v1 shape. */
export function normalizeSourceCoverageReport(raw: unknown): SourceCoverageReport | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.feeds)) return null;
  const feeds: SourceCoverageFeed[] = [];
  for (const item of raw.feeds) {
    if (!isPlainRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id : '';
    if (!id) continue;
    const feedKey =
      typeof item.feedKey === 'string' ? (item.feedKey as SourceCoverageFeedKey) : inferFeedKey(id);
    const sourceWindow = normalizeSourceWindow(item);
    const legacy = item as unknown as SourceCoverageFeed;
    feeds.push({
      ...legacy,
      id,
      feedKey,
      recordTimeField:
        typeof item.recordTimeField === 'string'
          ? item.recordTimeField
          : defaultRecordTimeField(feedKey),
      sourceWindow,
      windowFrom: typeof item.windowFrom === 'string' ? item.windowFrom : sourceWindow.from,
      windowTo: typeof item.windowTo === 'string' ? item.windowTo : sourceWindow.to,
    });
  }
  const feedMap = buildCanonicalFeedMap(feeds);
  const core = feeds.filter(
    (feed) => feed.feedKey !== 'clv' && !feed.feedKey.startsWith('stream.'),
  );
  const rawCapabilities = isPlainRecord(raw.capabilities) ? raw.capabilities : null;
  const rawClv = isPlainRecord(rawCapabilities?.clv)
    ? rawCapabilities.clv
    : isPlainRecord(raw.clv)
      ? raw.clv
      : {};
  const clvAvailable = rawClv.available === true;
  const rawClvStatus = rawClv.status;
  const clvStatus: SourceCoverageStatus =
    rawClvStatus === 'fresh' || rawClvStatus === 'stale' || rawClvStatus === 'missing'
      ? rawClvStatus
      : clvAvailable
        ? 'fresh'
        : 'missing';
  const legacyClv = {
    status: clvStatus,
    available: clvAvailable,
    priceSnapshots: typeof rawClv.priceSnapshots === 'number' ? rawClv.priceSnapshots : 0,
    eventLogs: typeof rawClv.eventLogs === 'number' ? rawClv.eventLogs : 0,
    message:
      typeof rawClv.message === 'string'
        ? rawClv.message
        : clvAvailable
          ? 'price snapshots / event logs available'
          : 'no price snapshots / event logs',
  };
  const matchedLegs =
    typeof rawClv.matchedLegs === 'number' && Number.isFinite(rawClv.matchedLegs)
      ? rawClv.matchedLegs
      : null;
  const reason = typeof rawClv.reason === 'string' ? rawClv.reason : legacyClv.message;
  const clv: SourceCoverageClvCapability = { ...legacyClv, reason, matchedLegs };

  const rawStreams = isPlainRecord(rawCapabilities?.streams) ? rawCapabilities.streams : null;
  const rawMissingStreams = isPlainRecord(raw.missingStreams) ? raw.missingStreams : null;
  const streams = Object.fromEntries(
    STREAM_CAPABILITY_KEYS.map((key) => {
      const cap = isPlainRecord(rawStreams?.[key]) ? rawStreams[key] : null;
      if (cap) {
        const present = cap.present === true;
        const rowCount =
          typeof cap.rowCount === 'number' && Number.isFinite(cap.rowCount)
            ? Math.max(0, Math.floor(cap.rowCount))
            : 0;
        return [key, { present, rowCount }];
      }
      const rowCount = typeof rawMissingStreams?.[key] === 'number' ? rawMissingStreams[key] : 0;
      return [key, { present: rowCount > 0, rowCount }];
    }),
  ) as Record<StreamCapabilityKey, SourceCoverageStreamCapability>;
  const missingStreams: MissingStreamsCoverage = {
    priceSnapshots: streams.priceSnapshots.rowCount,
    eventLogs: streams.eventLogs.rowCount,
    betLogs: streams.betLogs.rowCount,
    activityLogs: streams.activityLogs.rowCount,
    systemPlayers: streams.systemPlayers.rowCount,
    collectorBundle: streams.collectorBundle.rowCount,
    missing: STREAM_CAPABILITY_KEYS.filter((key) => !streams[key].present),
  };
  const report = raw as unknown as Partial<SourceCoverageReport> & Record<string, unknown>;
  const derivedFresh = core.filter((f) => f.status === 'fresh').map((f) => f.id);
  const derivedStale = core.filter((f) => f.status === 'stale').map((f) => f.id);
  const derivedMissing = core.filter((f) => f.status === 'missing').map((f) => f.id);
  const reportWindow = isPlainRecord(raw.reportWindow)
    ? {
        from: typeof raw.reportWindow.from === 'string' ? raw.reportWindow.from : null,
        to: typeof raw.reportWindow.to === 'string' ? raw.reportWindow.to : null,
      }
    : { from: null, to: null };
  return {
    ...(report as SourceCoverageReport),
    schemaVersion: SOURCE_COVERAGE_SCHEMA_VERSION,
    generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : new Date(0).toISOString(),
    status: report.status ?? worstStatus(core.map((f) => f.status)),
    feeds,
    feedMap,
    capabilities: { clv, streams },
    freshFeeds: stringArray(raw.freshFeeds, derivedFresh),
    staleFeeds: stringArray(raw.staleFeeds, derivedStale),
    missingFeeds: stringArray(raw.missingFeeds, derivedMissing),
    profiles: isPlainRecord(raw.profiles)
      ? (raw.profiles as unknown as ProfileFillCoverage)
      : emptyProfileCoverage(),
    missingStreams,
    clv,
    reportWindow,
    sourceWindowShortfalls: stringArray(raw.sourceWindowShortfalls),
    scoring: isPlainRecord(raw.scoring)
      ? (raw.scoring as unknown as SourceCoverageScoring)
      : { status: 'allowed', suppressedRules: [], reasons: [] },
    warnings: stringArray(raw.warnings),
  };
}
