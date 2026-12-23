import type { AuditOutputs } from '../audit/report.ts';
import type { AuditIssue } from '../audit/types.ts';
import { type BotTextResponse, respond, summaryKeyboard } from './bot-ui.ts';
import { escapeHtml, num, pct, severityBadge } from './branding.ts';
import { issueCounts, severityRank } from './format-summary.ts';

export interface IncidentCluster {
  eventId: string;
  sport: string;
  issues: AuditIssue[];
  high: number;
  players: Set<string>;
  tickets: Set<string>;
  codes: Map<string, number>;
}

export function groupedClusters(issues: readonly AuditIssue[]): IncidentCluster[] {
  const map = new Map<string, IncidentCluster>();
  for (const issue of issues) {
    if (!issue.eventId) continue;
    const entry = map.get(issue.eventId) ?? {
      eventId: issue.eventId,
      sport: issue.sport,
      issues: [],
      high: 0,
      players: new Set<string>(),
      tickets: new Set<string>(),
      codes: new Map<string, number>(),
    };
    map.set(issue.eventId, entry);
    entry.issues.push(issue);
    if (issue.severity === 'high' || issue.severity === 'critical') entry.high += 1;
    if (issue.playerId) entry.players.add(issue.playerId);
    if (issue.ticketId) entry.tickets.add(issue.ticketId);
    entry.codes.set(issue.code, (entry.codes.get(issue.code) ?? 0) + 1);
  }
  return [...map.values()]
    .filter((entry) => entry.issues.length >= 2)
    .sort(
      (a, b) =>
        b.high - a.high || b.issues.length - a.issues.length || b.players.size - a.players.size,
    );
}

export function formatIssues(outputs: AuditOutputs, args: readonly string[]): BotTextResponse {
  const query = (args[0] ?? '').trim().toUpperCase();
  const matching = query
    ? outputs.issues.filter(
        (issue) => issue.code.toUpperCase() === query || issue.code.toUpperCase().includes(query),
      )
    : outputs.issues;
  const counts = issueCounts(outputs.issues);
  const byCode = new Map<string, number>();
  for (const issue of outputs.issues) byCode.set(issue.code, (byCode.get(issue.code) ?? 0) + 1);
  const topCodes = [...byCode.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const lines = [
    'Total issues: <b>' +
      num(outputs.issues.length) +
      '</b> · critical ' +
      num(counts.critical ?? 0) +
      ' · high ' +
      num(counts.high ?? 0) +
      ' · medium ' +
      num(counts.medium ?? 0) +
      ' · low ' +
      num(counts.low ?? 0),
    '',
    '<b>Top rule codes</b>',
    topCodes.length
      ? topCodes
          .map(([code, count]) => '• <code>' + escapeHtml(code) + '</code> × ' + num(count))
          .join('\n')
      : '• none',
  ];
  if (query) {
    lines.push('', '<b>Matches for ' + escapeHtml(query) + ' (' + num(matching.length) + ')</b>');
    if (!matching.length) lines.push('No matching issues.');
    [...matching]
      .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
      .slice(0, 15)
      .forEach((issue) => {
        lines.push(
          severityBadge(issue.severity) +
            ' <code>' +
            escapeHtml(issue.code) +
            '</code> · ' +
            escapeHtml(issue.playerId || 'no player') +
            ' · event <code>' +
            escapeHtml(issue.eventId || '—') +
            '</code>',
          '   ' + escapeHtml(issue.message.replace(/\s+/g, ' ').slice(0, 160)),
        );
      });
  } else {
    lines.push('', 'Use <code>/issues &lt;code&gt;</code> to inspect a specific rule code.');
  }
  return respond('Deterministic audit issues', lines.join('\n'), summaryKeyboard());
}

export function formatClusters(outputs: AuditOutputs): BotTextResponse {
  const clusters = groupedClusters(outputs.issues);
  const lines = ['<b>' + num(clusters.length) + '</b> multi-issue events (≥2 flags).', ''];
  if (!clusters.length) lines.push('No multi-issue event clusters.');
  clusters.slice(0, 15).forEach((cluster, index) => {
    const codes = [...cluster.codes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([code, count]) => escapeHtml(code) + '×' + count)
      .join(', ');
    lines.push(
      '<b>' +
        (index + 1) +
        '. Event <code>' +
        escapeHtml(cluster.eventId) +
        '</code></b> · ' +
        escapeHtml(cluster.sport || '—'),
      '   issues ' +
        num(cluster.issues.length) +
        ' · high ' +
        num(cluster.high) +
        ' · players ' +
        num(cluster.players.size) +
        ' · tickets ' +
        num(cluster.tickets.size),
      '   ' + codes,
    );
  });
  if (clusters.length > 15)
    lines.push(
      '',
      '… and ' +
        num(clusters.length - 15) +
        ' more clusters. See the dashboard incident cluster table.',
    );
  return respond('Multi-issue event incident clusters', lines.join('\n'), summaryKeyboard());
}

export function formatMarkets(outputs: AuditOutputs, args: readonly string[]): BotTextResponse {
  const requested = (args[0] ?? '').trim();
  const summary = outputs.marketRegistry.summary;
  if (requested) {
    const row = outputs.marketRegistry.rows.find(
      (item) => item.marketId.toLowerCase() === requested.toLowerCase(),
    );
    if (!row) {
      return respond(
        'Market not found',
        'No registry entry for market <code>' +
          escapeHtml(requested) +
          '</code>. Use <code>/markets</code> to see observed markets.',
        summaryKeyboard(),
      );
    }
    return respond(
      'Market audit · ' + row.marketId,
      [
        '<b>' +
          escapeHtml(row.marketId) +
          ' · ' +
          escapeHtml(row.description || row.ruleFamily) +
          '</b>',
        'Category: ' +
          escapeHtml(row.category || '—') +
          ' · behavior ' +
          escapeHtml(row.behavior || '—') +
          ' · flags ' +
          escapeHtml(row.flags || '—'),
        'Rule: <code>' +
          escapeHtml(row.ruleKey) +
          '</code> (' +
          escapeHtml(row.ruleFamily) +
          ') · supported ' +
          (row.supported ? '✅' : '❌'),
        'Requires: <code>' + escapeHtml(row.requires) + '</code>',
        'Observed legs: <b>' +
          num(row.observedLegs) +
          '</b> · covered ' +
          num(row.coveredLegs) +
          ' (' +
          pct(row.coverageRate) +
          ') · mismatches <b>' +
          num(row.mismatches) +
          '</b>',
        'Pushes: ' + num(row.pushes) + ' · skipped ' + num(row.skipped),
        'Skip reasons: <code>' + escapeHtml(JSON.stringify(row.skipReasons)) + '</code>',
        'Notes: ' + escapeHtml(row.notes || '—'),
      ].join('\n'),
      summaryKeyboard(),
    );
  }
  const observed = [...outputs.marketRegistry.rows]
    .filter((row) => row.observedLegs > 0)
    .sort((a, b) => b.observedLegs - a.observedLegs)
    .slice(0, 15);
  const lines = [
    'Templates: <b>' +
      num(summary.totalTemplates) +
      '</b> · observed ' +
      num(summary.observedMarkets) +
      ' · supported ' +
      num(summary.supportedObservedMarkets) +
      ' · external feed ' +
      num(summary.unsupportedObservedMarkets),
    'Observed settlement coverage: <b>' +
      pct(summary.coverageRate) +
      '</b> · mismatches ' +
      num(summary.mismatches),
    '',
    '<b>Top observed markets</b>',
  ];
  observed.forEach((row) => {
    lines.push(
      '• <code>' +
        escapeHtml(row.marketId) +
        '</code> ' +
        escapeHtml((row.description || row.ruleFamily).slice(0, 42)) +
        ' · ' +
        (row.supported ? '✅' : '⚠️') +
        ' ' +
        escapeHtml(row.ruleKey),
      '   ' +
        num(row.observedLegs) +
        ' legs · ' +
        pct(row.coverageRate) +
        ' coverage · ' +
        num(row.mismatches) +
        ' mismatches · ' +
        escapeHtml(row.requires),
    );
  });
  lines.push('', 'Use <code>/markets &lt;marketId&gt;</code> for a per-market audit card.');
  return respond('Market registry', lines.join('\n'), summaryKeyboard());
}

export function formatSettlement(outputs: AuditOutputs, args: readonly string[]): BotTextResponse {
  const oracle = outputs.settlementOracle;
  const requested = (args[0] ?? '').trim();
  if (requested) {
    const entry = oracle.summary.byMarket[requested];
    if (!entry) {
      return respond(
        'Settlement market not found',
        'No settlement summary for market <code>' + escapeHtml(requested) + '</code>.',
        summaryKeyboard(),
      );
    }
    return respond(
      'Settlement oracle · market ' + requested,
      [
        'Legs: <b>' +
          num(entry.legs) +
          '</b> · covered ' +
          num(entry.covered) +
          ' (' +
          pct(entry.legs > 0 ? entry.covered / entry.legs : 0) +
          ')',
        'Matched: <b>' +
          num(entry.matched) +
          '</b> · mismatches <b>' +
          num(entry.mismatches) +
          '</b> · pushes ' +
          num(entry.pushes),
        'Skipped: ' + num(entry.skipped),
        'Skip reasons: <code>' + escapeHtml(JSON.stringify(entry.skipReasons)) + '</code>',
      ].join('\n'),
      summaryKeyboard(),
    );
  }
  const byMarket = Object.entries(oracle.summary.byMarket)
    .filter(([, value]) => value.covered > 0)
    .sort((a, b) => b[1].covered - a[1].covered)
    .slice(0, 12);
  const lines = [
    'Coverage: <b>' +
      num(oracle.summary.covered) +
      ' / ' +
      num(oracle.summary.legs) +
      '</b> (' +
      pct(oracle.summary.coverageRate) +
      ')',
    'Matched: <b>' +
      num(oracle.summary.matched) +
      '</b> · mismatches <b>' +
      num(oracle.summary.mismatches) +
      '</b> · pushes ' +
      num(oracle.summary.pushes),
    'Skipped: ' + num(oracle.summary.skipped),
    'Skip reasons: <code>' + escapeHtml(JSON.stringify(oracle.summary.skippedByReason)) + '</code>',
    '',
    '<b>Top covered markets</b>',
  ];
  byMarket.forEach(([marketId, entry]) => {
    lines.push(
      '• <code>' +
        escapeHtml(marketId) +
        '</code> — ' +
        num(entry.covered) +
        ' covered · ' +
        num(entry.mismatches) +
        ' mismatches · ' +
        num(entry.pushes) +
        ' pushes',
    );
  });
  lines.push(
    '',
    'Use <code>/settlement &lt;marketId&gt;</code> for a per-market settlement audit.',
  );
  return respond('Independent settlement oracle', lines.join('\n'), summaryKeyboard());
}
