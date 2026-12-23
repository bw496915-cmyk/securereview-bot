import { safeFileName } from '../audit/html.ts';
import type { AuditOutputs } from '../audit/report.ts';
import type { AuditWorkspace } from './audit-workspace.ts';
import { describeAutomationStatus, loadAutomationState } from './automation.ts';
import {
  type AutomationBotResponse,
  type BotContext,
  type BotTextResponse,
  helpKeyboard,
  miniappKeyboard,
  respond,
  startKeyboard,
  summaryKeyboard,
} from './bot-ui.ts';
import { BOT_BRAND, escapeHtml, money, num, pct, signedPct } from './branding.ts';
import { formatClusters, formatIssues, formatMarkets, formatSettlement } from './format-markets.ts';
import { formatClv, formatPredictions, formatReconcile, formatReplay } from './format-models.ts';
import { formatForensics, formatPatterns, formatSearch } from './format-network.ts';
import {
  formatBetlogs,
  formatLinkage,
  formatMicrostructure,
  formatPpm,
} from './format-platforms.ts';
import { formatPlayerDetail, resolvePlayerId } from './format-player.ts';
import { formatPlayers, formatSummary } from './format-summary.ts';

export function parseCallbackData(
  data: string | undefined,
): { command: string; args: string[] } | null {
  if (!data) return null;
  if (data.startsWith('cmd:')) {
    const command = data.slice(4).trim().toLowerCase();
    if (!command) return null;
    return { command, args: [] };
  }
  return null;
}

function formatHelp(): BotTextResponse {
  const lines = [
    BOT_BRAND.emoji + ' <b>' + escapeHtml(BOT_BRAND.name) + '</b>',
    escapeHtml(BOT_BRAND.tagline),
    '',
    '<b>Core</b>',
    '/start — branded home & quick actions',
    '/summary — run summary and headline metrics',
    '/status - workspace, cache, and generation status',
    '/automation - auto-grading, backtest refresh and alert monitor status',
    '/miniapp - open the Audit Mini App dashboard',
    '/refresh - rerun audit and refresh cached data',
    '/id — show Telegram chat/user IDs',
    '',
    '<b>Players & risk</b>',
    '/players [limit] — top flagged players',
    '/alerts — player alert candidates',
    '/player &lt;playerId&gt; — full dossier card',
    '/forensics [playerId] — deep forensic metrics',
    '/patterns — pattern catalog and archetypes',
    '/predictions — pattern and snapshot model backtests',
    '/search &lt;text&gt; — search players, events, markets, codes',
    '',
    '<b>Integrity & markets</b>',
    '/issues [code] — deterministic issues and rule-code breakdown',
    '/clusters — multi-issue event incident clusters',
    '/markets [marketId] — market registry / per-market audit',
    '/settlement [marketId] — independent settlement oracle',
    '/reconcile — player and summary reconciliation status',
    '/clv — CLV coverage and price-movement proxy',
    '',
    '<b>Network & cross-platform</b>',
    '/linkage [clusterId] — account linkage, clusters, shadow peers',
    '/microstructure — collar evasion, sizing, sharp execution',
    '/ppm - gsBuilder/PPM prematch audit and sharp candidates',
    '/gsbuilder - gsBuilder (props, parlays &amp; PPM) domain rollup',
    '/gslive - gsLive Live (in-play) domain rollup',
    '/betlogs — betlog telemetry, profiles, bot-delay audit',
    '/replay — chronological replay and alert lift',
    '',
    '<b>Artifacts</b>',
    '/export [filename] — list artifacts or send one as a document',
  ];
  return respond('Command guide', lines.join('\n'), helpKeyboard());
}

function formatStatus(workspace: AuditWorkspace, outputs: AuditOutputs | null): BotTextResponse {
  const info = workspace.getCacheInfo();
  const cfg = workspace.config;
  const lines = [
    '<b>Workspace</b>',
    '• Data directory: <code>' + escapeHtml(cfg.dataDir) + '</code>',
    '• Report output: <code>' + escapeHtml(cfg.outDir) + '</code>',
    '• Report window: ' +
      escapeHtml(cfg.reportFrom ? String(cfg.reportFrom) : 'auto') +
      ' → ' +
      escapeHtml(cfg.reportTo ? String(cfg.reportTo) : 'auto'),
    '• Cache TTL: ' +
      num(cfg.cacheTtlMs / 1000) +
      's · loaded ' +
      (info.loaded ? 'yes' : 'no') +
      (info.loadedAt ? ' at ' + escapeHtml(info.loadedAt) : ''),
  ];
  lines.push(
    ' Auto-grading/backtest refresh: ' +
      (cfg.autoRefreshMs > 0
        ? 'every ' + num(cfg.autoRefreshMs / 1000) + 's (on input changes)'
        : 'disabled'),
    ' Alerts: ' +
      (cfg.alertChatIds.length > 0
        ? cfg.alertChatIds.length + ' chat(s)'
        : 'no alert chats configured'),
    ' Mini App: ' +
      (cfg.miniappUrl ? '<code>' + escapeHtml(cfg.miniappUrl) + '</code>' : 'not configured'),
  );
  if (outputs) {
    lines.push(
      '',
      '<b>Current audit</b>',
      '• Generated: <code>' + escapeHtml(outputs.summary.generatedAt) + '</code>',
      '• Tickets: ' +
        num(outputs.summary.tickets) +
        ' · scored players ' +
        num(outputs.summary.scoredPlayers),
      '• Reconciliation gate: ' +
        (outputs.summary.reconciliationGatePassed ? '✅ passed' : '❌ blocked'),
      '• Settlement mismatches: ' +
        num(outputs.summary.settlementMismatches) +
        ' · deterministic issues ' +
        num(outputs.issues.length),
    );
  }
  return respond(
    'Workspace status',
    lines.join('\n'),
    summaryKeyboard(workspace.config.miniappUrl),
  );
}

export async function executeBotCommand(
  command: string,
  args: readonly string[],
  workspace: AuditWorkspace,
  context: BotContext,
): Promise<AutomationBotResponse> {
  const normalized = command.trim().toLowerCase();

  if (normalized === 'start') {
    const body = [
      'Independent, reproducible audit of <b>GSLive</b> and <b>PPM</b> betting activity.',
      '',
      '• Settlement reconstruction with independent expected outcomes',
      '• Market registry and per-market audit coverage',
      '• Player integrity scoring, exact statistics, and forensics',
      '• Account linkage, shadow networks, collar risk, and microstructure',
      '• Cross-platform PPM audit and deep betlog telemetry',
      '• Replay, prediction backtests, reconciliation, and CLV status',
      '',
      'Use the buttons below or /help for every function.',
    ].join('\n');
    return respond('Audit home', body, startKeyboard(workspace.config.miniappUrl));
  }
  if (normalized === 'help' || normalized === 'about') return formatHelp();
  if (normalized === 'miniapp' || normalized === 'app' || normalized === 'webapp') {
    const url = workspace.config.miniappUrl;
    if (!url) {
      return respond(
        'Mini App URL not configured',
        'Set <code>TELEGRAM_MINIAPP_URL</code> (or <code>MINIAPP_URL</code>) in <code>.env</code>, then run <code>bun run bot:configure</code>.',
        startKeyboard(workspace.config.miniappUrl),
      );
    }
    return respond(
      'Audit Mini App',
      'Open the interactive audit dashboard:\n<code>' + escapeHtml(url) + '</code>',
      miniappKeyboard(url),
    );
  }
  if (normalized === 'automation' || normalized === 'monitor') {
    const state = await loadAutomationState(workspace.config.outDir);
    const info = describeAutomationStatus(workspace.config, state, null);
    const lines = [
      '<b>Automated grading &amp; backtesting</b>',
      ' Status: ' + (info.enabled ? 'enabled' : 'disabled'),
      ' Input check interval: ' + (info.enabled ? num(info.intervalMs / 1000) + 's' : 'off'),
      ' Last automatic run: ' +
        (info.lastRunAt ? '<code>' + escapeHtml(info.lastRunAt) + '</code>' : 'not yet'),
      ' Last snapshot: ' +
        (info.lastSnapshotAt ? '<code>' + escapeHtml(info.lastSnapshotAt) + '</code>' : 'none'),
      ' Alert chats: ' + info.alertChatCount,
      ' Mini App: ' + (info.miniappConfigured ? 'configured' : 'not configured'),
      '',
      'When input files change, the bot reruns the audit (settlement grading, reconciliation and backtest models), rewrites reports, and alerts configured chats about new issues.',
    ];
    return respond(
      'Automation status',
      lines.join('\n'),
      summaryKeyboard(workspace.config.miniappUrl),
    );
  }
  if (normalized === 'id' || normalized === 'whoami') {
    return respond(
      'Telegram context',
      'Chat ID: <code>' +
        context.chatId +
        '</code>\nUser ID: <code>' +
        context.userId +
        '</code>\nUsername: ' +
        escapeHtml(context.username ? '@' + context.username : '—'),
      startKeyboard(),
    );
  }
  if (normalized === 'export' || normalized === 'files') {
    const requested = (args[0] ?? '').trim();
    if (!requested) {
      const files = await workspace.listFiles();
      const lines = [
        'Available report artifacts in <code>' + escapeHtml(workspace.config.outDir) + '</code>:',
        '',
        files
          .slice(0, 80)
          .map((file) => '• <code>' + escapeHtml(file) + '</code>')
          .join('\n') || '• none',
        files.length > 80 ? '\n… and ' + (files.length - 80) + ' more files.' : '',
        '',
        'Send one with <code>/export &lt;filename&gt;</code>.',
      ];
      return respond('Report artifacts', lines.join('\n'), summaryKeyboard());
    }
    const info = await workspace.artifactInfo(requested);
    if (!info) {
      return respond(
        'Artifact not found',
        'No report file matched <code>' +
          escapeHtml(requested) +
          '</code>. Use <code>/export</code> to list files.',
        summaryKeyboard(),
      );
    }
    return {
      kind: 'document',
      filePath: info.path,
      caption:
        BOT_BRAND.emoji +
        ' <b>' +
        escapeHtml(BOT_BRAND.name) +
        '</b>\n<code>' +
        escapeHtml(requested) +
        '</code> · ' +
        num(info.size / 1024, 1) +
        ' KB',
    };
  }
  if (normalized === 'refresh' || normalized === 'runaudit') {
    const outputs = await workspace.refresh(true);
    const s = outputs.summary;
    const body = [
      'Audit refreshed and report artifacts rewritten.',
      '',
      '• Tickets: <b>' +
        num(s.tickets) +
        '</b> · settled ' +
        num(s.settledTickets) +
        ' · scored ' +
        num(s.scoredTickets),
      '• Players: ' +
        num(s.scoredPlayers) +
        ' · alerts ' +
        num(s.playerAlerts) +
        ' · issues ' +
        num(outputs.issues.length),
      '• Settlement: ' +
        num(s.settlementCovered) +
        ' / ' +
        num(s.settlementLegs) +
        ' (' +
        pct(s.settlementCoverageRate) +
        ') · mismatches ' +
        num(s.settlementMismatches),
      '• Reconciliation gate: ' + (s.reconciliationGatePassed ? '✅ passed' : '❌ blocked'),
      '• Generated: <code>' + escapeHtml(s.generatedAt) + '</code>',
    ].join('\n');
    return respond('Refresh complete', body, summaryKeyboard());
  }

  const outputs = await workspace.getOutputs();
  switch (normalized) {
    case 'summary':
    case 'report':
      return formatSummary(outputs);
    case 'players':
    case 'top':
      return formatPlayers(outputs, args);
    case 'alerts': {
      const filtered: AuditOutputs = {
        ...outputs,
        playerScores: outputs.playerScores.filter((row) => row.severity !== 'none'),
      };
      return formatPlayers(filtered, args.length ? args : ['20']);
    }
    case 'player': {
      const needle = args.join(' ').trim();
      if (!needle)
        return respond(
          'Player lookup',
          'Use <code>/player &lt;playerId&gt;</code> or <code>/search &lt;text&gt;</code>.',
          summaryKeyboard(),
        );
      const playerId = resolvePlayerId(outputs, needle);
      if (!playerId)
        return respond(
          'Player not found',
          'No player matched <code>' +
            escapeHtml(needle) +
            '</code>. Try <code>/search ' +
            escapeHtml(needle) +
            '</code>.',
          summaryKeyboard(),
        );
      return formatPlayerDetail(outputs, playerId);
    }
    case 'issues':
      return formatIssues(outputs, args);
    case 'clusters':
      return formatClusters(outputs);
    case 'markets':
    case 'registry':
      return formatMarkets(outputs, args);
    case 'settlement':
    case 'oracle':
      return formatSettlement(outputs, args);
    case 'reconcile':
    case 'recon':
      return formatReconcile(outputs);
    case 'clv':
      return formatClv(outputs);
    case 'replay':
      return formatReplay(outputs);
    case 'predictions':
    case 'prediction':
    case 'predict':
      return formatPredictions(outputs);
    case 'forensics':
      return formatForensics(outputs, args);
    case 'patterns':
      return formatPatterns(outputs);
    case 'linkage':
    case 'rings':
    case 'chains':
      return formatLinkage(outputs, args);
    case 'microstructure':
    case 'micro':
      return formatMicrostructure(outputs);
    case 'gsbuilder':
    case 'builder':
    case 'ppm':
    case 'ev':
    case 'pricing':
      return formatPpm(outputs);
    case 'gslive':
    case 'live': {
      const d = outputs.summary.domains?.gslive;
      if (!d) return formatSummary(outputs);
      const body = [
        'Domain: <b>' + escapeHtml(d.label) + ' Live (In-Play)</b>',
        'Manager Tools: <code>' + escapeHtml(d.managerToolsOrigin) + '</code>',
        'Tickets: <b>' +
          num(d.tickets) +
          '</b> · settled ' +
          num(d.settledTickets) +
          ' · scored ' +
          num(d.scoredTickets),
        'Players: <b>' +
          num(d.scoredPlayers) +
          '</b> · alerts ' +
          num(d.playerAlerts) +
          ' · dossiers ' +
          num(d.dossierCount),
        'Issues: ' +
          num(d.deterministicIssues) +
          ' · pricing exceptions ' +
          num(d.pricingExceptions) +
          ' · linkage clusters ' +
          num(d.linkageClusters),
        'Settlement: ' +
          pct(d.settlementCoverageRate) +
          ' coverage · ' +
          num(d.settlementMismatches) +
          ' mismatches',
      ].join('\n');
      return respond('gsLive Live domain', body, summaryKeyboard(workspace.config.miniappUrl));
    }
    case 'betlogs':
    case 'betlog':
      return formatBetlogs(outputs);
    case 'actions': {
      const queue = outputs.betlogMetaReport?.traderActions ?? [];
      const flt = (args[0] ?? '').trim().toLowerCase();
      const rows = flt
        ? queue.filter(
            (r) =>
              r.urgency.toLowerCase() === flt ||
              r.targetId.toLowerCase().includes(flt) ||
              r.linkedAccounts.toLowerCase().includes(flt),
          )
        : queue;
      const lines = [
        'Targets: <b>' +
          num(queue.length) +
          '</b> · showing <b>' +
          num(Math.min(12, rows.length)) +
          '</b>',
        '',
      ];
      rows.slice(0, 12).forEach((r) => {
        lines.push(
          '• <b>#' +
            num(r.priorityRank) +
            ' [' +
            escapeHtml(r.urgency.toUpperCase()) +
            '] <code>' +
            escapeHtml(r.targetId) +
            '</code></b> (' +
            escapeHtml(r.agent) +
            ') — ' +
            money(r.combinedProfit, true),
          '  cur ' +
            money(r.currentCollar) +
            '/' +
            num(r.currentDelaySec) +
            's → <b>' +
            escapeHtml(r.recommendedCollar) +
            '</b> · <b>' +
            escapeHtml(r.recommendedDelaySec) +
            '</b>',
        );
      });
      return respond('Trader remediation queue', lines.join('\n'), summaryKeyboard());
    }
    case 'asymmetry':
    case 'asymmetries': {
      const rows = outputs.betlogMetaReport?.asymmetries ?? [];
      const lines = ['Cross-platform asymmetries: <b>' + num(rows.length) + '</b>', ''];
      rows.slice(0, 12).forEach((r) => {
        lines.push(
          '• <code>' +
            escapeHtml(r.playerId) +
            '</code> (' +
            escapeHtml(r.agent) +
            ') [<code>' +
            escapeHtml(r.asymmetryKind) +
            '</code>] — ' +
            money(r.combinedProfit, true),
          '  gsLive <code>' +
            escapeHtml(r.gsliveProfile || '—') +
            '</code> (' +
            num(r.gsliveMaxDelaySec) +
            's) ↔ PPM <code>' +
            escapeHtml(r.ppmProfile || '—') +
            '</code> (' +
            num(r.ppmLegs) +
            'L)',
        );
      });
      return respond('Cross-platform profile asymmetries', lines.join('\n'), summaryKeyboard());
    }
    case 'agents':
    case 'agent': {
      const needle = (args[0] ?? '').trim().toUpperCase();
      const rows = needle
        ? outputs.agentSummary.filter((a) => a.agent.toUpperCase().includes(needle))
        : outputs.agentSummary.filter((a) => a.flaggedPlayers > 0);
      const lines = ['Agents matched: <b>' + num(rows.length) + '</b>', ''];
      rows.slice(0, 14).forEach((a) => {
        lines.push(
          '• <code>' +
            escapeHtml(a.agent) +
            '</code> — ' +
            num(a.flaggedPlayers) +
            ' flagged / ' +
            num(a.players) +
            ' players · profit ' +
            money(a.profit, true) +
            ' (' +
            signedPct(a.roi) +
            ') · top <code>' +
            escapeHtml(a.topFlaggedPlayer || '—') +
            '</code>',
        );
      });
      return respond('Agent rollup', lines.join('\n'), summaryKeyboard());
    }
    case 'dossier': {
      const needle = (args[0] ?? '').trim();
      if (!needle) {
        return respond(
          'Player HTML dossier',
          'Usage: <code>/dossier &lt;playerId&gt;</code>',
          summaryKeyboard(),
        );
      }
      const resolvedId = resolvePlayerId(outputs, needle) ?? needle.toUpperCase();
      const safe = safeFileName(resolvedId) + '.html';
      const gsInfo = await workspace.artifactInfo('dossiers/' + safe).catch(() => null);
      if (gsInfo) {
        return {
          kind: 'document',
          filePath: gsInfo.path,
          caption: BOT_BRAND.emoji + ' <b>gsLive Dossier · ' + escapeHtml(resolvedId) + '</b>',
        };
      }
      return formatPlayerDetail(outputs, resolvedId);
    }
    case 'collect': {
      const focus =
        args.length > 0
          ? args.map((x) => x.toUpperCase())
          : ['EMM102', 'GOLF74630', 'CH2817', 'BREN1023', 'RILYYOR569', 'G440'];
      const snippet =
        'await window.gsliveCollectPlayerDeep({ partnerId: 118, playerIds: ' +
        JSON.stringify(focus) +
        ', days: 30, maxLogBets: 500 });';
      return respond(
        'Manager Tools Deep Collector',
        'Paste <code>scripts/gslive-collect.browser.js</code> in Manager Tools DevTools Console, then run:\n<pre>' +
          escapeHtml(snippet) +
          '</pre>',
        summaryKeyboard(),
      );
    }
    case 'search':
      return formatSearch(outputs, args);
    case 'status':
      return formatStatus(workspace, outputs);
    default:
      return respond(
        'Unknown command',
        'Unknown command <code>/' +
          escapeHtml(normalized) +
          '</code>. Use /help to see every available audit function.',
        helpKeyboard(),
      );
  }
}
