import { join } from 'node:path';

import { AUDIT_TOOL_DEFINITIONS } from '../audit/audit-tool-definitions.ts';
import {
  CUSTOMER_AUDIT_SUMMARY_FILENAME,
  CUSTOMER_RULE_INFO,
  type CustomerAuditSummary,
  LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME,
} from '../audit/customer-audit.ts';
import { buildDataCompletenessAudit } from '../audit/data-completeness.ts';
import { buildSnapshotDomainRollups, normalizeDomainsRollup } from '../audit/domains.ts';
import type { CrossDomainSummary } from '../audit/fantasy402.ts';
import { buildGroundingAccounting } from '../audit/grounding.ts';
import { buildPlatformRollup } from '../audit/platform-rollup.ts';
import { normalizeSourceCoverageReport } from '../audit/source-coverage.ts';
import type { WinnerBreakdownSummary } from '../audit/winner-breakdowns.ts';
import type { AuditBotStore } from '../bot/store.ts';
import { toFiniteNumber as num } from '../core/coerce.ts';
import { type CsvRecord, parseCsvRecords } from '../core/csv.ts';
import type { ConnectionAuditReport } from '../mcp/cloudflare-audit.ts';
import { isPlainObject, numOrNull, optBool, str } from './shared.ts';

export type OverviewStoreSlice = Pick<
  AuditBotStore,
  | 'outDir'
  | 'loadedAt'
  | 'snapshotUpdatedAt'
  | 'runSummary'
  | 'domainsSummary'
  | 'ppmSummary'
  | 'fantasy402Summary'
  | 'crossDomainSummary'
  | 'connectionAudit'
  | 'customerAuditSummary'
  | 'winnerBreakdownSummary'
  | 'profilingSummary'
  | 'settlementSummary'
  | 'betlogSummary'
  | 'issues'
  | 'ppmIssues'
  | 'fantasy402Flags'
  | 'ppmCoBetLinks'
  | 'ppmCoBetChains'
  | 'linkageClusters'
>;

async function readCsvIfExists(path: string): Promise<CsvRecord[]> {
  const file = Bun.file(path);
  return (await file.exists()) ? parseCsvRecords(await file.text()) : [];
}

async function readJsonOrFallback<T>(path: string, fallback: T): Promise<T> {
  const file = Bun.file(path);
  if (!(await file.exists())) return fallback;
  try {
    return (await file.json()) as T;
  } catch (err) {
    throw new Error(
      'Corrupt JSON report ' + path + ': ' + (err instanceof Error ? err.message : String(err)),
      { cause: err },
    );
  }
}

async function readFirstJsonOrFallback<T>(paths: readonly string[], fallback: T): Promise<T> {
  for (const path of paths) {
    if (await Bun.file(path).exists()) return readJsonOrFallback(path, fallback);
  }
  return fallback;
}

/**
 * Loads only the 17 snapshot files (11 JSON summaries + 6 small CSVs, 0 Maps)
 * required by `queryOverview`, skipping full `loadAuditBotStore`.
 */
export async function loadOverviewStoreSlice(
  outDir: string,
  options: { now?: () => number } = {},
): Promise<OverviewStoreSlice> {
  const now = options.now ?? (() => Date.now());
  const {
    runSummary,
    domainsSummaryRaw,
    ppmSummary,
    fantasy402Summary,
    crossDomainSummary,
    connectionAudit,
    settlementSummary,
    betlogSummary,
    customerAuditSummary,
    winnerBreakdownSummary,
    profilingSummary,
    issues,
    ppmIssues,
    fantasy402Flags,
    ppmCoBetLinks,
    ppmCoBetChains,
    linkageClusters,
  } = await Promise.allKeyed({
    runSummary: readJsonOrFallback<Record<string, unknown>>(join(outDir, 'run_summary.json'), {}),
    domainsSummaryRaw: readJsonOrFallback<unknown>(join(outDir, 'domains_summary.json'), null),
    ppmSummary: readJsonOrFallback<Record<string, unknown>>(join(outDir, 'ppm_summary.json'), {}),
    fantasy402Summary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'fantasy402_summary.json'),
      {},
    ),
    crossDomainSummary: readJsonOrFallback<CrossDomainSummary | null>(
      join(outDir, 'cross_domain_audit.json'),
      null,
    ),
    connectionAudit: readJsonOrFallback<ConnectionAuditReport | null>(
      join(outDir, 'cloudflare_connection_audit.json'),
      null,
    ),
    settlementSummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'settlement_oracle_summary.json'),
      {},
    ),
    betlogSummary: readJsonOrFallback<Record<string, unknown>>(
      join(outDir, 'betlog_meta_summary.json'),
      {},
    ),
    customerAuditSummary: readFirstJsonOrFallback<CustomerAuditSummary | null>(
      [
        join(outDir, CUSTOMER_AUDIT_SUMMARY_FILENAME),
        join(outDir, LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME),
      ],
      null,
    ),
    winnerBreakdownSummary: readJsonOrFallback<WinnerBreakdownSummary | null>(
      join(outDir, 'winner_breakdowns_summary.json'),
      null,
    ),
    profilingSummary: readJsonOrFallback<Record<string, unknown> | null>(
      join(outDir, 'profiling_summary.json'),
      null,
    ),
    issues: readCsvIfExists(join(outDir, 'data_quality_issues.csv')),
    ppmIssues: readCsvIfExists(join(outDir, 'ppm_issues.csv')),
    fantasy402Flags: readCsvIfExists(join(outDir, 'fantasy402_flags.csv')),
    ppmCoBetLinks: readCsvIfExists(join(outDir, 'ppm_cobet_linkage.csv')),
    ppmCoBetChains: readCsvIfExists(join(outDir, 'ppm_cobet_chains.csv')),
    linkageClusters: readCsvIfExists(join(outDir, 'linkage_clusters.csv')),
  });

  let domainsSummary =
    normalizeDomainsRollup(domainsSummaryRaw) ?? normalizeDomainsRollup(runSummary.domains);
  if (!domainsSummary) {
    // Legacy/minimal snapshot fallback: only read ppm_player_scores.csv when pre-computed rollup is absent.
    const ppmPlayers = await readCsvIfExists(join(outDir, 'ppm_player_scores.csv'));
    const ppmSharpCount = ppmPlayers.filter((p) => (p.severity ?? 'none') !== 'none').length;
    domainsSummary = buildSnapshotDomainRollups({
      runSummary,
      ppmSummary,
      fantasy402Summary,
      settlementSummary,
      linkageClusterCount: linkageClusters.length,
      ppmSharpCount,
      ppmCoBetLinkCount: ppmCoBetLinks.length,
      ppmDedicatedIpLinkCount: ppmCoBetLinks.filter(
        (r) => r.ipCrossRefStatus === 'dedicated_ip_match',
      ).length,
    });
  }

  const snapshotUpdatedAt =
    typeof runSummary.generatedAt === 'string' && runSummary.generatedAt
      ? runSummary.generatedAt
      : null;

  return {
    outDir,
    loadedAt: new Date(now()).toISOString(),
    snapshotUpdatedAt,
    runSummary,
    domainsSummary,
    ppmSummary,
    fantasy402Summary,
    crossDomainSummary,
    connectionAudit,
    customerAuditSummary,
    winnerBreakdownSummary,
    profilingSummary,
    settlementSummary,
    betlogSummary,
    issues,
    ppmIssues,
    fantasy402Flags,
    ppmCoBetLinks,
    ppmCoBetChains,
    linkageClusters,
  };
}

export function queryOverview(
  store: OverviewStoreSlice,
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const includeRules = optBool(input, 'includeRules', false);
  const codeCounts = new Map<string, number>();
  for (const r of store.issues) {
    const c = str(r.code) || 'UNKNOWN';
    codeCounts.set(c, (codeCounts.get(c) ?? 0) + 1);
  }
  const s = store.customerAuditSummary;
  const w = store.winnerBreakdownSummary;
  const runSummary = store.runSummary;
  const gatePassed =
    typeof runSummary.reconciliationGatePassed === 'boolean'
      ? runSummary.reconciliationGatePassed
      : null;
  const gateReason =
    typeof runSummary.reconciliationGateReason === 'string'
      ? runSummary.reconciliationGateReason
      : null;
  const reportErrors =
    isPlainObject(runSummary.reportErrors) && Object.keys(runSummary.reportErrors).length > 0
      ? (runSummary.reportErrors as Record<string, string>)
      : {};
  const sourceWarnings = [
    ...new Set([
      ...(s?.sourceWarnings ?? []),
      ...(w?.sourceWarnings ?? []),
      ...(gatePassed === false
        ? [`Reconciliation gate failed: ${gateReason ?? 'see run_summary.json'}`]
        : []),
      ...(Object.keys(reportErrors).length > 0
        ? [`Collector reported errors: ${Object.keys(reportErrors).join(', ')}`]
        : []),
    ]),
  ];
  const dataCompleteness = buildDataCompletenessAudit({
    runSummary: store.runSummary,
    ppmSummary: store.ppmSummary,
    betlogSummary: store.betlogSummary,
    fantasy402Summary: store.fantasy402Summary,
    crossDomainSummary: store.crossDomainSummary,
    customerAuditSummary: store.customerAuditSummary,
    profilingSummary: store.profilingSummary,
  });
  const groundingAccounting = buildGroundingAccounting({
    runSummary: store.runSummary,
    sourceCoverage: normalizeSourceCoverageReport(store.runSummary.sourceCoverage),
    dataCompleteness,
    nowIso:
      typeof store.runSummary.generatedAt === 'string'
        ? store.runSummary.generatedAt
        : store.loadedAt,
  });
  return {
    loadedAt: store.loadedAt,
    snapshotUpdatedAt: store.snapshotUpdatedAt,
    reportGeneratedAt: store.runSummary.generatedAt ?? null,
    outDir: store.outDir,
    reconciliationGate: { passed: gatePassed, reason: gateReason },
    dataQuality: {
      reconciliationGatePassed: gatePassed,
      reconciliationGateReason: gateReason,
      reportErrors,
      droppedBetRows: num(runSummary.droppedBetRows),
      duplicateLegsSkipped: num(runSummary.duplicateLegsSkipped),
      clvCoverageRate: numOrNull(runSummary.clvCoverageRate),
      settlementCoverageRate: numOrNull(runSummary.settlementCoverageRate),
      settlementSkipped: num(runSummary.settlementSkipped),
      registryUnsupportedObservedMarkets: num(runSummary.registryUnsupportedObservedMarkets),
      sourceWarnings,
    },
    domains: store.domainsSummary,
    platformRollup: buildPlatformRollup(store.runSummary),
    dataCompleteness,
    groundingAccounting,
    customerAudit: s
      ? {
          totalCustomers: s.totalCustomers,
          flaggedOrWatchCustomers: s.flaggedOrWatchCustomers,
          byTier: s.byTier,
          bookAlertCleanElsewhereCount: s.bookAlertCleanElsewhereCount,
          crossDomainFlaggedCount: s.crossDomainFlaggedCount,
          closingLineSharpCount: s.closingLineSharpCount,
          ringCustomerCount: s.ringCustomerCount,
          unthrottledSharpCount: s.unthrottledSharpCount,
          customerPatternsStale: s.customerPatternsStale,
          customerPatternsAgeDays: s.customerPatternsAgeDays,
          topAgentsByHigh: s.topAgentsByHigh.slice(0, 5),
        }
      : null,
    winners: w
      ? {
          generatedAt: w.generatedAt,
          windowText: w.windowText,
          domainCards: w.domainCards,
          byDimensionCounts: w.byDimensionCounts,
        }
      : null,
    wagerSignalTotals: {
      gsLiveIssues: store.issues.length,
      gsBuilderPpmIssues: store.ppmIssues.length,
      fantasy402Flags: store.fantasy402Flags.length,
      ppmCoBetLinks: store.ppmCoBetLinks.length,
      ppmCoBetChains: store.ppmCoBetChains.length,
      linkageClusters: store.linkageClusters.length,
      dedicatedIpCoBetLinks: store.ppmCoBetLinks.filter(
        (r) => r.ipCrossRefStatus === 'dedicated_ip_match',
      ).length,
      topGsIssueCodes: [...codeCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([code, count]) => ({ code, count })),
    },
    backendHealth: {
      f402BridgeJobs: `${str(store.fantasy402Summary.bridgeJobsOk)}/${str(store.fantasy402Summary.bridgeJobsTotal)}`,
      f402GatesPassFail: `${str(store.fantasy402Summary.gatesPass)}/${str(store.fantasy402Summary.gatesFail)}`,
      f402R2Fresh: `${str(store.fantasy402Summary.r2Fresh)}/${str(store.fantasy402Summary.r2Total)}`,
      f402AsOf: store.fantasy402Summary.asOf ?? null,
      settlementOracleCoverageRate: numOrNull(store.settlementSummary.coverageRate),
      settlementOracleMismatches: num(store.settlementSummary.mismatches),
      connectionAuditGeneratedAt: store.connectionAudit?.summary.generatedAt ?? null,
      connectionAuditCriticalHigh: store.connectionAudit
        ? store.connectionAudit.summary.criticalCount + store.connectionAudit.summary.highCount
        : null,
    },
    availableTools: AUDIT_TOOL_DEFINITIONS.map((t) => ({
      name: t.name,
      description: t.description.split('.')[0],
    })),
    ...(includeRules ? { customerRuleInfo: CUSTOMER_RULE_INFO } : {}),
  };
}

export async function loadAndQueryOverview(
  outDir: string,
  input: Record<string, unknown> = {},
  options: { now?: () => number } = {},
): Promise<Record<string, unknown>> {
  const slice = await loadOverviewStoreSlice(outDir, options);
  return queryOverview(slice, input);
}
