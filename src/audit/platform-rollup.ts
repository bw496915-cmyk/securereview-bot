import { isPlainRecord } from '../core/coerce.ts';
import type { Platform, PlatformFlavor } from './domain-adapters/types.ts';
import { groupDomainsByPlatform } from './domains.ts';

/**
 * Pure platform-level rollup helper grouping domain metrics under Buckeye's two
 * backend platforms (`ganchrow` vs `fantasy402`) without renaming domain IDs or
 * conflating `domain` / `flavor` / `tickets` / `legs` / `wagers`.
 *
 *   - `ganchrow`:   `gslive` (`flavor: "live"`) + `gsbuilder` (`flavor: "prematch"`)
 *   - `fantasy402`: `fantasy402` (standalone PPH open ticker; no settled W/L)
 */

export interface PlatformDomainMetrics {
  readonly domainId: string;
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
  readonly domainIds: readonly string[];
  readonly flavors: readonly PlatformFlavor[];
  readonly hasSettledData: boolean;
  readonly tickets: number;
  readonly legs: number;
  readonly wagers: number;
  readonly flagged: number;
  readonly issues: number;
  readonly domains: readonly PlatformDomainMetrics[];
}

export interface PlatformOverlapSummary {
  readonly gsLiveAndGsBuilder: number;
  readonly fantasy402AndGsLive: number;
  readonly fantasy402AndGsBuilder: number;
  readonly threeWayPlayers: number;
  readonly multiDomainPlayers: number;
}

export interface PlatformRollupRow {
  readonly platform: Platform;
  readonly domain: string;
  readonly flavor: PlatformFlavor | null;
  readonly isSubtotal: boolean;
  readonly settledData: boolean;
  readonly tickets: number | null;
  readonly legs: number | null;
  readonly wagers: number | null;
  readonly players: number | null;
  readonly flagged: number;
  readonly issues: number;
}

export interface BuckeyePlatformRollup {
  readonly platforms: Readonly<Record<Platform, PlatformRollupSummary>>;
  readonly ganchrow: PlatformRollupSummary;
  readonly fantasy402: PlatformRollupSummary;
  readonly overlap: PlatformOverlapSummary;
  readonly rows: readonly PlatformRollupRow[];
}

function readNum(rec: Record<string, unknown>, key: string): number {
  const val = rec[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function extractDomainMetrics(
  domainId: string,
  label: string,
  platformFlavor: PlatformFlavor | null,
  settledDataAvailable: boolean,
  rawDomain: unknown,
): PlatformDomainMetrics {
  const rec = isPlainRecord(rawDomain) ? rawDomain : {};
  if (domainId === 'gslive') {
    return {
      domainId,
      label,
      platformFlavor,
      settledDataAvailable,
      tickets: readNum(rec, 'tickets'),
      legs: null,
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
    legs: null,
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
): PlatformRollupSummary {
  const domains: PlatformDomainMetrics[] = [];
  const flavors: PlatformFlavor[] = [];
  let hasSettledData = false;
  let tickets = 0;
  let legs = 0;
  let wagers = 0;
  let flagged = 0;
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
    );
    domains.push(metrics);

    tickets += metrics.tickets ?? 0;
    legs += metrics.legs ?? 0;
    wagers += metrics.wagers ?? 0;
    flagged += metrics.flagged;
    issues += metrics.issues;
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
    issues,
    domains,
  };
}

function buildRowsForPlatform(
  summary: PlatformRollupSummary,
  overlap: PlatformOverlapSummary,
): PlatformRollupRow[] {
  const rows: PlatformRollupRow[] = summary.domains.map((d) => ({
    platform: summary.platform,
    domain: d.domainId,
    flavor: d.platformFlavor,
    isSubtotal: false,
    settledData: d.settledDataAvailable,
    tickets: d.tickets,
    legs: d.legs,
    wagers: d.wagers,
    players: d.players,
    flagged: d.flagged,
    issues: d.issues,
  }));
  if (summary.domains.length > 1) {
    let uniquePlayers: number | null = null;
    if (summary.platform === 'ganchrow') {
      const gsLive = summary.domains.find((d) => d.domainId === 'gslive');
      const gsBuilder = summary.domains.find((d) => d.domainId === 'gsbuilder');
      if (gsLive && gsBuilder) {
        uniquePlayers = gsLive.players + gsBuilder.players - overlap.gsLiveAndGsBuilder;
      }
    }
    rows.push({
      platform: summary.platform,
      domain: '',
      flavor: null,
      isSubtotal: true,
      settledData: summary.hasSettledData,
      tickets: summary.tickets,
      legs: summary.legs,
      wagers: null,
      players: uniquePlayers,
      flagged: summary.flagged,
      issues: summary.issues,
    });
  }
  return rows;
}

/**
 * Rolls up a `run_summary.json` object into `ganchrow` (`live` + `prematch`) vs `fantasy402`
 * with strictly separate `domain`, `flavor`, `tickets`, `legs`, and `wagers` columns.
 * Safe on empty/null inputs (returns zeroed totals).
 */
export function buildPlatformRollup(runSummary: unknown): BuckeyePlatformRollup {
  const root = isPlainRecord(runSummary) ? runSummary : {};
  const domainsRec = isPlainRecord(root.domains) ? root.domains : {};
  const gsbuilderRec = isPlainRecord(domainsRec.gsbuilder) ? domainsRec.gsbuilder : {};
  const f402Rec = isPlainRecord(domainsRec.fantasy402) ? domainsRec.fantasy402 : {};
  const grouped = groupDomainsByPlatform();

  const ganchrow = summarizePlatform('ganchrow', grouped.ganchrow, domainsRec);
  const fantasy402 = summarizePlatform('fantasy402', grouped.fantasy402, domainsRec);

  const overlap: PlatformOverlapSummary = {
    gsLiveAndGsBuilder: readNum(gsbuilderRec, 'overlapPlayers'),
    fantasy402AndGsLive: readNum(f402Rec, 'overlapGsLive'),
    fantasy402AndGsBuilder: readNum(f402Rec, 'overlapGsBuilder'),
    threeWayPlayers: readNum(f402Rec, 'overlapPlayers'),
    multiDomainPlayers: readNum(root, 'crossDomainMultiDomainPlayers'),
  };

  return {
    platforms: { ganchrow, fantasy402 },
    ganchrow,
    fantasy402,
    overlap,
    rows: [
      ...buildRowsForPlatform(ganchrow, overlap),
      ...buildRowsForPlatform(fantasy402, overlap),
    ],
  };
}
