import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { buildBetlogMetaReport } from './betlog-meta.ts';
import { runDeterministicAudits } from './checks.ts';
import { buildClvReport, buildPriceMovementProxy } from './clv.ts';
import {
  buildCustomerAuditReport,
  loadCustomerAuditCaches,
  resolveR2CacheFile,
} from './customer-audit.ts';
import { buildDataCompletenessAudit } from './data-completeness.ts';
import { buildDictionaryAudit } from './dictionary-audit.ts';
import { buildDomainRollups } from './domains.ts';
import { buildAgentSummary, buildPlayerEvidence } from './evidence.ts';
import { runExtendedAudits } from './extra-checks.ts';
import {
  buildFantasy402Report,
  loadFantasy402Bundle,
  loadFantasy402ManualExports,
} from './fantasy402.ts';
import {
  buildAccountLinkage,
  buildOddsBucketBreakdown,
  buildPlayerForensics,
} from './forensics.ts';
import { buildGroundingAccounting } from './grounding.ts';
import { buildLinkageReport } from './linkage.ts';
import { loadInput, summarizeEventLogs } from './load.ts';
import { summarizeReportingMetadata } from './manager-tools-supplement.ts';
import { buildMarketRegistry } from './market-registry.ts';
import { buildMicrostructureReport } from './microstructure.ts';
import { buildMarketContext, normalizeTickets } from './normalize.ts';
import {
  buildPatternArchetypes,
  buildPatternCatalog,
  buildPatternCooccurrence,
  buildPlayerPatterns,
} from './patterns.ts';
import { buildPpmReport, loadPpmLegs } from './ppm.ts';
import { runPatternPredictions, runSnapshotPredictions } from './predictor.ts';
import {
  fingerprintProfilingSources,
  readCachedHarvest,
  resolveHarvestCacheFile,
  resolveProfilingPaths,
} from './profiling-data.ts';
import { buildProfilingDataset, buildProfilingReport } from './profiling-engine.ts';
import { reconcilePlayerReport } from './reconcile.ts';
import { diagnoseReconciliation } from './reconciliation-diagnostics.ts';
import { runReplay } from './replay.ts';
import { type AuditOutputs, writeAuditOutputs } from './report.ts';
import { isScorableTicket, isSettledTicket, scoreMarketSegments, scorePlayers } from './scoring.ts';
import { runSettlementOracle } from './settlement-oracle.ts';
import { buildSourceCoverage, withProfileCoverage } from './source-coverage.ts';
import { buildPlayerStatistics } from './statistics.ts';
import { reconcileSummaryReport } from './summary-reconciliation.ts';
import type { AuditOptions, AuditRunSummary, NormalizedTicket } from './types.ts';
import { buildWinnerBreakdowns } from './winner-breakdowns.ts';

function within(value: number | null, from?: number, to?: number): boolean {
  if (value === null) return false;
  if (from !== undefined && value < from) return false;
  if (to !== undefined && value > to) return false;
  return true;
}

async function fileMtimeIso(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.mtime.toISOString() : null;
  } catch {
    return null;
  }
}

async function fantasy402BundleMtimeIso(dir: string | undefined): Promise<string | null> {
  if (!dir) return null;
  const liveBundle = await fileMtimeIso(join(dir, 'live-bundle.json'));
  if (liveBundle) return liveBundle;
  const files = await readdir(dir).catch(() => [] as string[]);
  const bundles = files
    .filter((name) => /^(?:fantasy402|f402)-bundle-.*\.json$/i.test(name))
    .sort((a, b) => a.localeCompare(b));
  for (let i = bundles.length - 1; i >= 0; i -= 1) {
    const mtime = await fileMtimeIso(join(dir, bundles[i]!));
    if (mtime) return mtime;
  }
  return null;
}

function parseWagerInsertedAtMs(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const ms = Date.parse(text.replace(' ', 'T'));
  return Number.isFinite(ms) ? ms : null;
}

function ticketInWindow(ticket: NormalizedTicket, from?: number, to?: number): boolean {
  if (from === undefined && to === undefined) return true;
  return ticket.legs.some(
    (leg) => within(leg.eventStartTime, from, to) || within(leg.calcTime, from, to),
  );
}

function minMaxTime(tickets: readonly NormalizedTicket[]): {
  from: string | null;
  to: string | null;
} {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const ticket of tickets) {
    for (const leg of ticket.legs) {
      const value = leg.eventStartTime ?? leg.logTime ?? leg.calcTime;
      if (value === null) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { from: null, to: null };
  return {
    from: new Date(min * 1000).toISOString(),
    to: new Date(max * 1000).toISOString(),
  };
}

function roundMs(ms: number): number {
  return Math.round(ms * 10) / 10;
}

export async function runAudit(options: AuditOptions): Promise<AuditOutputs> {
  const runStartedAt = performance.now();
  const stageTimingsMs: Record<string, number> = {};
  let stageStartedAt = runStartedAt;
  const markStage = (name: string): void => {
    const now = performance.now();
    stageTimingsMs[name] = roundMs(now - stageStartedAt);
    stageStartedAt = now;
  };

  const loaded = await loadInput(options.dataDir);
  markStage('loadInput');

  const context = buildMarketContext(loaded.metadata, loaded.eventMap);
  const allTickets = normalizeTickets(loaded.rawBets, context);
  const tickets = allTickets.filter((ticket) => ticketInWindow(ticket, options.from, options.to));
  markStage('normalize');

  const settlementOracle = runSettlementOracle(tickets);
  const ticketsById = new Map(tickets.map((ticket) => [ticket.ticketId, ticket]));
  const oracleMismatchIssues = settlementOracle.rows
    .filter((row) => row.status === 'mismatch')
    .map((row) => {
      const ticket = ticketsById.get(row.ticketId);
      const leg = ticket?.legs.find((item) => item.betId === row.betId);
      return {
        ticketId: row.ticketId,
        betId: row.betId,
        playerId: row.playerId,
        eventId: row.eventId,
        sport: row.sport,
        marketId: row.marketId,
        marketKind: leg?.marketKind ?? '',
        market: row.market,
        severity: 'high' as const,
        code: 'SETTLEMENT_ORACLE_MISMATCH',
        message: 'Independent settlement reconstruction disagrees with the book-graded leg result.',
        evidence: JSON.stringify({
          expected: row.expected,
          actual: row.actual,
          period: row.period,
          selection: row.selection,
          line: row.line,
          eventResult: row.eventResult,
        }),
      };
    });
  const issues = [
    ...runDeterministicAudits(tickets, loaded.eventMap),
    ...runExtendedAudits(tickets, loaded.eventMap),
    ...oracleMismatchIssues,
  ];
  markStage('oracleAndAudits');
  const playerScores = scorePlayers(tickets, options);
  const marketScores = scoreMarketSegments(tickets, options);
  const playerEvidence = buildPlayerEvidence(tickets, playerScores);
  const agentSummary = buildAgentSummary(tickets, playerScores);
  const reportFrom = options.reportFrom ?? loaded.source?.fromUnix;
  const reportTo = options.reportTo ?? loaded.source?.toUnix;
  const reconciliation =
    reportFrom !== undefined && reportTo !== undefined && loaded.usersReport.length > 0
      ? reconcilePlayerReport(tickets, loaded.usersReport, reportFrom, reportTo)
      : null;
  const playerForensics = buildPlayerForensics(tickets, playerScores);
  const oddsBuckets = buildOddsBucketBreakdown(tickets, playerScores);
  const accountLinkage = buildAccountLinkage(tickets, playerScores);
  const linkageReport = buildLinkageReport(tickets, playerScores, options.minTicketsForPlayer);
  markStage('scoringAndForensics');
  const reconciliationDiagnostics =
    reportFrom !== undefined && reportTo !== undefined && loaded.usersReport.length > 0
      ? diagnoseReconciliation(tickets, loaded.usersReport, reportFrom, reportTo)
      : [];
  const summaryReconciliation =
    reportFrom !== undefined && reportTo !== undefined && loaded.summaryReport.length > 0
      ? reconcileSummaryReport(tickets, loaded.summaryReport, reportFrom, reportTo)
      : null;
  const playerStatistics = buildPlayerStatistics(
    tickets,
    playerScores,
    options.minTicketsForPlayer,
  );
  const playerPatterns = buildPlayerPatterns(tickets, playerScores, accountLinkage, linkageReport);
  const patternCatalog = buildPatternCatalog(playerPatterns);
  const patternArchetypes = buildPatternArchetypes(playerPatterns);
  const patternCooccurrence = buildPatternCooccurrence(playerPatterns);
  markStage('reconciliationAndPatterns');
  const replay = runReplay(tickets, { minTickets: options.minTicketsForPlayer });
  const prediction = runPatternPredictions(playerPatterns, replay.alerts);
  const snapshotPrediction = runSnapshotPredictions(replay.snapshots, playerPatterns, playerScores);
  const marketRegistry = buildMarketRegistry(
    loaded.metadata.marketTemplatesById ?? {},
    settlementOracle.summary.byMarket,
    loaded.metadata.statIds,
  );
  markStage('replayAndPrediction');
  const clvReport = buildClvReport(tickets, loaded.priceSnapshots);
  const priceMovement = buildPriceMovementProxy(tickets, playerScores);
  const gsBuilderDir = options.gsBuilderDir ?? options.ppmDir;
  const ppmLoaded = await loadPpmLegs(gsBuilderDir, {
    fallbackTemplates: loaded.metadata.marketTemplatesById,
  });
  const ppmReport =
    ppmLoaded.legs.length > 0
      ? buildPpmReport(
          ppmLoaded.legs,
          ppmLoaded.files,
          playerScores,
          {
            ...loaded.metadata.marketTemplatesById,
            ...ppmLoaded.metadata?.marketTemplatesById,
          },
          ppmLoaded.officialReport,
          allTickets,
          ppmLoaded.sourceMode,
          ppmLoaded.bundleTelemetry,
        )
      : null;
  markStage('clvAndPpm');
  const microstructureReport = buildMicrostructureReport(
    tickets,
    playerScores,
    linkageReport,
    ppmReport,
  );
  const betlogMetaReport = buildBetlogMetaReport(
    tickets,
    playerScores,
    loaded,
    linkageReport,
    ppmReport,
    microstructureReport,
    ppmLoaded.bundleTelemetry,
  );
  markStage('microstructureAndBetlogs');
  const [fantasy402Bundle, fantasy402ManualExports] = options.fantasy402Dir
    ? await Promise.all([
        loadFantasy402Bundle(options.fantasy402Dir),
        loadFantasy402ManualExports(options.fantasy402Dir),
      ])
    : [null, null];
  const fantasy402Report = buildFantasy402Report(
    fantasy402Bundle,
    {
      gslivePlayers: new Map(
        playerScores.map((p) => [p.playerId.toUpperCase(), { severity: p.severity }]),
      ),
      gsbuilderPlayers: new Map(
        (ppmReport?.players ?? []).map((p) => [p.playerId.toUpperCase(), { severity: p.severity }]),
      ),
      gsliveAgents: new Set(agentSummary.map((a) => (a.agent ?? '').toUpperCase()).filter(Boolean)),
      gsbuilderAgents: new Set(
        (ppmReport?.players ?? []).map((p) => (p.agent ?? '').toUpperCase()).filter(Boolean),
      ),
    },
    fantasy402ManualExports,
  );
  const r2PrimaryDir = options.r2Dir ?? options.fantasy402Dir;
  const r2FallbackDir = options.r2Dir ? options.fantasy402Dir : undefined;
  const harvestPrimaryDir = options.r2Dir ?? options.outDir;
  const harvestFallbackDir = options.r2Dir ? options.outDir : undefined;
  const customerAuditCaches =
    r2PrimaryDir || r2FallbackDir
      ? await loadCustomerAuditCaches(r2PrimaryDir, r2FallbackDir)
      : { customerPatterns: null, wagersByState: null };
  const cachedHarvest = await readCachedHarvest(harvestPrimaryDir, harvestFallbackDir).catch(
    () => null,
  );
  const windowTimes = minMaxTime(tickets);
  let f402WindowFromMs: number | null = null;
  let f402WindowToMs: number | null = null;
  for (const wager of fantasy402Report.wagers) {
    const ms = parseWagerInsertedAtMs(wager.insertedAt);
    if (ms === null) continue;
    if (f402WindowFromMs === null || ms < f402WindowFromMs) f402WindowFromMs = ms;
    if (f402WindowToMs === null || ms > f402WindowToMs) f402WindowToMs = ms;
  }
  const wbsWindowRaw =
    customerAuditCaches.wagersByState?.window &&
    typeof customerAuditCaches.wagersByState.window === 'object'
      ? (customerAuditCaches.wagersByState.window as Record<string, unknown>)
      : null;
  const wbsWindowFrom =
    typeof wbsWindowRaw?.observedStart === 'string'
      ? wbsWindowRaw.observedStart
      : typeof wbsWindowRaw?.from === 'string'
        ? wbsWindowRaw.from
        : null;
  const wbsWindowTo =
    typeof wbsWindowRaw?.observedEnd === 'string'
      ? wbsWindowRaw.observedEnd
      : typeof wbsWindowRaw?.to === 'string'
        ? wbsWindowRaw.to
        : null;
  const [cpPath, harvestResolved, f402Mtime, wbsPath] = await Promise.all([
    resolveR2CacheFile(r2PrimaryDir, r2FallbackDir, 'customer-patterns.json'),
    resolveHarvestCacheFile(harvestPrimaryDir, harvestFallbackDir),
    fantasy402BundleMtimeIso(options.fantasy402Dir),
    resolveR2CacheFile(r2PrimaryDir, r2FallbackDir, 'wagers-by-state.json'),
  ]);
  const [cpMtime, profilesMtime, wbsMtime] = await Promise.all([
    cpPath ? fileMtimeIso(cpPath) : null,
    harvestResolved ? fileMtimeIso(harvestResolved.path) : null,
    wbsPath ? fileMtimeIso(wbsPath) : null,
  ]);
  const coverageBase = buildSourceCoverage({
    reportWindow: windowTimes,
    clvMatchedLegs: clvReport.summary.matchedLegs,
    gsLive: {
      logTimes: loaded.rawBets.map((bet) => bet.logTime),
      priceSnapshots: loaded.priceSnapshots.length,
      eventLogs: Object.keys(loaded.eventLogs).length,
      betLogs: Object.keys(loaded.betLogs).length,
      activityLogs: loaded.activityLog.length,
      systemPlayers: loaded.systemPlayers.length,
      collectorBundles: loaded.files.bundles.length,
      artifactMtime: loaded.betFileStats.reduce<string | null>(
        (latest, file) => (latest === null || file.modifiedAt > latest ? file.modifiedAt : latest),
        null,
      ),
    },
    gsBuilder: {
      betTimes: ppmLoaded.legs.map((leg) => leg.betTime),
      artifactMtime: ppmLoaded.artifactMtime ?? null,
    },
    customerPatterns: customerAuditCaches.customerPatterns
      ? {
          generatedAt: customerAuditCaches.customerPatterns.generatedAt,
          windowDays: customerAuditCaches.customerPatterns.windowDays,
          artifactMtime: cpMtime,
        }
      : null,
    customerProfiles: cachedHarvest
      ? {
          generatedAt: cachedHarvest.generatedAt,
          rows: cachedHarvest.rows,
          artifactMtime: profilesMtime,
        }
      : null,
    fantasy402: {
      asOf: fantasy402Report.summary.asOf,
      source: fantasy402Report.summary.source,
      artifactMtime: f402Mtime,
      windowFrom: f402WindowFromMs !== null ? new Date(f402WindowFromMs).toISOString() : null,
      windowTo: f402WindowToMs !== null ? new Date(f402WindowToMs).toISOString() : null,
    },
    wagersByState: customerAuditCaches.wagersByState
      ? {
          capturedAt:
            typeof customerAuditCaches.wagersByState.capturedAt === 'string'
              ? customerAuditCaches.wagersByState.capturedAt
              : null,
          artifactMtime: wbsMtime,
          windowFrom: wbsWindowFrom,
          windowTo: wbsWindowTo,
        }
      : null,
    harvestRows: cachedHarvest?.rows ?? [],
    auditRows: [],
  });
  const feedUsable = (id: string): boolean => {
    const feed = coverageBase.feeds.find((f) => f.id === id);
    // A feed that is fresh but ends before the report window does not cover the claim.
    return Boolean(feed && feed.status === 'fresh' && feed.coversReportWindow !== false);
  };
  const coverageGate = {
    gsLive: feedUsable('gsLive.bets'),
    gsBuilder: feedUsable('gsBuilder.bets'),
    f402: feedUsable('fantasy402.live'),
    customerPatterns: feedUsable('customerPatterns'),
  };
  const customerAuditReport = buildCustomerAuditReport({
    customerPatterns: customerAuditCaches.customerPatterns,
    wagersByState: customerAuditCaches.wagersByState,
    fantasy402Report,
    gsLivePlayers: new Map(playerScores.map((p) => [p.playerId.toUpperCase(), p])),
    gsBetlog: new Map(betlogMetaReport.players.map((p) => [p.playerId.toUpperCase(), p])),
    gsPatterns: new Map(playerPatterns.map((p) => [p.playerId.toUpperCase(), p])),
    gsBuilderPlayers: new Map((ppmReport?.players ?? []).map((p) => [p.playerId.toUpperCase(), p])),
    gsOpenBets: betlogMetaReport.openBetsExposure?.byPlayer,
    gsBettorCrossCheck: betlogMetaReport.bettorCrossCheck?.byPlayer,
    coverageGate,
  });
  const sourceCoverage = withProfileCoverage(
    coverageBase,
    customerAuditReport.rows,
    cachedHarvest?.rows ?? [],
  );
  markStage('fantasy402AndCustomerAudit');
  const fromLabel = options.from
    ? new Date(options.from * 1000).toISOString().slice(0, 16)
    : 'start';
  const toLabel = options.to ? new Date(options.to * 1000).toISOString().slice(0, 16) : 'latest';
  const winnerBreakdownReport = buildWinnerBreakdowns({
    gsLiveTickets: tickets,
    ppmLegs: ppmLoaded.legs,
    ppmPlayers: ppmReport?.players ?? [],
    marketTemplates: loaded.metadata.marketTemplatesById ?? {},
    fantasy402Report,
    fantasy402Bundle,
    wagersByState: customerAuditCaches.wagersByState,
    windowText: `${fromLabel} → ${toLabel} UTC · F402 live ticker asOf ${fantasy402Report.summary.asOf || 'n/a'}`,
  });
  const profilingPaths = resolveProfilingPaths({
    dataDir: options.dataDir,
    ppmDir: gsBuilderDir,
    fantasy402Dir: options.fantasy402Dir,
    r2Dir: options.r2Dir,
    outDir: options.outDir,
  });
  const profilingFingerprint = await fingerprintProfilingSources(
    profilingPaths,
    options.from ?? null,
    options.to ?? null,
  ).catch(() => '');
  const profilingDataset = buildProfilingDataset({
    gsTickets: tickets,
    ppmLegs: ppmLoaded.legs,
    fantasyBundle: fantasy402Bundle,
    templates: loaded.metadata.marketTemplatesById ?? {},
    clvRows: clvReport.rows,
    customerPatterns: customerAuditCaches.customerPatterns,
    harvestRows: cachedHarvest?.rows ?? [],
    harvestMeta: cachedHarvest
      ? {
          fetchedAt: cachedHarvest.fetchedAt,
          generatedAt: cachedHarvest.generatedAt,
          sourceKey: cachedHarvest.sourceKey,
        }
      : null,
    fingerprint: profilingFingerprint,
    window: {
      fromSec: windowTimes.from ? Math.floor(Date.parse(windowTimes.from) / 1000) : null,
      toSec: windowTimes.to ? Math.floor(Date.parse(windowTimes.to) / 1000) : null,
      fromIso: windowTimes.from,
      toIso: windowTimes.to,
    },
  });
  const profilingReport = buildProfilingReport(profilingDataset);
  const dossierCount = playerScores.filter((score) => score.severity !== 'none').length;
  markStage('winnersAndProfiling');

  const issueCounts: Record<string, number> = {};
  for (const item of issues) issueCounts[item.code] = (issueCounts[item.code] ?? 0) + 1;

  const gsAlertPlayerIds = new Set(
    playerScores
      .filter((s) => s.severity === 'high' || s.severity === 'medium' || s.severity === 'low')
      .map((s) => s.playerId.trim().toUpperCase())
      .filter(Boolean),
  );
  const ppmSharpPlayerIds = new Set(
    (ppmReport?.sharpPlayers ?? []).map((p) => p.playerId.trim().toUpperCase()).filter(Boolean),
  );
  const f402FlaggedPlayerIds = new Set(
    fantasy402Report.players
      .filter((p) => p.customerFlagsCount > 0)
      .map((p) => p.playerId.trim().toUpperCase())
      .filter(Boolean),
  );
  let gsLiveAndGsBuilderFlaggedOverlap = 0;
  for (const id of gsAlertPlayerIds) {
    if (ppmSharpPlayerIds.has(id)) gsLiveAndGsBuilderFlaggedOverlap += 1;
  }
  const crossDomainUniqueFlaggedPlayers = new Set([
    ...gsAlertPlayerIds,
    ...ppmSharpPlayerIds,
    ...f402FlaggedPlayerIds,
  ]).size;

  const generatedAt = new Date().toISOString();
  const metadataCoverage = summarizeReportingMetadata(loaded.metadata, loaded.files.metadata);
  const eventLogTelemetry = summarizeEventLogs(loaded.eventLogs);
  const dictionaryAudit = buildDictionaryAudit({
    generatedAt,
    metadata: loaded.metadata,
    marketRegistry,
    ppmReport,
    marketScores,
    playerScores,
    winnerBreakdownReport,
    fantasy402Report,
    profilingReport,
  });
  const dictionaryAuditSummary = {
    totalRows: dictionaryAudit.summary.totalRows,
    canonical: dictionaryAudit.summary.byStatus.canonical,
    domainSpecific: dictionaryAudit.summary.byStatus['domain-specific'],
    conflict: dictionaryAudit.summary.byStatus.conflict,
    misdefined: dictionaryAudit.summary.byStatus.misdefined,
    missing: dictionaryAudit.summary.byStatus.missing,
    unsupported: dictionaryAudit.summary.byStatus.unsupported,
  };

  const summary: AuditRunSummary = {
    generatedAt,
    dataDir: options.dataDir,
    ppmDir: gsBuilderDir,
    outDir: options.outDir,
    inputFiles: {
      bets: loaded.files.bets,
      events: loaded.files.events,
      metadata: loaded.files.metadata,
      bundles: loaded.files.bundles,
      users: loaded.files.users,
      summary: loaded.files.summary,
    },
    rawLegs: loaded.rawBets.length,
    duplicateLegsSkipped: loaded.duplicateLegsSkipped,
    tickets: tickets.length,
    betTypeStraightTickets: tickets.filter((ticket) => ticket.betType === 'straight').length,
    betTypeParlayTickets: tickets.filter((ticket) => ticket.betType === 'parlay').length,
    betTypeTeaserTickets: tickets.filter((ticket) => ticket.betType === 'teaser').length,
    sameGameParlayTickets: tickets.filter((ticket) => ticket.isSameGameParlay === true).length,
    multiEventParlayTickets: tickets.filter(
      (ticket) =>
        ticket.legCount > 1 &&
        new Set(ticket.legs.map((leg) => leg.eventId).filter(Boolean)).size > 1,
    ).length,
    freeTickets: tickets.filter((ticket) => ticket.isFree).length,
    settledTickets: tickets.filter(isSettledTicket).length,
    scoredTickets: tickets.filter(isScorableTicket).length,
    scoredPlayers: playerScores.length,
    playerEvidenceRows: playerEvidence.length,
    forensicRows: playerForensics.length,
    oddsBucketRows: oddsBuckets.length,
    accountLinkageRows: accountLinkage.length,
    linkageClusters: linkageReport.summary.clusters,
    linkageEdges: linkageReport.summary.edges,
    linkageHighConfidenceEdges: linkageReport.summary.highConfidenceEdges,
    linkageShadowPeers: linkageReport.summary.shadowPeers,
    linkageProfitableShadowPeers: linkageReport.summary.profitableShadowPeers,
    reconciliationDiagnosticRows: reconciliationDiagnostics.length,
    statisticsRows: playerStatistics.length,
    summaryReconciliationSegments: summaryReconciliation?.summary.segments ?? 0,
    summaryReconciliationMismatches: summaryReconciliation?.summary.mismatches ?? 0,
    summaryReconciliationProfitDiff: summaryReconciliation?.summary.profitDiff ?? 0,
    summaryReconciliationLegDiff: summaryReconciliation?.summary.legCountDiff ?? 0,
    patternRows: playerPatterns.length,
    patternCatalogRows: patternCatalog.length,
    replayCutoffs: replay.events.length,
    replayAlertInstances: replay.alerts.length,
    replayObservableAlertInstances: replay.summary.observableAlertInstances,
    replaySnapshotRows: replay.snapshots.length,
    predictionRows: prediction.predictions.length,
    predictionBacktestInstances: prediction.backtest.length,
    predictionBacktestAuc: prediction.backtestSummary.auc,
    snapshotPredictionRows: snapshotPrediction.predictions.length,
    snapshotPredictionBacktestInstances: snapshotPrediction.backtest.length,
    snapshotPredictionBacktestAuc: snapshotPrediction.backtestSummary.auc,
    dossierCount,
    agentCount: agentSummary.length,
    deterministicIssues: issues.length,
    playerAlerts: playerScores.filter(
      (score) =>
        score.severity === 'high' || score.severity === 'medium' || score.severity === 'low',
    ).length,
    pricingExceptions: marketScores.filter((score) => score.severity !== 'none').length,
    analysisFrom: windowTimes.from,
    analysisTo: windowTimes.to,
    reportReconciliation: reconciliation?.summary ?? null,
    reconciliationGatePassed:
      reconciliation !== null &&
      summaryReconciliation !== null &&
      Object.keys(loaded.reportErrors).length === 0 &&
      !(loaded.rawBets.length === 0 && loaded.droppedBetRows > 0) &&
      reconciliation.summary.mismatches === 0 &&
      summaryReconciliation.summary.mismatches === 0,
    reconciliationGateReason: (() => {
      const reportErrors = Object.keys(loaded.reportErrors);
      const reportErrorSuffix =
        reportErrors.length > 0 ? `; collector report errors: ${reportErrors.join(', ')}` : '';
      if (reconciliation === null || summaryReconciliation === null) {
        return (
          'reconciliation not run (missing report window or users/summary report)' +
          reportErrorSuffix
        );
      }
      if (loaded.rawBets.length === 0 && loaded.droppedBetRows > 0) {
        return `all bet rows failed schema (${loaded.droppedBetRows} dropped)${reportErrorSuffix}`;
      }
      const mismatches =
        reconciliation.summary.mismatches + summaryReconciliation.summary.mismatches;
      if (mismatches > 0) {
        return `reconciliation mismatches: ${mismatches}${reportErrorSuffix}`;
      }
      return reportErrors.length > 0 ? `collector report errors: ${reportErrors.join(', ')}` : 'ok';
    })(),
    droppedBetRows: loaded.droppedBetRows,
    reportErrors: loaded.reportErrors,
    ...(Object.keys(loaded.rbacBlockedReports).length > 0
      ? { rbacBlockedReports: loaded.rbacBlockedReports }
      : {}),
    metadataCoverage,
    settlementLegs: settlementOracle.summary.legs,
    settlementCovered: settlementOracle.summary.covered,
    settlementMismatches: settlementOracle.summary.mismatches,
    settlementCoverageRate: settlementOracle.summary.coverageRate,
    settlementDirectSettledLegs: settlementOracle.summary.directSettledLegs,
    settlementScoreVerifiableLegs: settlementOracle.summary.scoreVerifiableLegs,
    settlementScoreVerifiableCoverageRate: settlementOracle.summary.scoreVerifiableCoverageRate,
    clvSnapshots: clvReport.summary.snapshots,
    clvMatchedLegs: clvReport.summary.matchedLegs,
    clvCoverageRate: clvReport.summary.coverageRate,
    clvAverage: clvReport.summary.averageClv,
    ...(eventLogTelemetry.entries > 0 ? { eventLogTelemetry } : {}),
    priceMovementRows: priceMovement.length,
    registryTemplates: marketRegistry.summary.totalTemplates,
    registryObservedMarkets: marketRegistry.summary.observedMarkets,
    registrySupportedObservedMarkets: marketRegistry.summary.supportedObservedMarkets,
    registryUnsupportedObservedMarkets: marketRegistry.summary.unsupportedObservedMarkets,
    ppmLegs: ppmReport?.summary.legs ?? 0,
    ppmTickets: ppmReport?.summary.tickets ?? 0,
    ppmPlayers: ppmReport?.summary.players ?? 0,
    ppmOverlapPlayers: ppmReport?.summary.gsliveOverlapPlayers ?? 0,
    ppmPositiveEvLegs: ppmReport?.summary.positiveEvLegs ?? 0,
    ppmSharpCandidates: ppmReport?.summary.sharpCandidates ?? 0,
    ppmIssues: ppmReport?.summary.issues ?? 0,
    ppmSourceMode: ppmLoaded.sourceMode,
    ...(ppmLoaded.bundleTelemetry
      ? {
          ppmBundlesLoaded: ppmLoaded.bundleTelemetry.bundlesLoaded,
          ppmBetLogTicketsLoaded: ppmLoaded.bundleTelemetry.betLogTicketsLoaded,
          ppmEventLogTicketsLoaded: ppmLoaded.bundleTelemetry.eventLogTicketsLoaded,
          ppmDroppedBetRows: ppmLoaded.bundleTelemetry.droppedBetRows,
          ...(Object.keys(ppmLoaded.bundleTelemetry.reportErrors).length > 0
            ? { ppmReportErrors: { ...ppmLoaded.bundleTelemetry.reportErrors } }
            : {}),
        }
      : {}),
    betLogTicketsLoaded: betlogMetaReport.summary.betLogTicketsLoaded,
    eventLogTicketsLoaded: betlogMetaReport.summary.eventLogTicketsLoaded,
    activityLogRowsLoaded: betlogMetaReport.summary.activityLogRowsLoaded,
    systemPlayersLoaded: betlogMetaReport.summary.systemPlayersLoaded,
    elevatedBotDelayPlayers: betlogMetaReport.summary.elevatedBotDelayPlayers,
    customPlayerProfiles: betlogMetaReport.summary.customPlayerProfiles,
    profileSwitchPlayers: betlogMetaReport.summary.profileSwitchPlayers,
    supplementalConfirmLegs: betlogMetaReport.summary.supplementalConfirmLegs,
    supplementalRejectedLegs: betlogMetaReport.summary.supplementalRejectedLegs,
    correlatedSgpLegs: betlogMetaReport.summary.correlatedSgpLegs,
    nonOmegaFeedLegs: betlogMetaReport.summary.nonOmegaFeedLegs,
    ppmCoBetLinks: ppmReport?.summary.coBetLinks ?? 0,
    ppmDedicatedIpLinks: ppmReport?.summary.dedicatedIpLinks ?? 0,
    crossPlatformAsymmetries: betlogMetaReport.summary.crossPlatformAsymmetries,
    traderActionCount: betlogMetaReport.summary.traderActionCount,
    immediateActionCount: betlogMetaReport.summary.immediateActionCount,
    fantasy402Wagers: fantasy402Report.summary.wagers,
    fantasy402Customers: fantasy402Report.summary.customers,
    fantasy402Flags: fantasy402Report.summary.flagsCount,
    crossDomainMultiDomainPlayers: fantasy402Report.crossDomain.overlap.multiDomainPlayers,
    gsLiveAndGsBuilderFlaggedOverlap,
    crossDomainUniqueFlaggedPlayers,
    customerAuditCustomers: customerAuditReport.summary.totalCustomers,
    customerAuditHighCount: customerAuditReport.summary.byTier.high,
    profilingLegs: profilingReport.summary.legs,
    profilingPlayers: profilingReport.summary.canonicalPlayers,
    profilingSliceRows: profilingReport.sliceRows.length,
    profilingFingerprint: profilingReport.summary.fingerprint,
    profilingClvMatchedLegs: profilingReport.summary.clvCoverage.pipelineMatchedLegs,
    profilingHarvestProfiles: profilingReport.summary.clvCoverage.harvestProfiles,
    domains: buildDomainRollups({
      tickets,
      allTickets,
      playerScores,
      issues,
      marketScores,
      linkageReport,
      settlementSummary: settlementOracle.summary,
      ppmReport,
      fantasy402Report,
      dossierCount,
      options,
    }),
    issueCounts,
    sourceCoverage,
  };

  const dataCompleteness = buildDataCompletenessAudit({
    runSummary: summary,
    ppmSummary: ppmReport?.summary,
    betlogSummary: betlogMetaReport.summary,
    fantasy402Summary: fantasy402Report.summary,
    crossDomainSummary: fantasy402Report.crossDomain,
    customerAuditSummary: customerAuditReport.summary,
    profilingSummary: profilingReport.summary,
    dictionarySummary: dictionaryAudit.summary,
    metadataCoverage,
    nowIso: summary.generatedAt,
  });
  summary.dataCompletenessScorePct = dataCompleteness.scorePct;
  summary.dataCompletenessCritical = dataCompleteness.counts.critical;
  summary.dataCompletenessWarn = dataCompleteness.counts.warn;
  summary.dictionaryAuditSummary = dictionaryAuditSummary;
  summary.groundingAccounting = buildGroundingAccounting({
    runSummary: summary,
    sourceCoverage,
    dataCompleteness,
    nowIso: summary.generatedAt,
  });
  markStage('completeness');
  summary.stageTimingsMs = stageTimingsMs;
  summary.totalDurationMs = roundMs(performance.now() - runStartedAt);

  const outputs: AuditOutputs = {
    metadata: loaded.metadata,
    summary,
    issues,
    playerScores,
    marketScores,
    playerEvidence,
    agentSummary,
    reconciliation,
    reconciliationDiagnostics,
    playerForensics,
    oddsBuckets,
    accountLinkage,
    linkageReport,
    playerStatistics,
    summaryReconciliation,
    playerPatterns,
    patternCatalog,
    patternArchetypes,
    patternCooccurrence,
    replayEvents: replay.events,
    replayAlerts: replay.alerts,
    replaySnapshots: replay.snapshots,
    replaySummary: replay.summary,
    predictionModel: prediction.model,
    predictionBacktest: prediction.backtest,
    predictionBacktestSummary: prediction.backtestSummary,
    playerPredictions: prediction.predictions,
    snapshotPredictionModel: snapshotPrediction.model,
    snapshotPredictionBacktest: snapshotPrediction.backtest,
    snapshotPredictionBacktestSummary: snapshotPrediction.backtestSummary,
    snapshotPlayerPredictions: snapshotPrediction.predictions,
    settlementOracle,
    marketRegistry,
    clvReport,
    priceMovement,
    ppmReport,
    fantasy402Report,
    customerAuditReport,
    winnerBreakdownReport,
    profilingReport,
    microstructureReport,
    betlogMetaReport,
    dataCompleteness,
    dictionaryAudit,
  };
  await writeAuditOutputs(outputs);
  return outputs;
}
