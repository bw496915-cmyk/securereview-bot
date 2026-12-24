import type { HarvestProfile } from './profiling-data.ts';

export type SourceCoverageStatus = 'fresh' | 'stale' | 'missing';

export interface SourceCoverageFeed {
  readonly id: string;
  readonly label: string;
  readonly status: SourceCoverageStatus;
  /** Actual max record timestamp (or generated timestamp) — never a file mtime. */
  readonly latestRecordAt: string | null;
  readonly ageHours: number | null;
  readonly staleThresholdHours: number;
  /** Debug-only: when the local artifact was last written/rebuilt. */
  readonly artifactMtime: string | null;
  /** Where the timestamp came from, e.g. `gsLive.bets.maxLogTime`. */
  readonly coverageSource: string;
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

export interface SourceCoverageScoring {
  readonly status: 'allowed' | 'suppressed';
  readonly suppressedRules: string[];
  readonly reasons: string[];
}

export interface SourceCoverageReport {
  readonly generatedAt: string;
  readonly status: SourceCoverageStatus;
  readonly feeds: SourceCoverageFeed[];
  readonly freshFeeds: string[];
  readonly staleFeeds: string[];
  readonly missingFeeds: string[];
  readonly profiles: ProfileFillCoverage;
  readonly missingStreams: MissingStreamsCoverage;
  readonly clv: SourceCoverageClv;
  readonly reportWindow: { readonly from: string | null; readonly to: string | null };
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
  reportWindow?: { from?: string | null; to?: string | null };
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
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const REPORT_WINDOW_TOLERANCE_MS = 60 * 60_000;
export const PROFILE_MATCH_MIN_PCT = 80;
export const PROFILE_LIFETIME_FILL_MIN_PCT = 10;

export const SOURCE_COVERAGE_THRESHOLDS_HOURS = {
  gsLiveBets: 6,
  gsBuilderBets: 6,
  customerPatterns: 1,
  customerProfiles: 24,
  fantasy402Live: 1,
  wagersByState: 2,
  stream: 6,
  clv: 24,
} as const;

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
  label: string;
  minMs: number | null;
  maxMs: number | null;
  thresholdHours: number;
  coverageSource: string;
  artifactMtime?: string | null;
  windowFrom?: string | null;
  windowTo?: string | null;
  detail: string;
  presentOverride?: boolean;
}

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
    return {
      id: seed.id,
      label: seed.label,
      status,
      latestRecordAt: isoOrNull(maxMs),
      ageHours,
      staleThresholdHours: seed.thresholdHours,
      artifactMtime: seed.artifactMtime ?? null,
      coverageSource: seed.coverageSource,
      windowFrom: seed.windowFrom ?? isoOrNull(seed.minMs),
      windowTo: seed.windowTo ?? isoOrNull(maxMs),
      coversReportWindow,
      detail: seed.detail,
    };
  });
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

  const missingStreams: MissingStreamsCoverage = {
    priceSnapshots,
    eventLogs,
    betLogs,
    activityLogs,
    systemPlayers,
    collectorBundle,
    missing: [
      priceSnapshots === 0 ? 'priceSnapshots' : '',
      eventLogs === 0 ? 'eventLogs' : '',
      betLogs === 0 ? 'betLogs' : '',
      activityLogs === 0 ? 'activityLogs' : '',
      systemPlayers === 0 ? 'systemPlayers' : '',
      collectorBundle === 0 ? 'collectorBundle' : '',
    ].filter(Boolean),
  };

  const seeds: FeedSeed[] = [];
  if (gsLive) {
    seeds.push({
      id: 'gsLive.bets',
      label: 'gsLive bets',
      minMs: gsLiveRange.minMs,
      maxMs: gsLiveRange.maxMs,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.gsLiveBets,
      coverageSource: 'gsLive.bets.maxLogTime',
      artifactMtime: gsLive.artifactMtime ?? null,
      detail: `${gsLive.logTimes.length} raw bet record(s) loaded`,
    });
  } else {
    seeds.push({
      id: 'gsLive.bets',
      label: 'gsLive bets',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.gsLiveBets,
      coverageSource: 'gsLive.bets.maxLogTime',
      detail: 'no gsLive input supplied',
      presentOverride: false,
    });
  }
  if (input.gsBuilder) {
    seeds.push({
      id: 'gsBuilder.bets',
      label: 'gsBuilder / PPM bets',
      minMs: gsBuilderRange.minMs,
      maxMs: gsBuilderRange.maxMs,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.gsBuilderBets,
      coverageSource: 'PPM.bet-report.maxTimestamp',
      artifactMtime: input.gsBuilder.artifactMtime ?? null,
      detail: `${input.gsBuilder.betTimes.length} PPM leg(s) loaded`,
    });
  } else {
    seeds.push({
      id: 'gsBuilder.bets',
      label: 'gsBuilder / PPM bets',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.gsBuilderBets,
      coverageSource: 'PPM.bet-report.maxTimestamp',
      artifactMtime: null,
      detail: 'no gsBuilder input supplied',
      presentOverride: false,
    });
  }
  seeds.push({
    id: 'customerPatterns',
    label: 'customer-patterns',
    minMs: cpWindowFromMs,
    maxMs: cpMs,
    thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.customerPatterns,
    coverageSource: 'customerPatterns.generatedAt',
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
    label: 'customer-profiles',
    minMs: null,
    maxMs: profilesMs,
    thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.customerProfiles,
    coverageSource: 'customerProfiles.generatedAt',
    artifactMtime: input.customerProfiles?.artifactMtime ?? null,
    detail: input.customerProfiles
      ? `generated ${isoOrNull(profilesMs) ?? 'unknown'} · profile book (sparse; see profiles fill)`
      : 'no customer-profiles harvest supplied',
    presentOverride: input.customerProfiles ? profilesMs !== null : false,
  });
  seeds.push({
    id: 'fantasy402.live',
    label: 'Fantasy402 live ticker',
    minMs: null,
    maxMs: f402Ms,
    thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.fantasy402Live,
    coverageSource: 'fantasy402.asOf',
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
    label: 'wagers-by-state (R2)',
    minMs: null,
    maxMs: wbsMs,
    thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.wagersByState,
    coverageSource: 'wagersByState.capturedAt',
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
      label: 'CLV price snapshots / event logs',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.clv,
      coverageSource: 'gsLive.priceSnapshots + gsLive.eventLogs',
      detail: `priceSnapshots=${priceSnapshots}, eventLogs=${eventLogs}`,
      presentOverride: priceSnapshots > 0 || eventLogs > 0,
    },
    {
      id: 'stream.priceSnapshots',
      label: 'gsLive price snapshots',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.stream,
      coverageSource: 'gsLive.priceSnapshots.count',
      detail: `${priceSnapshots} price snapshot record(s)`,
      presentOverride: priceSnapshots > 0,
    },
    {
      id: 'stream.eventLogs',
      label: 'gsLive event logs',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.stream,
      coverageSource: 'gsLive.eventLogs.count',
      detail: `${eventLogs} event log record(s)`,
      presentOverride: eventLogs > 0,
    },
    {
      id: 'stream.betLogs',
      label: 'gsLive betLogs',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.stream,
      coverageSource: 'gsLive.betLogs.count',
      detail: `${betLogs} betLog ticket(s)`,
      presentOverride: betLogs > 0,
    },
    {
      id: 'stream.activityLogs',
      label: 'gsLive activityLog',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.stream,
      coverageSource: 'gsLive.activityLogs.count',
      detail: `${activityLogs} activity log row(s)`,
      presentOverride: activityLogs > 0,
    },
    {
      id: 'stream.systemPlayers',
      label: 'gsLive systemPlayers',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.stream,
      coverageSource: 'gsLive.systemPlayers.count',
      detail: `${systemPlayers} system player row(s)`,
      presentOverride: systemPlayers > 0,
    },
    {
      id: 'stream.collectorBundle',
      label: 'gsLive collector bundle',
      minMs: null,
      maxMs: null,
      thresholdHours: SOURCE_COVERAGE_THRESHOLDS_HOURS.stream,
      coverageSource: 'gsLive.collectorBundles.count',
      detail: `${collectorBundle} collector bundle file(s)`,
      presentOverride: collectorBundle > 0,
    },
  );

  const feeds = buildFeeds(seeds, nowMs, reportToMs);
  const coreIds = new Set([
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
    .filter((id) => coreIds.has(id) || id === 'clv');

  const profilesSource = input.harvestRows ?? input.customerProfiles?.rows ?? [];
  const profiles = computeProfileFillCoverage(input.auditRows ?? [], profilesSource);

  const clv: SourceCoverageClv =
    priceSnapshots > 0 || eventLogs > 0
      ? {
          status: 'fresh',
          available: true,
          priceSnapshots,
          eventLogs,
          message: `priceSnapshots=${priceSnapshots}, eventLogs=${eventLogs}`,
        }
      : {
          status: 'missing',
          available: false,
          priceSnapshots: 0,
          eventLogs: 0,
          message: 'no price snapshots / event logs',
        };

  const scoring = computeScoring({ feeds, clv, shortfalls, reportWindow, profiles });

  const freshFeeds = feeds.filter((f) => f.status === 'fresh').map((f) => f.id);
  const staleFeeds = feeds.filter((f) => f.status === 'stale').map((f) => f.id);
  const missingFeeds = feeds.filter((f) => f.status === 'missing').map((f) => f.id);

  const warnings = buildWarnings(feeds, profiles, clv, missingStreams, shortfalls);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    status,
    feeds,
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
  return report.feeds.find((f) => f.id === feedId)?.status ?? 'missing';
}
