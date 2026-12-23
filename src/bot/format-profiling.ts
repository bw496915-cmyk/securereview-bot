import {
  buildCrossDomainPlayerProfile,
  resolveProfileIdentity,
} from '../audit/profiling-engine.ts';
import { explainWhySharp, findSharpLookalikes } from '../audit/lookalikes.ts';
import {
  SLICE_DIMENSIONS,
  SLICE_SORT_FIELDS,
  aggregateSlices,
  type SliceBreakdownRow,
  type SliceDimension,
  type SliceDomainScope,
  type SliceSortField,
} from '../audit/slice-analytics.ts';
import type { BotResponse, BotRouteContext, InlineButton } from './audit-handlers.ts';
import { getOrBuildStoreProfilingDataset, type AuditBotStore, type CsvRecord } from './store.ts';

function esc(v: unknown): string {
  const s =
    typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function numVal(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function money(v: number): string {
  const abs = Math.abs(Math.round(v)).toLocaleString('en-US');
  return (v < 0 ? '-$' : '$') + abs;
}

function moneySigned(v: number): string {
  if (v > 0.005) return '+' + money(v);
  if (v < -0.005) return money(v);
  return '$0';
}

function pct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return (v * 100).toFixed(1) + '%';
}

function bpsSigned(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const r = Math.round(v);
  return (r > 0 ? '+' : '') + r.toLocaleString('en-US') + ' bps';
}

const CANONICAL_PERIODS = new Set([
  'FULL_GAME',
  '1H',
  '2H',
  'Q1',
  'Q2',
  'Q3',
  'Q4',
  'OT',
  'HALF_OTHER',
  'PERIOD_OTHER',
]);

const CANONICAL_MARKETS = new Set([
  'SPREAD',
  'TOTAL',
  'MONEYLINE',
  'TEAM_TOTAL',
  'PLAYER_PROP',
  'GAME_PROP',
]);

const KNOWN_SPORTS = new Set([
  'BASKETBALL',
  'FOOTBALL',
  'SOCCER',
  'HOCKEY',
  'TENNIS',
  'BASEBALL',
  'GOLF',
  'MMA',
  'BOXING',
  'TABLE TENNIS',
  'VOLLEYBALL',
  'CRICKET',
]);

interface ParsedSliceQuery {
  dimension: SliceDimension;
  scopeDomain: SliceDomainScope;
  sortBy: SliceSortField;
  sortOrder: 'desc' | 'asc';
  minCount: number;
  limit: number;
  offset: number;
  sport?: string;
  subSport?: string;
  period?: string;
  market?: string;
  agent?: string;
  profile?: string;
  playerId?: string;
}

function parseSliceQuery(rawArg: string): ParsedSliceQuery {
  const q: ParsedSliceQuery = {
    dimension: 'sport_period',
    scopeDomain: 'all',
    sortBy: 'netUsd',
    sortOrder: 'desc',
    minCount: 5,
    limit: 12,
    offset: 0,
  };
  let requestedPage: number | undefined;
  const tokens = rawArg
    .trim()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    const upper = tok.toUpperCase();

    if (lower.includes('=')) {
      const eq = tok.indexOf('=');
      const k = tok.slice(0, eq).toLowerCase();
      const val = tok.slice(eq + 1).trim();
      if (!val) continue;
      if (k === 'dim' || k === 'dimension') {
        const hit = SLICE_DIMENSIONS.find((d) => d.toLowerCase() === val.toLowerCase());
        if (hit) q.dimension = hit;
      } else if (k === 'domain' || k === 'book') {
        if (val.toLowerCase() === 'gslive') q.scopeDomain = 'gslive';
        else if (val.toLowerCase() === 'gsbuilder' || val.toLowerCase() === 'ppm')
          q.scopeDomain = 'gsbuilder';
        else if (val.toLowerCase() === 'fantasy402' || val.toLowerCase() === 'f402')
          q.scopeDomain = 'fantasy402';
        else q.scopeDomain = 'all';
      } else if (k === 'sort' || k === 'sortby') {
        const hit = SLICE_SORT_FIELDS.find((s) => s.toLowerCase() === val.toLowerCase());
        if (hit) q.sortBy = hit;
      } else if (k === 'order') {
        q.sortOrder = val.toLowerCase() === 'asc' ? 'asc' : 'desc';
      } else if (k === 'min' || k === 'mincount') {
        const n = Number(val);
        if (Number.isFinite(n) && n >= 1) q.minCount = Math.floor(n);
      } else if (k === 'limit' || k === 'count') {
        const n = Number(val);
        if (Number.isFinite(n) && n >= 1) q.limit = Math.min(50, Math.floor(n));
      } else if (k === 'offset') {
        const n = Number(val);
        if (Number.isFinite(n) && n >= 0) q.offset = Math.floor(n);
      } else if (k === 'page') {
        const n = Number(val);
        if (Number.isFinite(n) && n >= 1) requestedPage = Math.floor(n);
      } else if (k === 'player' || k === 'playerid') {
        q.playerId = val.toUpperCase();
        q.minCount = 1;
      } else if (k === 'agent') {
        q.agent = val;
      } else if (k === 'sport') {
        q.sport = val;
      } else if (k === 'sub' || k === 'subsport' || k === 'league') {
        q.subSport = val;
      } else if (k === 'period') {
        q.period = val.toUpperCase();
      } else if (k === 'market') {
        q.market = val.toUpperCase();
      } else if (k === 'profile') {
        q.profile = val;
      }
      continue;
    }

    // Preset modes
    if (lower === 'period' || lower === 'periods') {
      q.dimension = 'period';
      continue;
    }
    if (lower === 'subsport' || lower === 'sub' || lower === 'league') {
      q.dimension = 'subSport_period';
      continue;
    }
    if (lower === 'combo' || lower === 'deep' || lower === '3d') {
      q.dimension = 'subSport_market_period';
      continue;
    }
    if (lower === 'latency' || lower === 'lag') {
      q.dimension = 'sport_period';
      q.sortBy = 'latencyP90';
      q.scopeDomain = 'gslive';
      continue;
    }
    if (lower === 'slippage' || lower === 'slip') {
      q.dimension = 'market_period';
      q.sortBy = 'slippageBps';
      q.scopeDomain = 'gslive';
      continue;
    }
    if (lower === 'ev' || lower === '+ev') {
      q.dimension = 'subSport_market_period';
      q.sortBy = 'evBps';
      q.scopeDomain = 'gsbuilder';
      continue;
    }
    if (lower === 'clv') {
      q.dimension = 'subSport';
      q.sortBy = 'clvBps';
      continue;
    }
    if (lower === 'hold') {
      q.sortBy = 'holdPct';
      q.sortOrder = 'asc';
      continue;
    }
    if (lower === 'risk' || lower === 'volume') {
      q.sortBy = 'riskUsd';
      continue;
    }
    if (lower === 'winrate' || lower === 'wr') {
      q.sortBy = 'winRate';
      q.minCount = Math.max(q.minCount, 15);
      continue;
    }

    // Exact dimension match
    const dimHit = SLICE_DIMENSIONS.find((d) => d.toLowerCase() === lower);
    if (dimHit) {
      q.dimension = dimHit;
      continue;
    }

    // Domain match
    if (lower === 'gslive' || lower === 'plive') {
      q.scopeDomain = 'gslive';
      continue;
    }
    if (lower === 'gsbuilder' || lower === 'ppm') {
      q.scopeDomain = 'gsbuilder';
      continue;
    }
    if (lower === 'fantasy402' || lower === 'f402') {
      q.scopeDomain = 'fantasy402';
      q.sortBy = 'legs';
      continue;
    }

    // Period / market / sport / league tokens
    if (CANONICAL_PERIODS.has(upper) || /^PERIOD_\d+$/.test(upper)) {
      q.period = upper;
      if (q.dimension === 'period') q.dimension = 'sport_period';
      continue;
    }
    if (CANONICAL_MARKETS.has(upper)) {
      q.market = upper;
      continue;
    }
    if (KNOWN_SPORTS.has(upper)) {
      q.sport = upper;
      continue;
    }
    q.subSport = tok;
  }
  if (requestedPage !== undefined) q.offset = (requestedPage - 1) * q.limit;
  return q;
}

function slicesKeyboardWithPager(q: ParsedSliceQuery, totalSlices: number): InlineButton[][] {
  const baseKb = slicesKeyboard();
  const nav: InlineButton[] = [];
  const makeData = (offset: number) => {
    const sort = q.sortBy !== 'netUsd' ? ' sort=' + q.sortBy : '';
    const full =
      'slices:' +
      q.dimension +
      ' domain=' +
      q.scopeDomain +
      sort +
      ' min=' +
      q.minCount +
      ' offset=' +
      offset +
      ' limit=' +
      q.limit;
    return full.length <= 64
      ? full
      : 'slices:' + q.dimension + ' min=' + q.minCount + ' offset=' + offset;
  };
  if (q.offset > 0) {
    nav.push({ text: '⬅ Prev', callback_data: makeData(Math.max(0, q.offset - q.limit)) });
  }
  if (q.offset + q.limit < totalSlices) {
    nav.push({ text: 'Next ➡', callback_data: makeData(q.offset + q.limit) });
  }
  if (nav.length > 0) baseKb.push(nav);
  return baseKb;
}

function renderProfileComparison(store: AuditBotStore, rawArgs: string): BotResponse {
  const tokens = rawArgs
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const includeSiblings = !tokens.some((s) => s.toLowerCase() === 'exact');
  const ids = [
    ...new Set(tokens.filter((s) => s.toLowerCase() !== 'exact').map((s) => s.toUpperCase())),
  ].slice(0, 6);
  if (ids.length < 2) {
    return {
      parseMode: 'HTML',
      text: '⚖️ <b>Compare Canonical Profiles</b>\nUsage: <code>/profile compare TOWN111 EMM102</code> (2–6 IDs, add <code>exact</code> for unmerged handles). Alias: <code>/profile vs A B</code>.',
      replyMarkup: {
        inline_keyboard: [[{ text: '📐 Leaderboard', callback_data: 'profile:top' }]],
      },
    };
  }
  const ds = getOrBuildStoreProfilingDataset(store);
  if (!ds) {
    return {
      parseMode: 'HTML',
      text: '📐 <b>Profiling leg cache not loaded yet.</b>\nRun <code>/runaudit</code> once to materialize profiling legs before comparing.',
    };
  }
  const built = ids.map((id) => ({
    id,
    res: buildCrossDomainPlayerProfile(ds, id, { includeSiblings }),
  }));
  const missing = built.filter((b) => !b.res.found || !b.res.profile).map((b) => b.id);
  const colW = 12;
  const cell = (s: string) => s.slice(0, colW - 1).padEnd(colW - 1) + ' ';
  const label = (s: string) => s.slice(0, 13).padEnd(14);
  const rows: Array<[string, (r: (typeof built)[number]) => string]> = [
    [
      'Legs',
      (r) => {
        const p = r.res.profile;
        return p ? p.settledLegs + '/' + p.openLegs + 'o' : 'N/A';
      },
    ],
    [
      'Win%',
      (r) => {
        const p = r.res.profile;
        return p && p.winRate !== null ? (p.winRate * 100).toFixed(1) + '%' : '-';
      },
    ],
    [
      'Net P&L',
      (r) => {
        const p = r.res.profile;
        return p ? moneySigned(p.playerNetUsd) : 'N/A';
      },
    ],
    [
      'ROI',
      (r) => {
        const p = r.res.profile;
        return p && p.roi !== null ? (p.roi * 100).toFixed(2) + '%' : '-';
      },
    ],
    [
      'OpenRisk',
      (r) => {
        const p = r.res.profile;
        return p ? money(p.openRiskUsd) : '-';
      },
    ],
    [
      'gsLat p50',
      (r) =>
        r.res.latency.gsLive.medianAcceptSec !== null
          ? r.res.latency.gsLive.medianAcceptSec.toFixed(1) + 's'
          : '-',
    ],
    [
      'gsLat p90',
      (r) =>
        r.res.latency.gsLive.p90AcceptSec !== null
          ? r.res.latency.gsLive.p90AcceptSec.toFixed(1) + 's'
          : '-',
    ],
    ['Bypasses', (r) => String(r.res.latency.gsLive.delayBypassCount)],
    [
      'Slip bps',
      (r) =>
        r.res.price.gsLive.slippageAvgBps !== null
          ? bpsSigned(r.res.price.gsLive.slippageAvgBps)
          : '-',
    ],
    [
      'PPM EV bps',
      (r) =>
        r.res.price.gsBuilder.evEdgeBps !== null ? bpsSigned(r.res.price.gsBuilder.evEdgeBps) : '-',
    ],
    [
      'Cust CLV',
      (r) =>
        r.res.price.customerPatternsClvBps !== null
          ? bpsSigned(r.res.price.customerPatternsClvBps)
          : '-',
    ],
  ];
  const head = label('Metric') + built.map((b) => cell(b.id)).join('');
  const bodyRows = rows
    .map(([name, fn]) => label(name) + built.map((b) => cell(fn(b))).join(''))
    .join('\n');
  const agentSets = built.filter((b) => b.res.profile).map((b) => b.res.agents);
  const commonAgents =
    agentSets.length > 1 ? agentSets.reduce((acc, set) => acc.filter((a) => set.includes(a))) : [];
  const lines = [
    '⚖️ <b>Cross-Domain Profile Comparison</b> (' +
      (includeSiblings ? 'merged siblings' : 'EXACT handles') +
      ')',
    '<pre>' + esc(head) + '\n' + esc(bodyRows) + '</pre>',
    commonAgents.length > 0
      ? 'Shared agents: <code>' + esc(commonAgents.join(', ')) + '</code>'
      : 'Shared agents: <i>none</i>',
  ];
  if (missing.length > 0) {
    lines.push('Not found in canonical legs: <code>' + esc(missing.join(', ')) + '</code>');
  }
  const kb: InlineButton[][] = [];
  kb.push(
    built.slice(0, 3).map((b) => ({
      text: '🔬 ' + b.id,
      callback_data: 'profile:' + (includeSiblings ? '' : 'exact ') + b.id,
    })),
  );
  if (built.length > 3) {
    kb.push(
      built.slice(3, 6).map((b) => ({
        text: '🔬 ' + b.id,
        callback_data: 'profile:' + (includeSiblings ? '' : 'exact ') + b.id,
      })),
    );
  }
  const toggleCb = 'profile:compare ' + ids.join(' ') + (includeSiblings ? ' exact' : '');
  if (toggleCb.length <= 64) {
    kb.push([
      {
        text: includeSiblings ? 'Exact handles' : 'Merge siblings',
        callback_data: toggleCb,
      },
    ]);
  }
  kb.push([{ text: '📐 All Profiles', callback_data: 'profile:top' }]);
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

function slicesKeyboard(): InlineButton[][] {
  return [
    [
      { text: '⏱ Period', callback_data: 'slices:period' },
      { text: '🏀 Sport×Per', callback_data: 'slices:sport_period' },
      { text: '🏷 Mkt×Per', callback_data: 'slices:market_period' },
      { text: '🔬 Sub×Mkt×Per', callback_data: 'slices:combo' },
    ],
    [
      { text: '🐢 Latency p90', callback_data: 'slices:latency' },
      { text: '📉 Slippage', callback_data: 'slices:slippage' },
      { text: '⚡ PPM +EV', callback_data: 'slices:ev' },
      { text: '💎 Cust CLV', callback_data: 'slices:clv' },
    ],
    [
      { text: '📐 Player Profiles', callback_data: 'profile:top' },
      { text: '📥 Slices CSV', callback_data: 'export:slice-breakdowns' },
    ],
  ];
}

function formatSliceRowLine(r: SliceBreakdownRow, idx: number): string {
  const wrStr = r.winRate !== null ? `${pct(r.winRate)} (${r.wins}W-${r.losses}L)` : 'OPEN';
  const holdStr = r.bookHoldPct !== null ? `${r.bookHoldPct.toFixed(1)}% hold` : '';
  const openStr = r.openLegs > 0 ? ` · open ${r.openLegs}L (${money(r.openRiskUsd)})` : '';
  const valParts: string[] = [];
  if (r.slippageAvgBps !== null && r.slippageLegs > 0) {
    valParts.push(`slip ${bpsSigned(r.slippageAvgBps)}`);
  }
  if (r.evEdgeBps !== null && r.evLegs > 0) {
    valParts.push(`EV ${bpsSigned(r.evEdgeBps)}`);
  }
  if (r.customerClvBpsAvg !== null && r.customerClvCount > 0) {
    valParts.push(`custCLV ${bpsSigned(r.customerClvBpsAvg)}`);
  }
  if (r.p90AcceptSec !== null && r.latencyLegs > 0) {
    valParts.push(
      `lat p50/p90 ${r.medianAcceptSec?.toFixed(1) ?? '—'}/${r.p90AcceptSec.toFixed(1)}s` +
        (r.delayBypassCount > 0 ? ` (${r.delayBypassCount} bypass)` : ''),
    );
  }
  const topP = r.topPlayers[0];
  const topStr = topP
    ? ` · top <code>${esc(topP.playerId)}</code> (${moneySigned(topP.netUsd)})`
    : '';
  return [
    `${idx + 1}. <b>${esc(r.label)}</b> — <b>${moneySigned(r.playerNetUsd)}</b> · ${wrStr}${holdStr ? ' · ' + holdStr : ''}`,
    `   ${r.legs.toLocaleString('en-US')}L (${r.customers} cust · risk ${money(r.settledRiskUsd)}${openStr})${valParts.length ? ' · ' + valParts.join(' · ') : ''}${topStr}`,
  ].join('\n');
}

export function handleSlicesCommand(store: AuditBotStore, rawArg: string): BotResponse {
  const q = parseSliceQuery(rawArg);
  const ds = getOrBuildStoreProfilingDataset(store);

  if (ds) {
    let playerIds: string[] | undefined;
    if (q.playerId) {
      const res = resolveProfileIdentity(ds, q.playerId, true);
      playerIds = res.identityIds.length > 0 ? res.identityIds : [q.playerId];
    }
    const agg = aggregateSlices(ds.legs, ds.pipelineClvByBetId, ds.customerClv, {
      dimension: q.dimension,
      scopeDomain: q.scopeDomain,
      playerIds,
      agent: q.agent,
      sport: q.sport,
      subSport: q.subSport,
      period: q.period,
      market: q.market,
      profile: q.profile,
      minCount: q.minCount,
      sortBy: q.sortBy,
      sortOrder: q.sortOrder,
      limit: q.limit,
      offset: q.offset,
    });

    const filterBits = [
      q.scopeDomain !== 'all' ? `domain=${q.scopeDomain}` : '',
      q.playerId ? `player=${q.playerId}` : '',
      q.sport ? `sport=${q.sport}` : '',
      q.subSport ? `sub=${q.subSport}` : '',
      q.period ? `period=${q.period}` : '',
      q.market ? `market=${q.market}` : '',
      q.agent ? `agent=${q.agent}` : '',
      q.profile ? `profile=${q.profile}` : '',
    ].filter(Boolean);

    const lines = [
      `📐 <b>Cross-Domain Slice Analytics · <code>${esc(q.dimension)}</code></b>`,
      `Sort: <code>${esc(q.sortBy)} (${q.sortOrder})</code> · Matched: <b>${agg.matchedLegs.toLocaleString('en-US')}</b> legs · <b>${agg.matchedPlayers.toLocaleString('en-US')}</b> players · <b>${agg.totalSlices}</b> slices (n≥${q.minCount})${filterBits.length ? ' · <code>' + esc(filterBits.join(' ')) + '</code>' : ''}`,
      'Showing rows <b>' +
        (agg.rows.length ? q.offset + 1 : 0) +
        '–' +
        (q.offset + agg.rows.length) +
        '</b> of <b>' +
        agg.totalSlices +
        '</b> · page size ' +
        q.limit,
      '<i>Basis: gsLive pro-rata ticket stake · gsBuilder leg stake+EV · F402 open liability only (slip ≠ closing CLV)</i>',
      '',
    ];

    if (agg.rows.length === 0) {
      lines.push(
        'No slices matched your filters. Try lowering <code>min=1</code> or clearing filters.',
      );
    } else {
      agg.rows.forEach((row, idx) => {
        lines.push(formatSliceRowLine(row, q.offset + idx));
      });
    }
    lines.push(
      '',
      'Filter examples: <code>/slices market_period BASKETBALL</code> · <code>/slices combo NBA</code> · <code>/slices latency</code> · <code>/slices period player=EMM102</code>',
    );
    return {
      parseMode: 'HTML',
      text: lines.join('\n'),
      replyMarkup: { inline_keyboard: slicesKeyboardWithPager(q, agg.totalSlices) },
    };
  }

  // Fallback to slice_breakdowns.csv if profiling_legs.json is not yet materialized
  const csvRows = (store.sliceBreakdownRows ?? []).filter((r) => {
    if ((r.dimension ?? '') !== q.dimension) return false;
    if (q.scopeDomain !== 'all' && (r.scopeDomain ?? 'all') !== q.scopeDomain) return false;
    if (numVal(r.legs) < q.minCount) return false;
    return true;
  });
  if (csvRows.length === 0) {
    return {
      parseMode: 'HTML',
      text: '📐 <b>Slice Analytics cache not generated yet.</b>\nRun <code>/runaudit</code> once to materialize <code>slice_breakdowns.csv</code>, <code>player_profiles.csv</code>, and <code>profiling_legs.json</code>.',
      replyMarkup: {
        inline_keyboard: [[{ text: '🔄 Run Audit Now', callback_data: 'cmd:runaudit' }]],
      },
    };
  }
  const sorted = [...csvRows]
    .sort((a, b) => numVal(b.playerNetUsd) - numVal(a.playerNetUsd))
    .slice(0, 12);
  const lines = [
    `📐 <b>Cross-Domain Slice Analytics · <code>${esc(q.dimension)}</code></b> (${csvRows.length} slices)`,
    '',
    ...sorted.map(
      (r, idx) =>
        `${idx + 1}. <b>${esc(r.label)}</b> — <b>${moneySigned(numVal(r.playerNetUsd))}</b> · ${esc(r.legs)}L (${esc(r.wins)}W-${esc(r.losses)}L) · risk ${money(numVal(r.settledRiskUsd))}`,
    ),
  ];
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: slicesKeyboard() },
  };
}

function profileLeaderboardKeyboard(playerIds: readonly string[]): InlineButton[][] {
  const rows: InlineButton[][] = [];
  const top = playerIds.slice(0, 6);
  for (let i = 0; i < top.length; i += 3) {
    rows.push(
      top.slice(i, i + 3).map((id) => ({ text: '📐 ' + id, callback_data: 'profile:' + id })),
    );
  }
  rows.push([
    { text: '💰 Top Net', callback_data: 'profile:top' },
    { text: '🌐 Multi-Domain', callback_data: 'profile:multi' },
    { text: '💎 Cust CLV', callback_data: 'profile:clv' },
    { text: '⚡ PPM +EV', callback_data: 'profile:ev' },
  ]);
  rows.push([
    { text: '🐢 Latency p90', callback_data: 'profile:latency' },
    { text: '📐 Slice Engine', callback_data: 'slices:sport_period' },
    { text: '📥 Profiles CSV', callback_data: 'export:player-profiles' },
  ]);
  return rows;
}

function renderProfileLeaderboard(
  store: AuditBotStore,
  mode: string,
  offset = 0,
  limit = 12,
): BotResponse {
  const profiles = store.playerProfiles ?? [];
  const sum = store.profilingSummary ?? {};
  if (profiles.length === 0) {
    const ds = getOrBuildStoreProfilingDataset(store);
    if (!ds) {
      return {
        parseMode: 'HTML',
        text: '📐 <b>Canonical Player Profiles not generated yet.</b>\nRun <code>/runaudit</code> once to materialize <code>player_profiles.csv</code> and <code>profiling_summary.json</code>.',
        replyMarkup: {
          inline_keyboard: [[{ text: '🔄 Run Audit Now', callback_data: 'cmd:runaudit' }]],
        },
      };
    }
  }

  let filtered: CsvRecord[] = [...profiles];
  let modeLabel = 'Top Bettor Net Profit';
  if (mode === 'multi') {
    filtered = filtered
      .filter((p) => numVal(p.domainCount) >= 2)
      .sort(
        (a, b) =>
          numVal(b.domainCount) - numVal(a.domainCount) ||
          numVal(b.playerNetUsd) - numVal(a.playerNetUsd),
      );
    modeLabel = 'Multi-Domain Canonical Identities (2–3 Books)';
  } else if (mode === 'clv') {
    filtered = filtered
      .filter((p) => numOrNull(p.customerPatternsClvBps) !== null)
      .sort((a, b) => numVal(b.customerPatternsClvBps) - numVal(a.customerPatternsClvBps));
    modeLabel = 'Highest R2 Measured Customer CLV (bps)';
  } else if (mode === 'ev') {
    filtered = filtered
      .filter((p) => numVal(p.ppmLegs) >= 5 && numOrNull(p.ppmEvEdgeBps) !== null)
      .sort((a, b) => numVal(b.ppmEvSumUsd) - numVal(a.ppmEvSumUsd));
    modeLabel = 'Highest gsBuilder/PPM Model +EV';
  } else if (mode === 'latency') {
    filtered = filtered
      .filter((p) => numVal(p.gsLegs) >= 5 && numOrNull(p.gsLatencyP90Sec) !== null)
      .sort((a, b) => numVal(b.gsLatencyP90Sec) - numVal(a.gsLatencyP90Sec));
    modeLabel = 'Highest gsLive Acceptance Latency p90 / Bypasses';
  } else if (mode === 'slippage') {
    filtered = filtered
      .filter((p) => numVal(p.gsLegs) >= 10 && numOrNull(p.gsSlippageAvgBps) !== null)
      .sort((a, b) => numVal(b.gsSlippageAvgBps) - numVal(a.gsSlippageAvgBps));
    modeLabel = 'Highest gsLive Opening→Accepted Price Slippage';
  } else {
    filtered = filtered.sort((a, b) => numVal(b.playerNetUsd) - numVal(a.playerNetUsd));
  }

  const shown = filtered.slice(offset, offset + limit);
  const clvCov = (sum.clvCoverage ?? {}) as Record<string, unknown>;
  const lines = [
    `📐 <b>Canonical Cross-Domain Player Profiling · ${esc(modeLabel)}</b>`,
    `• Unified Legs: <b>${numVal(sum.legs).toLocaleString('en-US')}</b> (🟢 ${numVal(sum.gsLegs).toLocaleString('en-US')} gsLive · 🟣 ${numVal(sum.ppmLegs).toLocaleString('en-US')} gsB · 🔵 ${numVal(sum.f402Legs).toLocaleString('en-US')} F402 open)`,
    `• Identities: <b>${numVal(sum.canonicalPlayers).toLocaleString('en-US')}</b> canonical stems (${numVal(sum.exactPlayers).toLocaleString('en-US')} handles · <b>${numVal(sum.multiDomainPlayers).toLocaleString('en-US')}</b> multi-domain)`,
    `• Showing: <b>${shown.length ? offset + 1 : 0}–${offset + shown.length}</b> of <b>${filtered.length}</b> ranked identities (limit ${limit}, offset ${offset})`,
    `• Value Coverage: <b>${numVal(clvCov.profilesWithCustomerClv)}</b> R2 cust-CLV · <b>${numVal(clvCov.harvestProfiles)}</b> R2 harvest · <b>${numVal(clvCov.pipelineMatchedLegs)}</b> price-snapshot CLV legs`,
    '',
  ];

  for (let i = 0; i < shown.length; i += 1) {
    const p = shown[i]!;
    const sibCount = (p.playerIds ?? '').split(';').filter(Boolean).length;
    const sibBadge = sibCount > 1 ? ` [${sibCount} sibs]` : '';
    const domStr = (p.domains ?? '').replaceAll(';', '+');
    const clv = numOrNull(p.customerPatternsClvBps);
    const ev = numOrNull(p.ppmEvEdgeBps);
    const lat = numOrNull(p.gsLatencyP90Sec);
    const extras = [
      clv !== null ? `CLV ${bpsSigned(clv)}` : '',
      ev !== null ? `EV ${bpsSigned(ev)}` : '',
      lat !== null ? `p90 ${lat.toFixed(1)}s` : '',
      numVal(p.openRiskUsd) > 0 ? `open ${money(numVal(p.openRiskUsd))}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push(
      `${offset + i + 1}. <code>${esc(p.playerId)}</code>${sibBadge} (${esc((p.agents ?? '').replaceAll(';', ','))}) [${esc(domStr)}] — <b>${moneySigned(numVal(p.playerNetUsd))}</b>`,
      `   ${esc(p.legs)}L (${esc(p.topSubSport || p.topSport)} · ${esc(p.topPeriod)} · ${esc(p.topMarket)})${extras ? ' · ' + extras : ''}`,
    );
  }
  lines.push(
    '',
    'Inspect any customer or stem: <code>/profile EMM102</code> · <code>/profile TOWN111</code> · <code>/profile exact DP12_1</code>',
  );
  const kb = profileLeaderboardKeyboard(shown.map((p) => p.playerId ?? '').filter(Boolean));
  const nav: InlineButton[] = [];
  if (offset > 0) {
    nav.push({
      text: '⬅ Prev',
      callback_data:
        'profile:' + (mode || 'top') + ' offset=' + Math.max(0, offset - limit) + ' limit=' + limit,
    });
  }
  if (offset + limit < filtered.length) {
    nav.push({
      text: 'Next ➡',
      callback_data:
        'profile:' + (mode || 'top') + ' offset=' + (offset + limit) + ' limit=' + limit,
    });
  }
  if (nav.length > 0) kb.push(nav);
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: kb },
  };
}

export function handleProfileCommand(
  store: AuditBotStore,
  rawArg: string,
  _ctx: BotRouteContext = {},
): BotResponse {
  const trimmed = rawArg.trim();
  const lower = trimmed.toLowerCase();
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const head = (tokens[0] ?? '').toLowerCase();
  const leaderboardModes = ['top', 'multi', 'clv', 'ev', 'latency', 'slippage'];
  if (!trimmed) return renderProfileLeaderboard(store, 'top');
  if (head === 'compare' || head === 'vs' || head === 'cmp') {
    return renderProfileComparison(store, trimmed.slice(tokens[0]!.length).trim());
  }
  if (leaderboardModes.includes(head)) {
    let limit = 12;
    let offset = 0;
    for (const tok of tokens.slice(1)) {
      const eq = tok.indexOf('=');
      if (eq >= 0) {
        const k = tok.slice(0, eq).toLowerCase();
        const n = Number(tok.slice(eq + 1));
        if (Number.isFinite(n) && k === 'limit') limit = Math.min(50, Math.max(1, Math.floor(n)));
        if (Number.isFinite(n) && k === 'offset') offset = Math.max(0, Math.floor(n));
      } else {
        const n = Number(tok);
        if (Number.isFinite(n) && n >= 1) limit = Math.min(50, Math.floor(n));
      }
    }
    return renderProfileLeaderboard(store, head, offset, limit);
  }

  let includeSiblings = true;
  let query = trimmed;
  if (lower.startsWith('exact ')) {
    includeSiblings = false;
    query = trimmed.slice(6).trim();
  } else if (lower.endsWith(' exact')) {
    includeSiblings = false;
    query = trimmed.slice(0, -6).trim();
  }
  const upper = query.toUpperCase();

  const ds = getOrBuildStoreProfilingDataset(store);
  if (ds) {
    const prof = buildCrossDomainPlayerProfile(ds, upper, { includeSiblings });
    if (!prof.found || !prof.profile) {
      return {
        parseMode: 'HTML',
        text: `No canonical profiling legs found for <code>${esc(query)}</code>. Try <code>/player ${esc(query)}</code> or <code>/search ${esc(query)}</code>.`,
      };
    }
    const p = prof.profile;
    const sibLine =
      prof.identities.length > 1
        ? `Siblings (${prof.identities.length}, ${includeSiblings ? 'MERGED' : 'EXACT ONLY'}): ` +
          prof.identities
            .map(
              (id) =>
                `<code>${esc(id.playerId)}</code> (${id.legs}L, ${moneySigned(id.playerNetUsd)})`,
            )
            .join(' · ')
        : `Handle: <code>${esc(p.playerId)}</code> (stem <code>${esc(prof.canonicalKey)}</code>)`;

    const lines = [
      `📐 <b>Canonical Cross-Domain Profile: <code>${esc(p.playerId)}</code></b> (Agents: <b>${esc(prof.agents.join(', ') || '—')}</b>)`,
      sibLine,
      `• Totals: <b>${p.legs}</b> legs (${p.settledLegs} settled, ${p.openLegs} open) · Win <b>${pct(p.winRate)}</b> (${p.wins}W-${p.losses}L) · Net <b>${moneySigned(p.playerNetUsd)}</b> (${pct(p.roi)} ROI) · Open Risk <b>${money(p.openRiskUsd)}</b>`,
      `• Primary Focus: <b>${esc(p.topSport)} / ${esc(p.topSubSport)}</b> · Period <code>${esc(p.topPeriod)}</code> · Market <code>${esc(p.topMarket)}</code> · BetType <code>${esc(p.topBetType)}</code> · Profile <code>${esc(p.topProfile || '—')}</code>`,
      '',
      '<b>Per-Domain Breakdown</b>',
    ];

    for (const d of prof.domains) {
      if (d.legs === 0) continue;
      const icon =
        d.domain === 'gslive'
          ? '🟢 gsLive'
          : d.domain === 'gsbuilder'
            ? '🟣 gsBuilder'
            : '🔵 Fantasy402';
      if (d.domain === 'fantasy402') {
        lines.push(
          `• <b>${icon}:</b> ${d.openLegs} open legs · Open Risk <b>${money(d.openRiskUsd)}</b> (open ticker only)`,
        );
      } else {
        lines.push(
          `• <b>${icon}:</b> ${d.legs}L (${d.wins}W-${d.losses}L, ${pct(d.winRate)}) · Risk ${money(d.settledRiskUsd)} · Net <b>${moneySigned(d.playerNetUsd)}</b> (${pct(d.roi)} ROI)`,
        );
      }
    }

    // Latency & Price/Value Separation
    const gl = prof.latency.gsLive;
    const pl = prof.latency.gsBuilder;
    if (gl.acceptSample > 0 || pl.delaySample > 0) {
      lines.push('', '<b>Acceptance &amp; Grading Latency</b>');
      if (gl.acceptSample > 0) {
        lines.push(
          `• gsLive Accept: med <b>${gl.medianAcceptSec?.toFixed(1) ?? '—'}s</b> / p90 <b>${gl.p90AcceptSec?.toFixed(1) ?? '—'}s</b> / max ${gl.maxAcceptSec?.toFixed(1) ?? '—'}s (cfg delay med ${gl.medianDelaySec?.toFixed(1) ?? '—'}s) · overruns &gt;5s/${gl.overrun5sCount} &gt;20s/${gl.overrun20sCount} · bypasses <b>${gl.delayBypassCount}</b> · anyMove ${gl.acceptAnyMoveCount}`,
        );
      }
      if (pl.betToGradeMedianHours !== null || pl.medianDelaySec !== null) {
        lines.push(
          `• gsBuilder Timing: cfg delay med ${pl.medianDelaySec?.toFixed(1) ?? '—'}s · bet→grade med <b>${pl.betToGradeMedianHours?.toFixed(2) ?? '—'}h</b>`,
        );
      }
    }

    lines.push('', '<b>Value, Slippage, EV &amp; Measured CLV (Separated)</b>');
    const gp = prof.price.gsLive;
    const pp = prof.price.gsBuilder;
    if (gp.slippageSample > 0) {
      lines.push(
        `• gsLive Slippage (open→accept, NOT closing CLV): avg <b>${bpsSigned(gp.slippageAvgBps)}</b> · med ${bpsSigned(gp.slippageMedianBps)} · favorable ${pct(gp.slippagePositiveShare)} (${gp.slippageSample}L)`,
      );
    }
    if (pp.evSample > 0) {
      lines.push(
        `• gsBuilder Model EV: sum <b>${pp.evSumUsd !== null ? moneySigned(pp.evSumUsd) : '—'}</b> · edge <b>${bpsSigned(pp.evEdgeBps)}</b> · +EV legs ${pct(pp.positiveEvLegShare)}${pp.uncorrelatedSample > 0 ? ' · uncorr parlay edge ' + bpsSigned(pp.uncorrelatedEdgeBpsAvg) : ''}`,
      );
    }
    const mc = prof.measuredClv;
    lines.push(
      `• Closing CLV: pipeline snapshots <b>${prof.price.pipelineClvLegs > 0 ? bpsSigned(prof.price.pipelineClvBpsAvg) + ' (' + prof.price.pipelineClvLegs + 'L)' : '0 snapshots'}</b> · R2 customer-patterns <b>${bpsSigned(mc.customerPatternsClvBps)}</b>${mc.customerPatternsBetCount ? ' (' + mc.customerPatternsBetCount + ' bets)' : ''}${mc.harvestClvBps !== null || mc.harvestSharpScore !== null ? ' · R2 harvest CLV ' + bpsSigned(mc.harvestClvBps) + ' (sharp ' + (mc.harvestSharpScore ?? '—') + ')' : ''}`,
    );

    const spRows = prof.breakdowns.sport_period ?? [];
    const smpRows = prof.breakdowns.subSport_market_period ?? [];
    if (spRows.length > 0) {
      lines.push('', '<b>Top Sport × Period Slices</b>');
      for (const s of spRows.slice(0, 4)) {
        lines.push(
          `• <code>${esc(s.label)}</code> — ${s.legs}L (${s.wins}W-${s.losses}L, ${pct(s.winRate)}) · Net <b>${moneySigned(s.playerNetUsd)}</b>`,
        );
      }
    }
    if (smpRows.length > 0) {
      lines.push('', '<b>Top Sub-Sport × Market × Period Slices</b>');
      for (const s of smpRows.slice(0, 4)) {
        lines.push(
          `• <code>${esc(s.label)}</code> — ${s.legs}L · Net <b>${moneySigned(s.playerNetUsd)}</b>${s.evEdgeBps !== null ? ' · EV ' + bpsSigned(s.evEdgeBps) : ''}${s.slippageAvgBps !== null ? ' · slip ' + bpsSigned(s.slippageAvgBps) : ''}`,
        );
      }
    }

    const buttons: InlineButton[][] = [];
    if (prof.identities.length > 1) {
      buttons.push([
        {
          text: includeSiblings
            ? '🎯 Exact Handle Only (' + upper + ')'
            : '🔗 Merge All ' + prof.identities.length + ' Siblings',
          callback_data: (includeSiblings ? 'profile_exact:' : 'profile:') + upper,
        },
      ]);
    }
    buttons.push([
      { text: '🔎 360° Alert Card', callback_data: 'player:' + p.playerId },
      { text: '🎟 Tickets / Legs', callback_data: 'tickets:' + p.playerId },
      { text: '📐 All Profiles', callback_data: 'profile:top' },
    ]);
    return {
      parseMode: 'HTML',
      text: lines.join('\n'),
      replyMarkup: { inline_keyboard: buttons },
    };
  }

  // CSV fallback if profiling_legs.json is not present
  const csvRow = store.playerProfileById?.get(upper);
  if (!csvRow) {
    return {
      parseMode: 'HTML',
      text: `No canonical profile row found for <code>${esc(query)}</code>. Run <code>/runaudit</code> to generate profiling tables or check <code>/player ${esc(query)}</code>.`,
    };
  }
  return {
    parseMode: 'HTML',
    text: [
      `📐 <b>Canonical Profile: <code>${esc(csvRow.playerId)}</code></b> (Stem <code>${esc(csvRow.canonicalKey)}</code>)`,
      `• Handles: <code>${esc((csvRow.playerIds ?? '').replaceAll(';', ', '))}</code> · Domains: <code>${esc((csvRow.domains ?? '').replaceAll(';', '+'))}</code>`,
      `• Legs: <b>${esc(csvRow.legs)}</b> (${esc(csvRow.wins)}W-${esc(csvRow.losses)}L) · Net <b>${moneySigned(numVal(csvRow.playerNetUsd))}</b> · Open Risk ${money(numVal(csvRow.openRiskUsd))}`,
      `• Top Focus: ${esc(csvRow.topSport)} / ${esc(csvRow.topSubSport)} · ${esc(csvRow.topPeriod)} · ${esc(csvRow.topMarket)}`,
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [{ text: '🔎 360° Alert Card', callback_data: 'player:' + csvRow.playerId }],
      ],
    },
  };
}

export function handleLookalikesCommand(store: AuditBotStore, rawArg: string): BotResponse {
  const tokens = rawArg.trim().split(/\s+/).filter(Boolean);
  let unflaggedOnly = true;
  let anchorPlayerId = '';
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === 'all' || low === 'flagged') {
      unflaggedOnly = false;
    } else if (!anchorPlayerId && store.gsPlayerById.has(tok.toUpperCase())) {
      anchorPlayerId = tok.toUpperCase();
    }
  }
  const anchor = anchorPlayerId ? explainWhySharp(store, anchorPlayerId) : null;
  const rows = findSharpLookalikes(store, {
    anchorPlayerId: anchorPlayerId || undefined,
    unflaggedOnly,
    limit: 10,
  });

  const lines: string[] = [];
  if (anchor?.found) {
    lines.push(`🧠 <b>Why <code>${esc(anchor.playerId)}</code> Is Sharp</b>`);
    for (const r of anchor.reasons) lines.push(`• ${esc(r)}`);
    lines.push('');
  }
  lines.push(
    `🎯 <b>${unflaggedOnly ? 'Unflagged Hidden Sharp Lookalikes' : 'All Sharp Lookalike Peers'}</b> (${rows.length} shown)`,
  );
  if (rows.length === 0) {
    lines.push('No accounts matched the sustained live-edge lookalike screen.');
  } else {
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i]!;
      lines.push(
        `${i + 1}. <code>${esc(r.playerId)}</code> (${esc(r.agent)}, ${esc(r.severity)}) — <b>${moneySigned(r.profit)}</b> (ex-top ${moneySigned(r.profitExcludingTopWin)}) · score <b>${r.lookalikeScore}/100</b>`,
        `   ${r.wins}W-${r.losses}L (exp ${r.expectedWins}) @ ${r.avgOdds.toFixed(2)} · WinZ ${r.winZ.toFixed(2)} · CUSUM ${r.cusum.toFixed(2)} · MaxLim ${r.maxLimitSharePct}% · ${esc(r.topSport)}`,
      );
    }
  }
  lines.push(
    '',
    'Commands: <code>/lookalikes EMM102</code> · <code>/lookalikes all</code> · <code>/profile RR929</code>',
  );
  const kb: InlineButton[][] = [];
  for (let i = 0; i < Math.min(6, rows.length); i += 3) {
    kb.push(
      rows.slice(i, i + 3).map((r) => ({
        text: `🔍 ${r.playerId}`,
        callback_data: `player:${r.playerId}`,
      })),
    );
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: kb.length ? { inline_keyboard: kb } : undefined,
  };
}
