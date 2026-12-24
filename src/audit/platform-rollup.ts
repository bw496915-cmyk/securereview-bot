import { isPlainRecord } from '../core/coerce.ts';
import type { Platform, PlatformFlavor } from './domain-adapters/types.ts';
import { groupDomainsByPlatform } from './domains.ts';

/**
 * Pure platform-level rollup helper grouping domain metrics under Buckeye's two
 * backend platforms (`ganchrow` vs `fantasy402`) without renaming domain IDs:
 *
 *   - `ganchrow`:   `gslive` (`flavor: "live"`) + `gsbuilder` (`flavor: "prematch"`)
 *   - `fantasy402`: `fantasy402` (standalone PPH open ticker; no settled W/L)
 */

export interface PlatformDomainMetrics {
  readonly domainId: string;
  readonly label: string;
  readonly platformFlavor: PlatformFlavor | null;
  readonly settledDataAvailable: boolean;
  readonly volume: number;
  readonly volumeUnit: 'tickets' | 'legs' | 'wagers';
  readonly players: number;
  readonly flagged: number;
  readonly issues: number;
}

export interface PlatformRollupSummary {
  readonly platform: Platform;
  readonly domainIds: readonly string[];
  readonly flavors: readonly PlatformFlavor[];
  readonly hasSettledData: boolean;
  readonly totalTicketsAndWagers: number;
  readonly totalLegsAndWagers: number;
  readonly totalFlagged: number;
  readonly totalIssues: number;
  readonly domains: readonly PlatformDomainMetrics[];
}

export interface BuckeyePlatformRollup {
  readonly platforms: Readonly<Record<Platform, PlatformRollupSummary>>;
  readonly ganchrow: PlatformRollupSummary;
  readonly fantasy402: PlatformRollupSummary;
  readonly crossDomainMultiDomainPlayers: number;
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
      volume: readNum(rec, 'tickets'),
      volumeUnit: 'tickets',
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
      volume: readNum(rec, 'legs'),
      volumeUnit: 'legs',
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
    volume: readNum(rec, 'wagers'),
    volumeUnit: 'wagers',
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
  let totalTicketsAndWagers = 0;
  let totalLegsAndWagers = 0;
  let totalFlagged = 0;
  let totalIssues = 0;

  for (const spec of specs) {
    const raw = domainsRec[spec.id];
    const rec = isPlainRecord(raw) ? raw : {};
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
      raw,
    );
    domains.push(metrics);

    if (spec.id === 'gslive') {
      totalTicketsAndWagers += readNum(rec, 'tickets');
      totalLegsAndWagers += readNum(rec, 'tickets');
    } else if (spec.id === 'gsbuilder') {
      totalTicketsAndWagers += readNum(rec, 'tickets');
      totalLegsAndWagers += readNum(rec, 'legs');
    } else {
      totalTicketsAndWagers += readNum(rec, 'wagers');
      totalLegsAndWagers += readNum(rec, 'wagers');
    }

    totalFlagged += metrics.flagged;
    totalIssues += metrics.issues;
  }

  return {
    platform,
    domainIds: specs.map((s) => s.id),
    flavors,
    hasSettledData,
    totalTicketsAndWagers,
    totalLegsAndWagers,
    totalFlagged,
    totalIssues,
    domains,
  };
}

/**
 * Rolls up a `run_summary.json` object into `ganchrow` (`live` + `prematch`) vs `fantasy402`.
 * Safe on empty/null inputs (returns zeroed totals).
 */
export function buildPlatformRollup(runSummary: unknown): BuckeyePlatformRollup {
  const root = isPlainRecord(runSummary) ? runSummary : {};
  const domainsRec = isPlainRecord(root.domains) ? root.domains : {};
  const grouped = groupDomainsByPlatform();

  const ganchrow = summarizePlatform('ganchrow', grouped.ganchrow, domainsRec);
  const fantasy402 = summarizePlatform('fantasy402', grouped.fantasy402, domainsRec);

  return {
    platforms: { ganchrow, fantasy402 },
    ganchrow,
    fantasy402,
    crossDomainMultiDomainPlayers: readNum(root, 'crossDomainMultiDomainPlayers'),
  };
}
