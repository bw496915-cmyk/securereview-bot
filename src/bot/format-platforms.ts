import { AUDIT_DOMAINS } from '../audit/domains.ts';
import type { AuditOutputs } from '../audit/report.ts';
import { type BotTextResponse, respond, summaryKeyboard } from './bot-ui.ts';
import { escapeHtml, money, num, pct, severityBadge, signedPct } from './branding.ts';

export function formatLinkage(outputs: AuditOutputs, args: readonly string[]): BotTextResponse {
  const report = outputs.linkageReport;
  if (!report)
    return respond(
      'Account linkage',
      'Linkage report is not available in this run.',
      summaryKeyboard(),
    );
  const requested = (args[0] ?? '').trim().toUpperCase();
  if (requested) {
    const cluster = report.clusters.find((item) => item.clusterId.toUpperCase() === requested);
    if (!cluster)
      return respond(
        'Cluster not found',
        'No linkage cluster <code>' + escapeHtml(requested) + '</code>.',
        summaryKeyboard(),
      );
    return respond(
      'Linkage cluster · ' + cluster.clusterId,
      [
        '<b>' + escapeHtml(cluster.label) + '</b>',
        'Members: ' +
          escapeHtml(cluster.members) +
          ' · flagged ' +
          num(cluster.flaggedCount) +
          ' · shadow ' +
          num(cluster.shadowCount),
        'Tickets ' +
          num(cluster.totalTickets) +
          ' · risk ' +
          money(cluster.totalRisk) +
          ' · combined profit <b>' +
          money(cluster.combinedProfit, true) +
          '</b> · ROI ' +
          signedPct(cluster.combinedRoi),
        'Agents: ' +
          escapeHtml(cluster.agents || '—') +
          ' · groups: ' +
          escapeHtml(cluster.userGroups || '—'),
        'Signals: ' + escapeHtml(cluster.signals),
      ].join('\n'),
      summaryKeyboard(),
    );
  }
  const s = report.summary;
  const lines = [
    'Clusters: <b>' +
      num(s.clusters) +
      '</b> · edges ' +
      num(s.edges) +
      ' · high confidence ' +
      num(s.highConfidenceEdges) +
      ' · shadow peers ' +
      num(s.shadowPeers),
    'Dedicated IP edges ' +
      num(s.dedicatedIpEdges) +
      ' · relay edges ' +
      num(s.relayIpEdges) +
      ' · sync co-bet edges ' +
      num(s.syncCoBetEdges),
    'Profitable shadow peers ' +
      num(s.profitableShadowPeers) +
      ' · combined shadow profit ' +
      money(s.shadowCombinedProfit, true) +
      ' · suspected bots ' +
      num(s.suspectedBotAccounts),
    '',
    '<b>Top linkage clusters</b>',
  ];
  [...report.clusters]
    .sort((a, b) => b.combinedProfit - a.combinedProfit || b.memberCount - a.memberCount)
    .slice(0, 6)
    .forEach((cluster) => {
      lines.push(
        '• <code>' +
          escapeHtml(cluster.clusterId) +
          '</code> ' +
          escapeHtml(cluster.label) +
          ' — members ' +
          num(cluster.memberCount) +
          ' · profit ' +
          money(cluster.combinedProfit, true),
      );
    });
  if (report.shadowPeers.length) {
    lines.push('', '<b>Top shadow peers</b>');
    [...report.shadowPeers]
      .sort((a, b) => b.profit - a.profit)
      .slice(0, 5)
      .forEach((row) => {
        lines.push(
          '• <code>' +
            escapeHtml(row.playerId) +
            '</code> (' +
            escapeHtml(row.role) +
            ') — profit ' +
            money(row.profit, true) +
            ' · ROI ' +
            signedPct(row.roi) +
            ' · linked ' +
            escapeHtml(row.linkedFlaggedPlayers || '—'),
        );
      });
  }
  lines.push('', 'Use <code>/linkage &lt;clusterId&gt;</code> for cluster details.');
  return respond('Account linkage & shadow network', lines.join('\n'), summaryKeyboard());
}

export function formatMicrostructure(outputs: AuditOutputs): BotTextResponse {
  const report = outputs.microstructureReport;
  if (!report)
    return respond('Microstructure', 'Microstructure report is not available.', summaryKeyboard());
  const s = report.summary;
  const topPlayers = [...report.players]
    .sort(
      (a, b) =>
        b.sharpExecutionScore - a.sharpExecutionScore ||
        b.combinedPlatformProfit - a.combinedPlatformProfit,
    )
    .slice(0, 8);
  const lines = [
    'Scored players ' +
      num(s.scoredPlayers) +
      ' · limit maxers ' +
      num(s.limitMaxers) +
      ' · to-win sizers ' +
      num(s.toWinSizers),
    'Alt-line specialists ' +
      num(s.altLineSpecialists) +
      ' · uncollared sharps ' +
      num(s.uncollaredSharps) +
      ' · collar-evasion rings ' +
      num(s.collarEvasionRings),
    'Already cut accounts ' +
      num(s.alreadyCutAccounts) +
      ' · cross-platform sharp overlap ' +
      num(s.crossPlatformSharpOverlap) +
      ' · top combined exposure ' +
      money(s.topCombinedExposureProfit, true),
    '',
    '<b>Top sharp execution profiles</b>',
  ];
  topPlayers.forEach((row) => {
    lines.push(
      '• <code>' +
        escapeHtml(row.playerId) +
        '</code> ' +
        severityBadge(row.severity) +
        ' — execution ' +
        num(row.sharpExecutionScore, 1) +
        ' · collar ' +
        escapeHtml(row.collarStatus) +
        ' · action ' +
        escapeHtml(row.recommendedAction),
      '   max-limit share ' +
        pct(row.maxLimitShare) +
        ' · alt-line ' +
        pct(row.altLineShare) +
        ' · combined profit ' +
        money(row.combinedPlatformProfit, true),
    );
  });
  if (report.collarGroups.length) {
    lines.push('', '<b>Collar / prop groups</b>');
    report.collarGroups.slice(0, 5).forEach((group) => {
      lines.push(
        '• <code>' +
          escapeHtml(group.groupId) +
          '</code> ' +
          escapeHtml(group.mechanism) +
          ' — accounts ' +
          num(group.accountCount) +
          ' · combined profit ' +
          money(group.combinedProfit, true),
      );
    });
  }
  return respond('Microstructure & collar risk', lines.join('\n'), summaryKeyboard());
}

export function formatPpm(outputs: AuditOutputs): BotTextResponse {
  const report = outputs.ppmReport;
  if (!report)
    return respond(
      'gsBuilder (PPM) audit',
      'No gsBuilder (PPM) data was loaded for this run.',
      summaryKeyboard(),
    );
  const s = report.summary;
  const byCode = new Map<string, number>();
  for (const issue of report.issues) byCode.set(issue.code, (byCode.get(issue.code) ?? 0) + 1);
  const topCodes = [...byCode.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const topSharp = [...report.sharpPlayers]
    .sort((a, b) => b.profit - a.profit || b.evSum - a.evSum)
    .slice(0, 6);
  const lines = [
    `Domain: <b>gsBuilder (Props &amp; Parlays / PPM)</b> · <code>${AUDIT_DOMAINS.gsbuilder.managerToolsOrigin}</code>`,
    'Legs: <b>' +
      num(s.legs) +
      '</b> · tickets ' +
      num(s.tickets) +
      ' · events ' +
      num(s.events) +
      ' · players ' +
      num(s.players) +
      ' · gsLive overlap ' +
      num(s.gsliveOverlapPlayers),
    'Risk ' +
      money(s.risk) +
      ' · player profit ' +
      money(s.playerProfit, true) +
      ' · +EV legs ' +
      num(s.positiveEvLegs) +
      ' (' +
      money(s.positiveEvSum, true) +
      ')',
    'Sharp candidates ' +
      num(s.sharpCandidates) +
      ' · issues <b>' +
      num(s.issues) +
      '</b> · dedicated-IP links ' +
      num(s.dedicatedIpLinks ?? 0),
    '',
    '<b>gsBuilder (PPM) issue codes</b>',
    topCodes.length
      ? topCodes
          .map(([code, count]) => '• <code>' + escapeHtml(code) + '</code> × ' + num(count))
          .join('\n')
      : '• none',
    '',
    '<b>Top gsBuilder (PPM) sharp candidates</b>',
  ];
  topSharp.forEach((row) => {
    lines.push(
      '• <code>' +
        escapeHtml(row.playerId) +
        '</code> ' +
        severityBadge(row.severity) +
        ' — legs ' +
        num(row.legs) +
        ' · profit ' +
        money(row.profit, true) +
        ' · ROI ' +
        signedPct(row.roi) +
        ' · +EV ' +
        num(row.positiveEvLegs),
    );
  });
  return respond('gsBuilder (PPM) domain audit', lines.join('\n'), summaryKeyboard());
}

export function formatBetlogs(outputs: AuditOutputs): BotTextResponse {
  const report = outputs.betlogMetaReport;
  if (!report)
    return respond(
      'Betlog telemetry',
      'No betlog metadata report was generated.',
      summaryKeyboard(),
    );
  const s = report.summary;
  const flagged = [...report.players]
    .filter(
      (row) =>
        row.profileSwitched ||
        row.suppRejectedLegs > 0 ||
        row.regradeClawbackLegs > 0 ||
        row.manualInterventionLegs > 0 ||
        row.delayIncreased,
    )
    .sort(
      (a, b) =>
        b.suppRejectedLegs +
        b.regradeClawbackLegs +
        b.manualInterventionLegs -
        (a.suppRejectedLegs + a.regradeClawbackLegs + a.manualInterventionLegs),
    )
    .slice(0, 8);
  const lines = [
    'Collector: ' +
      escapeHtml(s.collectorVersion) +
      ' · flavor ' +
      escapeHtml(s.flavor) +
      ' · partner ' +
      escapeHtml(s.partnerId),
    'Bet files ' +
      num(s.betFilesLoaded) +
      ' · bundles ' +
      num(s.bundlesLoaded) +
      ' · raw legs ' +
      num(s.rawLegsLoaded) +
      ' · deduped ' +
      num(s.duplicateLegsSkipped),
    'Custom profiles ' +
      num(s.customPlayerProfiles) +
      ' · switched ' +
      num(s.profileSwitchPlayers) +
      ' · elevated delay ' +
      num(s.elevatedBotDelayPlayers) +
      ' · heavy delay ' +
      num(s.heavyBotDelayPlayers),
    'Supplemental confirms ' +
      num(s.supplementalConfirmLegs) +
      ' · rejected ' +
      num(s.supplementalRejectedLegs) +
      ' · correlated SGP ' +
      num(s.correlatedSgpLegs) +
      ' · non-Omega ' +
      num(s.nonOmegaFeedLegs),
    'Trader actions ' +
      num(s.traderActionCount) +
      ' · immediate ' +
      num(s.immediateActionCount) +
      ' · cross-platform asymmetries ' +
      num(s.crossPlatformAsymmetries),
    '',
    '<b>Top betlog/throttle anomalies</b>',
  ];
  if (!flagged.length) lines.push('No betlog anomalies flagged.');
  flagged.forEach((row) => {
    lines.push(
      '• <code>' +
        escapeHtml(row.playerId) +
        '</code> ' +
        severityBadge(row.severity) +
        ' — ' +
        escapeHtml(row.primaryProfile || '—') +
        ' · ' +
        escapeHtml(row.throttleStatus),
      '   delay ' +
        row.avgDelaySec.toFixed(1) +
        's avg / ' +
        row.maxDelaySec.toFixed(1) +
        's max · supp rejected ' +
        num(row.suppRejectedLegs) +
        ' · regrades ' +
        num(row.regradeClawbackLegs) +
        ' · manual ' +
        num(row.manualInterventionLegs),
    );
  });
  return respond('Betlog metadata & pull-in audit', lines.join('\n'), summaryKeyboard());
}
