import { isPlainRecord } from '../core/coerce.ts';
import type { Platform, PlatformFlavor } from './domain-adapters/types.ts';
import { type AuditDomainId, groupDomainsByPlatform } from './domains.ts';

/**
 * Pure platform-level rollup helper grouping domain metrics under Buckeye's two
 * backend platforms (`ganchrow` vs `fantasy402`) without renaming domain IDs or
 * conflating `domain` / `flavor` / `tickets` / `legs` / `wagers`.
 *
 *   - `ganchrow`:   `gslive` (`flavor: "live"`) + `gsbuilder` (`flavor: "prematch"`)
 *   - `fantasy402`: `fantasy402` (standalone PPH open ticker; no settled W/L)
 *   - `all`:        deduplicated 3-way grand total row via inclusion–exclusion
 */

export type FlaggedCountMode = 'unique' | 'sum_upper_bound';
export type SettledDataScope = 'settled' | 'open_only' | 'mixed';

export interface PlatformDomainMetrics {
  readonly domainId: AuditDomainId;
  readonly label: string;
  readonly platformFlavor: PlatformFlavor | null;
  readonly settledDataAvailable: boolean;
  readonly tickets: number | null;
  readonly legs: number | null;
  readonly wagers: number | null;
  readonly players: number;
  readonly flagged: number;
  readonly issues: number;
}

export interface PlatformRollupSummary {
  readonly platform: Platform;
  readonly domainIds: readonly AuditDomainId[];
  readonly flavors: readonly PlatformFlavor[];
  readonly hasSettledData: boolean;
  readonly tickets: number;
  readonly legs: number;
  readonly wagers: number;
  readonly flagged: number;
  readonly flaggedCountMode: FlaggedCountMode;
  readonly issues: number;
  readonly domains: readonly PlatformDomainMetrics[];
}

export interface PlatformOverlapSummary {
  readonly gsLiveAndGsBuilder: number;
  readonly gsLiveAndGsBuilderFlagged: number | null;
  readonly fantasy402AndGsLive: number;
  readonly fantasy402AndGsBuilder: number;
  readonly threeWayPlayers: number;
  readonly multiDomainPlayers: number;
}

export interface PlatformRollupRow {
  readonly platform: Platform | 'all';
  readonly domain: AuditDomainId | '';
  readonly flavor: PlatformFlavor | null;
  readonly isSubtotal: boolean;
  readonly isGrandTotal: boolean;
  readonly settledData: boolean;
  readonly settledDataScope: SettledDataScope;
  readonly tickets: number | null;
  readonly legs: number | null;
  readonly wagers: number | null;
  readonly players: number | null;
  readonly flagged: number;
  readonly flaggedCountMode: FlaggedCountMode;
  readonly issues: number;
  readonly legsPerTicket: number | null;
  readonly legsPerWager: number | null;
  readonly flaggedRateBps: number | null;
  readonly issuesPer1k: number | null;
}

export interface BuckeyePlatformRollup {
  readonly platforms: Readonly<Record<Platform, PlatformRollupSummary>>;
  readonly ganchrow: PlatformRollupSummary;
  readonly fantasy402: PlatformRollupSummary;
  readonly overlap: PlatformOverlapSummary;
  readonly rows: readonly PlatformRollupRow[];
  readonly grandTotal: PlatformRollupRow;
}

function readNum(rec: Record<string, unknown>, key: string): number {
  const val = rec[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function readOptionalNum(rec: Record<string, unknown>, key: string): number | null {
  const val = rec[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function computeRatio2dp(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100) / 100;
}

function computeLegsPerTicket(legs: number | null, tickets: number | null): number | null {
  return computeRatio2dp(legs, tickets);
}

function computeFlaggedRateBps(flagged: number, players: number | null): number | null {
  if (players === null || players <= 0) return null;
  return Math.round((flagged / players) * 10_000);
}

function computeIssuesPer1k(issues: number, volume: number | null): number | null {
  if (volume === null || volume <= 0) return null;
  return Math.round((issues / volume) * 1000 * 10) / 10;
}

function extractDomainMetrics(
  domainId: AuditDomainId,
  label: string,
  platformFlavor: PlatformFlavor | null,
  settledDataAvailable: boolean,
  rawDomain: unknown,
  root: Record<string, unknown>,
): PlatformDomainMetrics {
  const rec = isPlainRecord(rawDomain) ? rawDomain : {};
  if (domainId === 'gslive') {
    return {
      domainId,
      label,
      platformFlavor,
      settledDataAvailable,
      tickets: readNum(rec, 'tickets'),
      legs: readOptionalNum(rec, 'legs') ?? readOptionalNum(root, 'rawLegs'),
      wagers: null,
      players: readNum(rec, 'scoredPlayers'),
      flagged: readNum(rec, 'playerAlerts'),
      issues: readNum(rec, 'deterministicIssues'),
    };
  }
  if (domainId === 'gsbuilder') {
    return {
      domainId,
      label,
      platformFlavor,
      settledDataAvailable,
      tickets: readNum(rec, 'tickets'),
      legs: readNum(rec, 'legs'),
      wagers: null,
      players: readNum(rec, 'players'),
      flagged: readNum(rec, 'sharpCandidates'),
      issues: readNum(rec, 'issues'),
    };
  }
  return {
    domainId,
    label,
    platformFlavor,
    settledDataAvailable,
    tickets: null,
    legs: readOptionalNum(rec, 'legs'),
    wagers: readNum(rec, 'wagers'),
    players: readNum(rec, 'customers'),
    flagged: readNum(rec, 'flaggedCustomers'),
    issues: readNum(rec, 'flagsCount'),
  };
}

function summarizePlatform(
  platform: Platform,
  specs: ReturnType<typeof groupDomainsByPlatform>[Platform],
  domainsRec: Record<string, unknown>,
  root: Record<string, unknown>,
  gsLiveAndGsBuilderFlagged: number | null,
): PlatformRollupSummary {
  const domains: PlatformDomainMetrics[] = [];
  const flavors: PlatformFlavor[] = [];
  let hasSettledData = false;
  let tickets = 0;
  let legs = 0;
  let wagers = 0;
  let flaggedSum = 0;
  let issues = 0;

  for (const spec of specs) {
    const settled = spec.settledDataAvailable !== false;
    if (settled) hasSettledData = true;
    if (spec.platformFlavor && !flavors.includes(spec.platformFlavor)) {
      flavors.push(spec.platformFlavor);
    }

    const metrics = extractDomainMetrics(
      spec.id,
      spec.label,
      spec.platformFlavor ?? null,
      settled,
      domainsRec[spec.id],
      root,
    );
    domains.push(metrics);

    tickets += metrics.tickets ?? 0;
    legs += metrics.legs ?? 0;
    wagers += metrics.wagers ?? 0;
    flaggedSum += metrics.flagged;
    issues += metrics.issues;
  }

  let flagged = flaggedSum;
  let flaggedCountMode: FlaggedCountMode = 'unique';
  if (platform === 'ganchrow' && domains.length > 1) {
    if (gsLiveAndGsBuilderFlagged !== null) {
      flagged = Math.max(0, flaggedSum - gsLiveAndGsBuilderFlagged);
      flaggedCountMode = 'unique';
    } else {
      flaggedCountMode = 'sum_upper_bound';
    }
  }

  return {
    platform,
    domainIds: specs.map((s) => s.id),
    flavors,
    hasSettledData,
    tickets,
    legs,
    wagers,
    flagged,
    flaggedCountMode,
    issues,
    domains,
  };
}

function buildRowsForPlatform(
  summary: PlatformRollupSummary,
  overlap: PlatformOverlapSummary,
): PlatformRollupRow[] {
  const rows: PlatformRollupRow[] = summary.domains.map((d) => {
    const volumeDenom = d.domainId === 'fantasy402' ? d.wagers : d.tickets;
    return {
      platform: summary.platform,
      domain: d.domainId,
      flavor: d.platformFlavor,
      isSubtotal: false,
      isGrandTotal: false,
      settledData: d.settledDataAvailable,
      settledDataScope: d.settledDataAvailable ? 'settled' : 'open_only',
      tickets: d.tickets,
      legs: d.legs,
      wagers: d.wagers,
      players: d.players,
      flagged: d.flagged,
      flaggedCountMode: 'unique',
      issues: d.issues,
      legsPerTicket: computeLegsPerTicket(d.legs, d.tickets),
      legsPerWager: d.domainId === 'fantasy402' ? computeRatio2dp(d.legs, d.wagers) : null,
      flaggedRateBps: computeFlaggedRateBps(d.flagged, d.players),
      issuesPer1k: computeIssuesPer1k(d.issues, volumeDenom),
    };
  });
  if (summary.domains.length > 1) {
    let uniquePlayers: number | null = null;
    if (summary.platform === 'ganchrow') {
      const gsLive = summary.domains.find((d) => d.domainId === 'gslive');
      const gsBuilder = summary.domains.find((d) => d.domainId === 'gsbuilder');
      if (gsLive && gsBuilder) {
        uniquePlayers = gsLive.players + gsBuilder.players - overlap.gsLiveAndGsBuilder;
      }
    }
    const allDomainsHaveLegs = summary.domains.every((d) => d.legs !== null);
    const allSettled = summary.domains.every((d) => d.settledDataAvailable);
    const noneSettled = summary.domains.every((d) => !d.settledDataAvailable);
    const settledDataScope: SettledDataScope = allSettled
      ? 'settled'
      : noneSettled
        ? 'open_only'
        : 'mixed';
    rows.push({
      platform: summary.platform,
      domain: '',
      flavor: null,
      isSubtotal: true,
      isGrandTotal: false,
      settledData: summary.hasSettledData,
      settledDataScope,
      tickets: summary.tickets,
      legs: summary.legs,
      wagers: null,
      players: uniquePlayers,
      flagged: summary.flagged,
      flaggedCountMode: summary.flaggedCountMode,
      issues: summary.issues,
      legsPerTicket: allDomainsHaveLegs
        ? computeLegsPerTicket(summary.legs, summary.tickets)
        : null,
      legsPerWager: null,
      flaggedRateBps: computeFlaggedRateBps(summary.flagged, uniquePlayers),
      issuesPer1k: computeIssuesPer1k(summary.issues, summary.tickets),
    });
  }
  return rows;
}

/**
 * Rolls up a `run_summary.json` object into `ganchrow` (`live` + `prematch`), `fantasy402`,
 * and an `all` 3-way deduplicated grand total row with strictly separate `domain`, `flavor`,
 * `tickets`, `legs`, `wagers`, `flaggedCountMode`, and nullable derived rates.
 * Safe on empty/null inputs (returns zeroed totals).
 */
export function buildPlatformRollup(runSummary: unknown): BuckeyePlatformRollup {
  const root = isPlainRecord(runSummary) ? runSummary : {};
  const domainsRec = isPlainRecord(root.domains) ? root.domains : {};
  const gsbuilderRec = isPlainRecord(domainsRec.gsbuilder) ? domainsRec.gsbuilder : {};
  const f402Rec = isPlainRecord(domainsRec.fantasy402) ? domainsRec.fantasy402 : {};
  const grouped = groupDomainsByPlatform();

  const gsLiveAndGsBuilderFlagged =
    readOptionalNum(gsbuilderRec, 'gsliveFlaggedOverlap') ??
    readOptionalNum(gsbuilderRec, 'flaggedOverlapPlayers') ??
    readOptionalNum(root, 'gsLiveAndGsBuilderFlaggedOverlap');

  const overlap: PlatformOverlapSummary = {
    gsLiveAndGsBuilder: readNum(gsbuilderRec, 'overlapPlayers'),
    gsLiveAndGsBuilderFlagged,
    fantasy402AndGsLive: readNum(f402Rec, 'overlapGsLive'),
    fantasy402AndGsBuilder: readNum(f402Rec, 'overlapGsBuilder'),
    threeWayPlayers: readNum(f402Rec, 'overlapPlayers'),
    multiDomainPlayers: readNum(root, 'crossDomainMultiDomainPlayers'),
  };

  const ganchrow = summarizePlatform(
    'ganchrow',
    grouped.ganchrow,
    domainsRec,
    root,
    gsLiveAndGsBuilderFlagged,
  );
  const fantasy402 = summarizePlatform(
    'fantasy402',
    grouped.fantasy402,
    domainsRec,
    root,
    gsLiveAndGsBuilderFlagged,
  );

  const gsLive = ganchrow.domains.find((d) => d.domainId === 'gslive');
  const gsBuilder = ganchrow.domains.find((d) => d.domainId === 'gsbuilder');
  const f402 = fantasy402.domains.find((d) => d.domainId === 'fantasy402');
  const allUniquePlayers =
    (gsLive?.players ?? 0) +
    (gsBuilder?.players ?? 0) +
    (f402?.players ?? 0) -
    overlap.gsLiveAndGsBuilder -
    overlap.fantasy402AndGsLive -
    overlap.fantasy402AndGsBuilder +
    overlap.threeWayPlayers;
  const uniqueAllFlagged = readOptionalNum(root, 'crossDomainUniqueFlaggedPlayers');
  const totalFlagged =
    uniqueAllFlagged !== null ? uniqueAllFlagged : ganchrow.flagged + fantasy402.flagged;
  const totalIssues = ganchrow.issues + fantasy402.issues;
  const grandTotalSettledScope: SettledDataScope =
    ganchrow.hasSettledData && fantasy402.hasSettledData
      ? 'settled'
      : !ganchrow.hasSettledData && !fantasy402.hasSettledData
        ? 'open_only'
        : 'mixed';
  const grandTotal: PlatformRollupRow = {
    platform: 'all',
    domain: '',
    flavor: null,
    isSubtotal: false,
    isGrandTotal: true,
    settledData: false,
    settledDataScope: grandTotalSettledScope,
    tickets: ganchrow.tickets,
    legs: ganchrow.legs + fantasy402.legs,
    wagers: fantasy402.wagers,
    players: allUniquePlayers,
    flagged: totalFlagged,
    flaggedCountMode: uniqueAllFlagged !== null ? 'unique' : 'sum_upper_bound',
    issues: totalIssues,
    legsPerTicket: null,
    legsPerWager: null,
    flaggedRateBps: computeFlaggedRateBps(totalFlagged, allUniquePlayers),
    issuesPer1k: null,
  };

  return {
    platforms: { ganchrow, fantasy402 },
    ganchrow,
    fantasy402,
    overlap,
    grandTotal,
    rows: [
      ...buildRowsForPlatform(ganchrow, overlap),
      ...buildRowsForPlatform(fantasy402, overlap),
      grandTotal,
    ],
  };
}
