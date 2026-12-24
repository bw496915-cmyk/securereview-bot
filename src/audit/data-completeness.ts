import { isPlainRecord } from '../core/coerce.ts';
import { buildPlatformRollup } from './platform-rollup.ts';

export type CompletenessStatus = 'ok' | 'info' | 'warn' | 'critical';
export type CompletenessCategory = 'rollup' | 'intake' | 'pricing' | 'integrity' | 'upstream';

export interface DataCompletenessCheck {
  readonly id: string;
  readonly domain: string;
  readonly category: CompletenessCategory;
  readonly label: string;
  readonly status: CompletenessStatus;
  readonly observed: string;
  readonly impact: string;
  readonly remediation: string;
}

export interface TraderActionsCoverage {
  readonly mode: 'bundle_enriched' | 'standalone_metadata_only';
  readonly missingFeeds: readonly string[];
  readonly note: string;
}

export interface DataCompletenessCounts {
  readonly total: number;
  readonly ok: number;
  readonly info: number;
  readonly warn: number;
  readonly critical: number;
}

export interface DataCompletenessReport {
  readonly generatedAt: string;
  readonly scorePct: number;
  readonly counts: DataCompletenessCounts;
  readonly traderActionsCoverage: TraderActionsCoverage;
  readonly checks: readonly DataCompletenessCheck[];
}

export interface DataCompletenessInput {
  readonly runSummary?: unknown;
  readonly ppmSummary?: unknown;
  readonly betlogSummary?: unknown;
  readonly fantasy402Summary?: unknown;
  readonly crossDomainSummary?: unknown;
  readonly customerAuditSummary?: unknown;
  readonly profilingSummary?: unknown;
  readonly nowIso?: string;
}

function asRec(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

function readNum(rec: Record<string, unknown>, key: string): number {
  const value = rec[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function readOptionalNum(rec: Record<string, unknown>, key: string): number | null {
  const value = rec[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readBool(rec: Record<string, unknown>, key: string): boolean | null {
  const value = rec[key];
  return typeof value === 'boolean' ? value : null;
}

function readStr(rec: Record<string, unknown>, key: string): string {
  const value = rec[key];
  return typeof value === 'string' ? value.trim() : '';
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function fmtPct(ratio: number): string {
  return (ratio * 100).toFixed(1) + '%';
}

const STATUS_WEIGHT: Record<CompletenessStatus, number> = {
  ok: 1.0,
  info: 0.85,
  warn: 0.5,
  critical: 0.0,
};

/**
 * Computes a deterministic 8-check pipeline data completeness audit across the
 * Buckeye Platform Rollup, gsLive deep collector logs, CLV coverage,
 * reconciliation/settlement integrity, PPM 50-col enrichment, and Fantasy402
 * upstream feeds. Safe on partial or null inputs.
 */
export function buildDataCompletenessAudit(
  input: DataCompletenessInput = {},
): DataCompletenessReport {
  const run = asRec(input.runSummary);
  const domains = asRec(run.domains);
  const gsLiveDom = asRec(domains.gslive);
  const gsBuilderDom = asRec(domains.gsbuilder);
  const f402Dom = asRec(domains.fantasy402);
  const inputFiles = asRec(run.inputFiles);
  const reportRecon = asRec(run.reportReconciliation);

  const ppm = asRec(input.ppmSummary);
  const betlog = asRec(input.betlogSummary);
  const f402Sum = asRec(input.fantasy402Summary);
  const cross = asRec(input.crossDomainSummary);
  const custAudit = asRec(input.customerAuditSummary);
  const profiling = asRec(input.profilingSummary);

  const rollup = buildPlatformRollup(run);
  const gsLiveRollup = rollup.ganchrow.domains.find((d) => d.domainId === 'gslive');
  const gsBuilderRollup = rollup.ganchrow.domains.find((d) => d.domainId === 'gsbuilder');
  const f402Rollup = rollup.fantasy402.domains.find((d) => d.domainId === 'fantasy402');
  const ganchrowSubtotal = rollup.rows.find((r) => r.platform === 'ganchrow' && r.isSubtotal);

  const checks: DataCompletenessCheck[] = [];

  // 1. Platform Rollup leg counts & ratios
  const gsLiveHasExplicitLegs = readOptionalNum(gsLiveDom, 'legs') !== null;
  const gsLiveLegs = gsLiveRollup?.legs ?? null;
  const gsBuilderLegs = gsBuilderRollup?.legs ?? null;
  const f402Active = (f402Rollup?.wagers ?? 0) > 0;
  const f402Legs = f402Rollup?.legs ?? null;
  const ganchrowLegsPerTicket = ganchrowSubtotal?.legsPerTicket ?? null;

  const missingLegNotes: string[] = [];
  if (gsLiveLegs === null) missingLegNotes.push('gslive.legs missing');
  else if (!gsLiveHasExplicitLegs) missingLegNotes.push('gslive.legs using rawLegs fallback');
  if (gsBuilderLegs === null) missingLegNotes.push('gsbuilder.legs missing');
  if (f402Active && f402Legs === null) missingLegNotes.push('fantasy402.legs missing');
  if (
    ganchrowLegsPerTicket === null &&
    (gsLiveRollup?.tickets ?? 0) + (gsBuilderRollup?.tickets ?? 0) > 0
  ) {
    missingLegNotes.push('ganchrow legsPerTicket null');
  }

  checks.push({
    id: 'platform_rollup_legs',
    domain: 'all',
    category: 'rollup',
    label: 'Platform rollup leg counts',
    status: missingLegNotes.length === 0 ? 'ok' : 'warn',
    observed:
      `gsLive=${gsLiveLegs !== null ? fmtInt(gsLiveLegs) : '—'}` +
      ` · gsBuilder=${gsBuilderLegs !== null ? fmtInt(gsBuilderLegs) : '—'}` +
      ` · F402=${f402Legs !== null ? fmtInt(f402Legs) : '—'}` +
      ` · ganchrow legs/tkt=${ganchrowLegsPerTicket !== null ? ganchrowLegsPerTicket.toFixed(2) : '—'}`,
    impact:
      missingLegNotes.length === 0
        ? 'All active domains emit leg counts; Ganchrow subtotal legs/ticket is exact.'
        : missingLegNotes.join('; ') + ' — rollup leg totals or legs/ticket are incomplete.',
    remediation:
      missingLegNotes.length === 0
        ? 'None required.'
        : 'Regenerate run_summary.json from the updated audit runner so domains.{gslive,gsbuilder,fantasy402}.legs are all emitted.',
  });

  // 2. Flagged player overlap deduplication
  const ganchrowMode = rollup.ganchrow.flaggedCountMode;
  const grandMode = rollup.grandTotal.flaggedCountMode;
  const overlapDedupOk = ganchrowMode === 'unique' && grandMode === 'unique';
  checks.push({
    id: 'flagged_overlap_dedup',
    domain: 'all',
    category: 'rollup',
    label: 'Flagged player overlap deduplication',
    status: overlapDedupOk ? 'ok' : 'warn',
    observed:
      `ganchrow=${ganchrowMode} (${fmtInt(rollup.ganchrow.flagged)})` +
      ` · all=${grandMode} (${fmtInt(rollup.grandTotal.flagged)})` +
      (rollup.overlap.gsLiveAndGsBuilderFlagged !== null
        ? ` · overlap=${fmtInt(rollup.overlap.gsLiveAndGsBuilderFlagged)}`
        : ' · overlap=n/a'),
    impact:
      (overlapDedupOk
        ? 'Exact set-union deduplication active across domains. '
        : 'Upper-bound sum may double-count cross-domain flagged players. ') +
      'Note: gsLive playerAlerts covers high|medium|low while gsBuilder sharpCandidates covers high|medium|low|watch.',
    remediation: overlapDedupOk
      ? 'Keep severity-scope distinction documented when comparing gsLive alerts vs gsBuilder sharp candidates.'
      : 'Re-run audit to emit gsLiveAndGsBuilderFlaggedOverlap and crossDomainUniqueFlaggedPlayers.',
  });

  // 3. gsLive deep collector bundle logs
  const bundleFilesLen = Array.isArray(inputFiles.bundles) ? inputFiles.bundles.length : 0;
  const bundlesLoaded = readOptionalNum(betlog, 'bundlesLoaded') ?? bundleFilesLen;
  const betLogTickets =
    readOptionalNum(betlog, 'betLogTicketsLoaded') ?? readNum(run, 'betLogTicketsLoaded');
  const eventLogTickets =
    readOptionalNum(betlog, 'eventLogTicketsLoaded') ?? readNum(run, 'eventLogTicketsLoaded');
  const activityLogRows =
    readOptionalNum(betlog, 'activityLogRowsLoaded') ?? readNum(run, 'activityLogRowsLoaded');
  const systemPlayers =
    readOptionalNum(betlog, 'systemPlayersLoaded') ?? readNum(run, 'systemPlayersLoaded');
  const missingDeepLogs: string[] = [];
  if (betLogTickets === 0) missingDeepLogs.push('betLogs');
  if (eventLogTickets === 0) missingDeepLogs.push('eventLogs');
  if (activityLogRows === 0) missingDeepLogs.push('activityLog');
  if (systemPlayers === 0) missingDeepLogs.push('systemPlayers');
  const hasAnyDeepLog = missingDeepLogs.length < 4;
  const deepOk = bundlesLoaded > 0 && hasAnyDeepLog;

  checks.push({
    id: 'gslive_deep_collector',
    domain: 'gslive',
    category: 'intake',
    label: 'gsLive deep collector bundles & logs',
    status: deepOk ? 'ok' : 'warn',
    observed:
      `bundles=${fmtInt(bundlesLoaded)}` +
      ` · betLogs=${fmtInt(betLogTickets)}` +
      ` · eventLogs=${fmtInt(eventLogTickets)}` +
      ` · activity=${fmtInt(activityLogRows)}` +
      ` · systemPlayers=${fmtInt(systemPlayers)}`,
    impact: deepOk
      ? 'Deep collector logs enrich #trader-actions with admin edits, bot-detector scores, and live-event ticks.'
      : 'Standalone JSON mode: #trader-actions relies on bet-row metadata + PPM CSVs without admin collar edits, bot-detector status, or event ticks.',
    remediation: deepOk
      ? 'None required.'
      : 'Run the gsLive collector bundle pull (gslive-audit-bundle-*.json) with betLogs, eventLogs, activityLog, and systemPlayers enabled.',
  });

  // 4. CLV price-snapshot coverage
  const tickets = readNum(run, 'tickets');
  const clvSnapshots = readNum(run, 'clvSnapshots');
  const clvMatchedLegs = readNum(run, 'clvMatchedLegs');
  const clvCoverageRate = readNum(run, 'clvCoverageRate');
  const profClv = asRec(profiling.clvCoverage);
  const harvestProfiles =
    readOptionalNum(profClv, 'harvestProfiles') ?? readNum(run, 'profilingHarvestProfiles');
  const harvestMeasuredClv = readOptionalNum(profClv, 'harvestMeasuredClvProfiles');

  const clvStatus: CompletenessStatus =
    tickets > 0 && clvSnapshots === 0 && clvMatchedLegs === 0
      ? 'critical'
      : clvCoverageRate < 0.25 && tickets > 0
        ? 'warn'
        : 'ok';
  checks.push({
    id: 'clv_coverage',
    domain: 'gslive',
    category: 'pricing',
    label: 'Pipeline CLV price-snapshot coverage',
    status: clvStatus,
    observed:
      `snapshots=${fmtInt(clvSnapshots)}` +
      ` · matched=${fmtInt(clvMatchedLegs)} (${fmtPct(clvCoverageRate)})` +
      (harvestProfiles > 0
        ? ` · harvest CLV=${harvestMeasuredClv !== null ? fmtInt(harvestMeasuredClv) : 'n/a'}/${fmtInt(harvestProfiles)}`
        : ''),
    impact:
      clvStatus === 'critical'
        ? '0% closing-line CLV across pipeline legs; sharp detection falls back to opening→accepted slippage and PPM model EV.'
        : clvStatus === 'warn'
          ? 'Partial CLV coverage leaves most legs without closing-line benchmarks.'
          : 'Closing-line CLV snapshots cover the active analysis window.',
    remediation:
      clvStatus === 'ok'
        ? 'None required.'
        : 'Include price-snapshots*.json or collector eventLogs so load.ts can match closing odds against accepted legs.',
  });

  // 5. Reconciliation gate
  const reconPassed = readBool(run, 'reconciliationGatePassed');
  const reconReason = readStr(run, 'reconciliationGateReason');
  const droppedBetRows = readNum(run, 'droppedBetRows');
  const playerMismatches = readNum(reportRecon, 'mismatches');
  const summaryMismatches = readNum(run, 'summaryReconciliationMismatches');
  const totalMismatches = playerMismatches + summaryMismatches;

  const reconStatus: CompletenessStatus =
    reconPassed === true ? 'ok' : totalMismatches > 0 || droppedBetRows > 0 ? 'critical' : 'warn';
  checks.push({
    id: 'reconciliation_gate',
    domain: 'gslive',
    category: 'integrity',
    label: 'Users & summary reconciliation gate',
    status: reconStatus,
    observed:
      `passed=${reconPassed === true ? 'true' : 'false'}` +
      ` · mismatches=${fmtInt(totalMismatches)} (player=${fmtInt(playerMismatches)}, summary=${fmtInt(summaryMismatches)})` +
      ` · droppedRows=${fmtInt(droppedBetRows)}`,
    impact:
      reconStatus === 'ok'
        ? 'Raw ticket rollups reconcile cleanly with official users and summary reports.'
        : reconReason ||
          'Ticket rollups diverge from official Manager Tools reports or dropped invalid rows.',
    remediation:
      reconStatus === 'ok'
        ? 'None required.'
        : 'Align --report-from/--report-to windows with the official exports and inspect reconciliation_diagnostics.csv.',
  });

  // 6. Settlement oracle & market registry coverage
  const settlementLegs = readNum(run, 'settlementLegs');
  const settlementCovered = readNum(run, 'settlementCovered');
  const settlementCoverageRate = readNum(run, 'settlementCoverageRate');
  const settlementMismatches = readNum(run, 'settlementMismatches');
  const regObserved = readNum(run, 'registryObservedMarkets');
  const regUnsupported = readNum(run, 'registryUnsupportedObservedMarkets');

  const settleStatus: CompletenessStatus =
    settlementMismatches > 0 || (settlementLegs > 0 && settlementCoverageRate < 0.8)
      ? 'critical'
      : settlementLegs > 0 && (settlementCoverageRate < 0.95 || regUnsupported > 0)
        ? 'warn'
        : 'ok';
  checks.push({
    id: 'settlement_oracle_coverage',
    domain: 'gslive',
    category: 'integrity',
    label: 'Settlement oracle & market registry coverage',
    status: settleStatus,
    observed:
      `covered=${fmtInt(settlementCovered)}/${fmtInt(settlementLegs)} (${fmtPct(settlementCoverageRate)})` +
      ` · mismatches=${fmtInt(settlementMismatches)}` +
      ` · unsupportedMarkets=${fmtInt(regUnsupported)}/${fmtInt(regObserved)}`,
    impact:
      settleStatus === 'critical'
        ? 'Settlement mismatches or low (<80%) oracle coverage prevent reliable grading verification.'
        : settleStatus === 'warn'
          ? 'Unsupported market templates leave a subset of legs outside independent oracle verification.'
          : 'Independent settlement reconstruction covers observed markets cleanly.',
    remediation:
      settleStatus === 'ok'
        ? 'None required.'
        : 'Add grading templates for unsupported observed markets in market-registry.ts and review settlement_oracle.csv.',
  });

  // 7. gsBuilder / PPM 50-column enrichment
  const ppmLegs = readNum(run, 'ppmLegs') || readNum(gsBuilderDom, 'legs');
  const enriched50Col = readOptionalNum(ppm, 'enriched50ColLegs');
  const uncorrOdds = readOptionalNum(ppm, 'uncorrelatedOddsLegs');
  let ppmStatus: CompletenessStatus = 'info';
  let ppmObserved = 'ppmLegs=0';
  let ppmImpact = 'No gsBuilder/PPM legs loaded in this run.';
  let ppmRemediation =
    'Supply --gsbuilder-dir with PPM bet-report*.csv exports when auditing pre-match props.';
  if (ppmLegs > 0) {
    if (enriched50Col !== null) {
      const enrichRatio = enriched50Col / ppmLegs;
      ppmStatus = enrichRatio >= 0.8 ? 'ok' : 'warn';
      ppmObserved =
        `enriched50Col=${fmtInt(enriched50Col)}/${fmtInt(ppmLegs)} (${fmtPct(enrichRatio)})` +
        (uncorrOdds !== null ? ` · uncorrelated=${fmtInt(uncorrOdds)}` : '');
      ppmImpact =
        ppmStatus === 'ok'
          ? 'Most PPM legs include delay/IP/profile enrichment fields.'
          : 'Partial 50-column enrichment leaves most PPM legs without configured hold delay or custom-profile context.';
      ppmRemediation =
        ppmStatus === 'ok'
          ? 'None required.'
          : 'Export the full 50-column PPM bet report across the complete window instead of a narrow slice.';
    } else {
      ppmStatus = 'info';
      ppmObserved = `ppmLegs=${fmtInt(ppmLegs)} · enriched50Col=not_attached`;
      ppmImpact = '50-col PPM enrichment metadata not attached to this completeness check.';
      ppmRemediation = 'Pass ppmSummary (ppm_summary.json) into buildDataCompletenessAudit().';
    }
  }
  checks.push({
    id: 'ppm_enrichment',
    domain: 'gsbuilder',
    category: 'intake',
    label: 'gsBuilder (PPM) 50-column enrichment',
    status: ppmStatus,
    observed: ppmObserved,
    impact: ppmImpact,
    remediation: ppmRemediation,
  });

  // 8. Fantasy402 upstream bridge, pending liability & customer-patterns freshness
  const f402Wagers =
    readNum(f402Dom, 'wagers') || readNum(f402Sum, 'wagers') || readNum(run, 'fantasy402Wagers');
  const bridgeOk =
    readOptionalNum(f402Dom, 'bridgeJobsOk') ??
    readOptionalNum(f402Sum, 'bridgeJobsOk') ??
    readOptionalNum(asRec(cross.bridge), 'jobsOk');
  const bridgeTotal =
    readOptionalNum(f402Dom, 'bridgeJobsTotal') ??
    readOptionalNum(f402Sum, 'bridgeJobsTotal') ??
    readOptionalNum(asRec(cross.bridge), 'jobsTotal');
  const failingJobs = readStr(asRec(cross.bridge), 'failingJobs');
  const pendingRec = asRec(cross.pending);
  const sportsText = readStr(pendingRec, 'sportsText');
  const topAgentsText = readStr(pendingRec, 'topAgentsText');
  const cpStale = readBool(custAudit, 'customerPatternsStale');
  const cpAgeDays = readOptionalNum(custAudit, 'customerPatternsAgeDays');
  const cpPnlBad = readOptionalNum(custAudit, 'customerPatternsPnlInconsistentRows');
  const cpPnlChecked = readOptionalNum(custAudit, 'customerPatternsPnlCheckedRows');

  const f402BridgeDegraded =
    bridgeTotal !== null && bridgeOk !== null && bridgeTotal > 0 && bridgeOk < bridgeTotal;
  const f402HasPendingUnknown =
    /\bunknown\b/i.test(sportsText) || /\bunassigned\b/i.test(topAgentsText);
  const f402Loaded = f402Wagers > 0 || (bridgeTotal !== null && bridgeTotal > 0);
  const f402Status: CompletenessStatus = !f402Loaded
    ? 'info'
    : f402BridgeDegraded || cpStale === true
      ? 'critical'
      : 'warn';

  const f402Parts: string[] = [];
  if (bridgeOk !== null && bridgeTotal !== null) {
    f402Parts.push(
      `bridge=${fmtInt(bridgeOk)}/${fmtInt(bridgeTotal)}` +
        (failingJobs ? ` (failing: ${failingJobs})` : ''),
    );
  }
  if (cpStale !== null) {
    f402Parts.push(
      `customerPatterns=${cpStale ? 'STALE' : 'fresh'}` +
        (cpAgeDays !== null ? ` (${cpAgeDays.toFixed(1)}d)` : ''),
    );
  }
  if (cpPnlBad !== null && cpPnlChecked !== null && cpPnlChecked > 0) {
    f402Parts.push(`cpPnlMismatch=${fmtInt(cpPnlBad)}/${fmtInt(cpPnlChecked)}`);
  }
  if (f402Loaded) f402Parts.push('settled=open-only');
  if (f402HasPendingUnknown) f402Parts.push('pending has unknown/unassigned');

  checks.push({
    id: 'fantasy402_upstream_feeds',
    domain: 'fantasy402',
    category: 'upstream',
    label: 'Fantasy402 upstream bridge & pattern freshness',
    status: f402Status,
    observed: f402Parts.length > 0 ? f402Parts.join(' · ') : 'not loaded',
    impact: !f402Loaded
      ? 'Fantasy402 live bundle not loaded in this run.'
      : f402Status === 'critical'
        ? 'Degraded bridge job(s) or stale customer-patterns snapshot suppresses closing_line_sharp and pattern-side ring scoring (fail-closed).'
        : 'Fantasy402 ticker is open-liability only (no upstream settled W/L feed captured).',
    remediation: !f402Loaded
      ? 'Provide --fantasy402-dir with live-bundle.json when auditing Buckeye PPH.'
      : [
          f402BridgeDegraded
            ? `Investigate failing bridge job(s): ${failingJobs || 'see cross_domain_audit.json'}.`
            : '',
          cpStale === true ? 'Refresh R2 customer-patterns/latest.json producer job.' : '',
          f402HasPendingUnknown ? 'Backfill subSport and agent mapping on /Report/Pending.' : '',
          'Capture a settled W/L feed if settled F402 win-rate metrics are required.',
        ]
          .filter(Boolean)
          .join(' '),
  });

  const counts: DataCompletenessCounts = {
    total: checks.length,
    ok: checks.filter((c) => c.status === 'ok').length,
    info: checks.filter((c) => c.status === 'info').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    critical: checks.filter((c) => c.status === 'critical').length,
  };
  const weightedSum = checks.reduce((sum, c) => sum + STATUS_WEIGHT[c.status], 0);
  const scorePct = checks.length > 0 ? Math.round((weightedSum / checks.length) * 100) : 0;

  const missingFeeds = [...missingDeepLogs];
  if (tickets > 0 && clvSnapshots === 0) missingFeeds.push('clvSnapshots');
  const mode: TraderActionsCoverage['mode'] =
    bundlesLoaded > 0 && missingDeepLogs.length < 4
      ? 'bundle_enriched'
      : 'standalone_metadata_only';
  const note =
    mode === 'bundle_enriched'
      ? `Queue is enriched with collector bundles (${fmtInt(bundlesLoaded)} loaded)` +
        (missingFeeds.length > 0 ? `; missing: ${missingFeeds.join(', ')}.` : '.')
      : `Queue is built from standalone bet-row metadata + PPM CSVs (bundles=${fmtInt(bundlesLoaded)}). Missing: ${missingFeeds.join(', ')}. Admin edit history, bot-detector scores, and closing CLV are unavailable.`;

  return {
    generatedAt: input.nowIso ?? new Date().toISOString(),
    scorePct,
    counts,
    traderActionsCoverage: {
      mode,
      missingFeeds,
      note,
    },
    checks,
  };
}
