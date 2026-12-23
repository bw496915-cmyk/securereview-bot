import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isRingOrChainId } from '../audit/cluster-id.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  AUDIT_DOMAIN_LIST,
  AUDIT_DOMAINS,
  getDomainAdapter,
  getDomainAdapterByCommand,
  managerToolsBetHistoryUrl,
  normalizeAuditDomain,
} from '../audit/domains.ts';
import {
  formatCrossDomainOverview,
  formatInfraConnectionAudit,
  handleFantasy402Command,
} from './format-fantasy402.ts';
import { handleCustomersCommand } from './format-customer-audit.ts';
import { handlePolicyCommand } from './format-policy.ts';
import { handleWinnersCommand } from './format-winners.ts';
import { handleAnomaliesCommand } from './format-anomalies.ts';
import {
  handleLookalikesCommand,
  handleProfileCommand,
  handleSlicesCommand,
} from './format-profiling.ts';
import {
  buildGroupConnectGuide,
  classifyAuditQuestion,
  isGroupChatType,
  parseGroupDomain,
  resolveDomainHint,
  stripBotMention,
  type ConnectedGroup,
  type GroupDefaultDomain,
  type GroupQaMode,
} from './group-qa.ts';
import { buildCustomerFlagBreakdown, describeGsSignal } from './player-explainer.ts';
import { mcpStatusResponse } from './mcp-commands.ts';
import type { AuditBotStore, CsvRecord } from './store.ts';

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineButton[][];
}

export interface BotDocument {
  path: string;
  filename?: string;
  caption?: string;
}

export interface BotRouteContext {
  miniAppUrl?: string;
  miniAppApiKey?: string;
  watchlist?: readonly string[];
  chatId?: number;
  chatType?: string;
  chatTitle?: string;
  userId?: number;
  username?: string;
  botUsername?: string;
  canReadAllGroupMessages?: boolean;
  connectedGroups?: readonly ConnectedGroup[];
  defaultDomain?: GroupDefaultDomain;
  groupAdmin?: boolean;
  subscribed?: boolean;
  subscribersCount?: number;
  autoRefreshSec?: number;
  lastAutoRunAt?: string | null;
}

export interface BotResponse {
  text: string;
  parseMode?: 'HTML';
  replyMarkup?: InlineKeyboardMarkup;
  documents?: BotDocument[];
  triggerAuditRun?: boolean;
  triggerExportBundle?: boolean;
  triggerFantasy402Refresh?: boolean;
  triggerCustomerAuditRefresh?: boolean;
  triggerConnectionAudit?: boolean;
  watchlistAction?: { op: 'add' | 'remove'; id: string };
  subscriptionAction?: 'subscribe' | 'unsubscribe';
  groupAction?: {
    op: 'connect' | 'disconnect' | 'mode' | 'domain';
    mode?: GroupQaMode;
    defaultDomain?: GroupDefaultDomain;
  };
}

export const BOT_PROFILE_NAME = 'Security & Betting Integrity Audit';

export const BOT_SHORT_DESCRIPTION =
  'Sportsbook betting integrity, syndicate rings, microstructure & pricing audit bot';

export const BOT_DESCRIPTION = [
  'Security & Betting Integrity Audit Bot',
  'Split across gsLive, gsBuilder (PPM) & Fantasy402 domains:',
  '- Winning-player Z-score, BH FDR, exact tail & CUSUM alerts',
  '- Syndicate rings, firing chains, dedicated IPs & shadow peers',
  '- Wager collars, max-limit sizing & live hold delays (5-60s)',
  '- Fantasy402 open risk, rule flags, liability & R2 bridge',
  '- Cross-domain overlaps, writer bridges & infra/CF audit',
  '- Cross-domain customer audit triage & book-alert review',
  '- Trader remediation queue, Mini App & HTML/CSV exports',
].join('\n');

export const BOT_COMMANDS: readonly { command: string; description: string }[] = [
  { command: 'start', description: 'Open Security & Betting Audit Command Center' },
  { command: 'app', description: 'Launch interactive Telegram Mini App' },
  { command: 'digest', description: 'One-screen executive security & sharp briefing' },
  { command: 'summary', description: 'Full gsLive + gsBuilder + Fantasy402 metrics' },
  {
    command: 'crossdomain',
    description: 'Cross-domain overlaps, flags, writer bridges & infra connections',
  },
  {
    command: 'customers',
    description: 'Customer audit across books (/customers high|alerts|cross|agent)',
  },
  {
    command: 'winners',
    description: 'Winners & P&L by domain, channel, bet type, market & sub-sport',
  },
  {
    command: 'lookalikes',
    description: 'Hidden EMM102-style sharp accounts & why-sharp explainer',
  },
  ...AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => ({
    command: adapter.bot.commandAliases[0] ?? adapter.spec.id,
    description: adapter.bot.commandDescription,
  })),
  { command: 'ask', description: 'Ask a natural-language question (/ask why EMM102?)' },
  {
    command: 'mcp',
    description: 'MCP hub: status, tools, Cloudflare docs/audit, f402 ops, call',
  },
  { command: 'group', description: 'Connect or manage Telegram Q&A groups' },
  { command: 'connect', description: 'Connect this group for audit Q&A (/connect open|mentions)' },
  {
    command: 'domain',
    description: `Group Q&A default domain (/domain all|${AUDIT_DOMAIN_LIST.map((spec) => spec.id).join('|')})`,
  },
  { command: 'disconnect', description: 'Disconnect this group from audit Q&A' },
  { command: 'actions', description: 'Prioritized trader collar & hold-delay queue' },
  { command: 'alerts', description: 'gsLive winning-player anomalies & watch list' },
  { command: 'players', description: 'Top flagged players ranked by severity & score' },
  { command: 'player', description: '360° gsLive + PPM + Co-Bet profile (/player ID)' },
  { command: 'tickets', description: 'Top ticket & leg evidence (/tickets ID)' },
  { command: 'forensics', description: 'Deep player forensic metrics (/forensics [ID])' },
  { command: 'compare', description: 'Compare 2 accounts head-to-head (/compare A B)' },
  { command: 'dossier', description: 'Send interactive HTML dossier(s) (/dossier ID)' },
  { command: 'ppm', description: 'PPM sharp, +EV hunter, profit & linked-peer profiles' },
  { command: 'chains', description: 'Directed firing-order syndicate chains & rings' },
  { command: 'cobet', description: 'Matching-play lead/lag monitor (before vs after)' },
  { command: 'plays', description: 'Side-by-side play-by-play matching legs (/plays ID)' },
  { command: 'ip', description: 'Dedicated & relay IP cross-reference lookup (/ip ...)' },
  { command: 'micro', description: 'Wager-collar evasion, limit sizing & sharp execution' },
  { command: 'betlogs', description: 'Risk profiles, live bot-delays & danger-zone slices' },
  { command: 'asymmetry', description: 'gsLive vs PPM profile & throttle asymmetries' },
  { command: 'agent', description: 'Agent rollup & linked players (/agent NAME)' },
  { command: 'watchlist', description: 'View monitored watchlist accounts & combined P&L' },
  { command: 'watch', description: 'Add an account to watchlist (/watch ID)' },
  { command: 'unwatch', description: 'Remove an account from watchlist (/unwatch ID)' },
  {
    command: 'issues',
    description: 'Issues across gsLive, gsBuilder & F402 (/issues [code|domain])',
  },
  {
    command: 'anomalies',
    description: 'Wager issues: past-posting, sharp copy, IP matches & slow feeds',
  },
  { command: 'clusters', description: 'Multi-issue event incident clusters' },
  { command: 'ev', description: 'Top +EV leaking PPM markets/events & pricing exceptions' },
  { command: 'markets', description: 'Market registry & per-market audit (/markets [id])' },
  { command: 'settlement', description: 'Settlement oracle coverage & market registry' },
  { command: 'recon', description: 'Reconciliation mismatches & basis diagnostics' },
  { command: 'clv', description: 'CLV coverage & price-movement proxy' },
  {
    command: 'slices',
    description: '19-dim period/market/sport/latency/slippage/EV/CLV slice analytics',
  },
  {
    command: 'profile',
    description: 'Canonical profiling (/profile [ID|top|compare A B])',
  },
  {
    command: 'policy',
    description: 'Audit policy presets & tier simulation (/policy [profile])',
  },
  { command: 'replay', description: 'Chronological walk-forward replay & alert lift' },
  { command: 'predictions', description: 'Pattern & snapshot next-window model backtests' },
  { command: 'patterns', description: 'Behavioral archetypes & alert-lift catalog' },
  { command: 'search', description: 'Search players, IPs, rings, profiles, markets & codes' },
  { command: 'collect', description: 'Generate Manager Tools 4-basis deep-pull snippet' },
  { command: 'export', description: 'Download HTML dashboard, showcase, or CSV report' },
  { command: 'runaudit', description: 'Re-run full audit pipeline & reload bot data' },
  { command: 'subscribe', description: 'Subscribe chat to automated audit alerts' },
  { command: 'unsubscribe', description: 'Unsubscribe chat from automated alerts' },
  { command: 'status', description: 'Chat ID, automation monitor & snapshot diagnostics' },
  { command: 'help', description: 'List all commands & quick search tips' },
];

function esc(v: unknown): string {
  const s =
    typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function numVal(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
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

function pct(v: number): string {
  return (v * 100).toFixed(1) + '%';
}

function fmtDelta(secStr: string | undefined): string {
  if (secStr === undefined || secStr === '') return '—';
  const sec = Number(secStr);
  if (!Number.isFinite(sec)) return '—';
  const sign = sec > 0 ? '+' : sec < 0 ? '-' : '';
  const abs = Math.abs(Math.round(sec));
  if (abs < 60) return sign + abs + 's';
  if (abs < 3600) return sign + Math.floor(abs / 60) + 'm ' + (abs % 60) + 's';
  return sign + Math.floor(abs / 3600) + 'h ' + Math.floor((abs % 3600) / 60) + 'm';
}

function isHttpsUrl(url?: string): url is string {
  return Boolean(url && url.startsWith('https://'));
}

function appUrl(base: string, query?: string, apiKey?: string): string {
  const clean = base.replace(/\/+$/, '');
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of new URLSearchParams(query)) params.set(k, v);
  }
  if (apiKey) params.set('api_key', apiKey);
  const qs = params.toString();
  return qs ? `${clean}/?${qs}` : clean + '/';
}

function mainMenuKeyboard(ctx: BotRouteContext = {}): InlineKeyboardMarkup {
  const rows: InlineButton[][] = [];
  if (isHttpsUrl(ctx.miniAppUrl)) {
    rows.push([
      {
        text: '📱 Launch Interactive Mini App',
        web_app: { url: appUrl(ctx.miniAppUrl, undefined, ctx.miniAppApiKey) },
      },
    ]);
  }
  rows.push(
    [
      ...AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => ({
        text: `${adapter.spec.emoji} ${adapter.spec.label}`,
        callback_data: 'cmd:' + (adapter.bot.commandAliases[0] ?? adapter.spec.id),
      })),
      { text: '🕸 Cross-Domain', callback_data: 'cmd:crossdomain' },
    ],
    [
      { text: '📰 Daily Digest', callback_data: 'cmd:digest' },
      { text: '📊 Summary', callback_data: 'cmd:summary' },
      { text: '🧾 Customers', callback_data: 'cmd:customers' },
      { text: '⚡ Trader Actions', callback_data: 'cmd:actions' },
    ],
    [
      { text: '🎯 gsLive Alerts', callback_data: 'cmd:alerts' },
      { text: '🏆 Winners', callback_data: 'cmd:winners' },
      { text: '🔥 gsBuilder Sharps', callback_data: 'cmd:ppm' },
      { text: '🔗 Syndicate Chains', callback_data: 'cmd:chains' },
    ],
    [
      { text: '🎛 Microstructure', callback_data: 'cmd:micro' },
      { text: '⏱ Betlog Meta', callback_data: 'cmd:betlogs' },
      { text: '🔀 Asymmetries', callback_data: 'cmd:asymmetry' },
    ],
    [
      { text: '🌐 Dedicated IPs', callback_data: 'cmd:ip' },
      { text: '🤝 Co-Bet Timing', callback_data: 'cmd:cobet' },
      { text: '⚠️ Issues / Clusters', callback_data: 'cmd:issues' },
    ],
    [
      { text: '⚡ +EV & Pricing', callback_data: 'cmd:ev' },
      { text: '⭐ Watchlist', callback_data: 'cmd:watchlist' },
      { text: '👥 Q&A Group', callback_data: 'cmd:group' },
    ],
    [
      { text: '📥 Export / Collect', callback_data: 'cmd:export' },
      { text: '🔌 MCP Hub', callback_data: 'cmd:mcp' },
      { text: '🔄 Re-Run Audit', callback_data: 'cmd:runaudit' },
    ],
  );
  return { inline_keyboard: rows };
}

function handleStart(store: AuditBotStore, ctx: BotRouteContext = {}): BotResponse {
  const actions = store.traderActions.length;
  const immediate = store.traderActions.filter(
    (a) => (a.urgency ?? '').toLowerCase() === 'immediate',
  ).length;
  const asym = store.asymmetries.length;
  return {
    parseMode: 'HTML',
    text: [
      '🛡️ <b>Security &amp; Betting Integrity Audit Bot</b>',
      '',
      `Loaded snapshot across <b>${AUDIT_DOMAIN_ADAPTER_LIST.length} domains</b>:\n` +
        AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => {
          const stats: Record<string, unknown> = store.domainsSummary[adapter.spec.id] ?? {};
          const metrics = adapter.miniApp.metrics
            .slice(0, 4)
            .map((metric) => {
              const value = Number(stats[metric.key] ?? 0);
              return `${metric.format === 'percent' ? pct(Number.isFinite(value) ? value : 0) : (Number.isFinite(value) ? value : 0).toLocaleString('en-US')} ${metric.label}`;
            })
            .join(' · ');
          return `• ${adapter.spec.emoji} <b>${esc(adapter.spec.label)}</b> (<code>${esc(adapter.spec.managerToolsHost)}</code>): ${metrics}`;
        }).join('\n'),
      `Remediation queue: ⚡ <b>${actions}</b> trader actions (<b>${immediate}</b> immediate) · 🔀 <b>${asym}</b> cross-domain asymmetries.`,
      '',
      `<b>Quick tip:</b> Run <code>/gslive</code>, <code>/gsbuilder</code> (alias <code>/ppm</code>), or <code>/fantasy402</code> (alias <code>/f402</code>) for domain views, <code>/crossdomain</code> for cross-domain links, tap <b>📱 Launch Interactive Mini App</b>, or send any <b>Player ID</b> (<code>TOWN111</code>, <code>EMM102</code>), <b>Ring</b> (<code>${esc(store.linkageClusters[0]?.clusterId ?? 'RING-…')}</code>), <b>Profile</b> (<code>AGENT_UNITED</code>), <b>IP</b> (<code>66.56.60.67</code>), <b>Agent</b> (<code>KFLATS69</code>), or <b>Event ID</b> directly.`,
    ].join('\n'),
    replyMarkup: mainMenuKeyboard(ctx),
  };
}

function handleApp(ctx: BotRouteContext): BotResponse {
  if (!isHttpsUrl(ctx.miniAppUrl)) {
    return {
      parseMode: 'HTML',
      text: '📱 <b>Mini App URL not active yet</b> — set <code>MINIAPP_PUBLIC_URL=https://...</code> in <code>.env</code> or run the bot with Cloudflare Quick Tunnel enabled.',
    };
  }
  return {
    parseMode: 'HTML',
    text: [
      '📱 <b>Security &amp; Betting Audit Telegram Mini App</b>',
      '',
      'Choose where to jump directly inside the Mini App:',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: '🌐 All Domains',
            web_app: { url: appUrl(ctx.miniAppUrl, 'domain=all&tab=overview', ctx.miniAppApiKey) },
          },
          ...AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => ({
            text: `${adapter.spec.emoji} ${adapter.spec.label}`,
            web_app: {
              url: appUrl(
                ctx.miniAppUrl!,
                `domain=${adapter.spec.id}&tab=overview`,
                ctx.miniAppApiKey,
              ),
            },
          })),
        ],
        [
          {
            text: '🔗 Firing Chains & Co-Bet',
            web_app: { url: appUrl(ctx.miniAppUrl, 'tab=chains', ctx.miniAppApiKey) },
          },
          {
            text: '🔥 gsBuilder & gsLive Profiles',
            web_app: { url: appUrl(ctx.miniAppUrl, 'tab=profiles', ctx.miniAppApiKey) },
          },
        ],
        [
          {
            text: '🔍 Search & Dedicated IPs',
            web_app: { url: appUrl(ctx.miniAppUrl, 'tab=search', ctx.miniAppApiKey) },
          },
          {
            text: '⚡ +EV Leakage & Issues',
            web_app: { url: appUrl(ctx.miniAppUrl, 'tab=ev', ctx.miniAppApiKey) },
          },
        ],
        [
          {
            text: '🕸 Cross-Domain & Fantasy402',
            web_app: {
              url: appUrl(ctx.miniAppUrl, 'domain=fantasy402&tab=overview', ctx.miniAppApiKey),
            },
          },
        ],
      ],
    },
  };
}

function handleDigest(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const topGs = store.playerAlerts.slice(0, 3);
  const topPpm = store.ppmSharps.slice(0, 4);
  const topChains = store.ppmCoBetChains.slice(0, 4);
  const topEvEvent = store.ppmEvents.find((e) => numVal(e.positiveEvLegs) > 0);
  const dedIps = store.ppmCoBetLinks.filter(
    (r) => r.ipCrossRefStatus === 'dedicated_ip_match',
  ).length;
  const lines = [
    '📰 <b>Executive Security &amp; Sharp Action Digest</b>',
    '',
    '<b>🎯 Top gsLive Live Alerts</b>',
    ...topGs.map(
      (p) =>
        `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] (${esc(p.agent)}) — <b>${moneySigned(numVal(p.profit))}</b> · Z ${numVal(p.winZ).toFixed(2)}/${numVal(p.profitZ).toFixed(2)}`,
    ),
    '',
    '<b>🔥 Top PPM Sharp Profiles</b>',
    ...topPpm.map(
      (p) =>
        `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] (${esc(p.agent)}) — <b>${moneySigned(numVal(p.profit))}</b> · ${esc(p.legs)}L · Z ${numVal(p.winZ).toFixed(2)}/${numVal(p.profitZ).toFixed(2)}`,
    ),
    '',
    `<b>🔗 Top Syndicate Firing Chains (${store.ppmCoBetChains.length} total · ${dedIps} Dedicated IP pairs)</b>`,
    ...topChains.map(
      (c) =>
        `• <b>${esc(c.chainId)}</b>: <code>${esc(c.firingSummary)}</code> (${esc(c.totalEdgeMatches)} matches${c.dedicatedIps ? ' · 🔴 ' + esc(c.dedicatedIps) : ''})`,
    ),
  ];
  if (topEvEvent) {
    lines.push(
      '',
      `<b>⚡ Highest +EV Leaking Event:</b> Ev <code>${esc(topEvEvent.eventId)}</code> ${esc(topEvEvent.matchup)} — <b>${esc(topEvEvent.positiveEvLegs)} +EV legs</b> · P&amp;L ${moneySigned(numVal(topEvEvent.playerProfit))}`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: mainMenuKeyboard(ctx) };
}

function handleCompare(store: AuditBotStore, arg: string): BotResponse {
  const parts = arg
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (parts.length < 2) {
    return {
      parseMode: 'HTML',
      text: 'Usage: <code>/compare PLAYER_A PLAYER_B</code> (e.g. <code>/compare TOWN102 TOWN108</code> or <code>/compare TD100_0 TD114</code>)',
    };
  }
  const aKey = parts[0]!.toUpperCase();
  const bKey = parts[1]!.toUpperCase();
  const aPpm = store.ppmPlayerById.get(aKey);
  const bPpm = store.ppmPlayerById.get(bKey);
  const aGs = store.gsPlayerById.get(aKey);
  const bGs = store.gsPlayerById.get(bKey);
  if (!aPpm && !aGs)
    return { parseMode: 'HTML', text: `Account <code>${esc(parts[0])}</code> not found.` };
  if (!bPpm && !bGs)
    return { parseMode: 'HTML', text: `Account <code>${esc(parts[1])}</code> not found.` };

  const aId = aPpm?.playerId || aGs?.playerId || aKey;
  const bId = bPpm?.playerId || bGs?.playerId || bKey;
  const link = store.ppmCoBetLinks.find(
    (r) =>
      (r.sharpPlayerId?.toUpperCase() === aKey && r.peerPlayerId?.toUpperCase() === bKey) ||
      (r.sharpPlayerId?.toUpperCase() === bKey && r.peerPlayerId?.toUpperCase() === aKey),
  );
  const gsEdge = store.linkageEdges.find(
    (e) =>
      (e.playerA?.toUpperCase() === aKey && e.playerB?.toUpperCase() === bKey) ||
      (e.playerA?.toUpperCase() === bKey && e.playerB?.toUpperCase() === aKey),
  );
  const plays = store.ppmCoBetEvidence.filter(
    (p) =>
      (p.leaderId?.toUpperCase() === aKey && p.followerId?.toUpperCase() === bKey) ||
      (p.leaderId?.toUpperCase() === bKey && p.followerId?.toUpperCase() === aKey),
  );
  const aComb = numVal(aPpm?.profit) + numVal(aGs?.profit);
  const bComb = numVal(bPpm?.profit) + numVal(bGs?.profit);

  const lines = [
    `⚔️ <b>Head-to-Head Account Comparison</b>`,
    `<code>${esc(aId)}</code> (${esc(aPpm?.agent || aGs?.agent || '—')}) ↔ <code>${esc(bId)}</code> (${esc(bPpm?.agent || bGs?.agent || '—')})`,
    '',
    `• <b>${esc(aId)}:</b> PPM ${moneySigned(numVal(aPpm?.profit))} (${esc(aPpm?.legs ?? 0)}L) · gsLive ${moneySigned(numVal(aGs?.profit))} (${esc(aGs?.tickets ?? 0)}t) · Total <b>${moneySigned(aComb)}</b>`,
    `• <b>${esc(bId)}:</b> PPM ${moneySigned(numVal(bPpm?.profit))} (${esc(bPpm?.legs ?? 0)}L) · gsLive ${moneySigned(numVal(bGs?.profit))} (${esc(bGs?.tickets ?? 0)}t) · Total <b>${moneySigned(bComb)}</b>`,
    `• <b>Combined Pair P&amp;L:</b> <b>${moneySigned(aComb + bComb)}</b>`,
  ];
  if (link) {
    const flipped = link.peerPlayerId?.toUpperCase() === aKey;
    const bBeforeA = flipped ? link.peerAfterCount : link.peerBeforeCount;
    const bAfterA = flipped ? link.peerBeforeCount : link.peerAfterCount;
    const med =
      flipped && link.medianDeltaSec ? String(-Number(link.medianDeltaSec)) : link.medianDeltaSec;
    lines.push(
      '',
      `<b>PPM Co-Bet &amp; IP Cross-Ref (conf ${esc(link.confidenceScore)}%)</b>`,
      `• Matching plays: <b>${esc(link.matchingPlays)}</b> (${esc(link.syncWithin60s)} ≤60s · ${esc(link.syncWithin300s)} ≤5m · ${esc(link.distinctEvents)} events)`,
      `• Timing: <b>${esc(bId)}</b> bet BEFORE ${esc(aId)} <b>${bBeforeA}×</b>, AFTER <b>${bAfterA}×</b> · Median Δt <b>${fmtDelta(med)}</b> · Min Δt ${fmtDelta(link.minAbsDeltaSec)}`,
      `• Price impact: ${esc(link.samePriceCount)} same-px / ${esc(link.worseForFollowerCount)} worse / ${esc(link.betterForFollowerCount)} better · Mechanism: <code>${esc(link.mechanism)}</code>`,
      `• Shared plays P&amp;L: <b>${moneySigned(numVal(link.sharedCombinedProfit))}</b> (${pct(numVal(link.sharedWinRate))} WR on ${money(numVal(link.sharedCombinedRisk))} risk)`,
      `• IP Cross-Ref: ${link.dedicatedSharedIps ? '🔴 DED <code>' + esc(link.dedicatedSharedIps) + '</code>' : link.relaySharedIps ? '🟡 RELAY <code>' + esc(link.relaySharedIps) + '</code>' : esc(link.ipCrossRefStatus)}`,
    );
  } else {
    lines.push('', '<b>PPM Co-Bet:</b> No monitored co-betting link between these two accounts.');
  }
  if (gsEdge) {
    lines.push(
      '',
      `<b>gsLive Linkage Edge:</b> conf ${esc(gsEdge.confidenceScore)}% · ${esc(gsEdge.primarySignal)}${gsEdge.dedicatedIps ? ' · 🔴 DED ' + esc(gsEdge.dedicatedIps) : ''}`,
    );
  }
  if (plays.length > 0) {
    lines.push('', `<b>Tightest Matching Plays (${plays.length} captured)</b>`);
    for (const p of plays.slice(0, 4)) {
      lines.push(
        `• Δ ${fmtDelta(p.deltaSec)}: <code>${esc(p.leaderId)}</code> @${esc(p.leaderOdds)} → <code>${esc(p.followerId)}</code> @${esc(p.followerOdds)} [${esc(p.priceImpact)}] · Ev ${esc(p.eventId)}`,
      );
    }
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔎 ' + aId, callback_data: 'player:' + aId },
          { text: '🔎 ' + bId, callback_data: 'player:' + bId },
        ],
      ],
    },
  };
}

function handleWatchlist(store: AuditBotStore, ctx: BotRouteContext): BotResponse {
  const watched = ctx.watchlist ?? [];
  if (watched.length === 0) {
    return {
      parseMode: 'HTML',
      text: '⭐ <b>Your Watchlist is empty.</b>\n\nAdd accounts via <code>/watch TOWN111</code> or tap <b>⭐ Watch</b> inside the Mini App.',
    };
  }
  let totalCombined = 0;
  const lines = [`⭐ <b>Monitored Watchlist (${watched.length} accounts)</b>`, ''];
  const buttons: InlineButton[][] = [];
  for (const id of watched) {
    const ppm = store.ppmPlayerById.get(id);
    const gs = store.gsPlayerById.get(id);
    const comb = numVal(ppm?.profit) + numVal(gs?.profit);
    totalCombined += comb;
    const links = store.ppmCoBetLinks.filter(
      (r) => r.sharpPlayerId?.toUpperCase() === id || r.peerPlayerId?.toUpperCase() === id,
    ).length;
    lines.push(
      `• <code>${esc(id)}</code> (${esc(ppm?.agent || gs?.agent || '—')}) — Combined <b>${moneySigned(comb)}</b> (PPM ${moneySigned(numVal(ppm?.profit))} · gsLive ${moneySigned(numVal(gs?.profit))}) · ${links} links`,
    );
  }
  lines.push('', `<b>Total Watchlist Combined P&amp;L:</b> <b>${moneySigned(totalCombined)}</b>`);
  for (let i = 0; i < Math.min(watched.length, 9); i += 3) {
    buttons.push(
      watched.slice(i, i + 3).map((id) => ({ text: id, callback_data: 'player:' + id })),
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: buttons } };
}

function handleHelp(ctx: BotRouteContext = {}): BotResponse {
  const lines = [
    '📘 <b>All Bot Commands</b>',
    '',
    ...BOT_COMMANDS.map((c) => `/${c.command} — ${esc(c.description)}`),
    '',
    '<b>Smart shortcuts (just type text):</b>',
    '• Player ID → <code>TOWN111</code>, <code>TD114</code>, <code>J549547520</code>, <code>EMM102</code>',
    '• IP Address → <code>66.56.60.67</code>, <code>76.32.180.177</code>, <code>72.197.206.51</code>',
    '• Agent → <code>KFLATS69</code>, <code>FRANK</code>, <code>CAKEJAKE</code>, <code>TODD</code>',
    '• Event ID → <code>197770021</code>, <code>197769831</code>',
  ];
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: mainMenuKeyboard(ctx) };
}

function handleDomainRollup(
  store: AuditBotStore,
  domain: string,
  arg = '',
  ctx: BotRouteContext = {},
): BotResponse {
  const adapter = getDomainAdapter(domain) ?? getDomainAdapterByCommand(domain);
  if (!adapter) {
    return { parseMode: 'HTML', text: `Unknown audit domain <code>${esc(domain)}</code>.` };
  }
  const domainId = adapter.spec.id;
  const spec = adapter.spec;
  if (domainId === 'fantasy402') {
    return handleFantasy402Command(store, arg, ctx);
  }
  const sub = arg.trim().toLowerCase();
  if (domainId === 'gslive' && sub) {
    if (
      sub === 'alerts' ||
      sub === 'high' ||
      sub === 'medium' ||
      sub === 'low' ||
      sub === 'watch'
    ) {
      return handleAlerts(store, sub === 'alerts' ? '' : sub);
    }
    if (sub === 'issues') return handleIssues(store, 'gslive');
    if (sub === 'recon') return handleRecon(store, '');
    if (sub === 'settlement') return handleSettlement(store);
    if (sub === 'pricing' || sub === 'ev') return handleEv(store, 'pricing');
  }
  if (domainId === 'gsbuilder' && sub) {
    if (sub === 'issues') return handleIssues(store, 'gsbuilder');
    if (sub === 'chains' || sub === 'rings') return handleChains(store, ctx);
    if (sub === 'cobet') return handleCoBet(store, '');
    if (sub === 'markets' || sub === 'events') return handleEv(store, sub);
    if (sub !== 'summary' && sub !== 'overview') return handlePpm(store, arg);
  }
  const s = store.runSummary;
  const p = store.ppmSummary;
  const so = store.settlementSummary;
  const l = store.linkageSummary;
  const domains = (store.domainsSummary ?? s.domains ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const d =
    domains[domainId] ??
    (s.domains as Record<string, Record<string, unknown>> | undefined)?.[domainId] ??
    {};
  const origin =
    typeof d.managerToolsOrigin === 'string' ? d.managerToolsOrigin : spec.managerToolsOrigin;
  void p;
  void so;
  void l;
  const lines: string[] = [
    `${spec.emoji} <b>${esc(adapter.bot.rollupTitle)}</b>`,
    '',
    `• Manager Tools: <code>${esc(origin)}</code>`,
  ];
  for (const metric of adapter.miniApp.metrics) {
    const raw = d[metric.key];
    const value = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : 0;
    const safeValue = Number.isFinite(value) ? value : 0;
    const formatted =
      metric.format === 'percent' ? pct(safeValue) : safeValue.toLocaleString('en-US');
    lines.push(`• ${esc(metric.label)}: <b>${formatted}</b>`);
  }
  lines.push('', `Sub-views: <code>${esc(adapter.bot.subviewsHint)}</code>`);

  const kb: InlineButton[][] = [];
  if (isHttpsUrl(ctx.miniAppUrl)) {
    kb.push([
      {
        text: `📱 Open ${spec.label} in Mini App`,
        web_app: {
          url: appUrl(ctx.miniAppUrl, `domain=${domainId}&tab=overview`, ctx.miniAppApiKey),
        },
      },
    ]);
  }
  const viewButtons: InlineButton[] = [];
  for (const view of adapter.views) {
    if (view.id === 'overview') continue;
    const command = view.command.trim();
    if (command.includes('|')) continue;
    const match = command.match(/^\/([a-z0-9_-]+)(?:\s+([a-z0-9_-]+))?$/i);
    if (!match) continue;
    const callback = 'cmd:' + match[1]! + (match[2] ? ' ' + match[2] : '');
    viewButtons.push({ text: view.label, callback_data: callback });
  }
  for (let i = 0; i < viewButtons.length; i += 2) {
    kb.push(viewButtons.slice(i, i + 2));
  }
  const otherDomains = AUDIT_DOMAIN_ADAPTER_LIST.filter(
    (candidate) => candidate.spec.id !== domainId,
  ).map((candidate) => ({
    text: `${candidate.spec.emoji} ${candidate.spec.label} Domain`,
    callback_data: 'cmd:' + (candidate.bot.commandAliases[0] ?? candidate.spec.id),
  }));
  if (otherDomains.length > 0) kb.push(otherDomains);
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

function handleSummary(store: AuditBotStore, ctx: BotRouteContext = {}): BotResponse {
  const s = store.runSummary;
  const p = store.ppmSummary;
  const l = store.linkageSummary;
  const so = store.settlementSummary;
  const recon = (s.reportReconciliation ?? {}) as Record<string, unknown>;
  const covRate = numVal(so.coverageRate);

  const lines = [
    '📊 <b>Unified Betting Integrity &amp; Pricing Summary</b>',
    '',
    `<b>🟢 gsLive Live/In-Play Book</b> (<code>${AUDIT_DOMAINS.gslive.managerToolsHost}</code>)`,
    `• Tickets: <b>${numVal(s.tickets).toLocaleString('en-US')}</b> (${numVal(s.scoredTickets).toLocaleString('en-US')} scored) · Players: <b>${numVal(s.scoredPlayers).toLocaleString('en-US')}</b>`,
    `• Player alerts: <b>${numVal(s.playerAlerts)}</b> · Dossiers: <b>${numVal(s.dossierCount)}</b> · Pricing exceptions: <b>${numVal(s.pricingExceptions)}</b>`,
    `• Deterministic issues: <b>${numVal(s.deterministicIssues)}</b> · Settlement oracle: <b>${pct(covRate)}</b> (${numVal(so.mismatches)} mismatches)`,
    `• Linkage rings: <b>${numVal(l.clusters)}</b> clusters · <b>${numVal(l.highConfidenceEdges)}</b> high-conf edges · <b>${numVal(l.shadowPeers)}</b> shadow peers`,
    `• Recon mismatches: <b>${numVal(recon.mismatches)}</b> / ${numVal(recon.players)} players (${moneySigned(numVal(recon.profitDiff))})`,
    '',
    `<b>🟣 gsBuilder · PPM Cross-Platform (Props &amp; Parlays)</b> (<code>${AUDIT_DOMAINS.gsbuilder.managerToolsHost}</code>)`,
    `• Legs: <b>${numVal(p.legs).toLocaleString('en-US')}</b> · Tickets: <b>${numVal(p.tickets).toLocaleString('en-US')}</b> · Players: <b>${numVal(p.players).toLocaleString('en-US')}</b> (${numVal(p.gsliveOverlapPlayers).toLocaleString('en-US')} overlap)`,
    `• Qualified gsBuilder dossiers: <b>${store.ppmSharps.length}</b> · +EV legs: <b>${numVal(p.positiveEvLegs).toLocaleString('en-US')}</b> (${moneySigned(numVal(p.positiveEvSum))})`,
    `• Firing-order chains: <b>${store.ppmCoBetChains.length}</b> · Co-bet pairs: <b>${store.ppmCoBetLinks.length}</b> · Dedicated IP links: <b>${numVal(p.dedicatedIpLinks)}</b>`,
    `• Play-by-play evidence rows: <b>${store.ppmCoBetEvidence.length}</b> · gsBuilder issues: <b>${numVal(p.issues)}</b>`,
    '',
    `<b>🔵 Fantasy402 · Buckeye PPH Book</b> (<code>${AUDIT_DOMAINS.fantasy402.managerToolsHost}</code>)`,
    `• Open book risk: <b>${money(numVal(store.fantasy402Summary.openRisk))}</b> on <b>${numVal(store.fantasy402Summary.countedWagers).toLocaleString('en-US')}</b> counted wagers · Customers: <b>${numVal(store.fantasy402Summary.customers)}</b> · Agents: ${numVal(store.fantasy402Summary.agents)}`,
    `• Customer flags: <b>${numVal(store.fantasy402Summary.flaggedCustomers)}</b> customers${numVal(store.fantasy402Summary.contextOnlyFlagCustomers) > 0 ? ' (+' + numVal(store.fantasy402Summary.contextOnlyFlagCustomers) + ' mkt-context)' : ''} · Pending liability: <b>${money(numVal(store.fantasy402Summary.pendingRisk))}</b>`,
    '',
    `<b>🕸 Cross-Domain Connections</b>`,
    `• Overlap: fantasy402∩gsLive <b>${numVal(store.fantasy402Summary.overlapGsLive)}</b> · fantasy402∩gsBuilder <b>${numVal(store.fantasy402Summary.overlapGsBuilder)}</b> · <b>3-way ${numVal(store.fantasy402Summary.overlapPlayers)}</b>`,
    `• Cross-domain flagged: <b>${numVal(store.fantasy402Summary.crossDomainFlaggedPlayers)}</b> · Writer bridge into F402: <b>${numVal(store.fantasy402Summary.crossWriterWagers)}</b> tickets · Bridge gates: <b>${numVal(store.fantasy402Summary.gatesPass)}</b> pass / ${numVal(store.fantasy402Summary.gatesFail)} fail`,
  ];
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: mainMenuKeyboard(ctx) };
}

function handlePlayer(
  store: AuditBotStore,
  rawArg: string,
  ctx: BotRouteContext = {},
): BotResponse {
  const q = rawArg.trim().toUpperCase();
  if (!q) {
    return {
      parseMode: 'HTML',
      text: 'Usage: <code>/player PLAYER_ID</code> (e.g. <code>/player TOWN111</code> or <code>/player EMM102</code>)',
    };
  }
  const gs = store.gsPlayerById.get(q);
  const ppm = store.ppmPlayerById.get(q);
  const f402 = store.fantasy402PlayerById.get(q);
  const caRow = store.customerAuditById.get(q);
  if (!gs && !ppm && !f402 && !caRow) {
    const matches = new Set<string>();
    for (const key of store.ppmPlayerById.keys()) {
      if (key.includes(q)) matches.add(key);
      if (matches.size >= 8) break;
    }
    for (const key of store.gsPlayerById.keys()) {
      if (key.includes(q)) matches.add(key);
      if (matches.size >= 12) break;
    }
    for (const key of store.fantasy402PlayerById.keys()) {
      if (key.includes(q)) matches.add(key);
      if (matches.size >= 14) break;
    }
    if (matches.size > 0) {
      const list = [...matches].slice(0, 9);
      const buttons: InlineButton[][] = [];
      for (let i = 0; i < list.length; i += 3) {
        buttons.push(
          list.slice(i, i + 3).map((id) => ({ text: id, callback_data: 'player:' + id })),
        );
      }
      return {
        parseMode: 'HTML',
        text: `No exact match for <code>${esc(rawArg)}</code>. Did you mean one of these?`,
        replyMarkup: { inline_keyboard: buttons },
      };
    }
    return {
      parseMode: 'HTML',
      text: `Player <code>${esc(rawArg)}</code> was not found in gsLive, gsBuilder (PPM), or Fantasy402 data.`,
    };
  }

  const playerId = ppm?.playerId || gs?.playerId || f402?.playerId || caRow?.customerId || q;
  const agent = ppm?.agent || gs?.agent || f402?.agent || caRow?.agent || '—';
  const stat = store.gsStatById?.get(q);
  const foren = store.gsForensicById.get(q);
  const pat = store.gsPatternById.get(q);
  const pred = store.gsPredById.get(q);
  const diag = store.gsDiagById.get(q);
  const micro = store.gsMicroById?.get(q);
  const betlog = store.gsBetlogById?.get(q);
  const linkage = store.gsLinkageById?.get(q);
  const breakdown = buildCustomerFlagBreakdown(store, playerId);

  const gsProfit = numVal(gs?.profit);
  const ppmProfit = numVal(ppm?.profit);
  const combined = gsProfit + ppmProfit;
  const statusIcon = breakdown.isFlagged
    ? gs?.severity === 'high' || ppm?.severity === 'high'
      ? '🔴'
      : gs?.severity === 'medium' || ppm?.severity === 'medium'
        ? '🟠'
        : '🟡'
    : '⚪';

  const lines: string[] = [
    `🔎 <b>Unified Profile: <code>${esc(playerId)}</code></b> (Agent: <b>${esc(agent)}</b>)`,
    `Status: ${statusIcon} <b>${esc(breakdown.headline)}</b> · Combined P&amp;L: <b>${moneySigned(combined)}</b>`,
  ];

  // Why Flagged / Verdict section right at the top
  if (breakdown.reasons.length > 0) {
    lines.push('', breakdown.isFlagged ? '🚨 <b>Why Flagged</b>' : 'ℹ️ <b>Screening Verdict</b>');
    for (const r of breakdown.reasons) {
      lines.push(`• <b>${esc(r.label)}:</b> ${esc(r.detail)}`);
    }
  }

  // Trader remediation action or cross-platform asymmetry
  if (breakdown.traderAction) {
    const ac = breakdown.traderAction;
    const isRingAction = (ac.targetType ?? '').toLowerCase() !== 'player';
    lines.push(
      '',
      `⚡ <b>Recommended Action (#${esc(ac.priorityRank)} · ${esc((ac.urgency ?? '').toUpperCase())}${isRingAction ? ' · ' + esc(ac.targetId) : ''})</b>`,
      `• <code>${esc(ac.vulnerability)}</code> · cur ${money(numVal(ac.currentCollar))}/${esc(ac.currentDelaySec)}s → <b>${esc(ac.recommendedCollar)}</b> · <b>${esc(ac.recommendedDelaySec)}</b>`,
      `• <i>${esc(ac.recommendedActionSpec)}</i>`,
    );
  } else if (breakdown.asymmetry) {
    const asy = breakdown.asymmetry;
    lines.push(
      '',
      `🔀 <b>Cross-Platform Asymmetry (<code>${esc(asy.asymmetryKind)}</code>)</b>`,
      `• <i>${esc(asy.remediationNote)}</i>`,
    );
  }

  const custAudit = store.customerAuditById.get(q);
  if (custAudit) {
    lines.push(
      '',
      `🧾 <b>Customer Audit:</b> tier <b>${esc((custAudit.tier ?? 'none').toUpperCase())}</b> · Score <b>${esc(custAudit.auditScore)}/100</b> (${esc(custAudit.ruleCount)} rules)`,
    );
    if (custAudit.rules) {
      lines.push(
        `• Rules: <code>${esc(custAudit.rules)}</code> · Full audit card: <code>/customers ${esc(playerId)}</code>`,
      );
    }
  }

  if (gs) {
    const flagsText = (gs.flags ?? '')
      .split(';')
      .filter((f) => f && f !== 'statistical_screen')
      .join(', ');
    lines.push(
      '',
      `📊 <b>gsLive</b> [${esc(gs.severity)}]`,
      `• ${esc(gs.tickets)} tickets (${esc(gs.wins)}W-${esc(gs.losses)}L, exp ${numVal(gs.expectedWins).toFixed(1)}W) · Risk ${money(numVal(gs.risk))} · P&amp;L <b>${moneySigned(gsProfit)}</b> (${pct(numVal(gs.roi))} ROI)`,
      `• Win Z <b>${numVal(gs.winZ).toFixed(2)}</b> (q ${numVal(gs.winQ).toFixed(3)}) · Profit Z <b>${numVal(gs.profitZ).toFixed(2)}</b> (q ${numVal(gs.profitQ).toFixed(3)}) · CUSUM <b>${numVal(gs.cusumWinRatio).toFixed(2)}</b> · Avg odds ${numVal(gs.avgOdds).toFixed(2)}`,
      `• Top: ${esc(gs.topSport)} / ${esc(gs.topLeague)} · [${esc(gs.topMarketId)}] ${esc(gs.topMarket)}`,
    );
    if (stat && (breakdown.gsFlagged || numVal(stat.bootstrapIterations) > 0)) {
      const ciStr =
        numVal(stat.bootstrapIterations) > 0
          ? ` · 95% ROI CI [<b>${pct(numVal(stat.roiCiLow))}</b>, <b>${pct(numVal(stat.roiCiHigh))}</b>]`
          : '';
      lines.push(
        `• Exact tail p=<code>${numVal(stat.exactWinP) < 0.001 ? numVal(stat.exactWinP).toExponential(2) : numVal(stat.exactWinP).toFixed(4)}</code>${ciStr}`,
      );
    }
    if (foren) {
      lines.push(
        `• Ex-top win: <b>${moneySigned(numVal(foren.profitExcludingTopWin))}</b> (max ${money(numVal(foren.maxWin))}, ${pct(numVal(foren.topWinShare))} share) · Live ${pct(numVal(foren.liveShare))} · Max streak ${esc(foren.longestWinStreak)}W · ${esc(foren.ipCount)} IP${numVal(foren.ipCount) === 1 ? '' : 's'}${foren.userGroupIds ? ' · Grp <code>' + esc(foren.userGroupIds) + '</code>' : ''}`,
      );
    }
    if (micro || betlog) {
      const ctrlParts: string[] = [];
      if (micro) {
        ctrlParts.push(
          `Sharp <b>${esc(micro.sharpExecutionScore)}/100</b>`,
          `Collar ${money(numVal(micro.avgOfferedLimit))} (<code>${esc(micro.collarStatus)}</code>)`,
          `MaxLim <b>${pct(numVal(micro.maxLimitShare))}</b> (${esc(micro.maxLimitTickets)}/${esc(micro.tickets)})`,
        );
        if (numVal(micro.toWinSizingShare) > 0)
          ctrlParts.push(`To-Win ${pct(numVal(micro.toWinSizingShare))}`);
        if (numVal(micro.altLineShare) > 0)
          ctrlParts.push(`Alt ${pct(numVal(micro.altLineShare))}`);
      }
      if (betlog) {
        ctrlParts.push(
          `Profile <code>${esc(betlog.primaryProfile || '—')}</code>${betlog.profileSwitched === 'true' ? ' ⚠️SWITCHED' : ''}`,
          `Hold ${betlog.minDelaySec === betlog.maxDelaySec ? esc(betlog.maxDelaySec) + 's' : esc(betlog.minDelaySec) + '–' + esc(betlog.maxDelaySec) + 's'} (med ${numVal(betlog.medianAcceptLatencySec).toFixed(1)}s)`,
        );
      }
      lines.push(`• Controls: ${ctrlParts.join(' · ')}`);
    }
    if (flagsText) {
      lines.push(`• Screen flags: <code>${esc(flagsText)}</code>`);
    }
    if (pat?.archetype) {
      lines.push(
        `• Archetype: <code>${esc(pat.archetype)}</code>${pat.ringClusterId ? ` · Ring <b>${esc(pat.ringClusterId)}</b>` : ''}${pred ? ` · Next-window +prob <b>${pct(numVal(pred.predictedPositiveProb))}</b>` : ''}`,
      );
    } else if (pred) {
      lines.push(`• Next-window +prob: <b>${pct(numVal(pred.predictedPositiveProb))}</b>`);
    }
    if (breakdown.patternHighlights.length > 0) {
      lines.push(`• Behavior: ${esc(breakdown.patternHighlights.slice(0, 8).join(', '))}`);
    }
    if (diag) {
      lines.push(
        `• ⚠️ Recon mismatch: <code>${esc(diag.bestMatchingBasis)}</code> (${esc(diag.causeHint)})`,
      );
    }

    // Top gsLive winning ticket evidence preview
    const gsEv = store.gsEvidenceByPlayer.get(q) ?? [];
    if (gsEv.length > 0) {
      const topWins = [...gsEv]
        .filter((r) => numVal(r.groupResult) > 0)
        .sort((a, b) => numVal(b.groupResult) - numVal(a.groupResult))
        .slice(0, 3);
      if (topWins.length > 0) {
        lines.push('', `🎟 <b>Top gsLive Winning Tickets (${gsEv.length} stored)</b>`);
        for (const t of topWins) {
          const tags = [
            numVal(t.isMaxLimit) === 1 ? 'MAX' : '',
            numVal(t.hasAltLine) === 1 ? 'ALT' : '',
            t.supplementalState ? 'SUPP:' + t.supplementalState : '',
          ]
            .filter(Boolean)
            .join(',');
          lines.push(
            `• ✅ <b>${moneySigned(numVal(t.groupResult))}</b> (${money(numVal(t.bet))} @ ${numVal(t.finalOdds).toFixed(2)}${tags ? ' [' + esc(tags) + ']' : ''}) · ${esc(t.ticketSport || t.topSport)}${t.ticketLeague ? '/' + esc(t.ticketLeague) : ''} [${esc(t.ticketMarketId || '')}] ${esc(t.ticketMarket || t.topMarket)}${t.acceptLatencySec ? ' · ' + numVal(t.acceptLatencySec).toFixed(1) + 's/' + esc(t.configuredDelay || '5') + 's' : ''}`,
          );
        }
      }
    }
  } else {
    lines.push('', '<b>gsLive:</b> Not active in gsLive export');
  }

  if (ppm) {
    lines.push(
      '',
      `💎 <b>PPM (Props &amp; Parlays)</b> [${esc(ppm.severity)}]${ppm.qualificationChannels ? ' · <code>' + esc(ppm.qualificationChannels) + '</code>' : ''}`,
      `• ${esc(ppm.legs)} legs / ${esc(ppm.tickets)} tix (${esc(ppm.wins)}W-${esc(ppm.losses)}L) · Risk ${money(numVal(ppm.risk))} · P&amp;L <b>${moneySigned(ppmProfit)}</b> (${pct(numVal(ppm.roi))} ROI)`,
      `• Ex-top leg: <b>${moneySigned(numVal(ppm.profitExTopLeg))}</b> · Win Z <b>${numVal(ppm.winZ).toFixed(2)}</b> · Profit Z <b>${numVal(ppm.profitZ).toFixed(2)}</b> · EV-Alpha Z <b>${numVal(ppm.evAlphaZ).toFixed(2)}</b>`,
      `• Book EV: ${moneySigned(numVal(ppm.evSum))} · +EV legs: <b>${esc(ppm.positiveEvLegs)}</b> (${pct(numVal(ppm.positiveEvShare))}) · Streak ${esc(ppm.longestWinStreak)}W`,
      `• Top: Ev <code>${esc(ppm.topEventId || '—')}</code> · ${esc(ppm.topSport)}/${esc(ppm.topLeague)} · [<code>${esc(ppm.topMarketId)}</code> ${esc(ppm.topMarketKind)}] ${esc(ppm.topMarket)}`,
    );
    if (ppm.flags) {
      lines.push(`• PPM flags: <code>${esc(ppm.flags.replaceAll(';', ', '))}</code>`);
    }
    if (ppm.sameAgentPeers) {
      lines.push(
        `• Same-agent peers: <code>${esc(ppm.sameAgentPeers.replaceAll(';', ', '))}</code>`,
      );
    }
  } else {
    lines.push('', '<b>PPM:</b> Not active in PPM export');
  }

  if (f402) {
    const fCustFlags =
      f402.customerFlagsCount !== undefined && f402.customerFlagsCount !== ''
        ? numVal(f402.customerFlagsCount)
        : numVal(f402.flagsCount);
    const fCtxFlags = numVal(f402.contextFlagsCount);
    lines.push(
      '',
      `🔵 <b>Fantasy402 (Buckeye PPH)</b> · ${fCustFlags > 0 ? '⚠️ ' + esc(fCustFlags) + ' customer rule flags' : '✅ No customer-targeted flags'}${fCtxFlags > 0 ? ' (+ ' + esc(fCtxFlags) + ' market-velocity context)' : ''}`,
      `• ${esc(f402.wagers)} open tickets · Open risk <b>${money(numVal(f402.openRisk))}</b> · To-win ${money(numVal(f402.toWin))} (${numVal(f402.legsCount)} legs)`,
      `• Writers: 🟢 gsLive ${esc(f402.gsliveWriterWagers)} · 🟣 gsBuilder ${esc(f402.gsbuilderWriterWagers)} · 🌐 internet ${esc(f402.internetWriterWagers)} · Cross-writer tickets: <b>${esc(f402.crossWriterWagers)}</b> · ALERT writer: <b>${esc(f402.alertWriterWagers ?? 0)}</b>${numVal(f402.blockedWriterWagers) > 0 ? ' · BLOCKED: <b>' + esc(f402.blockedWriterWagers) + '</b>' : ''}`,
    );
    if (f402.flagRules) {
      lines.push(`• F402 rules: <code>${esc(String(f402.flagRules).replaceAll(';', ', '))}</code>`);
    }
    if (f402.siblingIds) {
      lines.push(
        `• Sibling sub-account handles (distinct accounts sharing base stem): <code>${esc(String(f402.siblingIds).replaceAll(';', ', '))}</code>`,
      );
    }
    const f402Wagers = (store.fantasy402WagersByPlayer.get(q) ?? []).slice(0, 3);
    for (const w of f402Wagers) {
      lines.push(
        `  ↳ ${money(numVal(w.risk))} → ${money(numVal(w.toWin))} [${esc(w.writer)}] ${esc((w.summary ?? '').slice(0, 58))}`,
      );
    }
  }

  const links = breakdown.ppmLinks;
  if (links.length > 0) {
    lines.push('', `<b>Co-Bet &amp; IP Links (${links.length})</b>`);
    for (const r of links.slice(0, 6)) {
      const flipped = r.peerPlayerId?.toUpperCase() === q;
      const other = flipped ? r.sharpPlayerId! : r.peerPlayerId!;
      const before = flipped ? r.peerAfterCount : r.peerBeforeCount;
      const after = flipped ? r.peerBeforeCount : r.peerAfterCount;
      const med =
        flipped && r.medianDeltaSec ? String(-Number(r.medianDeltaSec)) : r.medianDeltaSec;
      const role = flipped
        ? r.timingRole === 'peer_before_leader'
          ? 'peer AFTER'
          : r.timingRole === 'peer_after_follower'
            ? 'peer BEFORE'
            : r.timingRole
        : r.timingRole === 'peer_before_leader'
          ? 'peer BEFORE'
          : r.timingRole === 'peer_after_follower'
            ? 'peer AFTER'
            : r.timingRole;
      const ipTag = r.dedicatedSharedIps
        ? ` · 🔴 DED IP <code>${esc(r.dedicatedSharedIps)}</code>`
        : r.relaySharedIps
          ? ` · 🟡 RELAY IP`
          : '';
      lines.push(
        `• <code>${esc(other)}</code> (${esc(role)}, ${before}b/${after}a, med ${fmtDelta(med)}, ${esc(r.matchingPlays)} plays, conf ${esc(r.confidenceScore)}%)${ipTag}`,
      );
    }
  }

  const gsEdges = breakdown.gsEdges;
  if (gsEdges.length > 0 || breakdown.ringCluster) {
    const ringHeader = breakdown.ringCluster
      ? ` · <b>${esc(breakdown.ringCluster.clusterId)}</b> (${esc(breakdown.ringCluster.memberCount)} accts, ${moneySigned(numVal(breakdown.ringCluster.combinedProfit))})`
      : '';
    lines.push('', `🕸 <b>gsLive Ring Edges (${gsEdges.length})</b>${ringHeader}`);
    if (breakdown.ringCluster) {
      const rc = breakdown.ringCluster;
      lines.push(
        `• Cluster: ${esc(rc.label)} · Members: <code>${esc((rc.members ?? '').replaceAll(';', ', '))}</code>${rc.dedicatedIps ? ' · DED IP <code>' + esc(rc.dedicatedIps) + '</code>' : ''}`,
      );
    }
    for (const e of gsEdges.slice(0, 4)) {
      const isA = e.playerA?.toUpperCase() === q;
      const other = isA ? e.playerB : e.playerA;
      const otherSev = isA ? e.severityB : e.severityA;
      const otherAgent = isA ? e.agentB : e.agentA;
      const otherProfit = numVal(isA ? e.profitB : e.profitA);
      const extras = [
        e.sharedGroups ? 'grp <code>' + esc(e.sharedGroups) + '</code>' : '',
        e.dedicatedIps ? '🔴 DED IP <code>' + esc(e.dedicatedIps) + '</code>' : '',
        e.relayIps ? '🟡 RELAY IP' : '',
        numVal(e.syncCoBets) > 0 ? esc(e.syncCoBets) + ' sync co-bets' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      lines.push(
        `• <code>${esc(other)}</code> [${esc(otherSev)} · ${esc(otherAgent)} · ${moneySigned(otherProfit)}] — conf ${esc(e.confidenceScore)}% · ${esc(describeGsSignal(e.primarySignal ?? ''))}${extras ? ' · ' + extras : ''}`,
      );
    }
    if (linkage && numVal(linkage.sameGroupPeerCount) > 0 && gsEdges.length > 0) {
      lines.push(
        `• Group context: ${esc(linkage.sameGroupFlaggedPeerCount)} flagged peers in group <code>${esc(linkage.sameGroupIds)}</code> (${esc(linkage.sameGroupPeerCount)} total accounts in group)`,
      );
    }
  }

  const actionRow1: InlineButton[] = [];
  if (store.hasPpmDossier(playerId)) {
    actionRow1.push({
      text: '🟣 Send gsBuilder Dossier',
      callback_data: 'dossier_ppm:' + playerId,
    });
  }
  if (store.hasGsDossier(playerId)) {
    actionRow1.push({ text: '🔵 Send gsLive Dossier', callback_data: 'dossier_gs:' + playerId });
  }
  const hasGsTickets = (store.gsEvidenceByPlayer.get(q) ?? []).length > 0;
  const hasPpmLegs = (store.ppmLegsByPlayer.get(q) ?? []).length > 0;
  const hasF402Wagers = (store.fantasy402WagersByPlayer.get(q) ?? []).length > 0;
  const actionRow2: InlineButton[] = [];
  if (hasGsTickets || hasPpmLegs || hasF402Wagers) {
    actionRow2.push({ text: '🎟 Tickets / Legs', callback_data: 'tickets:' + playerId });
  }
  actionRow2.push(
    { text: '🤝 Co-Bet Plays', callback_data: 'plays:' + playerId },
    { text: '🌐 IP Check', callback_data: 'ip:' + playerId },
  );
  if (agent && agent !== '—') {
    actionRow2.push({ text: '🏢 ' + agent, callback_data: 'agent:' + agent });
  }
  const keyboard: InlineButton[][] = [];
  if (isHttpsUrl(ctx.miniAppUrl)) {
    keyboard.push([
      {
        text: '📱 Open ' + playerId + ' in Mini App',
        web_app: {
          url: appUrl(ctx.miniAppUrl, 'player=' + encodeURIComponent(playerId), ctx.miniAppApiKey),
        },
      },
    ]);
  }
  if (f402) {
    keyboard.push([
      {
        text: '🔗 Open ' + playerId + ' on fantasy402.com ↗',
        url: managerToolsBetHistoryUrl('fantasy402', { partnerUserId: playerId }),
      },
    ]);
  }
  if (caRow) {
    keyboard.push([
      {
        text:
          '🧾 Customer Audit (' +
          (caRow.tier ?? 'none').toUpperCase() +
          ' · ' +
          (caRow.auditScore ?? '0') +
          ')',
        callback_data: 'cmd:customers ' + playerId,
      },
    ]);
  }
  if (actionRow1.length) keyboard.push(actionRow1);
  keyboard.push(actionRow2);
  if (store.playerProfileById?.has(q) || (store.profileLegs?.length ?? 0) > 0) {
    keyboard.push([
      {
        text: '📐 Canonical Sibling & Period/Market Slices',
        callback_data: 'profile:' + playerId,
      },
    ]);
  }
  const isWatched = (ctx.watchlist ?? []).includes(playerId.toUpperCase());
  keyboard.push([
    {
      text: isWatched ? '★ Remove from Watchlist' : '⭐ Add to Watchlist',
      callback_data: (isWatched ? 'unwatch:' : 'watch:') + playerId,
    },
  ]);

  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: keyboard },
  };
}

function handlePlayerTickets(store: AuditBotStore, rawArg: string): BotResponse {
  const q = rawArg.trim().toUpperCase();
  if (!q) {
    return {
      parseMode: 'HTML',
      text: 'Usage: <code>/tickets PLAYER_ID</code> (e.g. <code>/tickets EMM102</code>)',
    };
  }
  const gsRows = store.gsEvidenceByPlayer.get(q) ?? [];
  const ppmRows = store.ppmLegsByPlayer.get(q) ?? [];
  const f402Rows = store.fantasy402WagersByPlayer.get(q) ?? [];
  const lines: string[] = [`🎟 <b>Ticket &amp; Leg Evidence: <code>${esc(q)}</code></b>`];

  if (gsRows.length > 0) {
    const sorted = [...gsRows].sort(
      (a, b) => Math.abs(numVal(b.groupResult)) - Math.abs(numVal(a.groupResult)),
    );
    lines.push(
      '',
      `<b>gsLive Tickets (${gsRows.length} total, top ${Math.min(12, sorted.length)} by P&amp;L)</b>`,
    );
    for (const t of sorted.slice(0, 12)) {
      const icon = numVal(t.won) === 1 ? '✅' : '❌';
      const tags = [
        numVal(t.isMaxLimit) === 1 ? 'MAX' : '',
        numVal(t.hasAltLine) === 1 ? 'ALT' : '',
        t.supplementalState ? 'SUPP:' + t.supplementalState : '',
      ]
        .filter(Boolean)
        .join(',');
      lines.push(
        `${icon} <b>${moneySigned(numVal(t.groupResult))}</b> (${money(numVal(t.bet))} @ ${numVal(t.finalOdds).toFixed(2)}${tags ? ' [' + esc(tags) + ']' : ''}) · <code>#${esc(t.ticketNumber || t.ticketId)}</code>`,
        `   ${esc(t.ticketSport || t.topSport)}${t.ticketLeague ? ' / ' + esc(t.ticketLeague) : ''} · [${esc(t.ticketMarketId || '')}] ${esc(t.ticketMarket || t.topMarket)} · z=${numVal(t.winZContribution).toFixed(2)}${t.acceptLatencySec ? ' · hold ' + numVal(t.acceptLatencySec).toFixed(1) + 's/' + esc(t.configuredDelay || '5') + 's' : ''}`,
      );
    }
  }

  if (ppmRows.length > 0) {
    const sortedPpm = [...ppmRows].sort(
      (a, b) =>
        numVal(b.ev) - numVal(a.ev) || Math.abs(numVal(b.result)) - Math.abs(numVal(a.result)),
    );
    lines.push(
      '',
      `<b>PPM Legs (${ppmRows.length} total, top ${Math.min(10, sortedPpm.length)} by EV/P&amp;L)</b>`,
    );
    for (const l of sortedPpm.slice(0, 10)) {
      const icon = numVal(l.won) === 1 ? '✅' : '❌';
      lines.push(
        `${icon} <b>${moneySigned(numVal(l.result))}</b> (risk ${money(numVal(l.risk))} @ ${numVal(l.decimalOdds).toFixed(2)} · EV ${moneySigned(numVal(l.ev))}) · ${esc(l.sport)}/${esc(l.league)} [${esc(l.marketId)}] ${esc(l.market)}`,
      );
    }
  }

  if (f402Rows.length > 0) {
    lines.push('', `<b>Fantasy402 Open Wagers (${f402Rows.length} live)</b>`);
    for (const w of f402Rows.slice(0, 10)) {
      lines.push(
        `• <b>${money(numVal(w.risk))}</b> → ${money(numVal(w.toWin))} [${esc(w.writer)} · ${esc(w.wagerType)}] #${esc(w.wagerNumber)} · ${esc((w.summary ?? '').slice(0, 70))}`,
      );
    }
  }

  if (gsRows.length === 0 && ppmRows.length === 0 && f402Rows.length === 0) {
    lines.push(
      '',
      `No per-ticket evidence rows stored for <code>${esc(q)}</code> (ticket evidence is emitted for flagged/watch candidates).`,
    );
  }

  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [[{ text: '⬅️ Back to ' + q, callback_data: 'player:' + q }]],
    },
  };
}

function handleDossier(
  store: AuditBotStore,
  rawArg: string,
  which: 'both' | 'ppm' | 'gs' = 'both',
): BotResponse {
  const q = rawArg.trim().toUpperCase();
  if (!q) {
    return {
      parseMode: 'HTML',
      text: 'Usage: <code>/dossier PLAYER_ID</code> — sends interactive HTML dossier file(s) directly to Telegram.',
    };
  }
  const ppmRow = store.ppmPlayerById.get(q);
  const gsRow = store.gsPlayerById.get(q);
  const playerId = ppmRow?.playerId || gsRow?.playerId || rawArg.trim();
  const docs: BotDocument[] = [];
  if ((which === 'both' || which === 'ppm') && store.hasPpmDossier(playerId)) {
    docs.push({
      path: store.ppmDossierPath(playerId),
      caption: `PPM Sharp Dossier — ${playerId} (${ppmRow?.severity ?? 'watch'}, ${moneySigned(numVal(ppmRow?.profit))})`,
    });
  }
  if ((which === 'both' || which === 'gs') && store.hasGsDossier(playerId)) {
    docs.push({
      path: store.gsDossierPath(playerId),
      caption: `gsLive Forensic Dossier — ${playerId} (${gsRow?.severity ?? 'alert'}, ${moneySigned(numVal(gsRow?.profit))})`,
    });
  }
  if (docs.length === 0) {
    return {
      parseMode: 'HTML',
      text: `No HTML dossier file exists for <code>${esc(playerId)}</code>. Use <code>/player ${esc(playerId)}</code> for their text summary.`,
    };
  }
  return {
    parseMode: 'HTML',
    text: `📎 Sending <b>${docs.length}</b> interactive HTML dossier file(s) for <code>${esc(playerId)}</code>…`,
    documents: docs,
  };
}

function handleAlerts(store: AuditBotStore, filterArg: string): BotResponse {
  const flt = filterArg.trim().toLowerCase();
  const candidates = store.playerScores.filter((p) => {
    const sev = (p.severity ?? 'none').toLowerCase();
    if (sev === 'none') return false;
    return !flt || flt === 'all' || sev === flt;
  });
  const lines = [`🎯 <b>gsLive Winning-Player Alerts &amp; Watch (${candidates.length})</b>`, ''];
  const buttons: InlineButton[][] = [];
  for (const p of candidates.slice(0, 18)) {
    const f = store.gsForensicById.get((p.playerId ?? '').toUpperCase());
    lines.push(
      `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] (${esc(p.agent)}) — <b>${moneySigned(numVal(p.profit))}</b> (ex-top ${moneySigned(numVal(f?.profitExcludingTopWin))}) · ${esc(p.tickets)}t · Z ${numVal(p.winZ).toFixed(2)}/${numVal(p.profitZ).toFixed(2)}`,
    );
  }
  const topIds = candidates.slice(0, 9).map((p) => p.playerId!);
  for (let i = 0; i < topIds.length; i += 3) {
    buttons.push(topIds.slice(i, i + 3).map((id) => ({ text: id, callback_data: 'player:' + id })));
  }
  buttons.push([
    { text: 'All', callback_data: 'alerts:all' },
    { text: 'High', callback_data: 'alerts:high' },
    { text: 'Medium', callback_data: 'alerts:medium' },
    { text: 'Watch', callback_data: 'alerts:watch' },
  ]);
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: buttons },
  };
}

function handlePpm(store: AuditBotStore, filterArg: string): BotResponse {
  const flt = filterArg.trim().toLowerCase();
  const filtered = store.ppmSharps.filter((p) => {
    if (!flt || flt === 'all') return true;
    const sev = (p.severity ?? '').toLowerCase();
    const ch = (p.qualificationChannels ?? '').toLowerCase();
    if (['high', 'medium', 'low', 'watch'].includes(flt)) return sev === flt;
    if (flt === 'ev') return ch.includes('ev_hunter');
    if (flt === 'profit') return ch.includes('high_persistent_profit');
    if (flt === 'burst') return ch.includes('low_leg_high_z');
    if (flt === 'linked') return ch.includes('syndicate_linked_peer');
    if (flt === 'overlap') return ch.includes('gslive_flagged_overlap');
    return ch.includes(flt) || (p.agent ?? '').toLowerCase().includes(flt);
  });

  const lines = [
    `🟣 <b>gsBuilder · PPM Sharp, +EV &amp; Linked Profiles${flt && flt !== 'all' ? ' (' + esc(flt) + ')' : ''} — ${filtered.length} total</b>`,
    '',
  ];
  for (const p of filtered.slice(0, 20)) {
    lines.push(
      `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] (${esc(p.agent)}) — <b>${moneySigned(numVal(p.profit))}</b> (ex ${moneySigned(numVal(p.profitExTopLeg))}) · ${esc(p.legs)}L · Z ${numVal(p.winZ).toFixed(2)}/${numVal(p.profitZ).toFixed(2)} · +EV ${esc(p.positiveEvLegs)}`,
    );
  }
  if (filtered.length > 20) {
    lines.push(
      `<i>…and ${filtered.length - 20} more. Filter via <code>/gsbuilder medium|low|ev|profit|burst|linked</code> or open <code>/app</code>.</i>`,
    );
  }
  const topIds = filtered.slice(0, 9).map((p) => p.playerId!);
  const buttons: InlineButton[][] = [];
  for (let i = 0; i < topIds.length; i += 3) {
    buttons.push(topIds.slice(i, i + 3).map((id) => ({ text: id, callback_data: 'player:' + id })));
  }
  buttons.push([
    { text: 'Medium', callback_data: 'ppm:medium' },
    { text: 'Low', callback_data: 'ppm:low' },
    { text: '+EV Hunters', callback_data: 'ppm:ev' },
    { text: 'Linked Peers', callback_data: 'ppm:linked' },
  ]);
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: buttons },
  };
}

function handleChains(store: AuditBotStore, ctx: BotRouteContext = {}): BotResponse {
  const lines = [
    `🔗 <b>Directed Firing-Order Syndicate Chains (${store.ppmCoBetChains.length} gsBuilder + ${store.linkageClusters.length} gsLive)</b>`,
    '',
    '<b>🟣 gsBuilder (PPM) Firing Chains (1st Leader → Followers)</b>',
  ];
  for (const c of store.ppmCoBetChains) {
    const ip = c.dedicatedIps
      ? ` · 🔴 DED <code>${esc(c.dedicatedIps)}</code>`
      : c.relayIps
        ? ' · 🟡 RELAY'
        : '';
    lines.push(
      `• <b>${esc(c.chainId)}</b> (${esc(c.label)}): <code>${esc(c.firingSummary)}</code>\n  ${esc(c.totalEdgeMatches)} matches (${esc(c.tightSync60s)} ≤60s · ${pct(numVal(c.samePriceShare))} same-px) · P&amp;L <b>${moneySigned(numVal(c.combinedProfit))}</b>${ip}`,
    );
  }
  if (store.linkageClusters.length > 0) {
    lines.push('', '<b>gsLive Multi-Signal Rings</b>');
    for (const c of store.linkageClusters.slice(0, 8)) {
      lines.push(
        `• <b>${esc(c.clusterId)}</b> (${esc(c.label)}): <code>${esc((c.members ?? '').replaceAll(';', ', '))}</code> — <b>${moneySigned(numVal(c.combinedProfit))}</b>${c.dedicatedIps ? ' · 🔴 DED ' + esc(c.dedicatedIps) : ''}`,
      );
    }
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        ...(isHttpsUrl(ctx.miniAppUrl)
          ? [
              [
                {
                  text: '📱 Open Chains & Play-by-Play in Mini App',
                  web_app: { url: appUrl(ctx.miniAppUrl, 'tab=chains', ctx.miniAppApiKey) },
                },
              ],
            ]
          : []),
        [
          { text: '🌐 Dedicated IPs', callback_data: 'cmd:ip' },
          { text: '🤝 Co-Bet Monitor', callback_data: 'cmd:cobet' },
          { text: '📥 Chains CSV', callback_data: 'export:ppm-chains' },
        ],
      ],
    },
  };
}

function handleCoBet(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toLowerCase();
  const rows = store.ppmCoBetLinks.filter((r) => {
    if (!q || q === 'all') return true;
    if (q === 'before') return r.timingRole === 'peer_before_leader';
    if (q === 'after') return r.timingRole === 'peer_after_follower';
    if (q === 'sync') return numVal(r.syncWithin60s) >= 2;
    if (q === 'sameprice') return r.mechanism === 'same_price_collar_split';
    if (q === 'ip')
      return r.ipCrossRefStatus === 'dedicated_ip_match' || r.ipCrossRefStatus === 'relay_ip_match';
    return (
      (r.sharpPlayerId ?? '').toLowerCase().includes(q) ||
      (r.peerPlayerId ?? '').toLowerCase().includes(q) ||
      (r.sharpAgent ?? '').toLowerCase().includes(q) ||
      (r.peerAgent ?? '').toLowerCase().includes(q)
    );
  });

  const lines = [
    `🤝 <b>gsBuilder (PPM) Co-Betting Lead/Lag Monitor${q && q !== 'all' ? ' (' + esc(q) + ')' : ''} — ${rows.length} pairs</b>`,
    '<i>Δt = peer time − sharp time (negative = peer bet BEFORE sharp)</i>',
    '',
  ];
  for (const r of rows.slice(0, 16)) {
    const tag =
      r.timingRole === 'peer_before_leader'
        ? '⏪ BEFORE'
        : r.timingRole === 'peer_after_follower'
          ? '⏩ AFTER'
          : r.timingRole === 'simultaneous'
            ? '⚡ SIMUL'
            : r.timingRole === 'ip_only'
              ? '🌐 IP-ONLY'
              : '↔️ MIXED';
    const ip = r.dedicatedSharedIps ? ` · 🔴 ${esc(r.dedicatedSharedIps)}` : '';
    lines.push(
      `• <code>${esc(r.sharpPlayerId)}</code> ↔ <code>${esc(r.peerPlayerId)}</code> [${tag} · ${esc(r.confidenceScore)}%]\n  ${esc(r.matchingPlays)} plays (${esc(r.syncWithin60s)} ≤60s · ${esc(r.samePriceCount)} same-px) · ${esc(r.peerBeforeCount)}b/${esc(r.peerAfterCount)}a · med ${fmtDelta(r.medianDeltaSec)}${ip}`,
    );
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '⏪ Peer BEFORE', callback_data: 'cobet:before' },
          { text: '⏩ Peer AFTER', callback_data: 'cobet:after' },
          { text: '⚡ ≤60s Sync', callback_data: 'cobet:sync' },
        ],
        [
          { text: '🎯 Same-Price Split', callback_data: 'cobet:sameprice' },
          { text: '🌐 IP Matches', callback_data: 'cobet:ip' },
          { text: '📥 Linkage CSV', callback_data: 'export:ppm-linkage' },
        ],
      ],
    },
  };
}

function handlePlays(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toLowerCase();
  const rows = store.ppmCoBetEvidence.filter((p) => {
    if (!q) return true;
    return (
      (p.leaderId ?? '').toLowerCase().includes(q) ||
      (p.followerId ?? '').toLowerCase().includes(q) ||
      (p.eventId ?? '').toLowerCase().includes(q) ||
      (p.marketId ?? '').toLowerCase().includes(q) ||
      (p.eventDetails ?? '').toLowerCase().includes(q)
    );
  });

  if (rows.length === 0) {
    return {
      parseMode: 'HTML',
      text: `No side-by-side co-bet plays matched <code>${esc(arg)}</code>. Try <code>/plays TOWN111</code>, <code>/plays JKK1095</code>, or <code>/plays TD114</code>.`,
    };
  }
  const lines = [
    `📋 <b>gsBuilder (PPM) Side-by-Side Play-by-Play Co-Bet Evidence${q ? ' (' + esc(arg) + ')' : ''} — ${rows.length} rows</b>`,
    '',
  ];
  for (const p of rows.slice(0, 12)) {
    const impact =
      p.priceImpact === 'same_price'
        ? 'SAME PX'
        : p.priceImpact === 'worse_for_follower'
          ? `WORSE (${p.oddsMove})`
          : `BETTER (+${p.oddsMove})`;
    const mtUrl = p.eventId
      ? ` <a href="${esc(managerToolsBetHistoryUrl('gsbuilder', { eventId: p.eventId }))}">MT ↗</a>`
      : '';
    lines.push(
      `• <b>Δ ${fmtDelta(p.deltaSec)}</b> · <code>${esc(p.leaderId)}</code> (@${esc(p.leaderOdds)}, ${money(numVal(p.leaderRisk))}) → <code>${esc(p.followerId)}</code> (@${esc(p.followerOdds)}, ${money(numVal(p.followerRisk))}) [${impact}]\n  Ev <code>${esc(p.eventId)}</code>${mtUrl} [${esc(p.marketId)} ${esc(p.marketKind)}] · ${esc((p.eventDetails ?? '').slice(0, 60))} · P&amp;L <b>${moneySigned(numVal(p.leaderResult) + numVal(p.followerResult))}</b>`,
    );
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [{ text: '📥 Download Full Evidence CSV', callback_data: 'export:ppm-evidence' }],
      ],
    },
  };
}

function handleIp(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toLowerCase();
  const ppmDed = store.ppmCoBetLinks.filter((r) => r.ipCrossRefStatus === 'dedicated_ip_match');
  const ppmRelay = store.ppmCoBetLinks.filter((r) => r.ipCrossRefStatus === 'relay_ip_match');
  const gsDed = store.linkageEdges.filter((e) => (e.dedicatedIps ?? '').trim() !== '');

  if (!q) {
    const lines = [
      `🌐 <b>Dedicated IP Cross-Reference Matches</b>`,
      '',
      `<b>🟣 gsBuilder (PPM) Sharp Dedicated IP Matches (${ppmDed.length})</b>`,
    ];
    for (const r of ppmDed) {
      lines.push(
        `• 🔴 <code>${esc(r.dedicatedSharedIps)}</code> — <code>${esc(r.sharpPlayerId)}</code> ↔ <code>${esc(r.peerPlayerId)}</code> (${esc(r.sharpAgent)}/${esc(r.peerAgent)}) · ${esc(r.matchingPlays)} plays · ${esc(r.timingRole)} · med ${fmtDelta(r.medianDeltaSec)}`,
      );
    }
    if (ppmRelay.length > 0) {
      lines.push('', `<b>🟣 gsBuilder (PPM) Relay/NAT IP Matches (${ppmRelay.length})</b>`);
      for (const r of ppmRelay.slice(0, 6)) {
        lines.push(
          `• 🟡 <code>${esc((r.relaySharedIps ?? '').split(';')[0] ?? '')}</code> — <code>${esc(r.sharpPlayerId)}</code> ↔ <code>${esc(r.peerPlayerId)}</code> (${esc(r.matchingPlays)} plays)`,
        );
      }
    }
    if (gsDed.length > 0) {
      lines.push('', `<b>gsLive Dedicated IP Edges (${gsDed.length})</b>`);
      for (const e of gsDed.slice(0, 8)) {
        lines.push(
          `• 🔴 <code>${esc(e.dedicatedIps)}</code> — <code>${esc(e.playerA)}</code> ↔ <code>${esc(e.playerB)}</code> (${esc(e.agentA)}/${esc(e.agentB)}, conf ${esc(e.confidenceScore)}%)`,
        );
      }
    }
    return {
      parseMode: 'HTML',
      text: lines.join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🔗 Syndicate Chains', callback_data: 'cmd:chains' },
            { text: '🤝 Co-Bet Monitor', callback_data: 'cmd:cobet' },
          ],
        ],
      },
    };
  }

  const matchedPpm = store.ppmCoBetLinks.filter(
    (r) =>
      (r.dedicatedSharedIps ?? '').toLowerCase().includes(q) ||
      (r.relaySharedIps ?? '').toLowerCase().includes(q) ||
      (r.sharpPlayerId ?? '').toLowerCase() === q ||
      (r.peerPlayerId ?? '').toLowerCase() === q,
  );
  const matchedGs = store.linkageEdges.filter(
    (e) =>
      (e.dedicatedIps ?? '').toLowerCase().includes(q) ||
      (e.relayIps ?? '').toLowerCase().includes(q) ||
      (e.playerA ?? '').toLowerCase() === q ||
      (e.playerB ?? '').toLowerCase() === q,
  );

  if (matchedPpm.length === 0 && matchedGs.length === 0) {
    return {
      parseMode: 'HTML',
      text: `No shared IP or co-bet IP cross-reference rows found for <code>${esc(arg)}</code>.`,
    };
  }
  const lines = [`🌐 <b>IP Cross-Reference Lookup: <code>${esc(arg)}</code></b>`, ''];
  for (const r of matchedPpm.slice(0, 12)) {
    const ipLabel = r.dedicatedSharedIps
      ? `🔴 DED <code>${esc(r.dedicatedSharedIps)}</code>`
      : r.relaySharedIps
        ? `🟡 RELAY <code>${esc(r.relaySharedIps)}</code>`
        : `⚪ ${esc(r.ipCrossRefStatus)} (${esc(r.sharpIpCount)}/${esc(r.peerIpCount)} IPs)`;
    lines.push(
      `• [PPM] <code>${esc(r.sharpPlayerId)}</code> ↔ <code>${esc(r.peerPlayerId)}</code> · ${ipLabel} · ${esc(r.matchingPlays)} plays (${esc(r.timingRole)}, med ${fmtDelta(r.medianDeltaSec)})`,
    );
  }
  for (const e of matchedGs.slice(0, 10)) {
    const ipLabel = e.dedicatedIps
      ? `🔴 DED <code>${esc(e.dedicatedIps)}</code>`
      : e.relayIps
        ? `🟡 RELAY <code>${esc(e.relayIps)}</code>`
        : esc(e.primarySignal);
    lines.push(
      `• [gsLive] <code>${esc(e.playerA)}</code> ↔ <code>${esc(e.playerB)}</code> · ${ipLabel} · conf ${esc(e.confidenceScore)}%`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n') };
}

function handleAgent(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toUpperCase();
  if (!q) {
    const topAgents = store.agentSummary.filter((a) => numVal(a.flaggedPlayers) > 0).slice(0, 12);
    const lines = ['🏢 <b>Top Agents with Flagged Players</b>', ''];
    for (const a of topAgents) {
      lines.push(
        `• <code>${esc(a.agent)}</code> — ${esc(a.flaggedPlayers)} flagged / ${esc(a.players)} players · P&amp;L <b>${moneySigned(numVal(a.profit))}</b> · Top: <code>${esc(a.topFlaggedPlayer)}</code>`,
      );
    }
    lines.push(
      '',
      'Use <code>/agent AGENT_NAME</code> (e.g. <code>/agent KFLATS69</code>, <code>/agent FRANK</code>, <code>/agent CAKEJAKE</code>).',
    );
    return { parseMode: 'HTML', text: lines.join('\n') };
  }
  const gsAgent = store.agentSummary.find((a) => (a.agent ?? '').toUpperCase() === q);
  const ppmSharps = store.ppmSharps.filter((p) => (p.agent ?? '').toUpperCase() === q);
  const ppmAll = store.ppmPlayers.filter((p) => (p.agent ?? '').toUpperCase() === q);
  const gsFlagged = store.playerScores.filter(
    (p) => (p.agent ?? '').toUpperCase() === q && (p.severity ?? 'none') !== 'none',
  );
  const f402All = store.fantasy402Players.filter((p) => (p.agent ?? '').toUpperCase() === q);
  if (!gsAgent && ppmAll.length === 0 && f402All.length === 0) {
    return { parseMode: 'HTML', text: `No agent found matching <code>${esc(arg)}</code>.` };
  }
  const ppmTotProfit = ppmAll.reduce((s, p) => s + numVal(p.profit), 0);
  const f402Risk = f402All.reduce((s, p) => s + numVal(p.openRisk), 0);
  const f402FlaggedCount = f402All.filter((p) => numVal(p.flagsCount) > 0).length;
  const lines = [`🏢 <b>Agent Profile: <code>${esc(q)}</code></b>`, ''];
  if (gsAgent) {
    lines.push(
      `<b>gsLive:</b> ${esc(gsAgent.players)} players · ${esc(gsAgent.tickets)} tickets · P&amp;L <b>${moneySigned(numVal(gsAgent.profit))}</b> (${pct(numVal(gsAgent.roi))} ROI) · ${esc(gsAgent.flaggedPlayers)} flagged`,
    );
  }
  if (ppmAll.length > 0) {
    lines.push(
      `<b>PPM:</b> ${ppmAll.length} players (${ppmSharps.length} dossiers) · Combined P&amp;L <b>${moneySigned(ppmTotProfit)}</b>`,
    );
  }
  if (f402All.length > 0) {
    lines.push(
      `<b>Fantasy402:</b> ${f402All.length} active customers · Open risk <b>${money(f402Risk)}</b> · ${f402FlaggedCount} with F402 rule flags`,
    );
  }
  if (gsFlagged.length > 0) {
    lines.push('', '<b>gsLive Flagged/Watch</b>');
    for (const p of gsFlagged.slice(0, 8)) {
      lines.push(
        `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] · ${moneySigned(numVal(p.profit))}`,
      );
    }
  }
  if (ppmSharps.length > 0) {
    lines.push('', `<b>PPM Dossier Profiles (${ppmSharps.length})</b>`);
    for (const p of ppmSharps.slice(0, 12)) {
      lines.push(
        `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] · ${moneySigned(numVal(p.profit))} · ${esc(p.legs)}L · Z ${numVal(p.winZ).toFixed(2)}/${numVal(p.profitZ).toFixed(2)}`,
      );
    }
  }
  const buttons: InlineButton[][] = [];
  const ids = [
    ...new Set([
      ...ppmSharps.map((p) => p.playerId!),
      ...gsFlagged.map((p) => p.playerId!),
      ...f402All.filter((p) => numVal(p.flagsCount) > 0).map((p) => p.playerId!),
    ]),
  ].slice(0, 9);
  for (let i = 0; i < ids.length; i += 3) {
    buttons.push(ids.slice(i, i + 3).map((id) => ({ text: id, callback_data: 'player:' + id })));
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: buttons.length ? { inline_keyboard: buttons } : undefined,
  };
}

function handleIssues(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toUpperCase();
  const domainFilter = normalizeAuditDomain(arg);
  const countByCode = (rows: readonly CsvRecord[]): Array<[string, number]> => {
    const map = new Map<string, number>();
    for (const r of rows) {
      const code = r.code || 'UNKNOWN';
      map.set(code, (map.get(code) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  };
  if (q && !domainFilter) {
    const gsM = store.issues.filter(
      (i) => (i.code ?? '').toUpperCase().includes(q) || (i.playerId ?? '').toUpperCase() === q,
    );
    const ppmM = store.ppmIssues.filter(
      (i) => (i.code ?? '').toUpperCase().includes(q) || (i.playerId ?? '').toUpperCase() === q,
    );
    const f402M = store.fantasy402Flags.filter(
      (i) =>
        (i.code ?? '').toUpperCase().includes(q) ||
        (i.playerIds ?? '').toUpperCase().includes(q) ||
        (i.playerId ?? '').toUpperCase() === q,
    );
    const lines = [
      `⚠️ <b>Issues matching <code>${esc(arg)}</code></b> (${gsM.length} gsLive · ${ppmM.length} gsBuilder · ${f402M.length} F402)`,
      '',
    ];
    for (const i of gsM.slice(0, 6)) {
      lines.push(
        `• [gsLive/${esc(i.severity)}] <code>${esc(i.code)}</code> · <code>${esc(i.playerId)}</code> · tix ${esc(i.ticketId)} · ev ${esc(i.eventId)} — ${esc(i.message)}`,
      );
    }
    for (const i of ppmM.slice(0, 6)) {
      lines.push(
        `• [gsBuilder/${esc(i.severity)}] <code>${esc(i.code)}</code> · <code>${esc(i.playerId)}</code> · ev ${esc(i.eventId)} [${esc(i.marketId)}] — ${esc(i.message)}`,
      );
    }
    for (const i of f402M.slice(0, 6)) {
      lines.push(
        `• [F402/${esc(i.severity)}] <code>${esc(i.code)}</code> · <code>${esc(i.playerIds || i.playerId)}</code> — ${esc((i.message ?? '').slice(0, 90))}`,
      );
    }
    return { parseMode: 'HTML', text: lines.join('\n') };
  }
  const lines = [
    `⚠️ <b>Deterministic Audit Issues</b> (${store.issues.length} gsLive · ${store.ppmIssues.length} gsBuilder · ${store.fantasy402Flags.length} Fantasy402)`,
    '',
  ];
  if (!domainFilter || domainFilter === 'gslive') {
    lines.push('<b>🟢 gsLive Issues by Rule Code</b>');
    for (const [code, cnt] of countByCode(store.issues).slice(0, 12)) {
      lines.push(`• <code>${esc(code)}</code>: <b>${cnt}</b>`);
    }
  }
  if (!domainFilter || domainFilter === 'gsbuilder') {
    lines.push('', '<b>🟣 gsBuilder (PPM) Issues by Rule Code</b>');
    for (const [code, cnt] of countByCode(store.ppmIssues).slice(0, 10)) {
      lines.push(`• <code>${esc(code)}</code>: <b>${cnt}</b>`);
    }
  }
  if (!domainFilter || domainFilter === 'fantasy402') {
    lines.push('', '<b>🔵 Fantasy402 Rule Flags by Code</b>');
    for (const [code, cnt] of countByCode(store.fantasy402Flags).slice(0, 10)) {
      lines.push(`• <code>${esc(code)}</code>: <b>${cnt}</b>`);
    }
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '📥 gsLive Issues CSV', callback_data: 'export:issues' },
          { text: '📥 gsBuilder Issues CSV', callback_data: 'export:gsbuilder-issues' },
        ],
      ],
    },
  };
}

function handleEv(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toLowerCase();
  const lines = ['⚡ <b>Bookmaker +EV Leakage &amp; Pricing Exceptions</b>', ''];
  if (!q || q === 'markets') {
    lines.push('<b>Top +EV Leaking PPM Markets</b>');
    for (const m of store.ppmMarkets.filter((x) => numVal(x.positiveEvLegs) > 0).slice(0, 8)) {
      lines.push(
        `• [<code>${esc(m.marketId)}</code> ${esc(m.marketKind)}] ${esc(m.sport)}/${esc(m.league)} ${esc(m.market)} — <b>${esc(m.positiveEvLegs)} +EV</b> (${pct(numVal(m.positiveEvShare))}) · P&amp;L ${moneySigned(numVal(m.playerProfit))}`,
      );
    }
  }
  if (!q || q === 'events') {
    lines.push('', '<b>Top +EV Leaking PPM Events</b>');
    for (const e of store.ppmEvents.filter((x) => numVal(x.positiveEvLegs) > 0).slice(0, 7)) {
      lines.push(
        `• Ev <code>${esc(e.eventId)}</code> (${esc(e.league)}) ${esc(e.matchup)} — <b>${esc(e.positiveEvLegs)} +EV</b> · ${esc(e.players)} players · P&amp;L ${moneySigned(numVal(e.playerProfit))}`,
      );
    }
  }
  if (!q || q === 'pricing') {
    lines.push('', `<b>gsLive Pricing Exceptions (${store.pricingExceptions.length})</b>`);
    for (const m of store.pricingExceptions.slice(0, 6)) {
      lines.push(
        `• [${esc(m.severity)}] ${esc(m.sport)} ${esc(m.market)} (${esc(m.periodGroup)}) — ${esc(m.tickets)}t · Hold ${pct(numVal(m.hold))} · House ${moneySigned(numVal(m.houseProfit))}`,
      );
    }
  }
  return { parseMode: 'HTML', text: lines.join('\n') };
}

function handleRecon(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toUpperCase();
  if (q) {
    const d = store.gsDiagById.get(q);
    if (!d) {
      return {
        parseMode: 'HTML',
        text: `No reconciliation mismatch diagnostic for <code>${esc(arg)}</code> (clean match or not in report).`,
      };
    }
    return {
      parseMode: 'HTML',
      text: [
        `🧮 <b>Reconciliation Diagnostic: <code>${esc(d.playerId)}</code></b>`,
        `• Report legs: ${esc(d.reportLegs)} | Event: ${esc(d.eventLegs)} | Calc: ${esc(d.calcLegs)} | Log: ${esc(d.logLegs)} | Result: ${esc(d.resultLegs)}`,
        `• Profit diff: <b>${moneySigned(numVal(d.profitDiff))}</b> · Leg diff: ${esc(d.legDiff)}`,
        `• Best basis: <code>${esc(d.bestMatchingBasis)}</code>`,
        `• Cause hint: ${esc(d.causeHint)}`,
      ].join('\n'),
    };
  }
  const counts = new Map<string, number>();
  for (const r of store.reconDiagnostics) {
    const k = r.causeHint || 'unknown';
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const lines = [
    `🧮 <b>Reconciliation Root-Cause Diagnostics (${store.reconDiagnostics.length} mismatches)</b>`,
    '',
  ];
  for (const [cause, cnt] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    lines.push(`• <b>${cnt}</b> — ${esc(cause)}`);
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [[{ text: '⚖️ Settlement Oracle', callback_data: 'cmd:settlement' }]],
    },
  };
}

function handleSettlement(store: AuditBotStore): BotResponse {
  const so = store.settlementSummary;
  const mr = store.marketRegistrySummary;
  return {
    parseMode: 'HTML',
    text: [
      '⚖️ <b>Settlement Oracle &amp; Market Registry</b>',
      '',
      `• Independently reconstructed: <b>${numVal(so.covered).toLocaleString('en-US')}</b> / ${numVal(so.legs).toLocaleString('en-US')} settled legs (<b>${pct(numVal(so.coverageRate))}</b>)`,
      `• Matched: <b>${numVal(so.matched).toLocaleString('en-US')}</b> · Mismatches: <b>${numVal(so.mismatches)}</b> · Pushes: <b>${numVal(so.pushes)}</b>`,
      `• Market Registry: <b>${numVal(mr.totalTemplates).toLocaleString('en-US')}</b> templates · <b>${numVal(mr.observedMarkets)}</b> observed · <b>${numVal(mr.supportedObservedMarkets)}</b> rule-supported · <b>${numVal(mr.unsupportedObservedMarkets)}</b> external-feed`,
    ].join('\n'),
  };
}

function handlePatterns(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toUpperCase();
  if (q) {
    const pat = store.gsPatternById.get(q);
    if (!pat)
      return {
        parseMode: 'HTML',
        text: `No behavioral pattern profile for <code>${esc(arg)}</code>.`,
      };
    return {
      parseMode: 'HTML',
      text: [
        `🧬 <b>Behavioral Profile: <code>${esc(pat.playerId)}</code></b>`,
        `• Archetype: <code>${esc(pat.archetype)}</code>${pat.ringClusterId ? ' · Ring ' + esc(pat.ringClusterId) : ''}`,
        `• Live ${pct(numVal(pat.liveShare))} · Parlay ${pct(numVal(pat.parlayShare))} · Max streak ${esc(pat.longestWinStreak)}W`,
        `• Patterns: <code>${esc((pat.patterns ?? '').replaceAll(';', ', '))}</code>`,
      ].join('\n'),
    };
  }
  const lines = [
    '🧬 <b>Behavioral Archetypes &amp; Next-Window Predictions</b>',
    '',
    '<b>Top Sharp Archetypes</b>',
  ];
  for (const a of store.patternArchetypes
    .filter((x) => numVal(x.flaggedCount) > 0 || numVal(x.shadowRingCount) > 0)
    .slice(0, 6)) {
    lines.push(
      `• <code>${esc(a.archetype)}</code> — ${esc(a.flaggedCount)} flagged + ${esc(a.shadowRingCount)} shadow · ${numVal(a.alertLift).toFixed(1)}× lift · P&amp;L <b>${moneySigned(numVal(a.flaggedProfit))}</b>`,
    );
  }
  lines.push('', '<b>Top Next-Window Positive-ROI Predictions</b>');
  for (const p of store.playerPredictions.slice(0, 8)) {
    lines.push(
      `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] — <b>${pct(numVal(p.predictedPositiveProb))}</b> prob · P&amp;L ${moneySigned(numVal(p.profit))}`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n') };
}

const EXPORT_MAP: Record<string, { file: string; label: string }> = {
  dashboard: { file: 'index.html', label: 'Main Audit Dashboard HTML' },
  'ppm-showcase': {
    file: join('ppm-dossiers', 'index.html'),
    label: 'PPM Sharp Dossiers Showcase HTML',
  },
  'dossiers-index': { file: join('dossiers', 'index.html'), label: 'gsLive Dossiers Index HTML' },
  actions: { file: 'trader_action_queue.csv', label: 'Trader Remediation Action Queue CSV' },
  asymmetry: {
    file: 'cross_platform_profile_asymmetry.csv',
    label: 'Cross-Platform Profile Asymmetries CSV',
  },
  betlogs: { file: 'player_betlog_meta.csv', label: 'Player Betlog Telemetry & Hold-Delay CSV' },
  profiles: { file: 'profile_template_audit.csv', label: 'Risk Profile Template Audit CSV' },
  slices: { file: 'betlog_special_slices.csv', label: 'Betlog Special Slices CSV' },
  'slice-breakdowns': {
    file: 'slice_breakdowns.csv',
    label: '19-Dimension Cross-Domain Slice Breakdowns CSV',
  },
  'player-profiles': {
    file: 'player_profiles.csv',
    label: 'Canonical Cross-Domain Player Profiles CSV',
  },
  'profiling-summary': {
    file: 'profiling_summary.json',
    label: 'Cross-Domain Profiling Summary JSON',
  },
  'deep-events': { file: 'betlog_deep_events.csv', label: 'Betlog Deep Audit Events CSV' },
  micro: { file: 'player_microstructure.csv', label: 'Execution Microstructure & Collar CSV' },
  collars: { file: 'collar_evasion_diagnostics.csv', label: 'Collar Evasion Groups CSV' },
  rings: { file: 'linkage_clusters.csv', label: 'gsLive Syndicate Ring Clusters CSV' },
  shadows: { file: 'linkage_shadow_peers.csv', label: 'gsLive Shadow Peers CSV' },
  'ppm-linkage': {
    file: 'ppm_cobet_linkage.csv',
    label: 'gsBuilder (PPM) Co-Betting & IP Linkage CSV',
  },
  'ppm-chains': {
    file: 'ppm_cobet_chains.csv',
    label: 'gsBuilder (PPM) Directed Firing-Order Chains CSV',
  },
  'ppm-evidence': {
    file: 'ppm_cobet_evidence.csv',
    label: 'gsBuilder (PPM) Play-by-Play Co-Bet Evidence CSV',
  },
  'ppm-players': { file: 'ppm_player_scores.csv', label: 'gsBuilder (PPM) Player Scores CSV' },
  'gsbuilder-showcase': {
    file: join('ppm-dossiers', 'index.html'),
    label: 'gsBuilder Sharp Dossiers Showcase HTML',
  },
  'gsbuilder-linkage': {
    file: 'ppm_cobet_linkage.csv',
    label: 'gsBuilder Co-Betting & IP Linkage CSV',
  },
  'gsbuilder-chains': {
    file: 'ppm_cobet_chains.csv',
    label: 'gsBuilder Directed Firing-Order Chains CSV',
  },
  'gsbuilder-evidence': {
    file: 'ppm_cobet_evidence.csv',
    label: 'gsBuilder Play-by-Play Co-Bet Evidence CSV',
  },
  'gsbuilder-players': { file: 'ppm_player_scores.csv', label: 'gsBuilder Player Scores CSV' },
  'gsbuilder-issues': { file: 'ppm_issues.csv', label: 'gsBuilder Issues CSV' },
  'gslive-dossiers': { file: join('dossiers', 'index.html'), label: 'gsLive Dossiers Index HTML' },
  'gslive-alerts': {
    file: 'winning_player_anomalies.csv',
    label: 'gsLive Winning Player Alerts CSV',
  },
  'gslive-issues': { file: 'data_quality_issues.csv', label: 'gsLive Deterministic Issues CSV' },
  domains: {
    file: 'domains_summary.json',
    label: 'gsLive, gsBuilder & Fantasy402 Domain Summary JSON',
  },
  fantasy402: { file: 'fantasy402_summary.json', label: 'Fantasy402 Domain Summary JSON' },
  'fantasy402-summary': {
    file: 'fantasy402_summary.json',
    label: 'Fantasy402 Domain Summary JSON',
  },
  'fantasy402-wagers': {
    file: 'fantasy402_wagers.csv',
    label: 'Fantasy402 Live Ticker Wagers CSV',
  },
  'fantasy402-players': {
    file: 'fantasy402_players.csv',
    label: 'Fantasy402 Customer Cross-Domain Scores CSV',
  },
  'fantasy402-flags': { file: 'fantasy402_flags.csv', label: 'Fantasy402 Resolved Rule Flags CSV' },
  'fantasy402-html': {
    file: join('fantasy402', 'index.html'),
    label: 'Fantasy402 & Cross-Domain HTML Report',
  },
  'cross-domain-audit': {
    file: 'cross_domain_audit.json',
    label: 'Cross-Domain Audit Summary JSON',
  },
  'cross-domain-connections': {
    file: 'cross_domain_connections.csv',
    label: 'Cross-Domain Connections CSV',
  },
  'infra-audit': {
    file: 'cloudflare_connection_audit.json',
    label: 'Cloudflare Connection Audit JSON',
  },
  'customer-audit': { file: 'customer_audit.csv', label: 'Cross-Domain Customer Audit CSV' },
  'customer-audit-summary': {
    file: 'customer_audit_summary.json',
    label: 'Customer Audit Summary JSON',
  },
  'customer-audit-html': {
    file: join('customer_audit', 'index.html'),
    label: 'Customer Audit HTML Report',
  },
  'winner-breakdowns': { file: 'winner_breakdowns.csv', label: 'Winners & P&L Breakdowns CSV' },
  'winner-breakdowns-summary': {
    file: 'winner_breakdowns_summary.json',
    label: 'Winners Breakdowns Summary JSON',
  },
  'winner-breakdowns-html': {
    file: join('winner_breakdowns', 'index.html'),
    label: 'Interactive Winners & Breakdowns HTML Report',
  },
  alerts: { file: 'winning_player_anomalies.csv', label: 'gsLive Winning Player Alerts CSV' },
  issues: { file: 'data_quality_issues.csv', label: 'gsLive Deterministic Issues CSV' },
  'ppm-issues': { file: 'ppm_issues.csv', label: 'gsBuilder (PPM) Issues CSV' },
  markets: { file: 'market_registry.csv', label: 'Market Registry & Rule Coverage CSV' },
  predictions: {
    file: 'snapshot_player_predictions.csv',
    label: 'Next-Window Player Predictions CSV',
  },
  recon: { file: 'reconciliation_diagnostics.csv', label: 'Reconciliation Basis Diagnostics CSV' },
};

function handleExport(store: AuditBotStore, arg: string): BotResponse {
  const raw = arg.trim();
  const key = raw.toLowerCase();
  if (key === 'bundle' || key === 'zip' || key === 'evidence-bundle') {
    return {
      parseMode: 'HTML',
      text: '📦 <b>Building Audit Evidence ZIP Bundle…</b>\nPacking dashboard, CSV tables, and JSON summaries via native Bun.Archive.',
      triggerExportBundle: true,
    };
  }
  const entry = EXPORT_MAP[key];
  if (!entry && raw && !raw.includes('/') && !raw.includes('\\') && !raw.includes('..')) {
    const directPath = join(store.outDir, raw);
    if (existsSync(directPath)) {
      return {
        parseMode: 'HTML',
        text: `📎 Sending <code>${esc(raw)}</code>…`,
        documents: [{ path: directPath, caption: raw }],
      };
    }
  }
  if (!entry) {
    const keys = Object.keys(EXPORT_MAP);
    const buttons: InlineButton[][] = [];
    const quickKeys = [
      'dashboard',
      'ppm-showcase',
      'actions',
      'asymmetry',
      'betlogs',
      'profiles',
      'micro',
      'collars',
      'ppm-chains',
      'ppm-linkage',
      'ppm-evidence',
      'alerts',
      'issues',
      'ppm-issues',
    ];
    quickKeys.push(
      'fantasy402-wagers',
      'fantasy402-flags',
      'cross-domain-connections',
      'infra-audit',
      'customer-audit',
      'winner-breakdowns',
    );
    for (let i = 0; i < quickKeys.length; i += 2) {
      buttons.push(
        quickKeys.slice(i, i + 2).map((k) => ({
          text: '📥 ' + k,
          callback_data: 'export:' + k,
        })),
      );
    }
    return {
      parseMode: 'HTML',
      text:
        '📥 <b>Choose a report to download directly into Telegram:</b>\n\nOr run <code>/export &lt;key|filename&gt;</code>: ' +
        keys.map((k) => `<code>${k}</code>`).join(', '),
      replyMarkup: { inline_keyboard: buttons },
    };
  }
  const fullPath = join(store.outDir, entry.file);
  if (!existsSync(fullPath)) {
    return {
      parseMode: 'HTML',
      text: `Export file <code>${esc(entry.file)}</code> not found. Run <code>/runaudit</code> first.`,
    };
  }
  return {
    parseMode: 'HTML',
    text: `📎 Sending <b>${esc(entry.label)}</b>…`,
    documents: [{ path: fullPath, caption: entry.label }],
  };
}

function handleActions(store: AuditBotStore, arg: string): BotResponse {
  const flt = arg.trim().toLowerCase();
  const rows = store.traderActions.filter((a) => {
    if (!flt || flt === 'all') return true;
    const urg = (a.urgency ?? '').toLowerCase();
    if (['immediate', 'high', 'review'].includes(flt)) return urg === flt;
    return (
      (a.targetId ?? '').toLowerCase().includes(flt) ||
      (a.linkedAccounts ?? '').toLowerCase().includes(flt) ||
      (a.agent ?? '').toLowerCase().includes(flt) ||
      (a.vulnerability ?? '').toLowerCase().includes(flt)
    );
  });
  const immCount = store.traderActions.filter(
    (a) => (a.urgency ?? '').toLowerCase() === 'immediate',
  ).length;
  const highCount = store.traderActions.filter(
    (a) => (a.urgency ?? '').toLowerCase() === 'high',
  ).length;
  const lines = [
    `⚡ <b>Trader Collar &amp; Hold-Delay Remediation Queue${flt && flt !== 'all' ? ' (' + esc(flt) + ')' : ''}</b>`,
    `Total targets: <b>${store.traderActions.length}</b> (🔴 <b>${immCount}</b> immediate · 🟠 <b>${highCount}</b> high) · Showing <b>${Math.min(12, rows.length)}</b> of ${rows.length}`,
    '',
  ];
  if (rows.length === 0) {
    lines.push('No trader action targets matched your filter.');
  }
  const playerIds: string[] = [];
  for (const a of rows.slice(0, 12)) {
    const urg = (a.urgency ?? '').toLowerCase();
    const icon = urg === 'immediate' ? '🔴' : urg === 'high' ? '🟠' : '🔵';
    const targetType = (a.targetType ?? 'player').toLowerCase();
    if (targetType === 'player' && a.targetId) playerIds.push(a.targetId);
    else if (a.linkedAccounts) {
      const firstMember = a.linkedAccounts.split(';')[0]?.trim();
      if (firstMember) playerIds.push(firstMember);
    }
    lines.push(
      `${icon} <b>#${esc(a.priorityRank)} [${esc(urg.toUpperCase())}] <code>${esc(a.targetId)}</code></b> (${esc(a.agent)}) — <b>${moneySigned(numVal(a.combinedProfit))}</b>`,
      `   <code>${esc(a.vulnerability)}</code> · cur ${money(numVal(a.currentCollar))}/${esc(a.currentDelaySec)}s (${pct(numVal(a.maxLimitShare))} max-lim) → <b>${esc(a.recommendedCollar)}</b> · <b>${esc(a.recommendedDelaySec)}</b>`,
      `   <i>${esc((a.recommendedActionSpec ?? '').slice(0, 165))}</i>`,
    );
  }
  const uniqPlayers = [...new Set(playerIds)].slice(0, 6);
  const buttons: InlineButton[][] = [];
  for (let i = 0; i < uniqPlayers.length; i += 3) {
    buttons.push(
      uniqPlayers
        .slice(i, i + 3)
        .map((id) => ({ text: '🔎 ' + id, callback_data: 'player:' + id })),
    );
  }
  buttons.push([
    { text: '🔴 Immediate', callback_data: 'actions:immediate' },
    { text: '🟠 High', callback_data: 'actions:high' },
    { text: '🔵 Review', callback_data: 'actions:review' },
    { text: '📥 CSV', callback_data: 'export:actions' },
  ]);
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: buttons } };
}

function handleAsymmetry(store: AuditBotStore, arg: string): BotResponse {
  const flt = arg.trim().toLowerCase();
  const rows = store.asymmetries.filter((r) => {
    if (!flt || flt === 'all') return true;
    return (
      (r.asymmetryKind ?? '').toLowerCase().includes(flt) ||
      (r.playerId ?? '').toLowerCase().includes(flt) ||
      (r.agent ?? '').toLowerCase().includes(flt) ||
      (r.gsliveProfile ?? '').toLowerCase().includes(flt) ||
      (r.ppmProfile ?? '').toLowerCase().includes(flt)
    );
  });
  const byKind = new Map<string, number>();
  for (const r of store.asymmetries) {
    const k = r.asymmetryKind || 'other';
    byKind.set(k, (byKind.get(k) ?? 0) + 1);
  }
  const lines = [
    `🔀 <b>Cross-Platform gsLive ↔ PPM Profile &amp; Throttle Asymmetries (${rows.length}/${store.asymmetries.length})</b>`,
  ];
  if (byKind.size > 0) {
    lines.push(
      'Breakdown: ' +
        [...byKind.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([k, cnt]) => `<code>${esc(k)}</code> ×<b>${cnt}</b>`)
          .join(' · '),
    );
  }
  lines.push('');
  if (rows.length === 0) {
    lines.push(
      store.asymmetries.length === 0
        ? 'No cross-platform asymmetries loaded yet — run <code>/runaudit</code> with PPM exports enabled.'
        : 'No asymmetry rows matched that filter.',
    );
  }
  for (const r of rows.slice(0, 14)) {
    lines.push(
      `• <code>${esc(r.playerId)}</code> (${esc(r.agent)}) [<code>${esc(r.asymmetryKind)}</code>] — Total <b>${moneySigned(numVal(r.combinedProfit))}</b>`,
      `  gsLive: <code>${esc(r.gsliveProfile || '—')}</code> (${esc(r.gsliveMaxDelaySec || '0')}s, ${money(numVal(r.gsliveAvgCollar))}, ${moneySigned(numVal(r.gsliveProfit))}) ↔ PPM: <code>${esc(r.ppmProfile || '—')}</code> (${esc(r.ppmLegs)}L, +EV ${esc(r.ppmPositiveEvLegs)}, ${moneySigned(numVal(r.ppmProfit))})`,
    );
  }
  const topIds = rows
    .slice(0, 6)
    .map((r) => r.playerId!)
    .filter(Boolean);
  const buttons: InlineButton[][] = [];
  for (let i = 0; i < topIds.length; i += 3) {
    buttons.push(
      topIds.slice(i, i + 3).map((id) => ({ text: '🔎 ' + id, callback_data: 'player:' + id })),
    );
  }
  buttons.push([
    { text: '⚡ Trader Actions', callback_data: 'cmd:actions' },
    { text: '📥 Asymmetries CSV', callback_data: 'export:asymmetry' },
  ]);
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: buttons } };
}

function handleBetlogs(store: AuditBotStore, arg: string): BotResponse {
  const mode = arg.trim().toLowerCase();
  const b = store.betlogSummary;
  const navRow: InlineButton[] = [
    { text: '📊 Overview', callback_data: 'betlogs:overview' },
    { text: '🏷 Profiles', callback_data: 'betlogs:profiles' },
    { text: '⏱ Delays', callback_data: 'betlogs:delays' },
    { text: '🧩 Slices', callback_data: 'betlogs:slices' },
  ];
  const exportRow: InlineButton[] = [
    { text: '📜 Deep Events', callback_data: 'betlogs:events' },
    { text: '📥 Betlogs CSV', callback_data: 'export:betlogs' },
    { text: '📥 Profiles CSV', callback_data: 'export:profiles' },
  ];

  if (mode === 'profiles') {
    const leaky = [...store.profileTemplates]
      .sort((x, y) => numVal(y.playerProfit) - numVal(x.playerProfit))
      .slice(0, 12);
    const switched = store.playerBetlogMeta.filter((p) => p.profileSwitched === 'true').slice(0, 8);
    const lines = [
      `🏷 <b>Risk Profile Template Audit (${store.profileTemplates.length} templates · ${numVal(b.customPlayerProfiles)} PLAYER_* overrides)</b>`,
      '',
      '<b>Highest Player-Profit Leaking Templates</b>',
    ];
    for (const p of leaky) {
      lines.push(
        `• <code>${esc(p.profile)}</code> (${esc(p.players)} accts, ${esc(p.tickets)}t) — Player P&amp;L <b>${moneySigned(numVal(p.playerProfit))}</b> · lim ${money(numVal(p.avgOfferedLimit))} (${pct(numVal(p.maxLimitShare))} max) · delay ${numVal(p.avgDelaySec).toFixed(1)}s · top <code>${esc(p.topWinningPlayer)}</code> (${moneySigned(numVal(p.topWinningProfit))})`,
      );
    }
    if (switched.length > 0) {
      lines.push('', `<b>Mid-Window Profile Switches (${numVal(b.profileSwitchPlayers)})</b>`);
      for (const s of switched) {
        lines.push(
          `• <code>${esc(s.playerId)}</code> (${esc(s.agent)}): <code>${esc((s.allProfiles ?? '').replaceAll(';', ' → '))}</code> · P&amp;L ${moneySigned(numVal(s.profit))}`,
        );
      }
    }
    return {
      parseMode: 'HTML',
      text: lines.join('\n'),
      replyMarkup: { inline_keyboard: [navRow, exportRow] },
    };
  }

  if (mode === 'delays') {
    const unthrottled = store.playerBetlogMeta
      .filter(
        (p) =>
          p.throttleStatus === 'unthrottled_sharp' ||
          ((p.severity ?? 'none') !== 'none' && numVal(p.maxDelaySec) <= 5),
      )
      .sort((x, y) => numVal(y.profit) - numVal(x.profit))
      .slice(0, 10);
    const heavy = [...store.playerBetlogMeta]
      .filter((p) => numVal(p.maxDelaySec) >= 10)
      .sort(
        (x, y) =>
          numVal(y.maxDelaySec) - numVal(x.maxDelaySec) || numVal(y.profit) - numVal(x.profit),
      )
      .slice(0, 10);
    const lines = [
      `⏱ <b>Live Hold / Bot-Delay Audit (${numVal(b.elevatedBotDelayPlayers)} ≥10s · ${numVal(b.heavyBotDelayPlayers)} ≥15s · ${numVal(b.unthrottledSharpWinners)} unthrottled 5s sharps)</b>`,
      '',
      '<b>Unthrottled 5s Sharp Winners (Immediate Raise Candidates)</b>',
    ];
    for (const p of unthrottled) {
      lines.push(
        `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] (${esc(p.agent)}) — <b>${moneySigned(numVal(p.profit))}</b> · hold ${esc(p.maxDelaySec)}s (med ${numVal(p.medianAcceptLatencySec).toFixed(1)}s) · <code>${esc(p.primaryProfile)}</code>`,
      );
    }
    lines.push('', '<b>Heaviest Bot-Delay Accounts (10s–60s)</b>');
    for (const p of heavy) {
      lines.push(
        `• <code>${esc(p.playerId)}</code> (${esc(p.agent)}) — hold <b>${esc(p.minDelaySec)}–${esc(p.maxDelaySec)}s</b> · ${esc(p.tickets)}t · P&amp;L ${moneySigned(numVal(p.profit))} · suppRej ${esc(p.suppRejectedLegs)}`,
      );
    }
    return {
      parseMode: 'HTML',
      text: lines.join('\n'),
      replyMarkup: { inline_keyboard: [navRow, exportRow] },
    };
  }

  if (mode === 'slices') {
    const lines = [`🧩 <b>Betlog Special Slices (${store.betlogSlices.length})</b>`, ''];
    for (const s of store.betlogSlices.slice(0, 16)) {
      lines.push(
        `• <b>${esc(s.sliceKey)}</b> — ${numVal(s.legs).toLocaleString('en-US')} legs (${esc(s.players)} players, ${esc(s.flaggedPlayers)} flagged) · Player P&amp;L <b>${moneySigned(numVal(s.playerProfit))}</b> (${pct(numVal(s.roi))} ROI) · hold ${numVal(s.avgDelaySec).toFixed(1)}s`,
      );
    }
    return {
      parseMode: 'HTML',
      text: lines.join('\n'),
      replyMarkup: { inline_keyboard: [navRow, exportRow] },
    };
  }

  if (mode === 'events') {
    const lines = [
      `📜 <b>Deep Betlog, Profile-Switch &amp; Regrade Events (${store.betlogDeepEvents.length})</b>`,
      '',
    ];
    for (const ev of store.betlogDeepEvents.slice(0, 14)) {
      lines.push(
        `• [<code>${esc(ev.eventKind)}</code>] <code>${esc(ev.playerId || '—')}</code> (${esc(ev.agent || '—')}) · ${(ev.timestampIso ?? '').slice(0, 16)}\n  ${esc((ev.detail ?? '').slice(0, 160))}`,
      );
    }
    return {
      parseMode: 'HTML',
      text: lines.join('\n'),
      replyMarkup: { inline_keyboard: [navRow, exportRow] },
    };
  }

  const lines = [
    '⏱ <b>Betlog Metadata, Risk Profiles &amp; Deep Pull-In Telemetry</b>',
    `• Collector: <code>${esc(b.collectorVersion ?? 'standalone-json')}</code> · Partner <code>${esc(b.partnerId ?? '118')}</code> · Raw legs <b>${numVal(b.rawLegsLoaded).toLocaleString('en-US')}</b> (deduped ${numVal(b.duplicateLegsSkipped).toLocaleString('en-US')})`,
    `• Risk Profiles: <b>${numVal(b.distinctProfiles)}</b> templates · <b>${numVal(b.customPlayerProfiles)}</b> <code>PLAYER_*</code> overrides · <b>${numVal(b.profileSwitchPlayers)}</b> mid-window switches`,
    `• Live Hold Delays: <b>${numVal(b.elevatedBotDelayPlayers)}</b> elevated (≥10s) · <b>${numVal(b.heavyBotDelayPlayers)}</b> heavy (≥15s) · 🔴 <b>${numVal(b.unthrottledSharpWinners)}</b> unthrottled 5s sharp winners`,
    `• Sub-Structures: <b>${numVal(b.supplementalConfirmLegs).toLocaleString('en-US')}</b> danger-zone confirms (<b>${numVal(b.supplementalRejectedLegs)}</b> rejected) · <b>${numVal(b.correlatedSgpLegs)}</b> correlated SGP · <b>${numVal(b.marketSetLegs)}</b> market-set · <b>${numVal(b.nonOmegaFeedLegs)}</b> non-Omega feed · <b>${numVal(b.freeBetLegs)}</b> free bets`,
    `• Remediation: ⚡ <b>${store.traderActions.length}</b> trader actions · 🔀 <b>${store.asymmetries.length}</b> cross-platform asymmetries`,
  ];
  const topAnom = [...store.playerBetlogMeta]
    .filter(
      (p) =>
        p.throttleStatus === 'unthrottled_sharp' ||
        p.profileSwitched === 'true' ||
        numVal(p.suppRejectedLegs) >= 3 ||
        numVal(p.regradeClawbackLegs) >= 2,
    )
    .sort((x, y) => numVal(y.combinedProfit) - numVal(x.combinedProfit))
    .slice(0, 8);
  if (topAnom.length > 0) {
    lines.push('', '<b>Highlighted Account Telemetry</b>');
    for (const p of topAnom) {
      lines.push(
        `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] — <code>${esc(p.primaryProfile)}</code> · hold ${esc(p.maxDelaySec)}s (${esc(p.throttleStatus)}) · suppRej ${esc(p.suppRejectedLegs)} · regrades ${esc(p.regradeClawbackLegs)} · P&amp;L <b>${moneySigned(numVal(p.combinedProfit))}</b>`,
      );
    }
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: [navRow, exportRow] },
  };
}

function handleMicrostructure(store: AuditBotStore, arg: string): BotResponse {
  const flt = arg.trim().toLowerCase();
  const rows = [...store.playerMicrostructure]
    .filter((p) => {
      if (!flt || flt === 'all') return true;
      if (flt === 'uncollared') return (p.collarStatus ?? '').includes('uncollared');
      if (flt === 'ring')
        return (p.collarStatus ?? '').includes('ring') || Boolean(p.ringClusterId);
      if (flt === 'maxers') return numVal(p.maxLimitShare) >= 0.7;
      return (
        (p.playerId ?? '').toLowerCase().includes(flt) ||
        (p.collarStatus ?? '').toLowerCase().includes(flt) ||
        (p.recommendedAction ?? '').toLowerCase().includes(flt)
      );
    })
    .sort(
      (x, y) =>
        numVal(y.sharpExecutionScore) - numVal(x.sharpExecutionScore) ||
        numVal(y.combinedPlatformProfit) - numVal(x.combinedPlatformProfit),
    );
  const lines = [
    `🎛 <b>Execution Microstructure &amp; Wager-Collar Risk (${rows.length}/${store.playerMicrostructure.length} players · ${store.collarGroups.length} collar groups)</b>`,
    '',
    '<b>Top Sharp Execution Profiles</b>',
  ];
  for (const r of rows.slice(0, 12)) {
    lines.push(
      `• <code>${esc(r.playerId)}</code> [${esc(r.severity)}] (${esc(r.agent)}) — Sharp <b>${esc(r.sharpExecutionScore)}/100</b> · P&amp;L <b>${moneySigned(numVal(r.combinedPlatformProfit))}</b>`,
      `  collar ${money(numVal(r.avgOfferedLimit))} (<code>${esc(r.collarStatus)}</code>) · max-lim <b>${pct(numVal(r.maxLimitShare))}</b> · to-win ${pct(numVal(r.toWinSizingShare))} · alt ${pct(numVal(r.altLineShare))} · → <code>${esc(r.recommendedAction)}</code>`,
    );
  }
  if (store.collarGroups.length > 0 && (!flt || flt === 'all' || flt === 'ring')) {
    lines.push('', '<b>Collar Circumvention &amp; Multi-Account Limit Groups</b>');
    for (const g of store.collarGroups.slice(0, 6)) {
      lines.push(
        `• <b>${esc(g.groupId)}</b> [${esc(g.platform)}] (${esc(g.accountCount)} accts: <code>${esc((g.members ?? '').replaceAll(';', ', '))}</code>)\n  ${money(numVal(g.perAccountAvgLimit))}/acct → <b>${money(numVal(g.syntheticEffectiveLimit))}</b> synthetic limit · P&amp;L <b>${moneySigned(numVal(g.combinedProfit))}</b>`,
      );
    }
  }
  const buttons: InlineButton[][] = [
    [
      { text: '🔓 Uncollared', callback_data: 'micro:uncollared' },
      { text: '🕸 Ring Splitters', callback_data: 'micro:ring' },
      { text: '📈 Limit Maxers', callback_data: 'micro:maxers' },
    ],
    [
      { text: '⚡ Trader Actions', callback_data: 'cmd:actions' },
      { text: '📥 Micro CSV', callback_data: 'export:micro' },
      { text: '📥 Collars CSV', callback_data: 'export:collars' },
    ],
  ];
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: buttons } };
}

function handleForensics(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toUpperCase();
  if (q) {
    const f = store.gsForensicById.get(q);
    if (!f)
      return {
        parseMode: 'HTML',
        text: `No gsLive forensic row found for <code>${esc(arg)}</code>.`,
      };
    return {
      parseMode: 'HTML',
      text: [
        `🔬 <b>Deep Forensics: <code>${esc(f.playerId)}</code></b> [${esc(f.severity)}] (${esc(f.agent)})`,
        `• Tickets: ${esc(f.tickets)} (${esc(f.legs)} legs) · Risk ${money(numVal(f.risk))} · P&amp;L <b>${moneySigned(numVal(f.profit))}</b> (${pct(numVal(f.roi))} ROI)`,
        `• Ex-top win: <b>${moneySigned(numVal(f.profitExcludingTopWin))}</b> · Max win ${money(numVal(f.maxWin))} (${pct(numVal(f.topWinShare))} share)`,
        `• Mix: Live ${pct(numVal(f.liveShare))} (${esc(f.liveTickets)}t) · Straight ${esc(f.straightTickets)} / Parlay ${esc(f.parlayTickets)} (${pct(numVal(f.parlayShare))})`,
        `• Sizing &amp; Odds: Avg stake ${money(numVal(f.avgStake))} · HHI ${numVal(f.stakeHhi).toFixed(3)} · Avg/Med odds ${numVal(f.avgOdds).toFixed(2)} / ${numVal(f.medianOdds).toFixed(2)}`,
        `• Streaks &amp; Network: Max streak ${esc(f.longestWinStreak)}W (cur ${esc(f.currentWinStreak)}W) · ${esc(f.ipCount)} IPs · Grp <code>${esc(f.userGroupIds || '—')}</code> · Peers grp/IP ${esc(f.sameGroupFlaggedPeers)}/${esc(f.sameIpFlaggedPeers)} · Bot ${f.suspectedBot === 'true' ? '⚠️ YES' : 'no'}`,
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [{ text: '🔎 Full Unified Profile', callback_data: 'player:' + f.playerId }],
        ],
      },
    };
  }
  const rows = [...store.playerForensics]
    .filter((r) => (r.severity ?? 'none') !== 'none')
    .sort((a, b) => numVal(b.profitExcludingTopWin) - numVal(a.profitExcludingTopWin))
    .slice(0, 14);
  const lines = [
    `🔬 <b>Deep Player Forensics (${rows.length} flagged/watch of ${store.playerForensics.length})</b>`,
    '',
  ];
  for (const r of rows) {
    lines.push(
      `• <code>${esc(r.playerId)}</code> [${esc(r.severity)}] (${esc(r.agent)}) — Ex-top <b>${moneySigned(numVal(r.profitExcludingTopWin))}</b> (total ${moneySigned(numVal(r.profit))}, top ${pct(numVal(r.topWinShare))}) · Live ${pct(numVal(r.liveShare))} · Streak ${esc(r.longestWinStreak)}W · HHI ${numVal(r.stakeHhi).toFixed(2)}`,
    );
  }
  lines.push(
    '',
    'Inspect one account via <code>/forensics EMM102</code> or <code>/player EMM102</code>.',
  );
  return { parseMode: 'HTML', text: lines.join('\n') };
}

function handleMarkets(store: AuditBotStore, arg: string): BotResponse {
  const q = arg.trim().toLowerCase();
  const mr = store.marketRegistrySummary;
  if (q) {
    const row = store.marketRegistry.find(
      (r) =>
        (r.marketId ?? '').toLowerCase() === q ||
        (r.description ?? '').toLowerCase().includes(q) ||
        (r.ruleKey ?? '').toLowerCase() === q,
    );
    if (!row) {
      return {
        parseMode: 'HTML',
        text: `No market registry entry matched <code>${esc(arg)}</code>.`,
      };
    }
    return {
      parseMode: 'HTML',
      text: [
        `🏷 <b>Market Registry · ID <code>${esc(row.marketId)}</code> (${esc(row.description)})</b>`,
        `• Category: ${esc(row.category || '—')} · Rule: <code>${esc(row.ruleKey)}</code> (${esc(row.ruleFamily)}) · Supported: ${row.supported === 'true' ? '✅' : '⚠️ external feed'}`,
        `• Requires: <code>${esc(row.requires || '—')}</code> · Flags: <code>${esc(row.flags || '—')}</code>`,
        `• Observed legs: <b>${numVal(row.observedLegs).toLocaleString('en-US')}</b> · Covered: <b>${numVal(row.coveredLegs).toLocaleString('en-US')}</b> (${pct(numVal(row.coverageRate))})`,
        `• Mismatches: <b>${esc(row.mismatches)}</b> · Pushes: ${esc(row.pushes)} · Skipped: ${esc(row.skipped)}`,
        `• Notes: ${esc(row.notes || '—')}`,
      ].join('\n'),
    };
  }
  const observed = [...store.marketRegistry]
    .filter((r) => numVal(r.observedLegs) > 0)
    .sort((a, b) => numVal(b.observedLegs) - numVal(a.observedLegs))
    .slice(0, 14);
  const lines = [
    '🏷 <b>Market Registry &amp; Per-Market Settlement Coverage</b>',
    `Templates: <b>${numVal(mr.totalTemplates).toLocaleString('en-US')}</b> · Observed: <b>${numVal(mr.observedMarkets)}</b> (✅ ${numVal(mr.supportedObservedMarkets)} rule-supported · ⚠️ ${numVal(mr.unsupportedObservedMarkets)} external feed) · Coverage <b>${pct(numVal(mr.coverageRate))}</b>`,
    '',
    '<b>Top Observed Markets</b>',
  ];
  for (const r of observed) {
    lines.push(
      `• [<code>${esc(r.marketId)}</code>] <b>${esc(r.description)}</b> (${r.supported === 'true' ? '✅' : '⚠️'} <code>${esc(r.ruleKey)}</code>) — ${numVal(r.observedLegs).toLocaleString('en-US')} legs · ${pct(numVal(r.coverageRate))} cov · ${esc(r.mismatches)} mismatch`,
    );
  }
  lines.push(
    '',
    'Inspect any market via <code>/markets &lt;marketId&gt;</code> (e.g. <code>/markets 6</code>).',
  );
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [[{ text: '📥 Market Registry CSV', callback_data: 'export:markets' }]],
    },
  };
}

function handleClusters(store: AuditBotStore): BotResponse {
  const byEvent = new Map<
    string,
    { sport: string; count: number; high: number; players: Set<string>; codes: Map<string, number> }
  >();
  for (const iss of store.issues) {
    const eid = (iss.eventId ?? '').trim();
    if (!eid) continue;
    const cur = byEvent.get(eid) ?? {
      sport: iss.sport ?? '—',
      count: 0,
      high: 0,
      players: new Set<string>(),
      codes: new Map<string, number>(),
    };
    cur.count += 1;
    if (iss.severity === 'high' || iss.severity === 'critical') cur.high += 1;
    if (iss.playerId) cur.players.add(iss.playerId);
    const code = iss.code || 'UNKNOWN';
    cur.codes.set(code, (cur.codes.get(code) ?? 0) + 1);
    byEvent.set(eid, cur);
  }
  const clusters = [...byEvent.entries()]
    .filter(([, v]) => v.count >= 2)
    .sort((a, b) => b[1].high - a[1].high || b[1].count - a[1].count);
  const lines = [
    `🛰 <b>Multi-Issue Event Incident Clusters (${clusters.length} events with ≥2 flags)</b>`,
    '',
  ];
  for (const [eid, c] of clusters.slice(0, 14)) {
    const codes = [...c.codes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([code, cnt]) => `<code>${esc(code)}</code>×${cnt}`)
      .join(', ');
    lines.push(
      `• Ev <code>${esc(eid)}</code> (${esc(c.sport)}) — <b>${c.count}</b> issues (${c.high} high) · ${c.players.size} players\n  ${codes}`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n') };
}

function handleClv(store: AuditBotStore): BotResponse {
  const c = store.clvSummary;
  const topMove = [...store.priceMovement]
    .filter((r) => numVal(r.legs) >= 10)
    .sort(
      (a, b) =>
        numVal(b.positiveMovementShare) - numVal(a.positiveMovementShare) ||
        numVal(b.legs) - numVal(a.legs),
    )
    .slice(0, 12);
  const lines = [
    '📈 <b>CLV Coverage &amp; Opening-to-Accepted Price Movement Proxy</b>',
    `• Price snapshots loaded: <b>${numVal(c.snapshots)}</b> · Matched legs: <b>${numVal(c.matchedLegs)}</b> (${pct(numVal(c.coverageRate))}) · Avg CLV: <b>${pct(numVal(c.averageClv))}</b>`,
    numVal(c.snapshots) === 0
      ? '<i>Note: Closing-line snapshots are 0 in standalone exports; run <code>/collect</code> in Manager Tools to derive timestamped <code>priceSnapshots</code> from <code>getEventLog</code>. Showing opening→accepted line movement proxy below:</i>'
      : '',
    '',
    '<b>Top Positive Line-Movement Accounts (≥10 legs)</b>',
  ].filter(Boolean);
  for (const r of topMove) {
    lines.push(
      `• <code>${esc(r.playerId)}</code> (${esc(r.agent)}) — ${esc(r.legs)} legs · pos move <b>${pct(numVal(r.positiveMovementShare))}</b> · avg move ${(numVal(r.avgMovement) * 100).toFixed(2)}% · live ${pct(numVal(r.liveShare))}`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n') };
}

function handleReplay(store: AuditBotStore): BotResponse {
  const r = store.replaySummary;
  const obs = [...store.replayAlerts]
    .filter((x) => x.observable === 'true')
    .sort((a, b) => numVal(b.futureProfit) - numVal(a.futureProfit))
    .slice(0, 10);
  const lines = [
    '⏪ <b>Chronological Walk-Forward Replay (Zero-Lookahead Validation)</b>',
    `• Cutoffs: <b>${numVal(r.cutoffs)}</b> · Alert instances: <b>${numVal(r.alertInstances)}</b> (${numVal(r.observableAlertInstances)} observable)`,
    `• Future ROI Lift: <b>${pct(numVal(r.averageLift))}</b> · Precision (+ROI): <b>${pct(numVal(r.averagePrecisionPositive))}</b>`,
    `• Avg Future ROI: <b>${pct(numVal(r.averageFutureRoi))}</b> vs baseline ${pct(numVal(r.averageBaselineFutureRoi))}`,
    '',
    '<b>Top Observable Alerts by Subsequent Out-of-Sample Profit</b>',
  ];
  for (const a of obs) {
    lines.push(
      `• <code>${esc(a.playerId)}</code> [${esc(a.severity)}] @ ${(a.cutoffIso ?? '').slice(0, 10)} — future <b>${moneySigned(numVal(a.futureProfit))}</b> (${pct(numVal(a.futureRoi))} ROI over ${esc(a.futureTickets)}t)`,
    );
  }
  return { parseMode: 'HTML', text: lines.join('\n') };
}

function handlePredictions(store: AuditBotStore): BotResponse {
  const pat = store.predictionBacktestSummary;
  const snap = store.snapshotBacktestSummary;
  const topPat = [...store.patternPredictions]
    .sort((a, b) => numVal(b.predictedPositiveProb) - numVal(a.predictedPositiveProb))
    .slice(0, 7);
  const topSnap = [...store.playerPredictions]
    .sort((a, b) => numVal(b.predictedPositiveProb) - numVal(a.predictedPositiveProb))
    .slice(0, 7);
  const lines = [
    '🔮 <b>Predictive Holdout Backtests &amp; Next-Window +ROI Forecasts</b>',
    `• Pattern-Lift Model: AUC <b>${numVal(pat.auc).toFixed(3)}</b> · Brier ${numVal(pat.brier).toFixed(4)} · Train/Test ${numVal(pat.trainInstances)}/${numVal(pat.testInstances)}`,
    `• Snapshot Logistic Model: AUC <b>${numVal(snap.auc).toFixed(3)}</b> · Brier ${numVal(snap.brier).toFixed(4)} · Train/Test ${numVal(snap.trainInstances)}/${numVal(snap.testInstances)}`,
    '',
    '<b>Top Pattern-Model Next-Window Forecasts</b>',
  ];
  for (const p of topPat) {
    lines.push(
      `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] — <b>${pct(numVal(p.predictedPositiveProb))}</b> +ROI prob (lift +${pct(numVal(p.expectedLift))}) · <code>${esc((p.topDrivers ?? '').slice(0, 70))}</code>`,
    );
  }
  lines.push('', '<b>Top Snapshot-Model Next-Window Forecasts</b>');
  for (const p of topSnap) {
    lines.push(
      `• <code>${esc(p.playerId)}</code> [${esc(p.severity)}] — <b>${pct(numVal(p.predictedPositiveProb))}</b> +ROI prob · P&amp;L ${moneySigned(numVal(p.profit))}`,
    );
  }
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [[{ text: '📥 Predictions CSV', callback_data: 'export:predictions' }]],
    },
  };
}

function handleCollector(store: AuditBotStore, arg: string): BotResponse {
  const customIds = arg
    .split(/[\s,;]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const bSum = store.betlogSummary;
  const recList = Array.isArray(bSum.recommendedFocusPlayers)
    ? (bSum.recommendedFocusPlayers as string[])
    : ['EMM102', 'GOLF74630', 'CH2817', 'BREN1023', 'RILYYOR569', 'G440'];
  const focus = customIds.length > 0 ? customIds : recList;
  const rawPartner = bSum.partnerId;
  const partner =
    typeof rawPartner === 'string' || typeof rawPartner === 'number' ? String(rawPartner) : '118';
  const rawFrom = store.runSummary.analysisFrom;
  const rawTo = store.runSummary.analysisTo;
  const fromDate = (typeof rawFrom === 'string' ? rawFrom : '2026-12-13').slice(0, 10);
  const toDate = (typeof rawTo === 'string' ? rawTo : '2026-12-21').slice(0, 10);

  const playerCmd = `await window.gsliveCollectPlayerDeep({ partnerId: ${partner}, playerIds: ${JSON.stringify(focus)}, days: 30, maxLogBets: 500 });`;
  const fullCmd = `await window.gsliveCollect({ partnerId: ${partner}, from: '${fromDate}T05:00:00Z', to: '${toDate}T04:59:59Z', dateFilterBys: ['calcTime','logTime','eventStartTime','resultTime'], maxLogBets: 250, maxEventLogs: 80, focusPlayerIds: ${JSON.stringify(focus)} });`;

  return {
    parseMode: 'HTML',
    text: [
      '🧲 <b>Manager Tools Authenticated Deep Collector (v2.0-deep)</b>',
      '1. Paste <code>scripts/gslive-collect.browser.js</code> into Manager Tools DevTools Console.',
      '2. Run either snippet below and save the downloaded JSON bundle into your data directory:',
      '',
      `<b>Targeted Sharp / Ring Deep Pull (${focus.length} players):</b>`,
      `<pre>${esc(playerCmd)}</pre>`,
      '',
      '<b>Full 4-Basis Window + Paginated ActivityLog + SystemPlayers Pull:</b>',
      `<pre>${esc(fullCmd)}</pre>`,
    ].join('\n'),
  };
}

function handleSearch(store: AuditBotStore, arg: string, ctx: BotRouteContext = {}): BotResponse {
  const q = arg.trim();
  if (!q) {
    const sampleRing = store.linkageClusters[0]?.clusterId ?? 'RING-…';
    return {
      parseMode: 'HTML',
      text: `🔎 Usage: <code>/search &lt;player | ring | IP | profile | group | agent | market | code&gt;</code>\nExamples: <code>/search ${esc(sampleRing)}</code>, <code>/search AGENT_UNITED</code>, <code>/search 66.56.60.67</code>, <code>/search 428916</code>`,
    };
  }
  const needle = q.toLowerCase();
  const seenPlayers = new Set<string>();
  const playerHits: string[] = [];
  for (const p of [
    ...store.playerAlerts,
    ...store.ppmSharps,
    ...store.playerScores,
    ...store.ppmPlayers,
  ]) {
    const pid = p.playerId ?? '';
    if (!pid || seenPlayers.has(pid.toUpperCase())) continue;
    if (
      pid.toLowerCase().includes(needle) ||
      (p.agent ?? '').toLowerCase().includes(needle) ||
      (p.userId ?? '').toLowerCase().includes(needle)
    ) {
      seenPlayers.add(pid.toUpperCase());
      playerHits.push(
        `• <code>${esc(pid)}</code> [${esc(p.severity || 'none')}] (${esc(p.agent)}) · P&amp;L <b>${moneySigned(numVal(p.profit))}</b>`,
      );
      if (playerHits.length >= 8) break;
    }
  }
  if (playerHits.length < 8) {
    for (const p of store.fantasy402Players) {
      const pid = p.playerId ?? '';
      if (!pid || seenPlayers.has(pid.toUpperCase())) continue;
      if (pid.toLowerCase().includes(needle) || (p.agent ?? '').toLowerCase().includes(needle)) {
        seenPlayers.add(pid.toUpperCase());
        playerHits.push(
          `• <code>${esc(pid)}</code> [F402/${esc(p.crossDomainSeverity || 'none')}] (${esc(p.agent)}) · Open risk <b>${money(numVal(p.openRisk))}</b> · ${esc(p.flagsCount || 0)} flags`,
        );
        if (playerHits.length >= 8) break;
      }
    }
  }
  const profileHits = store.profileTemplates
    .filter(
      (p) =>
        (p.profile ?? '').toLowerCase().includes(needle) ||
        (p.topWinningPlayer ?? '').toLowerCase().includes(needle),
    )
    .slice(0, 5)
    .map(
      (p) =>
        `• <code>${esc(p.profile)}</code> (${esc(p.players)} accts) · Player P&amp;L <b>${moneySigned(numVal(p.playerProfit))}</b> · top <code>${esc(p.topWinningPlayer)}</code>`,
    );
  const groupHits = store.playerForensics
    .filter((f) => (f.userGroupIds ?? '').toLowerCase().includes(needle))
    .slice(0, 6)
    .map(
      (f) =>
        `• <code>${esc(f.playerId)}</code> [${esc(f.severity)}] (${esc(f.agent)}) · Grp <code>${esc(f.userGroupIds)}</code> · P&amp;L ${moneySigned(numVal(f.profit))}`,
    );
  const ringHits = [
    ...store.linkageClusters
      .filter((c) => Object.values(c).join(' ').toLowerCase().includes(needle))
      .slice(0, 4)
      .map(
        (c) =>
          `• <b>${esc(c.clusterId)}</b>: <code>${esc((c.members ?? '').replaceAll(';', ', '))}</code> (${moneySigned(numVal(c.combinedProfit))})`,
      ),
    ...store.ppmCoBetChains
      .filter((c) => Object.values(c).join(' ').toLowerCase().includes(needle))
      .slice(0, 4)
      .map(
        (c) =>
          `• <b>${esc(c.chainId)}</b>: <code>${esc(c.firingSummary)}</code> (${moneySigned(numVal(c.combinedProfit))})`,
      ),
  ];
  const ipHits = [
    ...store.ppmCoBetLinks
      .filter((r) =>
        ((r.dedicatedSharedIps ?? '') + ';' + (r.relaySharedIps ?? ''))
          .toLowerCase()
          .includes(needle),
      )
      .slice(0, 4)
      .map(
        (r) =>
          `• [PPM] <code>${esc(r.sharpPlayerId)}</code> ↔ <code>${esc(r.peerPlayerId)}</code> · <code>${esc(r.dedicatedSharedIps || r.relaySharedIps)}</code>`,
      ),
    ...store.linkageEdges
      .filter((e) =>
        ((e.dedicatedIps ?? '') + ';' + (e.relayIps ?? '')).toLowerCase().includes(needle),
      )
      .slice(0, 4)
      .map(
        (e) =>
          `• [gsLive] <code>${esc(e.playerA)}</code> ↔ <code>${esc(e.playerB)}</code> · <code>${esc(e.dedicatedIps || e.relayIps)}</code>`,
      ),
  ];
  const marketHits = store.marketRegistry
    .filter(
      (m) =>
        (m.marketId ?? '').toLowerCase() === needle ||
        (m.description ?? '').toLowerCase().includes(needle) ||
        (m.ruleKey ?? '').toLowerCase().includes(needle),
    )
    .slice(0, 5)
    .map(
      (m) =>
        `• [<code>${esc(m.marketId)}</code>] ${esc(m.description)} (<code>${esc(m.ruleKey)}</code>, ${esc(m.observedLegs)} legs)`,
    );

  const lines = [`🔎 <b>Universal Search: <code>${esc(q)}</code></b>`];
  if (playerHits.length) lines.push('', '<b>Players</b>', ...playerHits);
  if (ringHits.length) lines.push('', '<b>Syndicate Rings &amp; Firing Chains</b>', ...ringHits);
  if (ipHits.length) lines.push('', '<b>Shared / Dedicated IPs</b>', ...ipHits);
  if (profileHits.length) lines.push('', '<b>Risk Profile Templates</b>', ...profileHits);
  if (groupHits.length) lines.push('', '<b>User Group Accounts</b>', ...groupHits);
  if (marketHits.length) lines.push('', '<b>Markets</b>', ...marketHits);
  if (lines.length === 1) {
    lines.push('', 'No matching players, rings, IPs, profiles, user groups, or markets found.');
  }
  const topIds = [...seenPlayers].slice(0, 6);
  const buttons: InlineButton[][] = [];
  for (let i = 0; i < topIds.length; i += 3) {
    buttons.push(
      topIds.slice(i, i + 3).map((id) => ({ text: '🔎 ' + id, callback_data: 'player:' + id })),
    );
  }
  if (!buttons.length)
    return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: mainMenuKeyboard(ctx) };
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: { inline_keyboard: buttons } };
}

function groupAdminDenied(): BotResponse {
  return {
    parseMode: 'HTML',
    text: '🔒 Only Telegram group admins can change group Q&amp;A settings. Ask a group admin to run <code>/connect</code>, <code>/domain</code>, or <code>/disconnect</code>.',
  };
}

function groupDomainLabel(domain: GroupDefaultDomain): string {
  if (domain === 'all') return '🌐 All domains';
  const adapter = getDomainAdapter(domain);
  return adapter ? `${adapter.spec.emoji} ${adapter.spec.label}` : `🌐 ${domain}`;
}

function groupSettingsKeyboard(
  ctx: BotRouteContext,
  current: ConnectedGroup | undefined,
): InlineButton[][] {
  const mode = current?.qaMode ?? 'open';
  const domain = current?.defaultDomain ?? ctx.defaultDomain ?? 'all';
  const rows: InlineButton[][] = [
    [
      {
        text: (mode === 'open' ? '✓ ' : '') + '💬 Open Q&A',
        callback_data: 'cmd:connect open',
      },
      {
        text: (mode === 'mentions' ? '✓ ' : '') + '🔕 Mentions Only',
        callback_data: 'cmd:connect mentions',
      },
    ],
    [
      {
        text: (domain === 'all' ? '✓ ' : '') + '🌐 All Domains',
        callback_data: 'cmd:domain all',
      },
      ...AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => ({
        text:
          (domain === adapter.spec.id ? '✓ ' : '') + `${adapter.spec.emoji} ${adapter.spec.label}`,
        callback_data: 'cmd:domain ' + adapter.spec.id,
      })),
    ],
    [
      ctx.subscribed
        ? { text: '🔕 Unsubscribe Alerts', callback_data: 'cmd:unsubscribe' }
        : { text: '🔔 Subscribe Alerts', callback_data: 'cmd:subscribe' },
      { text: '🔌 Disconnect Group', callback_data: 'cmd:disconnect' },
    ],
  ];
  return rows;
}

function handleGroup(ctx: BotRouteContext = {}): BotResponse {
  const current = ctx.connectedGroups?.find((g) => g.chatId === ctx.chatId);
  const guide = buildGroupConnectGuide({
    botUsername: ctx.botUsername,
    canReadAllGroupMessages: ctx.canReadAllGroupMessages,
    connectedGroups: ctx.connectedGroups,
    currentChatId: ctx.chatId,
    currentChatType: ctx.chatType,
  });
  const extra: string[] = [];
  if (current) {
    const last = current.lastQuestionAt
      ? ` · last <code>${esc(current.lastQuestionAt)}</code>${current.lastQuestionBy ? ' by @' + esc(current.lastQuestionBy) : ''}`
      : '';
    extra.push(
      '',
      "<b>This group's Q&amp;A settings:</b>",
      `• Mode: <code>${current.qaMode}</code> · Default domain: ${groupDomainLabel(current.defaultDomain)} (<code>${current.defaultDomain}</code>)`,
      `• Alerts: ${current.alertsEnabled ? '🔔 on' : '🔕 off'} · Questions answered: <b>${current.questionCount}</b>${last}`,
    );
  }
  const rows: InlineButton[][] = [];
  if (ctx.botUsername) {
    rows.push([
      {
        text: '➕ Create / Add Bot to Q&A Group',
        url: `https://t.me/${ctx.botUsername}?startgroup=audit_qa`,
      },
    ]);
  }
  if (isGroupChatType(ctx.chatType)) {
    rows.push(...groupSettingsKeyboard(ctx, current));
  }
  rows.push(
    AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => ({
      text: `${adapter.spec.emoji} ${adapter.spec.label} Domain`,
      callback_data: 'cmd:' + (adapter.bot.commandAliases[0] ?? adapter.spec.id),
    })),
  );
  return {
    parseMode: 'HTML',
    text: [guide, ...extra].join('\n'),
    replyMarkup: { inline_keyboard: rows },
  };
}

function handleConnectGroup(arg: string, ctx: BotRouteContext = {}): BotResponse {
  if (!isGroupChatType(ctx.chatType)) {
    return handleGroup(ctx);
  }
  if (ctx.groupAdmin === false) return groupAdminDenied();
  const clean = arg.trim().toLowerCase();
  const mode: GroupQaMode = clean === 'mentions' || clean === 'mention' ? 'mentions' : 'open';
  const title = ctx.chatTitle || `Group ${ctx.chatId ?? ''}`;
  const current = ctx.connectedGroups?.find((g) => g.chatId === ctx.chatId);
  const defaultDomain = current?.defaultDomain ?? ctx.defaultDomain ?? 'all';
  const modeDesc =
    mode === 'open'
      ? '<b>Open Q&amp;A</b> — answers natural-language questions, Player IDs, IPs, Rings, Agents, and slash commands directly'
      : '<b>Mentions Only</b> — answers <code>/ask</code>, slash commands, @mentions, and replies to the bot';
  return {
    parseMode: 'HTML',
    text: [
      `✅ <b>Connected Group: ${esc(title)}</b>`,
      `• Q&amp;A Mode: ${modeDesc}`,
      `• Default Domain: ${groupDomainLabel(defaultDomain)} (<code>${defaultDomain}</code>) — switch with <code>/domain</code>`,
      `• Domains: ${AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => `${adapter.spec.emoji} <b>${esc(adapter.spec.label)}</b> (<code>${esc(adapter.spec.managerToolsHost)}</code>)`).join(' + ')}`,
      '',
      '<b>Try asking right here:</b>',
      '• <code>why was EMM102 flagged?</code>',
      '• <code>compare TOWN102 vs TOWN108</code>',
      '• <code>top gsLive alerts</code> · <code>top gsBuilder +EV markets</code>',
      '• <code>who shares IP 66.56.60.67?</code>',
      '• <code>/gslive</code> · <code>/gsbuilder</code> · <code>/ask &lt;question&gt;</code>',
      '',
      `Switch anytime (admins): <code>/connect open|mentions</code> · <code>/domain all|${AUDIT_DOMAIN_LIST.map((spec) => spec.id).join('|')}</code> · <code>/subscribe</code> for live alerts.`,
    ].join('\n'),
    groupAction: { op: 'connect', mode },
    replyMarkup: {
      inline_keyboard: [
        [
          ...AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => ({
            text: `${adapter.spec.emoji} ${adapter.spec.label}`,
            callback_data: 'cmd:' + (adapter.bot.commandAliases[0] ?? adapter.spec.id),
          })),
          { text: '📊 Summary', callback_data: 'cmd:summary' },
        ],
        ...groupSettingsKeyboard(ctx, current).slice(0, 2),
        [
          { text: '🔔 Subscribe Alerts', callback_data: 'cmd:subscribe' },
          { text: '🔌 Disconnect Group', callback_data: 'cmd:disconnect' },
        ],
      ],
    },
  };
}

function handleGroupDomain(arg: string, ctx: BotRouteContext = {}): BotResponse {
  if (!isGroupChatType(ctx.chatType)) {
    const groups = ctx.connectedGroups ?? [];
    const lines = [
      '🌐 <b>Group Q&amp;A Default Domain</b>',
      '',
      `Run <code>/domain all|${AUDIT_DOMAIN_LIST.map((spec) => spec.id).join('|')}</code> inside a connected Telegram group to focus its natural-language Q&amp;A on one domain.`,
    ];
    if (groups.length > 0) {
      lines.push(
        '',
        '<b>Connected Groups:</b>',
        ...groups.map(
          (g) =>
            `• <b>${esc(g.title)}</b> — ${groupDomainLabel(g.defaultDomain)} (<code>${g.defaultDomain}</code>) · mode <code>${g.qaMode}</code>`,
        ),
      );
    }
    return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: mainMenuKeyboard(ctx) };
  }
  if (ctx.groupAdmin === false) return groupAdminDenied();
  const current = ctx.connectedGroups?.find((g) => g.chatId === ctx.chatId);
  const currentDomain: GroupDefaultDomain = current?.defaultDomain ?? ctx.defaultDomain ?? 'all';
  const parsed = arg.trim() ? parseGroupDomain(arg) : currentDomain;
  if (!parsed) {
    return {
      parseMode: 'HTML',
      text: [
        '⚙️ <b>Group Default Domain</b>',
        `• Current: ${groupDomainLabel(currentDomain)} (<code>${currentDomain}</code>)`,
        '',
        `Usage: <code>/domain all</code> · ${AUDIT_DOMAIN_LIST.map((spec) => `<code>/domain ${spec.id}</code>`).join(' · ')}`,
      ].join('\n'),
      replyMarkup: { inline_keyboard: groupSettingsKeyboard(ctx, current).slice(0, 2) },
    };
  }
  const title = ctx.chatTitle || `Group ${ctx.chatId ?? ''}`;
  const examples =
    parsed === 'all'
      ? [
          '<code>top gsLive alerts</code> · <code>top gsBuilder +EV markets</code> · <code>fantasy402 flags</code>',
        ]
      : [
          `<code>${
            parsed === 'gslive'
              ? 'why was TOWN111 flagged?'
              : parsed === 'gsbuilder'
                ? 'who are the top sharps?'
                : parsed === 'fantasy402'
                  ? 'show fantasy402 flags'
                  : 'summary'
          }</code> → ${groupDomainLabel(parsed)} analysis`,
          `<code>summary</code> → ${groupDomainLabel(parsed)} rollup`,
        ];
  return {
    parseMode: 'HTML',
    text: [
      `⚙️ <b>Group Default Domain Set: ${groupDomainLabel(parsed)}</b>`,
      `• Group: <b>${esc(title)}</b>`,
      `• Default Domain: <code>${parsed}</code> (used for natural-language questions and <code>/ask</code> when no domain is named)`,
      `• Mode: <code>${current?.qaMode ?? 'open'}</code> · Alerts: ${ctx.subscribed ? '🔔 on' : '🔕 off'}`,
      '',
      '<b>Examples:</b>',
      ...examples.map((line) => '• ' + line),
      '',
      'Switch back with <code>/domain all</code> or pick a button below.',
    ].join('\n'),
    groupAction: { op: 'domain', defaultDomain: parsed },
    replyMarkup: { inline_keyboard: groupSettingsKeyboard(ctx, current).slice(0, 2) },
  };
}

function handleDisconnectGroup(ctx: BotRouteContext = {}): BotResponse {
  if (!isGroupChatType(ctx.chatType)) {
    return {
      parseMode: 'HTML',
      text: 'Run <code>/disconnect</code> inside a connected Telegram group to disconnect it from Audit Q&amp;A.',
    };
  }
  if (ctx.groupAdmin === false) return groupAdminDenied();
  return {
    parseMode: 'HTML',
    text: `🔕 Disconnected <b>${esc(ctx.chatTitle || 'this group')}</b> from open Audit Q&amp;A. Slash commands like <code>/ask</code>, ${AUDIT_DOMAIN_LIST.map((spec) => `<code>/${spec.id}</code>`).join(', ')} remain available; a group admin can run <code>/connect</code> to reconnect anytime.`,
    groupAction: { op: 'disconnect' },
  };
}

function handleAskQuestion(
  store: AuditBotStore,
  rawQuestion: string,
  ctx: BotRouteContext = {},
): BotResponse {
  const cleaned = stripBotMention(rawQuestion, ctx.botUsername);
  if (!cleaned) {
    return {
      parseMode: 'HTML',
      text: [
        '💬 <b>Ask an Audit Question</b> (gsLive + gsBuilder + Fantasy402)',
        '',
        'Usage: <code>/ask &lt;your question&gt;</code>',
        '• <code>/ask why was EMM102 flagged?</code>',
        '• <code>/ask compare TOWN102 vs TOWN108</code>',
        '• <code>/ask top gsBuilder +EV markets</code>',
        '• <code>/ask top gsLive alerts</code>',
        '• <code>/ask what fantasy402 flags are active?</code>',
        '• <code>/ask who shares IP 66.56.60.67?</code>',
        '• <code>/ask what actions should traders take?</code>',
      ].join('\n'),
    };
  }
  const intent = classifyAuditQuestion(cleaned, store);
  const effectiveHint = resolveDomainHint(intent.domainHint, ctx.defaultDomain);
  let routeCommand = intent.command;
  let routeArg = intent.arg;
  if (!intent.domainHint && effectiveHint) {
    if (routeCommand === 'summary' || routeCommand === 'digest') {
      routeCommand = effectiveHint;
      routeArg = '';
    } else if (routeCommand === 'alerts' && effectiveHint === 'gsbuilder') {
      routeCommand = 'ppm';
      routeArg = '';
    } else if (routeCommand === 'ppm' && effectiveHint === 'gslive') {
      routeCommand = 'alerts';
      routeArg = '';
    } else if (effectiveHint === 'fantasy402') {
      if (routeCommand === 'alerts' || routeCommand === 'ppm' || routeCommand === 'issues') {
        routeCommand = 'fantasy402';
        routeArg = 'flags';
      } else if (routeCommand === 'ev') {
        routeCommand = 'fantasy402';
        routeArg = 'wagers';
      }
    } else if (routeCommand === 'issues' && !routeArg) {
      routeArg = effectiveHint;
    }
  }
  const delegated = routeBotMessage(
    '/' + routeCommand + (routeArg ? ' ' + routeArg : ''),
    store,
    ctx,
  );
  const domTag = effectiveHint
    ? ` [${getDomainAdapter(effectiveHint)?.spec.emoji ?? ''} ${getDomainAdapter(effectiveHint)?.spec.label ?? effectiveHint}]`
    : '';
  return {
    ...delegated,
    text: `💬 <i>Q: ${esc(cleaned)}</i>${domTag}\n\n${delegated.text}`,
  };
}

function handleStatus(store: AuditBotStore, ctx: BotRouteContext = {}): BotResponse {
  const s = store.runSummary;
  const p = store.ppmSummary;
  const lines = [
    '🛡 <b>@securereview_bot Connection &amp; Workspace Status</b>',
    `• Chat ID: <code>${esc(ctx.chatId ?? 'n/a')}</code> · User ID: <code>${esc(ctx.userId ?? 'n/a')}</code>${ctx.username ? ' (@' + esc(ctx.username) + ')' : ''}`,
    `• Live Alert Subscription: <b>${ctx.subscribed ? '✅ SUBSCRIBED' : '🔕 not subscribed (/subscribe)'}</b> (${ctx.subscribersCount ?? 0} active chat(s))`,
    `• Auto-Monitor Refresh: <b>${ctx.autoRefreshSec && ctx.autoRefreshSec > 0 ? 'every ' + ctx.autoRefreshSec + 's on input change' : 'manual (/runaudit)'}</b>${ctx.lastAutoRunAt ? ' · last <code>' + esc(ctx.lastAutoRunAt) + '</code>' : ''}`,
    `• Mini App: ${isHttpsUrl(ctx.miniAppUrl) ? '<code>' + esc(ctx.miniAppUrl) + '</code>' : 'local-only (http://127.0.0.1:8787)'}`,
    `• Report Dir: <code>${esc(store.outDir)}</code>`,
    `• Snapshot Loaded: <code>${esc(store.loadedAt)}</code> (generated <code>${esc(s.generatedAt ?? 'n/a')}</code>)`,
    `• Loaded Scope: <b>${numVal(s.tickets).toLocaleString('en-US')}</b> gsLive tickets (${store.playerAlerts.length} alerts) · <b>${numVal(p.legs).toLocaleString('en-US')}</b> PPM legs (${store.ppmSharps.length} dossiers) · <b>${store.traderActions.length}</b> trader actions · <b>${store.asymmetries.length}</b> asymmetries`,
  ];
  return { parseMode: 'HTML', text: lines.join('\n'), replyMarkup: mainMenuKeyboard(ctx) };
}

function handleSmartSearch(
  store: AuditBotStore,
  raw: string,
  ctx: BotRouteContext = {},
): BotResponse {
  const text = raw.trim();
  const upper = text.toUpperCase();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) {
    return handleIp(store, text);
  }
  if (isRingOrChainId(text)) {
    const exactMatch =
      store.linkageClusters.some((c) => (c.clusterId ?? '').toUpperCase() === upper) ||
      store.ppmCoBetChains.some((c) => (c.chainId ?? '').toUpperCase() === upper);
    return exactMatch ? handleSearch(store, upper, ctx) : handleChains(store, ctx);
  }
  if (
    /^(AGENT_|PLAYER_)/i.test(text) &&
    store.profileTemplates.some((p) => (p.profile ?? '').toUpperCase() === upper)
  ) {
    return handleSearch(store, upper, ctx);
  }
  if (
    store.ppmPlayerById.has(upper) ||
    store.gsPlayerById.has(upper) ||
    store.fantasy402PlayerById.has(upper)
  ) {
    return handlePlayer(store, upper, ctx);
  }
  if (
    store.agentSummary.some((a) => (a.agent ?? '').toUpperCase() === upper) ||
    store.ppmPlayers.some((p) => (p.agent ?? '').toUpperCase() === upper) ||
    store.fantasy402Players.some((p) => (p.agent ?? '').toUpperCase() === upper)
  ) {
    return handleAgent(store, upper);
  }
  const evMatch = store.ppmEvents.find((e) => e.eventId === text);
  if (evMatch) {
    const plays = store.ppmCoBetEvidence.filter((p) => p.eventId === text);
    return {
      parseMode: 'HTML',
      text: [
        `🏟️ <b>PPM Event <code>${esc(evMatch.eventId)}</code></b>`,
        `• ${esc(evMatch.sport)} / ${esc(evMatch.league)} — <b>${esc(evMatch.matchup)}</b>`,
        `• ${esc(evMatch.legs)} legs · ${esc(evMatch.players)} players · +EV legs: <b>${esc(evMatch.positiveEvLegs)}</b> (${pct(numVal(evMatch.positiveEvShare))})`,
        `• Player P&amp;L: <b>${moneySigned(numVal(evMatch.playerProfit))}</b> · Book EV: ${moneySigned(numVal(evMatch.evSum))}`,
        `• Top Market: [<code>${esc(evMatch.topMarketId)}</code> ${esc(evMatch.topMarketKind)}] ${esc(evMatch.topMarket)}`,
        `• Co-Bet evidence plays on this event: <b>${plays.length}</b>`,
      ].join('\n'),
      replyMarkup: plays.length
        ? {
            inline_keyboard: [
              [
                {
                  text: '📋 View Co-Bet Plays on Event',
                  callback_data: 'plays:' + evMatch.eventId,
                },
              ],
            ],
          }
        : undefined,
    };
  }
  if (store.playerForensics.some((f) => (f.userGroupIds ?? '').split(';').includes(text))) {
    return handleSearch(store, text, ctx);
  }
  return handlePlayer(store, text, ctx);
}

export function routeBotMessage(
  text: string,
  store: AuditBotStore,
  ctx: BotRouteContext = {},
): BotResponse {
  const trimmed = text.trim();
  if (!trimmed) return handleStart(store, ctx);

  if (!trimmed.startsWith('/')) {
    const cleaned = stripBotMention(trimmed, ctx.botUsername);
    const looksLikeQuestion =
      cleaned.includes('?') ||
      cleaned.split(/\s+/).length >= 3 ||
      /^(why|who|what|how|where|when|which|show|explain|compare|check|tell|list|find|top)\b/i.test(
        cleaned,
      );
    if (looksLikeQuestion) {
      return handleAskQuestion(store, cleaned, ctx);
    }
    return handleSmartSearch(store, cleaned || trimmed, ctx);
  }
  const [rawCmd, ...rest] = trimmed.split(/\s+/);
  const cmd = (rawCmd ?? '').slice(1).split('@')[0]!.toLowerCase();
  const arg = rest.join(' ').trim();

  const domainCommand = getDomainAdapterByCommand(cmd);
  if (domainCommand) {
    return handleDomainRollup(store, domainCommand.spec.id, arg, ctx);
  }

  switch (cmd) {
    case 'start':
    case 'menu':
      if (isGroupChatType(ctx.chatType) || arg.toLowerCase() === 'audit_qa') {
        if (isGroupChatType(ctx.chatType)) return handleConnectGroup('open', ctx);
        return handleGroup(ctx);
      }
      return handleStart(store, ctx);
    case 'ask':
    case 'q':
    case 'question':
      return handleAskQuestion(store, arg, ctx);
    case 'group':
    case 'groups':
      return handleGroup(ctx);
    case 'connect':
      return handleConnectGroup(arg, ctx);
    case 'domain':
    case 'groupdomain':
      return handleGroupDomain(arg, ctx);
    case 'disconnect':
      return handleDisconnectGroup(ctx);
    case 'app':
    case 'miniapp':
    case 'webapp':
      return handleApp(ctx);
    case 'digest':
      return handleDigest(store, ctx);
    case 'mcp':
      if (ctx.groupAdmin === false) {
        return {
          parseMode: 'HTML',
          text: '🔒 Only Telegram group admins can use <code>/mcp</code> commands.',
        };
      }
      return mcpStatusResponse();
    case 'help':
    case 'about':
      return handleHelp(ctx);
    case 'summary':
    case 'report':
      return handleSummary(store, ctx);
    case 'crossdomain':
    case 'cross_domain':
    case 'connections':
    case 'xdomain':
      return formatCrossDomainOverview(store, arg, ctx);
    case 'customers':
    case 'customer_audit':
    case 'customer-audit':
      return handleCustomersCommand(store, arg, ctx);
    case 'policy':
      return handlePolicyCommand(store, arg, ctx);
    case 'winners':
    case 'breakdown':
    case 'breakdowns':
      return handleWinnersCommand(store, arg, ctx);
    case 'lookalikes':
    case 'lookalike':
    case 'hidden':
    case 'hiddensharps':
      return handleLookalikesCommand(store, arg);
    case 'actions':
      return handleActions(store, arg);
    case 'asymmetry':
    case 'asymmetries':
      return handleAsymmetry(store, arg);
    case 'betlogs':
    case 'betlog':
      return handleBetlogs(store, arg);
    case 'micro':
    case 'microstructure':
      return handleMicrostructure(store, arg);
    case 'forensics':
      return handleForensics(store, arg);
    case 'player':
    case 'p':
      return handlePlayer(store, arg, ctx);
    case 'compare':
    case 'cmp':
      return handleCompare(store, arg);
    case 'dossier':
    case 'd':
      return handleDossier(store, arg, 'both');
    case 'alerts':
    case 'players':
    case 'top':
      return handleAlerts(store, /^\d+$/.test(arg) ? '' : arg);
    case 'ppm':
      return handlePpm(store, arg);
    case 'chains':
    case 'rings':
      return handleChains(store, ctx);
    case 'cobet':
    case 'linkage':
      return handleCoBet(store, arg);
    case 'plays':
      return handlePlays(store, arg);
    case 'tickets':
      return handlePlayerTickets(store, arg);
    case 'ip':
      return handleIp(store, arg);
    case 'agent':
    case 'agents':
      return handleAgent(store, arg);
    case 'watchlist':
      return handleWatchlist(store, ctx);
    case 'watch':
      if (!arg) return { parseMode: 'HTML', text: 'Usage: <code>/watch PLAYER_ID</code>' };
      return {
        parseMode: 'HTML',
        text: `⭐ Added <code>${esc(arg.toUpperCase())}</code> to your monitored watchlist.`,
        watchlistAction: { op: 'add', id: arg.toUpperCase() },
      };
    case 'unwatch':
      if (!arg) return { parseMode: 'HTML', text: 'Usage: <code>/unwatch PLAYER_ID</code>' };
      return {
        parseMode: 'HTML',
        text: `Removed <code>${esc(arg.toUpperCase())}</code> from your watchlist.`,
        watchlistAction: { op: 'remove', id: arg.toUpperCase() },
      };
    case 'issues':
      return handleIssues(store, arg);
    case 'anomalies':
    case 'anomaly':
    case 'wagerissues':
    case 'wager_issues':
      return handleAnomaliesCommand(store, arg);
    case 'clusters':
      return handleClusters(store);
    case 'ev':
    case 'pricing':
      return handleEv(store, arg);
    case 'markets':
    case 'registry':
      return handleMarkets(store, arg);
    case 'recon':
    case 'reconcile':
      return handleRecon(store, arg);
    case 'settlement':
    case 'oracle':
      return handleSettlement(store);
    case 'clv':
      return handleClv(store);
    case 'slices':
    case 'slice':
      return handleSlicesCommand(store, arg);
    case 'profile':
    case 'profiling':
    case 'profiles':
      return handleProfileCommand(store, arg, ctx);
    case 'replay':
      return handleReplay(store);
    case 'predictions':
    case 'prediction':
    case 'predict':
      return handlePredictions(store);
    case 'patterns':
      return handlePatterns(store, arg);
    case 'search':
      return handleSearch(store, arg, ctx);
    case 'collect':
      return handleCollector(store, arg);
    case 'export':
    case 'files':
      return handleExport(store, arg);
    case 'runaudit':
    case 'refresh':
      return {
        parseMode: 'HTML',
        text: '🔄 Re-running full gsLive + gsBuilder + Fantasy402 audit pipeline and reloading bot data…',
        triggerAuditRun: true,
      };
    case 'subscribe':
      return {
        parseMode: 'HTML',
        text: '✅ Subscribed this chat to automated audit refresh &amp; sharp-alert notifications.',
        subscriptionAction: 'subscribe',
        replyMarkup: mainMenuKeyboard(ctx),
      };
    case 'unsubscribe':
      return {
        parseMode: 'HTML',
        text: '🔕 Unsubscribed this chat from automated audit notifications.',
        subscriptionAction: 'unsubscribe',
        replyMarkup: mainMenuKeyboard(ctx),
      };
    case 'status':
    case 'whoami':
    case 'id':
    case 'automation':
    case 'monitor':
      return handleStatus(store, ctx);
    default:
      return {
        parseMode: 'HTML',
        text: `Unknown command <code>/${esc(cmd)}</code>. Send /help to see all commands.`,
        replyMarkup: mainMenuKeyboard(ctx),
      };
  }
}

export function routeBotCallback(
  data: string,
  store: AuditBotStore,
  ctx: BotRouteContext = {},
): BotResponse {
  const idx = data.indexOf(':');
  const kind = idx >= 0 ? data.slice(0, idx) : data;
  const val = idx >= 0 ? data.slice(idx + 1) : '';
  switch (kind) {
    case 'cmd':
      return routeBotMessage('/' + val, store, ctx);
    case 'f402':
      return routeBotMessage('/fantasy402 ' + val, store, ctx);
    case 'crossdomain':
      if (val === 'infra-live') {
        return { ...formatInfraConnectionAudit(store, ctx), triggerConnectionAudit: true };
      }
      return formatCrossDomainOverview(store, val, ctx);
    case 'customers':
    case 'cust':
      return handleCustomersCommand(store, val, ctx);
    case 'policy':
      return handlePolicyCommand(store, val, ctx);
    case 'winners':
      return handleWinnersCommand(store, val, ctx);
    case 'player':
      return handlePlayer(store, val, ctx);
    case 'dossier_ppm':
      return handleDossier(store, val, 'ppm');
    case 'dossier_gs':
      return handleDossier(store, val, 'gs');
    case 'alerts':
      return handleAlerts(store, val);
    case 'actions':
      return handleActions(store, val);
    case 'asymmetry':
      return handleAsymmetry(store, val);
    case 'betlogs':
      return handleBetlogs(store, val === 'overview' ? '' : val);
    case 'micro':
      return handleMicrostructure(store, val);
    case 'ppm':
      return handlePpm(store, val);
    case 'cobet':
      return handleCoBet(store, val);
    case 'plays':
      return handlePlays(store, val);
    case 'tickets':
      return handlePlayerTickets(store, val);
    case 'ip':
      return handleIp(store, val);
    case 'anomalies':
      return handleAnomaliesCommand(store, val);
    case 'slices':
      return handleSlicesCommand(store, val);
    case 'profile':
      return handleProfileCommand(store, val, ctx);
    case 'profile_exact':
      return handleProfileCommand(store, 'exact ' + val, ctx);
    case 'agent':
      return handleAgent(store, val);
    case 'watch':
      return {
        parseMode: 'HTML',
        text: `⭐ Added <code>${esc(val.toUpperCase())}</code> to your monitored watchlist.`,
        watchlistAction: { op: 'add', id: val.toUpperCase() },
      };
    case 'unwatch':
      return {
        parseMode: 'HTML',
        text: `Removed <code>${esc(val.toUpperCase())}</code> from your watchlist.`,
        watchlistAction: { op: 'remove', id: val.toUpperCase() },
      };
    case 'export':
      return handleExport(store, val);
    default:
      return handleStart(store, ctx);
  }
}
