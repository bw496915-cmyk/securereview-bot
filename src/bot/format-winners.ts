import { WINNER_DIMENSION_LABELS } from '../audit/winner-breakdowns.ts';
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

function moneySigned(v: number): string {
  if (v > 0.5) return '+' + money(v);
  if (v < -0.5) return '-' + money(Math.abs(v));
  return '$0';
}

function pctDec(v: unknown): string {
  if (v === '' || v === null || v === undefined) return '—';
  return (num(v) * 100).toFixed(1) + '%';
}

function normalizeDomainArg(s: string): string {
  const u = s.trim().toLowerCase();
  if (u === 'gslive' || u === 'gs') return 'gslive';
  if (u === 'gsbuilder' || u === 'ppm' || u === 'gsb' || u === 'builder') return 'gsbuilder';
  if (u === 'fantasy402' || u === 'f402' || u === 'buckeye') return 'fantasy402';
  return '';
}

function rowRisk(r: CsvRecord): number {
  return r.metricScope === 'settled' ? num(r.riskUsd) : num(r.openRiskUsd);
}

function coordSummary(r: CsvRecord): string {
  const parts: string[] = [];
  if (r.channel) parts.push(`ch=<code>${esc(r.channel)}</code>`);
  if (r.betType) parts.push(`type=<code>${esc(r.betType)}</code>`);
  if (r.subSport) parts.push(`sub=<code>${esc(r.subSport)}</code>`);
  if (r.marketId) parts.push(`mkt=<code>${esc(r.marketId)}</code>`);
  if (r.marketLabel && r.marketId) parts.push(esc(String(r.marketLabel).slice(0, 34)));
  return parts.join(' · ') || esc(r.sliceKey ?? '');
}

function formatSliceLine(r: CsvRecord): string {
  const domTag = r.domain === 'gslive' ? '🟢' : r.domain === 'gsbuilder' ? '🟣' : '🔵';
  const coords = coordSummary(r);
  const flag = r.sampleFlag === 'small_sample' ? ' <i>(n&lt;20)</i>' : '';
  if (r.metricScope === 'settled') {
    const net = num(r.playerNetUsd);
    const netEmoji = net > 0 ? '🔴' : '🟢';
    return `${domTag} ${coords} — Win <b>${pctDec(r.winRate)}</b> (${esc(r.wins)}–${esc(r.losses)})${flag}\n   ${netEmoji} Player net ${moneySigned(net)} · Book hold ${num(r.bookHoldPct).toFixed(1)}% · Risk ${money(num(r.riskUsd))} <i>[${esc(r.unitBasis)}]</i>${r.evSumUsd !== '' && r.evSumUsd !== undefined ? ' · EV ' + moneySigned(num(r.evSumUsd)) : ''}`;
  }
  return `${domTag} ${coords} — OPEN <b>${num(r.openTickets || r.count).toLocaleString('en-US')}</b> tix · Stake ${money(num(r.openRiskUsd))} · To-win ${money(num(r.openToWinUsd))}`;
}

function winnersKeyboard(ctx: BotRouteContext): NonNullable<BotResponse['replyMarkup']> {
  const rows: InlineButton[][] = [];
  if (ctx.miniAppUrl && ctx.miniAppUrl.startsWith('https://')) {
    const params = new URLSearchParams({ tab: 'ev' });
    if (ctx.miniAppApiKey) params.set('api_key', ctx.miniAppApiKey);
    rows.push([
      {
        text: '🏆 Winners in Mini App',
        web_app: { url: `${ctx.miniAppUrl.replace(/\/+$/, '')}/?${params.toString()}` },
      },
    ]);
  }
  rows.push(
    [
      { text: '🌐 Domain', callback_data: 'cmd:winners domain' },
      { text: '📡 Channel', callback_data: 'cmd:winners channel' },
      { text: '🎟 Bet Type', callback_data: 'cmd:winners type' },
    ],
    [
      { text: '🏈 Sub-Sport', callback_data: 'cmd:winners sub' },
      { text: '🏷 Market ID', callback_data: 'cmd:winners market' },
      { text: '💰 Top Bettor Wins', callback_data: 'cmd:winners net' },
    ],
    [
      { text: '🔀 Sub×Type', callback_data: 'cmd:winners sub-type' },
      { text: '🔀 Ch×Sub', callback_data: 'cmd:winners channel-sub' },
      { text: '🔀 Sub×Mkt', callback_data: 'cmd:winners sub-market' },
    ],
    [
      { text: '📥 Winners CSV', callback_data: 'export:winner-breakdowns' },
      { text: '📄 HTML Report', callback_data: 'export:winner-breakdowns-html' },
    ],
  );
  return { inline_keyboard: rows };
}

function renderListCard(
  store: AuditBotStore,
  title: string,
  rows: CsvRecord[],
  ctx: BotRouteContext,
  note?: string,
): BotResponse {
  const lines = [`🏆 <b>${esc(title)}</b> (${rows.length} slices)`];
  if (note) lines.push(`<i>${esc(note)}</i>`);
  lines.push('');
  for (const r of rows.slice(0, 14)) {
    lines.push(formatSliceLine(r));
  }
  if (rows.length === 0) {
    lines.push('<i>No slices matched. Run /runaudit to generate winner_breakdowns.csv.</i>');
  } else if (rows.length > 14) {
    lines.push(
      `<i>Showing top 14 of ${rows.length} — download CSV or refine with /winners &lt;query&gt;.</i>`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: winnersKeyboard(ctx) };
}

function domainOverviewCard(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const s = store.winnerBreakdownSummary;
  const lines = ['🏆 <b>Winners, P&amp;L &amp; Liability by Domain</b>', ''];
  if (s && s.domainCards.length > 0) {
    for (const c of s.domainCards) {
      if (c.metricScope.startsWith('settled')) {
        lines.push(
          `${c.domain === 'gslive' ? '🟢' : '🟣'} <b>${esc(c.label)}</b>`,
          `• Win rate <b>${c.winRate !== null ? (c.winRate * 100).toFixed(1) + '%' : '—'}</b> (${c.wins.toLocaleString('en-US')}W–${c.losses.toLocaleString('en-US')}L on ${c.settledCount.toLocaleString('en-US')} ${c.settledBasis}s)`,
          `• Risk ${money(c.settledRiskUsd)} · Player net <b>${moneySigned(c.playerNetUsd)}</b> · Book hold <b>${c.bookHoldPct !== null ? c.bookHoldPct.toFixed(2) + '%' : '—'}</b>${c.evSumUsd !== null ? ' · EV sum ' + moneySigned(c.evSumUsd) : ''}`,
          '',
        );
      } else {
        lines.push(
          `🔵 <b>Fantasy402 — OPEN liability (settled feed not captured)</b>`,
          `• Open tickets <b>${c.openTickets.toLocaleString('en-US')}</b> · Stake across writers <b>${money(c.openRiskUsd)}</b> · To-win ${money(c.openToWinUsd)}`,
          `• Counted book risk ex-ALERT: <b>${money(c.countedOpenRiskExclAlertUsd ?? c.openRiskUsd)}</b> · <i>Win/Loss intentionally blank</i>`,
          '',
        );
      }
    }
    if (s.subSportComparison.length > 0) {
      lines.push('<b>🏈 Top Sub-Sports Side-by-Side (settled; player net)</b>');
      for (const m of s.subSportComparison.slice(0, 6)) {
        lines.push(
          `• <code>${esc(m.subSport)}</code>`,
          `   🟢 gsLive ${m.gsliveCount ? (num(m.gsliveWinRate) * 100).toFixed(1) + '%' : '—'} win / ${moneySigned(m.gsliveNetUsd)} net ↔ 🟣 gsB ${m.gsbuilderCount ? (num(m.gsbuilderWinRate) * 100).toFixed(1) + '%' : '—'} leg win / ${moneySigned(m.gsbuilderNetUsd)} net`,
        );
      }
    }
    lines.push(
      '',
      '<i>Use buttons below or /winners channel|type|sub|market|sub-type|channel-sub. Note: Channel means writer (F402), in-play/pregame (gsLive), or primary player channel (gsBuilder) — never mixed.</i>',
    );
  } else {
    lines.push(
      '<i>winner_breakdowns files are not in the current snapshot yet. Run <code>/runaudit</code> once to generate settled winner breakdowns; F402 open-liability slices appear live after bridge refresh.</i>',
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: winnersKeyboard(ctx) };
}

function statesCard(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const r2 = store.winnerBreakdownSummary?.r2StateRollup;
  if (!r2) return domainOverviewCard(store, ctx);
  const lines = [
    '📦 <b>R2 wagers-by-state gsLive Settlement States</b>',
    `<i>Independent R2 rollup · captured <code>${esc(r2.capturedAt ?? '')}</code> · window ${esc(r2.windowText)}</i>`,
    '',
  ];
  for (const s of r2.states) {
    lines.push(
      `• <code>${esc(s.state)}</code> — ${s.wagers.toLocaleString('en-US')} wagers / ${s.legs.toLocaleString('en-US')} legs · leg risk ${money(s.legRiskUsd)} · leg result <b>${moneySigned(s.legResultUsd)}</b>${s.gradeLagP50 !== null ? ' · lag p50 ' + s.gradeLagP50 + 'm' : ''}`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: winnersKeyboard(ctx) };
}

function pendingCard(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const p = store.winnerBreakdownSummary?.f402PendingBySubSport;
  if (!p) return domainOverviewCard(store, ctx);
  const lines = [
    '🔵 <b>Fantasy402 Pending Liability by Sub-Sport</b>',
    `<i>Source /Report/Pending (asOf <code>${esc(p.asOf ?? '')}</code>) · Total pending wagered ${money(p.totalWageredUsd)} · To-win ${money(p.totalToWinUsd)}</i>`,
    '',
  ];
  for (const r of p.rows.slice(0, 20)) {
    lines.push(
      `• <code>${esc(r.subSport)}</code> — ${money(r.wageredUsd)} risk (${r.riskSharePct}%) · to-win ${money(r.toWinUsd)} · ${r.games} games`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: winnersKeyboard(ctx) };
}

export function handleWinnersCommand(
  store: AuditBotStore,
  arg: string,
  ctx: BotRouteContext = {},
): BotResponse {
  const trimmed = arg.trim();
  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const sub = tokens[0] ?? '';
  const rows = store.winnerBreakdownRows;

  if (!trimmed) return domainOverviewCard(store, ctx);
  if (sub === 'domain' || sub === 'domains' || sub === 'overview') {
    return domainOverviewCard(store, ctx);
  }
  if (sub === 'states' || sub === 'state') return statesCard(store, ctx);
  if (sub === 'pending' || sub === 'liability') return pendingCard(store, ctx);

  // Global sorted views across all settled slices
  if (
    sub === 'net' ||
    sub === 'winners' ||
    sub === 'book' ||
    sub === 'win' ||
    sub === 'winrate' ||
    sub === 'wr'
  ) {
    const mode =
      sub === 'book'
        ? 'book'
        : sub === 'win' || sub === 'winrate' || sub === 'wr'
          ? 'winrate'
          : 'net';
    const domF = normalizeDomainArg(tokens[1] ?? '');
    let pool = rows.filter((r) => r.dimension !== 'domain' && r.metricScope === 'settled');
    if (domF) pool = pool.filter((r) => r.domain === domF);
    const sorted = sortSlices(pool, mode);
    const title =
      mode === 'net'
        ? 'Top Buckets Where Bettors Won Most Net $ (settled)'
        : mode === 'book'
          ? 'Top Buckets Where Book Won Most Net $ (settled)'
          : 'Highest Win-Rate Slices (min 20 settled units)';
    return renderListCard(
      store,
      title,
      sorted,
      ctx,
      'Basis shown per row (ticket vs leg vs leg-allocated). Win-rate view enforces count >= 20.',
    );
  }

  // Sort mode can appear as last token of a dimension command: risk (default), net, book, winrate, hold
  let sortMode = 'risk';
  const sortWords = new Set(['risk', 'net', 'book', 'hold', 'winrate']);
  let workTokens = [...tokens];
  const last = workTokens[workTokens.length - 1] ?? '';
  if (workTokens.length > 1 && sortWords.has(last)) {
    sortMode = last;
    workTokens = workTokens.slice(0, -1);
  }

  let dim = '';
  let title = '';
  const first = sub;
  if (first === 'channel' || first === 'channels' || first === 'ch') {
    dim = 'channel';
    title = 'Winners by Channel (per domain)';
  } else if (first === 'type' || first === 'bettype' || first === 'bet-type' || first === 'types') {
    dim = 'betType';
    title = 'Winners by Bet Type (per domain)';
  } else if (
    first === 'sub' ||
    first === 'subsport' ||
    first === 'sub-sport' ||
    first === 'sub-sports' ||
    first === 'league' ||
    first === 'sport'
  ) {
    dim = 'subSport';
    title = 'Winners by Sub-Sport / League (per domain)';
  } else if (
    first === 'market' ||
    first === 'markets' ||
    first === 'marketid' ||
    first === 'market-id'
  ) {
    dim = 'marketId';
    title = 'Winners by Market ID (per domain)';
  } else if (first === 'sub-type' || first === 'sub_type' || first === 'subtype') {
    dim = 'subSport_betType';
    title = 'Sub-Sport × Bet Type (per domain)';
  } else if (first === 'channel-sub' || first === 'channel_sub' || first === 'ch-sub') {
    dim = 'channel_subSport';
    title = 'Channel × Sub-Sport (per domain)';
  } else if (first === 'channel-type' || first === 'channel_type' || first === 'ch-type') {
    dim = 'channel_betType';
    title = 'Channel × Bet Type (per domain)';
  } else if (first === 'sub-market' || first === 'sub_market' || first === 'sub-mkt') {
    dim = 'subSport_marketId';
    title = 'Sub-Sport × Market ID (per domain)';
  }

  if (dim) {
    let rest = workTokens.slice(1).join(' ').trim();
    const domFilter = normalizeDomainArg(workTokens[1] ?? '');
    if (domFilter) rest = workTokens.slice(2).join(' ').trim();
    let filtered = rows.filter((r) => r.dimension === dim);
    if (domFilter) filtered = filtered.filter((r) => r.domain === domFilter);
    if (rest) {
      const q = rest.toLowerCase();
      filtered = filtered.filter(
        (r) =>
          (r.subSport ?? '').toLowerCase().includes(q) ||
          (r.channel ?? '').toLowerCase().includes(q) ||
          (r.betType ?? '').toLowerCase().includes(q) ||
          (r.marketId ?? '').toLowerCase().includes(q) ||
          (r.marketLabel ?? '').toLowerCase().includes(q),
      );
    }
    const sorted = sortSlices(filtered, sortMode);
    const note =
      dim === 'channel'
        ? 'Channel basis differs by domain: F402=ticket writer (OPEN liability), gsLive=in_play/pregame, gsBuilder=exclusive primary player channel.'
        : sortMode === 'winrate'
          ? 'Sorted by win rate; small-sample (<20) slices excluded from win-rate sort.'
          : WINNER_DIMENSION_LABELS[dim];
    return renderListCard(store, title, sorted, ctx, note);
  }

  // Free-text search across slices (e.g. /winners NFL, /winners alert, /winners 2630)
  const q = trimmed.toLowerCase();
  const domFilter = normalizeDomainArg(q);
  let matches = rows.filter((r) => r.dimension !== 'domain');
  if (domFilter) matches = matches.filter((r) => r.domain === domFilter);
  else {
    matches = matches.filter(
      (r) =>
        (r.subSport ?? '').toLowerCase().includes(q) ||
        (r.channel ?? '').toLowerCase() === q ||
        (r.betType ?? '').toLowerCase().includes(q) ||
        (r.marketId ?? '').toLowerCase() === q ||
        (r.marketLabel ?? '').toLowerCase().includes(q),
    );
  }
  const sorted = sortSlices(matches, sortMode);
  return renderListCard(
    store,
    `Slice search "${trimmed}"`,
    sorted,
    ctx,
    'Exact channel/marketId matches ranked first; run /runaudit if slice data is not yet generated.',
  );
}

function sortSlices(rows: CsvRecord[], mode: string): CsvRecord[] {
  const arr = rows.filter((r) =>
    mode === 'winrate' || mode === 'wr' ? r.metricScope !== 'settled' || num(r.count) >= 20 : true,
  );
  return [...arr].sort((a, b) => {
    if (mode === 'net' || mode === 'winners' || mode === 'win') {
      const an = a.metricScope === 'settled' ? num(a.playerNetUsd) : num(a.openRiskUsd);
      const bn = b.metricScope === 'settled' ? num(b.playerNetUsd) : num(b.openRiskUsd);
      return bn - an;
    }
    if (mode === 'book') {
      const an = a.metricScope === 'settled' ? num(a.playerNetUsd) : -num(a.openRiskUsd);
      const bn = b.metricScope === 'settled' ? num(b.playerNetUsd) : -num(b.openRiskUsd);
      return an - bn;
    }
    if (mode === 'hold') {
      return num(b.bookHoldPct ?? 0) - num(a.bookHoldPct ?? 0);
    }
    if (mode === 'winrate' || mode === 'wr') {
      return num(b.winRate ?? 0) - num(a.winRate ?? 0) || rowRisk(b) - rowRisk(a);
    }
    return rowRisk(b) - rowRisk(a);
  });
}
