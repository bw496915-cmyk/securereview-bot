import { isClvMeasured } from '../audit/grounding.ts';
import type { AuditOutputs } from '../audit/report.ts';
import { type BotTextResponse, respond, summaryKeyboard } from './bot-ui.ts';
import { escapeHtml, money, num, pct, severityBadge, signedPct } from './branding.ts';

export function formatReconcile(outputs: AuditOutputs): BotTextResponse {
  const rec = outputs.reconciliation;
  const sumRec = outputs.summaryReconciliation;
  const diagnostics = outputs.reconciliationDiagnostics;
  const causes = new Map<string, number>();
  for (const row of diagnostics) causes.set(row.causeHint, (causes.get(row.causeHint) ?? 0) + 1);
  const lines: string[] = [];
  if (rec) {
    lines.push(
      '<b>Player reconciliation</b>',
      '• Players: ' +
        num(rec.summary.players) +
        ' · mismatches <b>' +
        num(rec.summary.mismatches) +
        '</b>',
      '• Profit raw ' +
        money(rec.summary.rawProfit) +
        ' vs report ' +
        money(rec.summary.reportProfit) +
        ' · diff <b>' +
        money(rec.summary.profitDiff, true) +
        '</b>',
      '• Legs raw ' +
        num(rec.summary.rawLegCount) +
        ' vs report ' +
        num(rec.summary.reportLegCount) +
        ' · diff ' +
        num(rec.summary.legCountDiff),
    );
  } else {
    lines.push('<b>Player reconciliation:</b> not available for this run.');
  }
  if (sumRec) {
    lines.push(
      '',
      '<b>Summary reconciliation</b>',
      '• Segments ' +
        num(sumRec.summary.segments) +
        ' · mismatches <b>' +
        num(sumRec.summary.mismatches) +
        '</b>',
      '• Profit diff ' +
        money(sumRec.summary.profitDiff, true) +
        ' · leg diff ' +
        num(sumRec.summary.legCountDiff),
    );
  }
  lines.push(
    '',
    '<b>Gate</b>: ' + (outputs.summary.reconciliationGatePassed ? '✅ passed' : '❌ blocked'),
  );
  if (diagnostics.length) {
    lines.push('', '<b>Diagnostic causes</b>');
    [...causes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .forEach(([hint, count]) => lines.push('• ' + escapeHtml(hint) + ' × ' + num(count)));
  }
  return respond('Report reconciliation', lines.join('\n'), summaryKeyboard());
}

export function formatClv(outputs: AuditOutputs): BotTextResponse {
  const clv = outputs.clvReport.summary;
  const clvMeasured = isClvMeasured(clv, outputs.summary.sourceCoverage);
  const movement = [...outputs.priceMovement].sort((a, b) => b.legs - a.legs).slice(0, 8);
  const lines = [
    'Price snapshots: <b>' +
      num(clv.snapshots) +
      '</b> · matched legs ' +
      num(clv.matchedLegs) +
      ' / ' +
      num(clv.legsConsidered) +
      ' (' +
      pct(clv.coverageRate) +
      ')',
    clvMeasured
      ? 'Average CLV: <b>' +
        signedPct(clv.averageClv) +
        '</b> · positive CLV rate ' +
        pct(clv.positiveClvRate) +
        ' · avg EV ' +
        signedPct(clv.averageExpectedValue)
      : 'Average CLV: <b>unavailable</b> (opening→accepted price-movement proxy only)',
    'Implied-probability fallback rows: ' + num(clv.impliedFallbackRows),
  ];
  if (clv.snapshots === 0) {
    lines.push(
      '',
      'No closing-line snapshots are currently supplied. The movement proxy below uses opening → accepted odds and is not true CLV.',
    );
  }
  if (movement.length) {
    lines.push('', '<b>Top price-movement proxy rows</b>');
    movement.forEach((row) => {
      lines.push(
        '• <code>' +
          escapeHtml(row.playerId) +
          '</code> — ' +
          num(row.legs) +
          ' legs · avg ' +
          signedPct(row.avgMovement) +
          ' · positive ' +
          pct(row.positiveMovementShare) +
          ' · live ' +
          pct(row.liveShare),
      );
    });
  }
  return respond('CLV & price movement', lines.join('\n'), summaryKeyboard());
}

export function formatReplay(outputs: AuditOutputs): BotTextResponse {
  const summary = outputs.replaySummary;
  const alerts = [...outputs.replayAlerts]
    .filter((row) => row.observable)
    .sort((a, b) => b.futureRoi - a.futureRoi)
    .slice(0, 8);
  const lines = [
    'Cutoffs: <b>' +
      num(summary.cutoffs) +
      '</b> · alert instances ' +
      num(summary.alertInstances) +
      ' · observable ' +
      num(summary.observableAlertInstances),
    'Average lift: <b>' +
      signedPct(summary.averageLift) +
      '</b> · precision positive ' +
      pct(summary.averagePrecisionPositive),
    'Average future ROI: ' +
      signedPct(summary.averageFutureRoi) +
      ' · baseline ' +
      signedPct(summary.averageBaselineFutureRoi),
    '',
    '<b>Top observable alerts by future ROI</b>',
  ];
  if (!alerts.length) lines.push('No observable replay alerts.');
  alerts.forEach((row) => {
    lines.push(
      '• <code>' +
        escapeHtml(row.playerId) +
        '</code> ' +
        severityBadge(row.severity) +
        ' · cutoff ' +
        escapeHtml(row.cutoffIso.slice(0, 10)),
      '   future ROI ' +
        signedPct(row.futureRoi) +
        ' · future tickets ' +
        num(row.futureTickets) +
        ' · future profit ' +
        money(row.futureProfit, true),
    );
  });
  return respond('Chronological replay', lines.join('\n'), summaryKeyboard());
}

export function formatPredictions(outputs: AuditOutputs): BotTextResponse {
  const pattern = outputs.predictionBacktestSummary;
  const snapshot = outputs.snapshotPredictionBacktestSummary;
  const topPattern = [...outputs.playerPredictions]
    .sort((a, b) => b.predictedPositiveProb - a.predictedPositiveProb)
    .slice(0, 6);
  const topSnapshot = [...outputs.snapshotPlayerPredictions]
    .sort((a, b) => b.predictedPositiveProb - a.predictedPositiveProb)
    .slice(0, 6);
  const lines = [
    '<b>Pattern-lift model</b>',
    '• AUC ' +
      pattern.auc.toFixed(3) +
      ' · precision@0.5 ' +
      pct(pattern.precisionAtHalf) +
      ' · recall ' +
      pct(pattern.recallAtHalf) +
      ' · Brier ' +
      pattern.brier.toFixed(4),
    '• Train/test instances ' + num(pattern.trainInstances) + ' / ' + num(pattern.testInstances),
    '',
    '<b>Snapshot logistic model</b>',
    '• AUC ' +
      snapshot.auc.toFixed(3) +
      ' · precision@0.5 ' +
      pct(snapshot.precisionAtHalf) +
      ' · recall ' +
      pct(snapshot.recallAtHalf) +
      ' · Brier ' +
      snapshot.brier.toFixed(4),
    '• Train/test instances ' + num(snapshot.trainInstances) + ' / ' + num(snapshot.testInstances),
    '',
    '<b>Highest pattern-model predictions</b>',
  ];
  topPattern.forEach((row) => {
    lines.push(
      '• <code>' +
        escapeHtml(row.playerId) +
        '</code> — ' +
        pct(row.predictedPositiveProb) +
        ' · lift ' +
        signedPct(row.expectedLift) +
        ' · ' +
        escapeHtml((row.topDrivers || 'no drivers').slice(0, 80)),
    );
  });
  lines.push('', '<b>Highest snapshot-model predictions</b>');
  topSnapshot.forEach((row) => {
    lines.push(
      '• <code>' +
        escapeHtml(row.playerId) +
        '</code> — ' +
        pct(row.predictedPositiveProb) +
        ' · lift ' +
        signedPct(row.expectedLift) +
        ' · ' +
        escapeHtml((row.topDrivers || 'no drivers').slice(0, 80)),
    );
  });
  return respond('Predictive backtests', lines.join('\n'), summaryKeyboard());
}
