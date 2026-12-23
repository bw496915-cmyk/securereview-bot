import type { AuditOutputs } from '../audit/report.ts';
import { escapeHtml, money, num, pct, severityBadge, signedPct } from './branding.ts';
import { respond, summaryKeyboard, type BotTextResponse } from './bot-ui.ts';

export function resolvePlayerId(outputs: AuditOutputs, needle: string): string | null {
  const wanted = needle.trim().toLowerCase();
  if (!wanted) return null;
  const ids = new Set<string>();
  for (const row of outputs.playerScores) ids.add(row.playerId);
  for (const row of outputs.playerForensics) ids.add(row.playerId);
  for (const row of outputs.playerPatterns) ids.add(row.playerId);
  for (const row of outputs.ppmReport?.players ?? []) ids.add(row.playerId);
  for (const row of outputs.betlogMetaReport?.players ?? []) ids.add(row.playerId);
  for (const row of outputs.microstructureReport?.players ?? []) ids.add(row.playerId);
  const list = [...ids];
  const exact = list.find((id) => id.toLowerCase() === wanted);
  if (exact) return exact;
  const prefix = list.filter((id) => id.toLowerCase().startsWith(wanted));
  return prefix.length === 1 ? (prefix[0] ?? null) : null;
}

export function formatPlayerDetail(outputs: AuditOutputs, playerId: string): BotTextResponse {
  const score = outputs.playerScores.find((row) => row.playerId === playerId);
  const forensic = outputs.playerForensics.find((row) => row.playerId === playerId);
  const statistic = outputs.playerStatistics.find((row) => row.playerId === playerId);
  const pattern = outputs.playerPatterns.find((row) => row.playerId === playerId);
  const prediction = outputs.playerPredictions.find((row) => row.playerId === playerId);
  const snapshotPrediction = outputs.snapshotPlayerPredictions.find(
    (row) => row.playerId === playerId,
  );
  const linkage = outputs.accountLinkage.find((row) => row.playerId === playerId);
  const micro = outputs.microstructureReport?.players.find((row) => row.playerId === playerId);
  const ppmPlayer = outputs.ppmReport?.players.find((row) => row.playerId === playerId);
  const betlog = outputs.betlogMetaReport?.players.find((row) => row.playerId === playerId);

  if (!score && !forensic && !ppmPlayer && !betlog && !micro) {
    return respond(
      'Player not found',
      'No player matched <code>' +
        escapeHtml(playerId) +
        '</code>. Try <code>/search ' +
        escapeHtml(playerId) +
        '</code>.',
      summaryKeyboard(),
    );
  }

  const severity = score?.severity ?? forensic?.severity ?? betlog?.severity ?? 'none';
  const lines: string[] = [
    '<b>' +
      escapeHtml(playerId) +
      '</b> ' +
      severityBadge(severity) +
      (score ? ' · score <b>' + num(score.score, 1) + '</b>' : ''),
    'Agent: ' +
      escapeHtml(score?.agent ?? forensic?.agent ?? betlog?.agent ?? '—') +
      ' · userId <code>' +
      escapeHtml(score?.userId ?? forensic?.userId ?? '—') +
      '</code>',
  ];

  if (score) {
    lines.push(
      '',
      '<b>Performance</b>',
      '• Tickets ' +
        num(score.tickets) +
        ' · wins ' +
        num(score.wins) +
        ' / losses ' +
        num(score.losses) +
        ' · expected wins ' +
        num(score.expectedWins, 1),
      '• Risk ' +
        money(score.risk) +
        ' · profit <b>' +
        money(score.profit, true) +
        '</b> · ROI <b>' +
        signedPct(score.roi) +
        '</b>',
      '• winZ ' +
        score.winZ.toFixed(2) +
        ' (p=' +
        score.winP.toFixed(3) +
        ', q=' +
        score.winQ.toFixed(3) +
        ') · profitZ ' +
        score.profitZ.toFixed(2) +
        ' (p=' +
        score.profitP.toFixed(3) +
        ')',
      '• CUSUM win ' +
        score.cusumWinPeak.toFixed(2) +
        ' / ratio ' +
        score.cusumWinRatio.toFixed(2) +
        ' · CUSUM profit ' +
        score.cusumProfitPeak.toFixed(2) +
        ' / ratio ' +
        score.cusumProfitRatio.toFixed(2),
      '• Avg odds ' +
        score.avgOdds.toFixed(3) +
        ' · max win ' +
        money(score.maxWin) +
        ' · top sport ' +
        escapeHtml(score.topSport) +
        ' · top market ' +
        escapeHtml(score.topMarket),
      '• Flags: ' + escapeHtml(score.flags || 'none'),
    );
  }
  if (statistic) {
    lines.push(
      '',
      '<b>Exact statistics</b>',
      '• Exact win p <b>' +
        statistic.exactWinP.toFixed(6) +
        '</b> · BH q <b>' +
        statistic.exactWinQ.toFixed(4) +
        '</b>',
      '• ROI 95% CI ' +
        signedPct(statistic.roiCiLow) +
        ' → ' +
        signedPct(statistic.roiCiHigh) +
        ' (' +
        num(statistic.bootstrapIterations) +
        ' bootstrap draws)',
    );
  }
  if (pattern) {
    lines.push(
      '',
      '<b>Patterns & behavior</b>',
      '• Archetype: ' +
        escapeHtml(pattern.archetype || '—') +
        (pattern.ringClusterId
          ? ' · ring <code>' + escapeHtml(pattern.ringClusterId) + '</code>'
          : ''),
      '• Live share ' +
        pct(pattern.liveShare) +
        ' · parlay ' +
        pct(pattern.parlayShare) +
        ' · stake HHI ' +
        pattern.stakeHhi.toFixed(3) +
        ' · single-win share ' +
        pct(pattern.singleWinShare),
      '• Patterns: ' + escapeHtml(pattern.patterns || 'none'),
    );
  }
  if (prediction || snapshotPrediction) {
    lines.push('', '<b>Predictions</b>');
    if (prediction) {
      lines.push(
        '• Pattern model: ' +
          pct(prediction.predictedPositiveProb) +
          ' positive next-window probability · lift ' +
          signedPct(prediction.expectedLift),
      );
    }
    if (snapshotPrediction) {
      lines.push(
        '• Snapshot model: ' +
          pct(snapshotPrediction.predictedPositiveProb) +
          ' positive next-window probability · lift ' +
          signedPct(snapshotPrediction.expectedLift),
      );
    }
  }
  if (forensic) {
    lines.push(
      '',
      '<b>Forensics</b>',
      '• Profit excluding top win ' +
        money(forensic.profitExcludingTopWin, true) +
        ' · top win share ' +
        pct(forensic.topWinShare) +
        ' · longest win streak ' +
        num(forensic.longestWinStreak),
      '• Live tickets ' +
        num(forensic.liveTickets) +
        ' · straight/parlay ' +
        num(forensic.straightTickets) +
        '/' +
        num(forensic.parlayTickets) +
        ' · stake HHI ' +
        forensic.stakeHhi.toFixed(3),
      '• IPs ' +
        num(forensic.ipCount) +
        ' · same-group flagged peers ' +
        num(forensic.sameGroupFlaggedPeers) +
        ' · same-IP flagged peers ' +
        num(forensic.sameIpFlaggedPeers) +
        ' · suspected bot ' +
        (forensic.suspectedBot ? 'yes' : 'no'),
    );
  }
  if (linkage) {
    lines.push(
      '',
      '<b>Account linkage</b>',
      '• Linkage score ' +
        num(linkage.linkageScore, 1) +
        ' · shared IP peers ' +
        num(linkage.sharedIpPeerCount) +
        ' · sync co-bet peers ' +
        num(linkage.syncCoBetPeerCount),
      '• Flags: ' + escapeHtml(linkage.flags || 'none'),
    );
  }
  if (micro) {
    lines.push(
      '',
      '<b>Microstructure</b>',
      '• Collar: ' +
        escapeHtml(micro.collarStatus) +
        ' · action: ' +
        escapeHtml(micro.recommendedAction),
      '• Sharp execution ' +
        num(micro.sharpExecutionScore, 1) +
        ' · limit change ' +
        micro.limitChangeRatio.toFixed(2) +
        '× · max-limit share ' +
        pct(micro.maxLimitShare) +
        ' · alt-line ' +
        pct(micro.altLineShare),
    );
  }
  if (ppmPlayer) {
    lines.push(
      '',
      '<b>PPM cross-platform</b>',
      '• Legs ' +
        num(ppmPlayer.legs) +
        ' · profit ' +
        money(ppmPlayer.profit, true) +
        ' · +EV legs ' +
        num(ppmPlayer.positiveEvLegs) +
        ' · EV sum ' +
        money(ppmPlayer.evSum, true),
      '• Combined profit ' +
        money(ppmPlayer.combinedProfit, true) +
        ' · severity ' +
        severityBadge(ppmPlayer.severity),
    );
  }
  if (betlog) {
    lines.push(
      '',
      '<b>Betlog / throttle</b>',
      '• Profile: ' +
        escapeHtml(betlog.primaryProfile || '—') +
        ' · kind ' +
        escapeHtml(betlog.profileKind) +
        ' · switched ' +
        (betlog.profileSwitched ? 'yes' : 'no'),
      '• Delay avg/max ' +
        betlog.avgDelaySec.toFixed(1) +
        's / ' +
        betlog.maxDelaySec.toFixed(1) +
        's · status ' +
        escapeHtml(betlog.throttleStatus),
      '• Supplemental rejected ' +
        num(betlog.suppRejectedLegs) +
        ' · regrade clawbacks ' +
        num(betlog.regradeClawbackLegs) +
        ' · manual interventions ' +
        num(betlog.manualInterventionLegs),
    );
  }
  return respond(
    'Player dossier · ' + playerId,
    lines.filter(Boolean).join('\n'),
    summaryKeyboard(),
  );
}
