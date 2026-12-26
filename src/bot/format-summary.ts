import { buildGroundingAccounting, isClvMeasured } from '../audit/grounding.ts';
import type { AuditOutputs } from '../audit/report.ts';
import type { AuditIssue } from '../audit/types.ts';
import { type BotTextResponse, respond, summaryKeyboard } from './bot-ui.ts';
import { escapeHtml, money, num, pct, severityBadge, signedPct } from './branding.ts';

export const SEVERITY_RANK: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  watch: 4,
  none: 5,
};

export function severityRank(severity: string): number {
  return SEVERITY_RANK[severity.toLowerCase()] ?? 9;
}

export function issueCounts(issues: readonly AuditIssue[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const issue of issues) counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;
  return counts;
}

export function formatSummary(outputs: AuditOutputs): BotTextResponse {
  const s = outputs.summary;
  const counts = issueCounts(outputs.issues);
  const highIssues = (counts.critical ?? 0) + (counts.high ?? 0);
  const rec = outputs.reconciliation?.summary;
  const sumRec = outputs.summaryReconciliation?.summary;
  const settle = outputs.settlementOracle.summary;
  const reg = outputs.marketRegistry.summary;
  const clv = outputs.clvReport.summary;
  const clvMeasured = isClvMeasured(clv, s.sourceCoverage);
  const replay = outputs.replaySummary;
  const pattern = outputs.predictionBacktestSummary;
  const snapshot = outputs.snapshotPredictionBacktestSummary;
  const ppm = outputs.ppmReport?.summary;
  const betlog = outputs.betlogMetaReport?.summary;

  const lines = [
    '<b>Run:</b> <code>' + escapeHtml(s.generatedAt.replace('T', ' ').slice(0, 19)) + ' UTC</code>',
    '<b>Window:</b> ' +
      escapeHtml(s.analysisFrom ?? 'n/a') +
      ' → ' +
      escapeHtml(s.analysisTo ?? 'n/a'),
    '<b>Data:</b> <code>' + escapeHtml(s.dataDir) + '</code>',
    '<b>Report folder:</b> <code>' + escapeHtml(s.outDir) + '</code>',
    '',
    '<b>Volume</b>',
    '• Tickets: <b>' +
      num(s.tickets) +
      '</b> · settled ' +
      num(s.settledTickets) +
      ' · scored ' +
      num(s.scoredTickets),
    '• Players scored: <b>' +
      num(s.scoredPlayers) +
      '</b> · alerts ' +
      num(s.playerAlerts) +
      ' · agents ' +
      num(s.agentCount),
    '• Dossiers: ' + num(s.dossierCount) + ' · pricing exceptions: ' + num(s.pricingExceptions),
    '',
    '<b>Integrity</b>',
    '• Deterministic issues: <b>' +
      num(outputs.issues.length) +
      '</b> (' +
      num(highIssues) +
      ' high/critical)',
    '• Reconciliation: ' +
      (rec ? num(rec.mismatches) + ' player mismatches' : 'not available') +
      ' · summary mismatches ' +
      (sumRec ? num(sumRec.mismatches) : 'n/a'),
    '• Gate: ' + (s.reconciliationGatePassed ? '✅ passed' : '❌ blocked'),
    '',
    '<b>Settlement oracle</b>',
    '• Coverage: <b>' +
      num(settle.covered) +
      ' / ' +
      num(settle.legs) +
      '</b> (' +
      pct(settle.coverageRate) +
      ')',
    '• Matched: ' +
      num(settle.matched) +
      ' · mismatches <b>' +
      num(settle.mismatches) +
      '</b> · pushes ' +
      num(settle.pushes),
    '',
    '<b>Market registry</b>',
    '• Templates: ' +
      num(reg.totalTemplates) +
      ' · observed ' +
      num(reg.observedMarkets) +
      ' · supported ' +
      num(reg.supportedObservedMarkets) +
      ' · external feed ' +
      num(reg.unsupportedObservedMarkets),
    '',
    '<b>CLV & pricing movement</b>',
    '• Snapshots: ' +
      num(clv.snapshots) +
      ' · matched legs ' +
      num(clv.matchedLegs) +
      ' (' +
      pct(clv.coverageRate) +
      ')',
    clvMeasured
      ? '• Average CLV: ' +
        signedPct(clv.averageClv) +
        ' · price-movement rows ' +
        num(outputs.priceMovement.length)
      : '• Average CLV: unavailable (opening→accepted price-movement proxy only) · proxy rows ' +
        num(outputs.priceMovement.length),
    '',
    '<b>Replay & prediction</b>',
    '• Replay: ' +
      num(replay.cutoffs) +
      ' cutoffs · ' +
      num(replay.alertInstances) +
      ' alerts · lift ' +
      signedPct(replay.averageLift) +
      ' · precision ' +
      pct(replay.averagePrecisionPositive),
    '• Pattern AUC: <b>' +
      pattern.auc.toFixed(3) +
      '</b> · snapshot AUC: <b>' +
      snapshot.auc.toFixed(3) +
      '</b>',
  ];

  if (outputs.linkageReport) {
    const l = outputs.linkageReport.summary;
    lines.push(
      '',
      '<b>Account linkage</b>',
      '• Clusters: ' +
        num(l.clusters) +
        ' · edges ' +
        num(l.edges) +
        ' · shadow peers ' +
        num(l.shadowPeers) +
        ' · suspected bot accounts ' +
        num(l.suspectedBotAccounts),
    );
  }
  if (ppm) {
    lines.push(
      '',
      '<b>gsBuilder (PPM · Props &amp; Parlays)</b>',
      '• Legs: ' +
        num(ppm.legs) +
        ' · tickets ' +
        num(ppm.tickets) +
        ' · players ' +
        num(ppm.players) +
        ' · gsLive overlap ' +
        num(ppm.gsliveOverlapPlayers),
      '• +EV legs: ' +
        num(ppm.positiveEvLegs) +
        ' · sharp candidates ' +
        num(ppm.sharpCandidates) +
        ' · issues ' +
        num(ppm.issues),
    );
  }
  if (betlog) {
    lines.push(
      '',
      '<b>Betlog telemetry</b>',
      '• Custom profiles: ' +
        num(betlog.customPlayerProfiles) +
        ' · switched ' +
        num(betlog.profileSwitchPlayers) +
        ' · elevated delay ' +
        num(betlog.elevatedBotDelayPlayers),
      '• Supplemental confirms: ' +
        num(betlog.supplementalConfirmLegs) +
        ' · rejected ' +
        num(betlog.supplementalRejectedLegs),
    );
  }
  if (s.groundingAccounting || s.sourceCoverage) {
    const grounding =
      s.groundingAccounting ??
      buildGroundingAccounting({
        runSummary: s,
        sourceCoverage: s.sourceCoverage,
        dataCompleteness: outputs.dataCompleteness,
        nowIso: s.generatedAt,
      });
    const suppressedCount = grounding.failClosedScoring.suppressedRules.length;
    lines.push(
      '',
      '<b>Grounding &amp; verification (D/C/M)</b>',
      '• Faces: Determination (D)=' +
        escapeHtml(grounding.faces.determination.status) +
        ' · Certifiability (C)=' +
        escapeHtml(grounding.faces.certifiability.status) +
        ' · Monotonicity (M)=' +
        escapeHtml(grounding.faces.monotonicity.status),
      '• Source coverage: <b>' +
        escapeHtml(grounding.faces.monotonicity.sourceCoverageStatus) +
        '</b> · scoring ' +
        escapeHtml(grounding.failClosedScoring.status) +
        (suppressedCount > 0 ? ' (' + num(suppressedCount) + ' suppressed)' : ''),
    );
  }
  return respond('Audit summary', lines.join('\n'), summaryKeyboard());
}

export function formatPlayers(outputs: AuditOutputs, args: readonly string[]): BotTextResponse {
  const requested = Number(args[0] ?? '12');
  const limit = Number.isFinite(requested) ? Math.max(1, Math.min(30, Math.round(requested))) : 12;
  const rows = [...outputs.playerScores]
    .filter((row) => row.severity !== 'none')
    .sort(
      (a, b) =>
        severityRank(a.severity) - severityRank(b.severity) ||
        b.score - a.score ||
        b.profit - a.profit,
    )
    .slice(0, limit);
  const body = [
    'Showing top <b>' +
      rows.length +
      '</b> of <b>' +
      num(outputs.summary.scoredPlayers) +
      '</b> scored players · <b>' +
      num(outputs.summary.playerAlerts) +
      '</b> alerts.',
    '',
  ];
  if (!rows.length) body.push('No flagged players in the current report.');
  rows.forEach((row, index) => {
    body.push(
      '<b>' +
        (index + 1) +
        '. ' +
        escapeHtml(row.playerId) +
        '</b> ' +
        severityBadge(row.severity) +
        ' · score <b>' +
        num(row.score, 1) +
        '</b>',
      '   tickets ' +
        num(row.tickets) +
        ' · ROI ' +
        signedPct(row.roi) +
        ' · profit ' +
        money(row.profit, true) +
        ' · winZ ' +
        row.winZ.toFixed(2) +
        ' · profitZ ' +
        row.profitZ.toFixed(2),
      '   agent ' +
        escapeHtml(row.agent) +
        ' · ' +
        escapeHtml(row.topSport) +
        ' · ' +
        escapeHtml((row.flags || 'no flags').slice(0, 110)),
    );
  });
  return respond('Flagged players', body.join('\n'), summaryKeyboard());
}
