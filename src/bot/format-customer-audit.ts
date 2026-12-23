import { resolveAuditPolicy, tierForScore } from '../audit/policy.ts';
import { CUSTOMER_RULE_INFO } from '../audit/customer-audit.ts';
import type { BotResponse, BotRouteContext, InlineButton } from './audit-handlers.ts';
import type { AuditBotStore, CsvRecord } from './store.ts';

function esc(v: unknown): string {
  const s =
    typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function money(v: number): string {
  return (v < 0 ? '-$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US');
}

function tierIcon(tier: string): string {
  if (tier === 'high') return '🔴';
  if (tier === 'medium') return '🟠';
  if (tier === 'watch') return '🔵';
  return '⚪';
}

function isHttpsUrl(url?: string): url is string {
  return Boolean(url && url.startsWith('https://'));
}

function miniAppLink(ctx: BotRouteContext): string | null {
  if (!isHttpsUrl(ctx.miniAppUrl)) return null;
  const base = ctx.miniAppUrl.replace(/\/+$/, '');
  const params = new URLSearchParams({ tab: 'profiles', source: 'customers' });
  if (ctx.miniAppApiKey) params.set('api_key', ctx.miniAppApiKey);
  return `${base}/?${params.toString()}`;
}

function rowHasRule(r: CsvRecord, code: string): boolean {
  return (r.rules ?? '').split(';').includes(code);
}

function firstReason(r: CsvRecord, maxLen = 105): string {
  const first = (r.reasons ?? '').split(' | ').filter(Boolean)[0] ?? '';
  return first.length > maxLen ? first.slice(0, maxLen - 1) + '…' : first;
}

function navKeyboard(ctx: BotRouteContext, extraRows: InlineButton[][] = []): InlineKeyboardMarkup {
  const rows: InlineButton[][] = [...extraRows];
  if (isHttpsUrl(ctx.miniAppUrl)) {
    const link = miniAppLink(ctx);
    if (link) rows.push([{ text: '📱 Customer Audit in Mini App', web_app: { url: link } }]);
  }
  rows.push(
    [
      { text: '🔴 High', callback_data: 'cmd:customers high' },
      { text: '🚨 Book Alerts', callback_data: 'cmd:customers alerts' },
      { text: '🕸 Cross', callback_data: 'cmd:customers cross' },
    ],
    [
      { text: '💎 Sharp CLV', callback_data: 'cmd:customers sharp' },
      { text: '🧾 F402-Only ALERT', callback_data: 'cmd:customers f402-only' },
      { text: '📏 Rules', callback_data: 'cmd:customers rules' },
      { text: '🏢 Agents', callback_data: 'cmd:customers agents' },
    ],
    [
      { text: '🔄 Refresh R2', callback_data: 'cmd:customers refresh' },
      { text: '📥 CSV', callback_data: 'export:customer-audit' },
      { text: '📄 HTML', callback_data: 'export:customer-audit-html' },
    ],
  );
  return { inline_keyboard: rows };
}

type InlineKeyboardMarkup = NonNullable<BotResponse['replyMarkup']>;

function backOnlyKeyboard(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: '⬅️ Customer Audit Overview', callback_data: 'cmd:customers' },
        { text: '📥 Customer CSV', callback_data: 'export:customer-audit' },
      ],
    ],
  };
}

function customerButtons(rows: CsvRecord[], maxButtons = 6): InlineButton[][] {
  const ids: string[] = [];
  for (const r of rows) {
    const id = (r.customerId ?? '').trim().toUpperCase();
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= maxButtons) break;
  }
  const kb: InlineButton[][] = [];
  for (let i = 0; i < ids.length; i += 3) {
    kb.push(ids.slice(i, i + 3).map((id) => ({ text: '🔎 ' + id, callback_data: 'player:' + id })));
  }
  return kb;
}

function renderTierList(
  store: AuditBotStore,
  title: string,
  rows: CsvRecord[],
  ctx: BotRouteContext,
  extraNote?: string,
): BotResponse {
  const lines = [`🧾 <b>${esc(title)}</b> — ${rows.length} customers`];
  if (extraNote) lines.push(`<i>${esc(extraNote)}</i>`);
  lines.push('');
  for (const r of rows.slice(0, 16)) {
    lines.push(
      `${tierIcon(r.tier ?? 'none')} #${esc(r.priorityRank)} <code>${esc(r.customerId)}</code> (${esc(r.agent)}) — Score <b>${esc(r.auditScore)}</b>/100`,
      `   ${esc(firstReason(r, 125))}`,
    );
  }
  if (rows.length === 0) {
    lines.push(
      '<i>No customers matched. Tap 🔄 Refresh R2 to pull latest customer snapshots, or /runaudit to rebuild.</i>',
    );
  } else if (rows.length > 16) {
    lines.push(
      `<i>…showing top 16 of ${rows.length}. Download CSV or use /customers &lt;ID&gt;.</i>`,
    );
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: navKeyboard(ctx, customerButtons(rows)),
  };
}

function overviewCard(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const s = store.customerAuditSummary;
  if (!s) {
    return {
      parseMode: 'HTML',
      text: [
        '🧾 <b>Customer Audit (Cross-Book)</b>',
        '',
        'Customer audit report not generated yet in this snapshot. Tap <b>🔄 Refresh R2</b> to pull R2 customer caches and build it immediately (no full model re-run needed).',
      ].join('\n'),
      replyMarkup: navKeyboard(ctx),
    };
  }
  const tier = s.byTier;
  const lines = [
    '🧾 <b>Customer Audit (Cross-Book)</b>',
    `${s.flaggedOrWatchCustomers.toLocaleString('en-US')} flagged/watch of <b>${s.totalCustomers.toLocaleString('en-US')}</b> customers audited across sources`,
    '',
    `• 🎯 Tier mix: 🔴 high <b>${tier.high}</b> · 🟠 medium <b>${tier.medium}</b> · 🔵 watch <b>${tier.watch}</b> · ⚪ unflagged by score ${tier.none.toLocaleString('en-US')}`,
    `• 🚨 F402 ALERT/BLOCKED + active &amp; clean on other book: <b>${s.bookAlertCleanElsewhereCount}</b> (cross-book blind spots)`,
    `• 🧾 F402 ALERT-only accounts (absent on gsLive/gsB, NOT verified clean): <b>${s.f402AlertOnlyUnlinkedCount ?? 0}</b>`,
    `• 🕸 Flagged across 2+ domains: <b>${s.crossDomainFlaggedCount}</b> · ⚡ Unthrottled sharp flow: <b>${s.unthrottledSharpCount}</b>`,
    `• 💎 Sharp / closing-line profile: <b>${s.closingLineSharpCount}</b> · 🕸 Ring members: <b>${s.ringCustomerCount}</b>`,
    '',
    '<b>📅 Source Windows</b>',
    `• Customer patterns: <code>${esc((s.customerPatternsGeneratedAt ?? 'n/a').slice(0, 19))}</code>${s.customerPatternsAgeDays !== null ? ` (~${s.customerPatternsAgeDays.toFixed(1)}d old${s.customerPatternsStale ? ' ⚠️ STALE' : ''})` : ''}`,
    `• F402 live ticker asOf: <code>${esc((s.f402TickerAsOf ?? 'n/a').slice(0, 19))}</code>`,
  ];
  if (s.customerPatternsPnlCheckedRows > 0 || s.customerPatternsMaxBetCount !== null) {
    lines.push(
      '',
      '<b>🔍 Source Data-Quality Audit</b>',
      `• Customer-patterns P&L fields reconcile on <b>${s.customerPatternsPnlCheckedRows - s.customerPatternsPnlInconsistentRows}/${s.customerPatternsPnlCheckedRows}</b> non-null rows${s.customerPatternsPnlInconsistentRows > 0 ? ' ⚠️ unit/scope mismatch' : ''} · betCount cap: <code>${esc(s.customerPatternsMaxBetCount ?? 'n/a')}</code>`,
    );
  }
  if (s.sourceWarnings.length) {
    lines.push('', '⚠️ <b>Source notes (see /customers pipeline for full detail):</b>');
    for (const w of s.sourceWarnings.slice(0, 2)) {
      lines.push('• <i>' + esc(w.slice(0, 170) + (w.length > 170 ? '…' : '')) + '</i>');
    }
  }
  const topHigh = store.customerAuditRows.filter((r) => r.tier === 'high').slice(0, 8);
  if (topHigh.length) {
    lines.push('', '<b>🔝 Top High-Priority Audit Customers</b>');
    for (const r of topHigh) {
      lines.push(
        `• #${esc(r.priorityRank)} <code>${esc(r.customerId)}</code> (${esc(r.agent)}) · <b>${esc(r.auditScore)}</b> pts — ${esc(firstReason(r, 95))}`,
      );
    }
  }
  lines.push(
    '',
    '<i>Inspect any customer with <code>/customers &lt;ID&gt;</code> or <code>/customers agent &lt;NAME&gt;</code>. Use <code>/customers pipeline</code> for settlement rollup diagnostics.</i>',
  );
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: navKeyboard(ctx) };
}

function rulesCard(store: AuditBotStore): BotResponse {
  const s = store.customerAuditSummary;
  const byRule = s?.byRule ?? {};
  const lines = ['📏 <b>Customer Audit Rules &amp; Thresholds</b>', ''];
  for (const [code, info] of Object.entries(CUSTOMER_RULE_INFO)) {
    lines.push(
      `• <code>${esc(code)}</code> — <b>${num(byRule[code])}</b> customers`,
      `   <i>${esc(info.description)}</i>`,
    );
  }
  lines.push(
    '',
    '<i>Tier thresholds: high ≥50 pts, medium 25–49, watch 10–24 (score capped at 100). Tiers triage review priority; they are not proof of wrongdoing.</i>',
  );
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: backOnlyKeyboard() };
}

function agentsOverviewCard(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const s = store.customerAuditSummary;
  const agents = s?.topAgentsByHigh ?? [];
  const lines = ['🏢 <b>Agents Ranked by High-Tier Customer Audit Counts</b>', ''];
  for (const a of agents) {
    lines.push(
      `• <code>${esc(a.agent)}</code> — 🔴 <b>${a.highCount}</b> high · 🟠 ${a.mediumCount} medium · ${a.totalCustomers} total customers`,
    );
  }
  if (agents.length === 0) lines.push('<i>No agent rollup available yet — run Refresh R2.</i>');
  lines.push('', 'Inspect an agent with <code>/customers agent &lt;NAME&gt;</code>.');
  const kb: InlineKeyboardMarkup = {
    inline_keyboard: [
      ...agents.slice(0, 6).map((a) => [
        {
          text: '🏢 ' + a.agent + ` (${a.highCount}H)`,
          callback_data: 'cmd:customers agent ' + a.agent,
        },
      ]),
    ],
  };
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: navKeyboard(ctx, kb.inline_keyboard),
  };
}

function agentDetailCard(
  store: AuditBotStore,
  rawAgent: string,
  ctx: BotRouteContext,
): BotResponse {
  const q = rawAgent.trim().toUpperCase();
  if (!q) return agentsOverviewCard(store, ctx);
  const rows = store.customerAuditRows.filter(
    (r) => (r.agent ?? '').toUpperCase() === q || (r.masterAgent ?? '').toUpperCase() === q,
  );
  const high = rows.filter((r) => r.tier === 'high').length;
  const med = rows.filter((r) => r.tier === 'medium').length;
  const watch = rows.filter((r) => r.tier === 'watch').length;
  const f402Risk = rows.reduce((sum, r) => sum + num(r.f402OpenRisk), 0);
  const gsProfit = rows.reduce((sum, r) => sum + num(r.gsProfit), 0);
  const lines = [
    `🏢 <b>Customer Audit for Agent: <code>${esc(rawAgent.trim())}</code></b>`,
    `${rows.length} customers found · 🔴 <b>${high}</b> high · 🟠 <b>${med}</b> medium · 🔵 <b>${watch}</b> watch`,
    `• Fantasy402 open risk (live ticker): <b>${money(f402Risk)}</b> · gsLive historical P&amp;L: <b>${money(gsProfit)}</b>`,
    '',
  ];
  const top = [...rows].sort((a, b) => num(b.auditScore) - num(a.auditScore)).slice(0, 12);
  if (top.length === 0) {
    lines.push('<i>No customer audit rows matched this agent name.</i>');
  } else {
    lines.push('<b>Top Audited Customers Under Agent</b>');
    for (const r of top) {
      lines.push(
        `${tierIcon(r.tier ?? 'none')} <code>${esc(r.customerId)}</code> — score <b>${esc(r.auditScore)}</b> · ${esc(firstReason(r, 85))}`,
      );
    }
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: navKeyboard(ctx, customerButtons(top, 6)),
  };
}

function pipelineCard(store: AuditBotStore): BotResponse {
  const s = store.customerAuditSummary;
  const w = s?.wagersByState;
  const lines = ['🔬 <b>Customer Audit Source &amp; Settlement Pipeline Diagnostics</b>', ''];
  if (s?.sourceWarnings.length) {
    lines.push('<b>Source warnings</b>');
    for (const wn of s.sourceWarnings) lines.push('• ' + esc(wn));
    lines.push('');
  }
  if (s && (s.customerPatternsPnlCheckedRows > 0 || s.customerPatternsMaxBetCount !== null)) {
    lines.push(
      '<b>R2 customer-patterns structural checks</b>',
      `• Max observed betCount: <b>${esc(s.customerPatternsMaxBetCount ?? 'n/a')}</b> (${s.customerPatternsCappedBetCountRows} rows at that ceiling — capped sample, not 30d ticket totals)`,
      `• Rows with P&L fields: <b>${s.customerPatternsPnlCheckedRows}</b> · P&L non-reconciling: <b>${s.customerPatternsPnlInconsistentRows}</b> (${s.customerPatternsPnlCheckedRows > 0 ? Math.round((s.customerPatternsPnlInconsistentRows / s.customerPatternsPnlCheckedRows) * 100) : 0}%)`,
      '',
    );
  }
  if (w) {
    lines.push(
      '<b>R2 wagers-by-state rollup (source: live-ajax.php)</b>',
      `• Window: <code>${esc(w.windowText)}</code> (captured <code>${esc(w.capturedAt ?? 'n/a')}</code>)`,
      `• Wagers: <b>${w.wagers.toLocaleString('en-US')}</b> · Wager risk: <b>${money(w.wagerRisk)}</b> · Leg risk: ${money(w.legRisk)} · Leg result sum: ${money(w.legResult)}`,
      `• Coherence counters: winResultNonPositive=<b>${w.winResultNonPositive}</b>, loseResultNonNegative=<b>${w.loseResultNonNegative}</b>`,
      `• Grade lag minutes: p50=<b>${esc(w.gradeLagP50 ?? 'n/a')}</b>, p90=<b>${esc(w.gradeLagP90 ?? 'n/a')}</b>`,
      '<i>Note: negative median grade lag or non-positive win results can reflect basis differences (result/calc vs insert time) or partial/cashout allocations; inspect basis before treating as misgrades.</i>',
    );
  } else {
    lines.push('<i>No wagers-by-state cache loaded — run /customers refresh.</i>');
  }
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: backOnlyKeyboard() };
}

function customerDetailCard(
  store: AuditBotStore,
  row: CsvRecord,
  ctx: BotRouteContext,
): BotResponse {
  const s = store.customerAuditSummary;
  const id = row.customerId ?? '';
  const tier = row.tier ?? 'none';
  const lines = [
    `🧾 <b>Customer Audit: <code>${esc(id)}</code></b>`,
    `Tier: ${tierIcon(tier)} <b>${esc(tier.toUpperCase())}</b> · Score <b>${esc(row.auditScore)}/100</b> · Agent <b>${esc(row.agent || '—')}</b>${row.masterAgent && row.masterAgent !== row.agent ? ' (master ' + esc(row.masterAgent) + ')' : ''}`,
    '',
    '<b>Why flagged for customer audit</b>',
  ];
  const reasons = (row.reasons ?? '').split(' | ').filter(Boolean);
  if (reasons.length) {
    for (const r of reasons) lines.push('• ' + esc(r));
  } else {
    lines.push('• No customer audit rules triggered on current loaded data.');
  }

  if (row.inCustomerPatterns === 'true') {
    lines.push(
      '',
      `<b>📋 Customer Patterns (R2)${s?.customerPatternsStale ? ' ⚠️ STALE window' : ''}</b>`,
      `• Styles: <code>${esc(row.cpStyles || 'none')}</code> · sharpAxis ${esc(row.cpSharpAxis)} · CLV ${row.cpClvBps !== '' ? esc(row.cpClvBps) + ' bps' : 'n/a'}`,
      `• Sampled bets ${esc(row.cpBetCount)}${row.cpBetCountCapped === 'true' ? ' (capped ceiling)' : ''} · Handle ${money(num(row.cpHandleUsd))} · Book holdPct ${row.cpHoldPct !== '' ? esc(row.cpHoldPct) + '%' : 'n/a'} · Last bet <code>${esc((row.cpLastBetAt || '').slice(0, 16))}</code>`,
    );
    if (row.cpPnlConsistent === 'false') {
      lines.push(
        '<i>⚠️ Upstream handle/net/holdPct do not reconcile (unit or window scope mismatch) — raw net value omitted to avoid misreporting dollars.</i>',
      );
    }
    if (s?.customerPatternsStale) {
      lines.push(
        `<i>Pattern snapshot generated ${esc((s.customerPatternsGeneratedAt ?? '').slice(0, 16))} — historical window.</i>`,
      );
    }
  }
  if (row.inF402Live === 'true') {
    lines.push(
      '',
      '<b>🔵 Fantasy402 Live Ticker</b>',
      `• ${esc(row.f402Wagers)} open tickets · Open risk <b>${money(num(row.f402OpenRisk))}</b> · ALERT writer <b>${esc(row.f402AlertWagers)}</b> · BLOCKED writer <b>${esc(row.f402BlockedWagers)}</b>`,
      `• Cross-domain writer tickets (gsLive/gsBuilder): ${esc(row.f402CrossWriterWagers)} · Customer flags: ${esc(row.f402Flags)}${num(row.f402ContextFlags) > 0 ? ' (+ ' + esc(row.f402ContextFlags) + ' market-context)' : ''}${row.f402Rules ? ' (<code>' + esc(row.f402Rules) + '</code>)' : ''}`,
    );
  }
  if (row.inGsLive === 'true') {
    lines.push(
      '',
      '<b>🟢 gsLive</b>',
      `• Severity <code>${esc(row.gsSeverity)}</code> · ${esc(row.gsTickets)} tickets · P&amp;L <b>${money(num(row.gsProfit))}</b> · Win Z ${num(row.gsWinZ).toFixed(2)}`,
      `• Throttle: <code>${esc(row.gsThrottle || 'n/a')}</code> (max ${esc(row.gsMaxDelaySec)}s) · suppRej ${esc(row.gsSuppRejected)} · regrades ${esc(row.gsRegrades)}${row.gsRingId ? ' · Ring <code>' + esc(row.gsRingId) + '</code>' : ''}`,
    );
  }
  if (row.inGsBuilder === 'true') {
    lines.push(
      '',
      '<b>🟣 gsBuilder</b>',
      `• Severity <code>${esc(row.ppmSeverity)}</code> · ${esc(row.ppmLegs)} legs · P&amp;L <b>${money(num(row.ppmProfit))}</b> · +EV legs ${esc(row.ppmPosEvLegs)}`,
    );
  }

  const kb: InlineButton[][] = [];
  const extra: InlineButton[] = [];
  if (isHttpsUrl(ctx.miniAppUrl)) {
    const base = ctx.miniAppUrl.replace(/\/+$/, '');
    const params = new URLSearchParams({ player: id });
    if (ctx.miniAppApiKey) params.set('api_key', ctx.miniAppApiKey);
    extra.push({ text: '📱 Mini App Profile', web_app: { url: `${base}/?${params.toString()}` } });
  }
  if (id) {
    extra.push({
      text: '🔗 F402 Manager ↗',
      url: `https://fantasy402.com/manager.html?player=${encodeURIComponent(id)}`,
    });
  }
  if (extra.length) kb.push(extra);
  kb.push([
    { text: '🔎 Full Unified Profile', callback_data: 'player:' + id },
    { text: '⬅️ Customers Overview', callback_data: 'cmd:customers' },
  ]);
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

export function handleCustomersCommand(
  store: AuditBotStore,
  arg: string,
  ctx: BotRouteContext = {},
): BotResponse {
  const policyMatch = /\bpolicy[=:]([a-zA-Z-]+)/i.exec(arg);
  const policyProfile = policyMatch?.[1]?.toLowerCase();
  const cleaned = policyMatch ? arg.replace(policyMatch[0], '').trim() : arg.trim();
  const trimmed = cleaned;
  const sp = trimmed.search(/\s/);
  const sub =
    sp >= 0
      ? trimmed.slice(0, sp).toLowerCase()
      : (trimmed || (policyProfile ? 'active' : '')).toLowerCase();
  const subArg = sp >= 0 ? trimmed.slice(sp + 1).trim() : '';
  const rows = store.customerAuditRows;
  const s = store.customerAuditSummary;

  if (!trimmed && !policyProfile) return overviewCard(store, ctx);

  if (policyProfile && ['', 'high', 'medium', 'watch', 'all', 'active'].includes(sub)) {
    let policy;
    try {
      policy = resolveAuditPolicy(policyProfile);
    } catch {
      return {
        parseMode: 'HTML',
        text:
          '🧾 <b>Unknown policy preset</b>: <code>' +
          esc(policyProfile) +
          '</code>\nUse <code>balanced</code>, <code>conservative</code>, or <code>aggressive</code>.',
      };
    }
    const enriched = rows.map((r) => ({
      ...r,
      baselineTier: r.tier ?? 'none',
      tier: tierForScore(num(r.auditScore), policy.tierCutoffs),
    }));
    const target = sub === '' || sub === 'all' ? 'active' : sub;
    const filtered = enriched.filter((r) =>
      target === 'active' ? r.tier !== 'none' : r.tier === target,
    );
    const reclassified = enriched.filter((r) => r.tier !== r.baselineTier).length;
    const title =
      (target === 'high'
        ? 'High-Priority Customer Audit'
        : target === 'medium'
          ? 'Medium-Priority Customer Audit'
          : target === 'watch'
            ? 'Watch-Tier Customer Audit'
            : 'All Flagged / Watch Customers') +
      ' · Policy ' +
      policy.id;
    return renderTierList(
      store,
      title,
      filtered,
      ctx,
      'Cutoffs high≥' +
        policy.tierCutoffs.high +
        '/medium≥' +
        policy.tierCutoffs.medium +
        '/watch≥' +
        policy.tierCutoffs.watch +
        ' · ' +
        reclassified +
        ' customers shift tier vs baseline',
    );
  }
  if (sub === 'refresh' || sub === 'reload') {
    return {
      parseMode: 'HTML',
      text: '🔄 Refreshing customer-patterns & wagers-by-state caches from R2 via bookdeskops MCP and rebuilding customer audit…',
      triggerCustomerAuditRefresh: true,
    };
  }
  if (sub === 'high') {
    return renderTierList(
      store,
      'High-Priority Customer Audit',
      rows.filter((r) => r.tier === 'high'),
      ctx,
    );
  }
  if (sub === 'medium') {
    return renderTierList(
      store,
      'Medium-Priority Customer Audit',
      rows.filter((r) => r.tier === 'medium'),
      ctx,
    );
  }
  if (sub === 'watch') {
    return renderTierList(
      store,
      'Watch-Tier Customer Audit',
      rows.filter((r) => r.tier === 'watch'),
      ctx,
    );
  }
  if (sub === 'all' || sub === 'active') {
    return renderTierList(
      store,
      'All Flagged / Watch Customers',
      rows.filter((r) => r.tier !== 'none'),
      ctx,
    );
  }
  if (sub === 'alerts' || sub === 'book' || sub === 'book-alerts') {
    const matched = rows.filter((r) => rowHasRule(r, 'book_alert_clean_elsewhere'));
    const f402OnlyCount = s?.f402AlertOnlyUnlinkedCount ?? 0;
    const detail = matched
      .slice(0, 18)
      .map(
        (r) =>
          `• <code>${esc(r.customerId)}</code> (${esc(r.agent)}) — ALERT <b>${esc(r.f402AlertWagers)}</b> / blocked <b>${esc(r.f402BlockedWagers)}</b> tix · F402 risk ${money(num(r.f402OpenRisk))} · gsLive ${esc(r.gsSeverity)} / gsB ${esc(r.ppmSeverity)}`,
      );
    return {
      parseMode: 'HTML',
      text: [
        `🚨 <b>Book ALERT/BLOCKED + Active &amp; Clean on Another Book (${matched.length})</b>`,
        '<i>Cross-book blind spots: fantasy402 risk routed their tickets to ALERT/BLOCKED writers, they ARE active on gsLive and/or gsBuilder, and neither statistical screen flagged them (low/med/high).</i>',
        '',
        ...(detail.length ? detail : ['<i>No matching customers on current data.</i>']),
        '',
        `<i>Separate bucket: ${f402OnlyCount} F402 ALERT/BLOCKED accounts are absent from gsLive &amp; gsBuilder (NOT verified clean there) — tap 🧾 F402-Only ALERT or /customers f402-only.</i>`,
      ].join('\n'),
      replyMarkup: navKeyboard(ctx, customerButtons(matched)),
    };
  }
  if (sub === 'f402-only' || sub === 'f402_only' || sub === 'alert-only') {
    const matched = rows.filter((r) => rowHasRule(r, 'f402_alert_only_unlinked'));
    const detail = matched
      .slice(0, 18)
      .map(
        (r) =>
          `• <code>${esc(r.customerId)}</code> (${esc(r.agent)}) — ALERT <b>${esc(r.f402AlertWagers)}</b> / blocked <b>${esc(r.f402BlockedWagers)}</b> tix · F402 open risk ${money(num(r.f402OpenRisk))} · customer flags ${esc(r.f402Flags)}`,
      );
    return {
      parseMode: 'HTML',
      text: [
        `🧾 <b>F402 ALERT/BLOCKED Only — Absent on gsLive &amp; gsBuilder (${matched.length})</b>`,
        '<i>These accounts were routed to F402 ALERT/BLOCKED writers, but have NO presence on gsLive or gsBuilder in our audit window. Absence is NOT proof they are clean on those books, so they are tracked separately from cross-book blind spots (8 pts context weight).</i>',
        '',
        ...(detail.length ? detail : ['<i>No F402-only ALERT accounts on current data.</i>']),
      ].join('\n'),
      replyMarkup: navKeyboard(ctx, customerButtons(matched)),
    };
  }
  if (sub === 'cross') {
    return renderTierList(
      store,
      'Cross-Domain Flagged Customers',
      rows.filter((r) => rowHasRule(r, 'cross_domain_flagged')),
      ctx,
      'Flagged across 2 or more domains (gsLive, gsBuilder, fantasy402 rule flags)',
    );
  }
  if (sub === 'sharp') {
    return renderTierList(
      store,
      'Closing-Line / Sharp Profile Customers',
      rows.filter((r) => rowHasRule(r, 'closing_line_sharp')),
      ctx,
      s?.customerPatternsStale
        ? 'Based on customer-patterns snapshot generated ' +
            (s.customerPatternsGeneratedAt ?? '').slice(0, 16) +
            ' (stale window)'
        : 'Based on customer-patterns R2 snapshot',
    );
  }
  if (sub === 'rules') return rulesCard(store);
  if (sub === 'agents' || sub === 'agent') {
    if (subArg) return agentDetailCard(store, subArg, ctx);
    return agentsOverviewCard(store, ctx);
  }
  if (sub === 'pipeline') return pipelineCard(store);

  // Treat remaining arg as a customer lookup (exact ID or substring search)
  const upper = trimmed.toUpperCase();
  const exact = store.customerAuditById.get(upper);
  if (exact) return customerDetailCard(store, exact, ctx);
  const matches = rows
    .filter(
      (r) =>
        (r.customerId ?? '').toUpperCase().includes(upper) ||
        (r.agent ?? '').toUpperCase().includes(upper),
    )
    .sort((a, b) => num(b.auditScore) - num(a.auditScore));
  if (matches.length === 1) return customerDetailCard(store, matches[0]!, ctx);
  if (matches.length > 1) {
    return {
      parseMode: 'HTML',
      text: [
        `🧾 <b>Customer Audit matches for "<code>${esc(trimmed)}</code>"</b> (${matches.length})`,
        '',
        ...matches
          .slice(0, 14)
          .map(
            (r) =>
              `${tierIcon(r.tier ?? 'none')} <code>${esc(r.customerId)}</code> (${esc(r.agent)}) · score ${esc(r.auditScore)} · ${esc(firstReason(r, 70))}`,
          ),
      ].join('\n'),
      replyMarkup: navKeyboard(ctx, customerButtons(matches, 9)),
    };
  }
  return {
    parseMode: 'HTML',
    text: `No customer matched <code>${esc(trimmed)}</code> in the customer audit set (${rows.length} loaded). Try <code>/customers refresh</code> to pull R2 snapshots or <code>/runaudit</code>.`,
    replyMarkup: backOnlyKeyboard(),
  };
}
