import { AUDIT_DOMAIN_ADAPTER_LIST, AUDIT_DOMAINS } from '../audit/domains.ts';
import {
  FANTASY402_MANUAL_METADATA,
  getFantasy402RemediationForRules,
} from '../audit/fantasy402-manual.ts';
import { escapeHtmlBasic as esc, toFiniteNumber as num } from '../core/coerce.ts';
import { formatMoney as money, formatPct as pct } from '../core/format-math.ts';
import { mcpCatalog } from '../mcp/registry.ts';
import type { BotResponse, BotRouteContext, InlineButton } from './bot-types.ts';
import type { AuditBotStore } from './store.ts';

function isHttpsUrl(url?: string): url is string {
  return Boolean(url && url.startsWith('https://'));
}

function miniAppLink(ctx: BotRouteContext, query: string): string {
  const base = (ctx.miniAppUrl ?? '').replace(/\/+$/, '');
  const params = new URLSearchParams(query);
  if (ctx.miniAppApiKey) params.set('api_key', ctx.miniAppApiKey);
  return `${base}/?${params.toString()}`;
}

function sevIcon(sev: string): string {
  const s = sev.toLowerCase();
  if (s === 'high' || s === 'critical') return '🔴';
  if (s === 'medium') return '🟠';
  if (s === 'low') return '🟡';
  if (s === 'watch') return '🔵';
  return '⚪';
}

function writerIcon(writer: string): string {
  if (writer === 'gslive') return '🟢';
  if (writer === 'gsbuilder') return '🟣';
  if (writer === 'alert') return '🚨';
  if (writer === 'blocked') return '🚫';
  if (writer === 'internet') return '🌐';
  return '▫️';
}

function ageLabel(iso: string | null | undefined): string {
  if (!iso) return 'unknown';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'unknown';
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

function otherDomainButtons(excludeId: string): InlineButton[] {
  return AUDIT_DOMAIN_ADAPTER_LIST.filter((a) => a.spec.id !== excludeId).map((a) => ({
    text: `${a.spec.emoji} ${a.spec.label}`,
    callback_data: 'cmd:' + (a.bot.commandAliases[0] ?? a.spec.id),
  }));
}

function f402BackRow(ctx: BotRouteContext): InlineButton[][] {
  const rows: InlineButton[][] = [];
  if (isHttpsUrl(ctx.miniAppUrl)) {
    rows.push([
      {
        text: '📱 Open Fantasy402 in Mini App',
        web_app: { url: miniAppLink(ctx, 'domain=fantasy402&tab=overview') },
      },
    ]);
  }
  rows.push([
    { text: '⬅️ Fantasy402 Overview', callback_data: 'cmd:fantasy402' },
    { text: '🕸 Cross-Domain', callback_data: 'cmd:crossdomain' },
    { text: '🔗 fantasy402.com ↗', url: AUDIT_DOMAINS.fantasy402.managerToolsUrl },
  ]);
  rows.push(otherDomainButtons('fantasy402'));
  return rows;
}

export function handleF402Overview(store: AuditBotStore, ctx: BotRouteContext = {}): BotResponse {
  const s = store.fantasy402Summary;
  const c = store.crossDomainSummary;
  const hasData = num(s.wagers) > 0 || num(s.customers) > 0;
  const wagers = num(s.wagers);
  const counted = num(s.countedWagers);
  const openRisk = num(s.openRisk);
  const exclRisk = num(s.excludedRisk);
  const asOf = typeof s.asOf === 'string' ? s.asOf : (c?.asOf ?? null);

  const lines = [
    '🔵 <b>Fantasy402 (Buckeye PPH) Domain</b>',
    '',
    hasData
      ? `• Origin: <code>${AUDIT_DOMAINS.fantasy402.managerToolsOrigin}</code> · Observed: <code>${esc(asOf ?? 'n/a')}</code> (${esc(ageLabel(asOf))})`
      : `• Origin: <code>${AUDIT_DOMAINS.fantasy402.managerToolsOrigin}</code> · No live bundle loaded yet — tap <b>🔄 Refresh Live</b> or run the bundle pull.`,
    `• Open book risk (counted): <b>${money(openRisk)}</b> on <b>${counted.toLocaleString('en-US')}</b> wagers · Total ticker rows: <b>${wagers.toLocaleString('en-US')}</b>`,
    `• Excluded (alert/blocked): <b>${num(s.excludedWagers)}</b> wagers · ${money(exclRisk)} risk · To-win (counted): ${money(num(s.openToWin))}`,
    `• Customers: <b>${num(s.customers).toLocaleString('en-US')}</b> · Agents: <b>${num(s.agents)}</b> · Legs: ${num(s.legs).toLocaleString('en-US')} (live ${num(s.liveWagers)} / pregame ${num(s.pregameWagers)})`,
    `• Customer-targeted flags on <b>${num(s.flaggedCustomers)}</b> customers (${num(s.highSeverityFlags)} high-sev${num(s.contextOnlyFlagCustomers) > 0 ? ', +' + num(s.contextOnlyFlagCustomers) + ' market-velocity context-only' : ''}) · Risk-weighted volume ≠ stake (normal math): ${num(s.volumeMismatches)}`,
    '',
    '<b>🕸 Cross-Domain Overlap &amp; Flow</b>',
    `• Shared with gsLive: <b>${num(s.overlapGsLive)}</b> · Shared with gsBuilder: <b>${num(s.overlapGsBuilder)}</b> · <b>3-way overlap: ${num(s.overlapPlayers)}</b>`,
    `• Cross-domain flagged (F402 customer flags ∩ gsLive/PPM low–high flags): <b>${num(s.crossDomainFlaggedPlayers)}</b>`,
    `• Writer bridge into F402: 🟢 gsLive <b>${num(s.gsliveWriterWagers)}</b> tickets · 🟣 gsBuilder <b>${num(s.gsbuilderWriterWagers)}</b> tickets (${money(num(s.crossWriterRisk))} cross-writer risk)`,
    '',
    '<b>📡 Bridge, Gates &amp; Pending Liability</b>',
    `• Bridge jobs: <b>${num(s.bridgeJobsOk)}/${num(s.bridgeJobsTotal)}</b> ok · Gates: <b>${num(s.gatesPass)}</b> pass / <b>${num(s.gatesFail)}</b> fail (${num(s.gatesSkipped)} skipped)`,
    `• R2 pipeline feeds fresh: <b>${num(s.r2Fresh)}/${num(s.r2Total)}</b> · Pending liability: <b>${money(num(s.pendingRisk))}</b> (${num(s.pendingWagers)} wagers)`,
    '',
    `Sub-views: <code>${esc('/fantasy402 wagers|flags|pending|links|bridge')}</code> (alias <code>/f402</code>)`,
  ];

  const kb: InlineButton[][] = [];
  if (isHttpsUrl(ctx.miniAppUrl)) {
    kb.push([
      {
        text: '📱 Open Fantasy402 in Mini App',
        web_app: { url: miniAppLink(ctx, 'domain=fantasy402&tab=overview') },
      },
    ]);
  }
  kb.push(
    [
      { text: '🎟 Open Wagers', callback_data: 'f402:wagers' },
      { text: '⚠️ Rule Flags', callback_data: 'f402:flags' },
      { text: '💰 Pending', callback_data: 'f402:pending' },
    ],
    [
      { text: '🕸 Cross-Domain Links', callback_data: 'f402:links' },
      { text: '📡 Bridge & R2', callback_data: 'f402:bridge' },
      { text: '🌐 Infra Audit', callback_data: 'crossdomain:infra' },
    ],
    [
      { text: '🔄 Refresh Live', callback_data: 'f402:refresh' },
      { text: '📥 Flags CSV', callback_data: 'export:fantasy402-flags' },
      { text: '📥 Wagers CSV', callback_data: 'export:fantasy402-wagers' },
    ],
    otherDomainButtons('fantasy402'),
  );
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

function handleF402Wagers(store: AuditBotStore, arg: string, ctx: BotRouteContext): BotResponse {
  const f = arg.trim().toLowerCase();
  const playerHasFlags = (pid: string): boolean =>
    num(store.fantasy402PlayerById.get(pid.toUpperCase())?.flagsCount) > 0;
  const playerInOther = (pid: string): boolean => {
    const u = pid.toUpperCase();
    return store.gsPlayerById.has(u) || store.ppmPlayerById.has(u);
  };

  const filtered = store.fantasy402Wagers.filter((w) => {
    if (!f || f === 'all') return true;
    if (f === 'gslive') return w.writer === 'gslive';
    if (f === 'gsbuilder') return w.writer === 'gsbuilder';
    if (f === 'internet') return w.writer === 'internet';
    if (f === 'alert') return w.writer === 'alert' || w.writer === 'blocked';
    if (f === 'flagged') return playerHasFlags(w.playerId ?? '');
    if (f === 'overlap' || f === 'cross') return playerInOther(w.playerId ?? '');
    const hay = `${w.playerId} ${w.agent} ${w.summary} ${w.wagerNumber}`.toLowerCase();
    return hay.includes(f);
  });

  const lines = [
    `🎟 <b>Fantasy402 Live Ticker Wagers${f && f !== 'all' ? ' (' + esc(f) + ')' : ''}</b> — ${filtered.length} / ${store.fantasy402Wagers.length}`,
    '<i>Amounts in dollars (normalized from cents). Shows top 15 by open risk.</i>',
    '',
  ];
  const sorted = [...filtered].sort((a, b) => num(b.risk) - num(a.risk));
  for (const w of sorted.slice(0, 15)) {
    const pid = w.playerId ?? '';
    const badges = [
      store.gsPlayerById.has(pid.toUpperCase()) ? 'gsLive' : '',
      store.ppmPlayerById.has(pid.toUpperCase()) ? 'PPM' : '',
    ].filter(Boolean);
    const time = (w.insertedAt ?? '').slice(11, 19);
    lines.push(
      `${writerIcon(w.writer ?? '')} <b>${money(num(w.risk))}</b> (to win ${money(num(w.toWin))}) · <code>${esc(pid)}</code>${badges.length ? ' [' + badges.join('+') + ']' : ''} · <code>${esc(w.writer)}</code>`,
      `   ${esc(w.sport || w.wagerType)} · ${esc((w.summary ?? '').slice(0, 64))}${time ? ' · ' + esc(time) : ''}`,
    );
  }
  if (filtered.length === 0) {
    lines.push(
      '<i>No live ticker wagers matched this filter. Tap 🔄 Refresh Live if data is empty.</i>',
    );
  }

  const playerButtons: InlineButton[] = [];
  const seenIds = new Set<string>();
  for (const w of sorted) {
    const id = (w.playerId ?? '').toUpperCase();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    playerButtons.push({ text: '🔎 ' + id, callback_data: 'player:' + id });
    if (playerButtons.length >= 6) break;
  }

  const kb: InlineButton[][] = [];
  for (let i = 0; i < playerButtons.length; i += 3) {
    kb.push(playerButtons.slice(i, i + 3));
  }
  kb.push(
    [
      { text: 'All', callback_data: 'f402:wagers all' },
      { text: '🟢 gsLive Writer', callback_data: 'f402:wagers gslive' },
      { text: '🟣 gsBuilder Writer', callback_data: 'f402:wagers gsbuilder' },
    ],
    [
      { text: '🕸 Cross Overlap', callback_data: 'f402:wagers overlap' },
      { text: '🚩 Flagged Accts', callback_data: 'f402:wagers flagged' },
      { text: '🚨 Alert Writer', callback_data: 'f402:wagers alert' },
    ],
    ...f402BackRow(ctx),
  );
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

function handleF402Flags(store: AuditBotStore, arg: string, ctx: BotRouteContext): BotResponse {
  const f = arg.trim().toLowerCase();
  const byRule = new Map<string, number>();
  for (const r of store.fantasy402Flags) {
    const code = r.code || r.rule || 'UNKNOWN';
    byRule.set(code, (byRule.get(code) ?? 0) + 1);
  }
  const topRules = [...byRule.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const filtered = store.fantasy402Flags.filter((r) => {
    if (!f || f === 'all') return true;
    return (
      (r.code ?? '').toLowerCase().includes(f) ||
      (r.rule ?? '').toLowerCase().includes(f) ||
      (r.playerIds ?? '').toLowerCase().includes(f) ||
      (r.agent ?? '').toLowerCase().includes(f) ||
      (r.message ?? '').toLowerCase().includes(f)
    );
  });

  const lines = [
    `⚠️ <b>Fantasy402 Rule Flags${f && f !== 'all' ? ' (' + esc(f) + ')' : ''}</b> — ${filtered.length} / ${store.fantasy402Flags.length}`,
  ];
  if (topRules.length) {
    lines.push(
      'Rule mix: ' + topRules.map(([k, n]) => `<code>${esc(k)}</code>×<b>${n}</b>`).join(' · '),
    );
  }
  lines.push('');
  for (const r of filtered.slice(0, 16)) {
    const players = (r.playerIds ?? '').split(';').filter(Boolean);
    const pLabel =
      players
        .slice(0, 3)
        .map((p) => '<code>' + esc(p) + '</code>')
        .join(', ') + (players.length > 3 ? ` +${players.length - 3}` : '');
    const crossTag =
      num(r.crossDomainFlagged) > 0
        ? ` · ⚠️ <b>${esc(r.crossDomainFlagged)}</b> flagged on gsLive/PPM`
        : '';
    lines.push(
      `${sevIcon(r.severity ?? 'watch')} <code>${esc(r.rule)}</code>${crossTag}`,
      `   ${pLabel || '<i>unresolved</i>'} (${esc(r.agent || '—')}) — ${esc((r.message ?? '').slice(0, 95))}`,
    );
  }
  if (filtered.length === 0) {
    lines.push('<i>No fantasy402 rule flags matched this filter.</i>');
  }

  const flagRemediations = getFantasy402RemediationForRules(filtered.map((r) => r.rule ?? ''));
  if (flagRemediations.length > 0) {
    lines.push('', `<b>🛠 Fantasy402 Controls (v${FANTASY402_MANUAL_METADATA.softwareVersion})</b>`);
    for (const r of flagRemediations.slice(0, 3)) {
      lines.push(`• ${esc(r.controlPaths.slice(0, 2).join(' · '))} <i>(${esc(r.manualRef)})</i>`);
    }
  }

  const topPlayerIds: string[] = [];
  for (const r of filtered) {
    for (const p of (r.playerIds ?? '').split(';')) {
      const u = p.trim().toUpperCase();
      if (u && !topPlayerIds.includes(u)) topPlayerIds.push(u);
      if (topPlayerIds.length >= 6) break;
    }
    if (topPlayerIds.length >= 6) break;
  }

  const kb: InlineButton[][] = [];
  for (let i = 0; i < topPlayerIds.length; i += 3) {
    kb.push(
      topPlayerIds
        .slice(i, i + 3)
        .map((id) => ({ text: '🔎 ' + id, callback_data: 'player:' + id })),
    );
  }
  kb.push(
    [
      { text: 'Opposite Sides', callback_data: 'f402:flags opposite_sides' },
      { text: 'Clone Bet', callback_data: 'f402:flags clone_bet' },
      { text: 'Batch Replay', callback_data: 'f402:flags batch_replay' },
    ],
    [
      { text: 'Velocity', callback_data: 'f402:flags velocity' },
      { text: '🌐 All', callback_data: 'f402:flags all' },
      { text: '📥 Flags CSV', callback_data: 'export:fantasy402-flags' },
    ],
    ...f402BackRow(ctx),
  );
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

function handleF402Pending(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const s = store.fantasy402Summary;
  const p = store.crossDomainSummary?.pending;
  const lines = [
    '💰 <b>Fantasy402 Pending Liability</b>',
    '',
    `• Pending wagers/tickets: <b>${num(p?.wagers ?? s.pendingWagers).toLocaleString('en-US')}</b>`,
    `• Open stake risk: <b>${money(num(p?.risk ?? s.pendingRisk))}</b> · To-win liability: <b>${money(num(p?.toWin ?? s.pendingToWin))}</b>`,
    '',
    '<b>Top Pending Sport Buckets</b>',
    `• ${esc(p?.sportsText || 'No pending sport breakdown in snapshot')}`,
    '',
    '<b>Top Agent Buckets</b>',
    `• ${esc(p?.topAgentsText || 'No pending agent breakdown in snapshot')}`,
    '',
    '<i>Note: pending /api/live-bets liability covers open bets; alert/blocked ticker rows are excluded from book risk.</i>',
  ];
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔄 Refresh Live', callback_data: 'f402:refresh' },
          { text: '🎟 Open Wagers', callback_data: 'f402:wagers' },
          { text: '🔗 fantasy402.com ↗', url: AUDIT_DOMAINS.fantasy402.managerToolsUrl },
        ],
        ...f402BackRow(ctx),
      ],
    },
  };
}

function handleF402Links(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const c = store.crossDomainSummary;
  const s = store.fantasy402Summary;
  const wf = c?.writerFlow;
  const lines = [
    '🕸 <b>Fantasy402 Cross-Domain Connections</b>',
    '',
    '<b>Account Overlap Matrix</b>',
    `• fantasy402 ∩ gsLive: <b>${num(s.overlapGsLive)}</b> of ${num(s.customers)} customers`,
    `• fantasy402 ∩ gsBuilder: <b>${num(s.overlapGsBuilder)}</b> customers`,
    `• <b>3-way (fantasy402 ∩ gsLive ∩ gsBuilder): ${num(s.overlapPlayers)}</b>`,
    `• gsLive ∩ gsBuilder (all players): <b>${num(c?.overlap.gsLiveWithGsBuilder)}</b>`,
    '',
    '<b>Writer &amp; WebLog Bridge Flow</b>',
    `• 🟢 gsLive writer: <b>${num(wf?.gsliveWagers ?? s.gsliveWriterWagers)}</b> tickets · ${money(num(wf?.gsliveRisk))}`,
    `• 🟣 gsBuilder writer: <b>${num(wf?.gsbuilderWagers ?? s.gsbuilderWriterWagers)}</b> tickets · ${money(num(wf?.gsbuilderRisk))}`,
    `• 🌐 Internet writer: ${num(wf?.internetWagers ?? s.internetWriterWagers)} · 🚨 Alert: ${num(wf?.alertWagers)} · 🚫 Blocked: ${num(wf?.blockedWagers)}`,
  ];
  if (c) {
    lines.push(
      '',
      '<b>🚨 Top Cross-Domain Flagged Accounts</b> (' +
        c.flags.crossDomainFlaggedCustomers +
        ' total)',
    );
    for (const p of c.flags.topCrossDomainFlagged.slice(0, 10)) {
      lines.push(
        `• <code>${esc(p.playerId)}</code> (${esc(p.agent)}) — F402 flags <code>${esc(p.flagRules)}</code> · gsLive ${esc(p.gsLiveSeverity)} / PPM ${esc(p.gsBuilderSeverity)} · F402 open risk ${money(p.openRisk)}`,
      );
    }
    if (c.agents.topShared.length > 0) {
      lines.push(
        '',
        '<b>Shared Agents Sample</b>',
        `<code>${esc(c.agents.topShared.slice(0, 12).join(', '))}</code>`,
      );
    }
  }

  const ids = (c?.flags.topCrossDomainFlagged ?? []).slice(0, 6).map((p) => p.playerId);
  const kb: InlineButton[][] = [];
  for (let i = 0; i < ids.length; i += 3) {
    kb.push(ids.slice(i, i + 3).map((id) => ({ text: '🔎 ' + id, callback_data: 'player:' + id })));
  }
  kb.push(
    [
      { text: '🌐 Full Cross-Domain Audit', callback_data: 'cmd:crossdomain' },
      { text: '📥 Connections CSV', callback_data: 'export:cross-domain-connections' },
    ],
    ...f402BackRow(ctx),
  );
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

function handleF402Bridge(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const c = store.crossDomainSummary;
  const b = c?.bridge;
  const s = store.fantasy402Summary;
  const w = c?.weblog;
  const lines = [
    '📡 <b>Fantasy402 Bridge, Gates &amp; R2 Pipeline Health</b>',
    '',
    `• Jobs: <b>${b?.jobsOk ?? num(s.bridgeJobsOk)}/${b?.jobsTotal ?? num(s.bridgeJobsTotal)}</b> passing${b?.failingJobs ? ' · ❌ failing: <code>' + esc(b.failingJobs) + '</code>' : ''}`,
    `• Gates: <b>${b?.gatesPass ?? num(s.gatesPass)}</b> pass · <b>${b?.gatesFail ?? num(s.gatesFail)}</b> fail · ${b?.gatesSkipped ?? 0} skipped (${pct(b?.gatePassRate ?? 0)})`,
  ];
  if (b?.failedGates) lines.push(`  ❌ Failed gates: <code>${esc(b.failedGates)}</code>`);
  if (b?.jobsText) lines.push(`<i>${esc(b.jobsText)}</i>`);
  lines.push('', '<b>R2 Pipeline SLA Feeds</b>');
  if (b?.r2Feeds.length) {
    for (const r of b.r2Feeds) {
      const icon = r.state === 'fresh' && !r.stale ? '✅' : '⚠️';
      lines.push(
        `• ${icon} <code>${esc(r.key)}</code> — <b>${esc(r.state)}</b> (${r.ageSeconds}s) · ${esc(r.reason)}`,
      );
    }
  } else {
    lines.push('<i>No R2 pipeline feed telemetry loaded yet.</i>');
  }
  if (w) {
    lines.push(
      '',
      '<b>WebLog Behavioral Signals</b>',
      `• Line shoppers: <b>${num(w.lineShoppers)}</b> · Cross-office beards: <b>${num(w.crossOfficeBeards)}</b> · Bot ring accounts: <b>${num(w.botRingAccounts)}</b>`,
      `• Execution snipers: <b>${num(w.executionSnipers)}</b> · Sniper twins: <b>${num(w.sniperTwins)}</b>`,
    );
  }

  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔄 Refresh Live', callback_data: 'f402:refresh' },
          { text: '🕸 Cross-Domain', callback_data: 'cmd:crossdomain' },
          { text: '🔌 MCP Ops', callback_data: 'cmd:mcp' },
        ],
        ...f402BackRow(ctx),
      ],
    },
  };
}

export function handleFantasy402Command(
  store: AuditBotStore,
  arg: string,
  ctx: BotRouteContext = {},
): BotResponse {
  const trimmed = arg.trim();
  const spaceIdx = trimmed.search(/\s/);
  const sub = (spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed).toLowerCase();
  const subArg = spaceIdx >= 0 ? trimmed.slice(spaceIdx + 1).trim() : '';
  if (sub === 'wagers' || sub === 'tickets' || sub === 'bets') {
    return handleF402Wagers(store, subArg, ctx);
  }
  if (sub === 'flags' || sub === 'alerts' || sub === 'issues') {
    return handleF402Flags(store, subArg, ctx);
  }
  if (sub === 'pending' || sub === 'liability') return handleF402Pending(store, ctx);
  if (sub === 'links' || sub === 'overlap' || sub === 'connections')
    return handleF402Links(store, ctx);
  if (sub === 'bridge' || sub === 'pipeline' || sub === 'health' || sub === 'r2') {
    return handleF402Bridge(store, ctx);
  }
  if (sub === 'refresh' || sub === 'pull' || sub === 'reload') {
    return {
      parseMode: 'HTML',
      text: '🔄 Pulling live Fantasy402 ticker, pending liability &amp; KPI bridge telemetry from the bridge…',
      triggerFantasy402Refresh: true,
    };
  }
  return handleF402Overview(store, ctx);
}

export function formatCrossDomainOverview(
  store: AuditBotStore,
  arg: string,
  ctx: BotRouteContext = {},
): BotResponse {
  const sub = arg.trim().toLowerCase().split(/\s+/)[0] ?? '';
  if (sub === 'infra' || sub === 'cloudflare' || sub === 'cf' || sub === 'infrastructure') {
    return formatInfraConnectionAudit(store, ctx);
  }

  const c = store.crossDomainSummary;
  const f402Players = store.fantasy402Players.length;
  const lines = [
    '🕸 <b>Cross-Domain Audit &amp; Connections (gsLive · gsBuilder · Fantasy402)</b>',
    '',
  ];

  if (c) {
    const o = c.overlap;
    lines.push(
      '<b>👥 Account Overlap Matrix</b>',
      `• 🟢 gsLive ↔ 🟣 gsBuilder: <b>${o.gsLiveWithGsBuilder.toLocaleString('en-US')}</b> shared accounts (of ${o.gsLiveCustomers.toLocaleString('en-US')} gsLive / ${o.gsBuilderCustomers.toLocaleString('en-US')} gsBuilder)`,
      `• 🔵 fantasy402 ↔ 🟢 gsLive: <b>${o.f402WithGsLive}</b> / ${o.f402Customers} · 🔵 fantasy402 ↔ 🟣 gsBuilder: <b>${o.f402WithGsBuilder}</b>`,
      `• <b>🔵 3-way overlap: ${o.threeWay}</b> accounts · F402-only (no gsLive/PPM presence): ${o.f402Only}`,
      `• Union of all scored/active accounts: <b>${o.unionPlayers.toLocaleString('en-US')}</b> · Active in ≥2 domains: <b>${o.multiDomainPlayers.toLocaleString('en-US')}</b>`,
      '',
      '<b>🚨 Cross-Domain Flagged Accounts</b>',
      `• Flagged on Fantasy402 AND gsLive/gsBuilder (low–high): <b>${c.flags.crossDomainFlaggedCustomers}</b> (of ${c.flags.flaggedCustomers} F402 customer-flagged accounts; +${c.flags.contextOnlyFlagCustomers ?? 0} market-velocity context-only)`,
    );
    for (const p of c.flags.topCrossDomainFlagged.slice(0, 8)) {
      lines.push(
        `• <code>${esc(p.playerId)}</code> (${esc(p.agent)}) — F402 <code>${esc(p.flagRules)}</code> ↔ gsLive ${esc(p.gsLiveSeverity)} / PPM ${esc(p.gsBuilderSeverity)}`,
      );
    }
    lines.push(
      '',
      '<b>🔗 Bridge Flow &amp; WebLog</b>',
      `• Writer flow into F402: gsLive <b>${c.writerFlow.gsliveWagers}</b> tickets (${money(c.writerFlow.gsliveRisk)}) · gsBuilder <b>${c.writerFlow.gsbuilderWagers}</b> (${money(c.writerFlow.gsbuilderRisk)})`,
      `• WebLog: line shoppers ${num(c.weblog.lineShoppers)} · cross-office beards ${num(c.weblog.crossOfficeBeards)} · bot rings ${num(c.weblog.botRingAccounts)}`,
      `• Shared agents: <b>${c.agents.withBoth}</b> across all 3 (with gsLive: ${c.agents.withGsLive}, with gsBuilder: ${c.agents.withGsBuilder})`,
    );
  } else {
    lines.push(
      `Loaded domains: gsLive (${store.playerScores.length} scored players) · gsBuilder (${store.ppmPlayers.length} players) · Fantasy402 (${f402Players} live customers).`,
      '<i>Cross-domain snapshot summary not found yet — tap Re-Run Audit or Refresh Live.</i>',
    );
  }

  const ids = (c?.flags.topCrossDomainFlagged ?? []).slice(0, 6).map((p) => p.playerId);
  const kb: InlineButton[][] = [];
  for (let i = 0; i < ids.length; i += 3) {
    kb.push(ids.slice(i, i + 3).map((id) => ({ text: '🔎 ' + id, callback_data: 'player:' + id })));
  }
  kb.push(
    [
      { text: '🔵 Fantasy402 Domain', callback_data: 'cmd:fantasy402' },
      { text: '🌐 Infra / CF Audit', callback_data: 'crossdomain:infra' },
      { text: '🔌 MCP Hub', callback_data: 'cmd:mcp' },
    ],
    [
      { text: '📥 Connections CSV', callback_data: 'export:cross-domain-connections' },
      { text: '📥 Cross Audit JSON', callback_data: 'export:cross-domain-audit' },
      { text: '📥 F402 Report ↗', callback_data: 'export:fantasy402-html' },
    ],
  );
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

export function formatInfraConnectionAudit(
  store: AuditBotStore,
  ctx: BotRouteContext = {},
  liveRunning = false,
): BotResponse {
  const audit = store.connectionAudit;
  const lines = ['🌐 <b>Cross-Domain Infrastructure &amp; Cloudflare Connections</b>', ''];

  if (audit) {
    const s = audit.summary;
    lines.push(
      `• Inventory source: <code>${esc(s.inventorySource)}</code> · Probed <b>${s.hostsProbed}</b> hosts (${s.dnsOkCount} DNS OK, ${s.cfAccessProtectedCount} Access/OAuth protected)`,
      `• Findings: 🔴 <b>${s.criticalCount}</b> critical · 🟠 <b>${s.highCount}</b> high · 🟡 <b>${s.mediumCount}</b> medium · ℹ️ ${s.infoCount} info`,
      `• Scope: ${s.zonesChecked} zones · ${s.dnsRecordCount} DNS records · ${s.tunnelsChecked} tunnels · ${s.accessAppsChecked} Access apps · ${s.workerDomainsChecked} Worker custom domains`,
    );
    if (s.r2SlaSummary) {
      lines.push(
        `• R2 Ops SLA (bookdeskops MCP): ✅ <b>${s.r2SlaSummary.fresh}</b> fresh · ⚠️ <b>${s.r2SlaSummary.stale}</b> stale · ❌ <b>${s.r2SlaSummary.missing}</b> missing`,
      );
    }
    lines.push('');
    if (audit.findings.length === 0) {
      lines.push('✅ No cross-domain infrastructure connection issues detected.');
    }
    for (const f of audit.findings.slice(0, 14)) {
      const icon =
        f.severity === 'critical'
          ? '🔴'
          : f.severity === 'high'
            ? '🟠'
            : f.severity === 'medium'
              ? '🟡'
              : 'ℹ️';
      lines.push(
        `${icon} <code>${esc(f.domain)}</code> — <b>${esc(f.title)}</b>`,
        `   <i>${esc(f.detail.slice(0, 130))}</i>`,
      );
    }
    if (audit.findings.length > 14) {
      lines.push(
        `<i>…and ${audit.findings.length - 14} more findings in the exported JSON report.</i>`,
      );
    }
    lines.push('', `Generated: <code>${esc(s.generatedAt)}</code>`);
  } else {
    const catalog = mcpCatalog();
    lines.push(
      'No infrastructure audit has been run yet in this bot session.',
      '<i>Tap <b>🔄 Run Live Infra Audit</b> to probe DNS/HTTP endpoints, check Cloudflare Access coverage, tunnels, and CNAME chains.</i>',
      '',
      '<b>Current MCP Readiness</b>',
      ...catalog.servers.map(
        (m) =>
          `• <b>${esc(m.label)}</b> (<code>${esc(m.id)}</code>) — ${m.status === 'ready' ? '✅' : '⚠️ ' + esc(m.status)}`,
      ),
    );
  }

  const kb: InlineButton[][] = [
    [
      {
        text: liveRunning ? '⏳ Running…' : '🔄 Run Live Infra Audit',
        callback_data: 'crossdomain:infra-live',
      },
      { text: '📥 Audit JSON', callback_data: 'export:infra-audit' },
    ],
    [
      { text: '🕸 Cross-Domain Audit', callback_data: 'cmd:crossdomain' },
      { text: '🔵 Fantasy402 Bridge', callback_data: 'f402:bridge' },
      { text: '🔌 MCP Status', callback_data: 'cmd:mcp' },
    ],
  ];
  if (isHttpsUrl(ctx.miniAppUrl)) {
    kb.unshift([
      {
        text: '📱 Open Cross-Domain in Mini App',
        web_app: { url: miniAppLink(ctx, 'domain=all&tab=overview') },
      },
    ]);
  }
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}
