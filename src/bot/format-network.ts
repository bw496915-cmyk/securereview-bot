import type { AuditOutputs } from '../audit/report.ts';
import { type BotTextResponse, respond, summaryKeyboard } from './bot-ui.ts';
import { escapeHtml, money, num, pct, severityBadge, signedPct } from './branding.ts';
import { groupedClusters } from './format-markets.ts';
import { resolvePlayerId } from './format-player.ts';
import { severityRank } from './format-summary.ts';

export function formatForensics(outputs: AuditOutputs, args: readonly string[]): BotTextResponse {
  const needle = (args[0] ?? '').trim();
  if (needle) {
    const playerId = resolvePlayerId(outputs, needle);
    if (!playerId) {
      return respond(
        'Player not found',
        'No player matched <code>' +
          escapeHtml(needle) +
          '</code>. Try <code>/search ' +
          escapeHtml(needle) +
          '</code>.',
        summaryKeyboard(),
      );
    }
    return respond(
      'Forensics · ' + playerId,
      formatForensicBody(outputs, playerId),
      summaryKeyboard(),
    );
  }
  const rows = [...outputs.playerForensics]
    .filter((row) => row.severity !== 'none')
    .sort(
      (a, b) =>
        severityRank(a.severity) - severityRank(b.severity) ||
        b.profitExcludingTopWin - a.profitExcludingTopWin,
    )
    .slice(0, 12);
  const lines = [
    'Scored forensic rows: <b>' +
      num(outputs.playerForensics.length) +
      '</b> · linkage rows ' +
      num(outputs.accountLinkage.length),
    '',
    '<b>Top forensic candidates</b>',
  ];
  rows.forEach((row, index) => {
    lines.push(
      '<b>' + (index + 1) + '. ' + escapeHtml(row.playerId) + '</b> ' + severityBadge(row.severity),
      '   profit excl. top win ' +
        money(row.profitExcludingTopWin, true) +
        ' · top-win share ' +
        pct(row.topWinShare) +
        ' · live ' +
        pct(row.liveShare) +
        ' · parlay ' +
        pct(row.parlayShare),
      '   stake HHI ' +
        row.stakeHhi.toFixed(3) +
        ' · IPs ' +
        num(row.ipCount) +
        ' · flagged peers group/IP ' +
        num(row.sameGroupFlaggedPeers) +
        '/' +
        num(row.sameIpFlaggedPeers),
    );
  });
  return respond('Deep player forensics', lines.join('\n'), summaryKeyboard());
}

function formatForensicBody(outputs: AuditOutputs, playerId: string): string {
  const row = outputs.playerForensics.find((item) => item.playerId === playerId);
  if (!row) return 'No forensic row for <code>' + escapeHtml(playerId) + '</code>.';
  const pattern = outputs.playerPatterns.find((item) => item.playerId === playerId);
  const link = outputs.accountLinkage.find((item) => item.playerId === playerId);
  const micro = outputs.microstructureReport?.players.find((item) => item.playerId === playerId);
  const lines = [
    '<b>' +
      escapeHtml(row.playerId) +
      '</b> ' +
      severityBadge(row.severity) +
      ' · agent ' +
      escapeHtml(row.agent),
    'Tickets ' +
      num(row.tickets) +
      ' · legs ' +
      num(row.legs) +
      ' · risk ' +
      money(row.risk) +
      ' · profit ' +
      money(row.profit, true) +
      ' · ROI ' +
      signedPct(row.roi),
    'Profit excl. top win ' +
      money(row.profitExcludingTopWin, true) +
      ' · max win ' +
      money(row.maxWin) +
      ' · top-win share ' +
      pct(row.topWinShare),
    'Live ' +
      pct(row.liveShare) +
      ' (' +
      num(row.liveTickets) +
      ') · straight ' +
      num(row.straightTickets) +
      ' · parlay ' +
      num(row.parlayTickets) +
      ' (' +
      pct(row.parlayShare) +
      ')',
    'Avg stake ' +
      money(row.avgStake) +
      ' · stake HHI ' +
      row.stakeHhi.toFixed(3) +
      ' · avg odds ' +
      row.avgOdds.toFixed(3) +
      ' · median ' +
      row.medianOdds.toFixed(3),
    'Longest win streak ' +
      num(row.longestWinStreak) +
      ' · current ' +
      num(row.currentWinStreak) +
      ' · IPs ' +
      num(row.ipCount),
    'Same-group flagged peers ' +
      num(row.sameGroupFlaggedPeers) +
      ' · same-IP flagged peers ' +
      num(row.sameIpFlaggedPeers) +
      ' · suspected bot ' +
      (row.suspectedBot ? 'yes' : 'no'),
    'First ' + escapeHtml(row.firstTicketAt) + ' · last ' + escapeHtml(row.lastTicketAt),
  ];
  if (pattern) {
    lines.push(
      '',
      '<b>Patterns</b>',
      escapeHtml(pattern.patterns || 'none'),
      'Archetype: ' + escapeHtml(pattern.archetype || '—'),
    );
  }
  if (link) {
    lines.push(
      '',
      '<b>Linkage</b>',
      'Score ' + num(link.linkageScore, 1) + ' · flags ' + escapeHtml(link.flags || 'none'),
    );
  }
  if (micro) {
    lines.push(
      '',
      '<b>Microstructure</b>',
      'Collar ' +
        escapeHtml(micro.collarStatus) +
        ' · action ' +
        escapeHtml(micro.recommendedAction) +
        ' · execution ' +
        num(micro.sharpExecutionScore, 1),
    );
  }
  return lines.join('\n');
}

export function formatPatterns(outputs: AuditOutputs): BotTextResponse {
  const catalog = [...outputs.patternCatalog]
    .sort((a, b) => b.alertLift - a.alertLift || b.flaggedCount - a.flaggedCount)
    .slice(0, 12);
  const archetypes = [...(outputs.patternArchetypes ?? [])]
    .sort((a, b) => b.alertLift - a.alertLift || b.flaggedCount - a.flaggedCount)
    .slice(0, 6);
  const lines = [
    'Pattern rows: <b>' +
      num(outputs.summary.patternRows) +
      '</b> · catalog entries ' +
      num(outputs.patternCatalog.length),
    '',
    '<b>Top patterns by alert lift</b>',
  ];
  catalog.forEach((row) => {
    lines.push(
      '• <code>' +
        escapeHtml(row.pattern) +
        '</code> — ' +
        num(row.playerCount) +
        ' players · ' +
        num(row.flaggedCount) +
        ' flagged · lift <b>' +
        row.alertLift.toFixed(2) +
        '×</b> · flagged ROI ' +
        signedPct(row.flaggedAvgRoi),
    );
  });
  if (archetypes.length) {
    lines.push('', '<b>Archetypes</b>');
    archetypes.forEach((row) => {
      lines.push(
        '• <b>' +
          escapeHtml(row.archetype) +
          '</b> — ' +
          num(row.playerCount) +
          ' players · ' +
          num(row.flaggedCount) +
          ' flagged · lift ' +
          row.alertLift.toFixed(2) +
          '×',
      );
    });
  }
  return respond('Behavioral patterns', lines.join('\n'), summaryKeyboard());
}

export function formatSearch(outputs: AuditOutputs, args: readonly string[]): BotTextResponse {
  const query = args.join(' ').trim();
  if (!query) {
    return respond(
      'Search',
      'Provide a search term: <code>/search &lt;player, agent, event, market, code&gt;</code>.',
      summaryKeyboard(),
    );
  }
  const needle = query.toLowerCase();
  const players = outputs.playerScores
    .filter(
      (row) =>
        row.playerId.toLowerCase().includes(needle) ||
        row.userId.toLowerCase().includes(needle) ||
        row.agent.toLowerCase().includes(needle),
    )
    .slice(0, 8);
  const events = groupedClusters(outputs.issues)
    .filter((cluster) => cluster.eventId.toLowerCase().includes(needle))
    .slice(0, 6);
  const markets = outputs.marketRegistry.rows
    .filter(
      (row) =>
        row.marketId.toLowerCase().includes(needle) ||
        row.description.toLowerCase().includes(needle) ||
        row.ruleKey.toLowerCase().includes(needle),
    )
    .slice(0, 8);
  const codes = [...new Set(outputs.issues.map((issue) => issue.code))]
    .filter((code) => code.toLowerCase().includes(needle))
    .slice(0, 8);
  const lines = ['Search: <code>' + escapeHtml(query) + '</code>', '', '<b>Players</b>'];
  if (players.length) {
    players.forEach((row) => {
      lines.push(
        '• <code>' +
          escapeHtml(row.playerId) +
          '</code> ' +
          severityBadge(row.severity) +
          ' — ' +
          escapeHtml(row.agent) +
          ' · profit ' +
          money(row.profit, true),
      );
    });
  } else lines.push('• none');
  lines.push('', '<b>Events / clusters</b>');
  if (events.length) {
    events.forEach((cluster) =>
      lines.push(
        '• <code>' +
          escapeHtml(cluster.eventId) +
          '</code> — ' +
          num(cluster.issues.length) +
          ' issues · ' +
          escapeHtml(cluster.sport),
      ),
    );
  } else lines.push('• none');
  lines.push('', '<b>Markets</b>');
  if (markets.length) {
    markets.forEach((row) =>
      lines.push(
        '• <code>' +
          escapeHtml(row.marketId) +
          '</code> ' +
          escapeHtml(row.description) +
          ' — ' +
          escapeHtml(row.ruleKey) +
          ' · ' +
          pct(row.coverageRate),
      ),
    );
  } else lines.push('• none');
  lines.push('', '<b>Rule codes</b>');
  lines.push(
    codes.length
      ? codes.map((code) => '• <code>' + escapeHtml(code) + '</code>').join('\n')
      : '• none',
  );
  lines.push(
    '',
    'Drill down with <code>/player &lt;id&gt;</code>, <code>/markets &lt;id&gt;</code>, or <code>/issues &lt;code&gt;</code>.',
  );
  return respond('Search results', lines.join('\n'), summaryKeyboard());
}
