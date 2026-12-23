import { queryWagerIssues, type WagerIssueFinding } from '../audit/audit-tools.ts';
import type { WagerIssueCategory } from '../audit/audit-tool-definitions.ts';
import type { BotResponse } from './audit-handlers.ts';
import type { AuditBotStore } from './store.ts';

function esc(v: unknown): string {
  const s =
    typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const CATEGORY_LABELS: Record<string, string> = {
  all: 'All categories',
  past_posting: 'Past-posting / delay bypass',
  sharp_copy: 'Sharp wager copying / co-bet',
  ip_match: 'IP matching (dedicated vs relay)',
  slow_feed: 'Slow feeds / acceptance latency',
  system_error: 'Backend / settlement errors',
  other_flags: 'Other rule flags',
};

const CATEGORY_KEYWORDS: Record<string, string> = {
  all: 'all',
  pastpost: 'past_posting',
  pastposting: 'past_posting',
  late: 'past_posting',
  copy: 'sharp_copy',
  sharpcopy: 'sharp_copy',
  copycat: 'sharp_copy',
  ip: 'ip_match',
  ipmatch: 'ip_match',
  slowfeed: 'slow_feed',
  slowfeeds: 'slow_feed',
  feeds: 'slow_feed',
  latency: 'slow_feed',
  slow: 'slow_feed',
  errors: 'system_error',
  error: 'system_error',
  systemerror: 'system_error',
  backend: 'system_error',
  sys: 'system_error',
  other: 'other_flags',
  otherflags: 'other_flags',
  flags: 'other_flags',
};

const SEVERITY_ICONS: Record<string, string> = {
  critical: '🔴',
  high: '🟠',
  medium: '🟡',
  low: '🔵',
};

const CATEGORY_ICONS: Record<string, string> = {
  past_posting: '🎯',
  sharp_copy: '🔁',
  ip_match: '🌐',
  slow_feed: '🐢',
  system_error: '🛠️',
  other_flags: '🏷️',
};

function severityIcon(sev: string): string {
  return SEVERITY_ICONS[sev] ?? '⚪';
}

function categoryIcon(cat: string): string {
  return CATEGORY_ICONS[cat] ?? '🏷️';
}

function fmtFindingLine(f: WagerIssueFinding): string {
  const players = f.playerIds.slice(0, 3).map(esc).join('↔');
  const m = f.metrics;
  if (f.category === 'past_posting') {
    let detail: string;
    if (m.timeUntilScoreSec !== undefined) {
      detail = `score in ${esc(m.timeUntilScoreSec)}s · delay ${esc(m.delay ?? '-')}s`;
    } else if (m.acceptLatencySec !== undefined) {
      detail = `acc ${esc(m.acceptLatencySec)}s vs delay ${esc(m.configuredDelay ?? m.delay ?? '-')}s`;
    } else {
      detail = esc(f.message.slice(0, 72));
    }
    return `${severityIcon(f.severity)} <code>${esc(f.code)}</code> ${players || '-'}\n   ${detail}${f.ticketIds[0] ? ' · tix ' + esc(f.ticketIds[0]) : ''}`;
  }
  if (f.category === 'sharp_copy') {
    const chain = m.chainId ? ` [${esc(m.chainId)}]` : '';
    const labelFallback = typeof m.label === 'string' ? esc(m.label.slice(0, 30)) : '';
    const detail =
      m.matchingPlays !== undefined
        ? `${esc(m.matchingPlays)} plays · ${esc(m.timingRole ?? '-')} · conf ${esc(m.confidenceScore ?? '-')}%`
        : esc(f.message.slice(0, 85));
    return `${severityIcon(f.severity)} <code>${esc(f.code)}</code> ${players || labelFallback}${chain}\n   ${detail}`;
  }
  if (f.category === 'ip_match') {
    let detail = `${esc(m.sharedIpClass ?? 'ip')} · plays ${esc(m.matchingPlays ?? m.syncCoBets ?? '-')}`;
    if (m.medianDeltaSec !== undefined) detail += ` · med ${esc(m.medianDeltaSec)}s`;
    return `${severityIcon(f.severity)} IP <code>${esc(f.ips.slice(0, 2).join(', ') || '-')}</code>\n   ${players || '-'} · ${detail}`;
  }
  if (f.category === 'slow_feed') {
    const acc = m.acceptLatencySec ?? m.medianAcceptLatencySec ?? m.maxAcceptLatencySec ?? '-';
    const delay = m.delay ?? m.minDelaySec ?? '-';
    let detail = `acc ${esc(acc)}s vs delay ${esc(delay)}s`;
    if (m.suppRejectedLegs !== undefined) detail += ` · suppRej ${esc(m.suppRejectedLegs)}`;
    if (m.nonOmegaFeedLegs !== undefined) detail += ` · nonOmega ${esc(m.nonOmegaFeedLegs)}`;
    const labelFallback = typeof m.throttleStatus === 'string' ? esc(m.throttleStatus) : '';
    return `${severityIcon(f.severity)} <code>${esc(f.code)}</code> ${players || labelFallback}\n   ${detail}`;
  }
  return `${severityIcon(f.severity)} <code>${esc(f.code)}</code> ${players ? '· ' + players : ''} [${esc(f.domain)}]\n   ${esc(f.message.slice(0, 92))}`;
}

export interface ParsedAnomalyArgs {
  category: string;
  filters: {
    playerId?: string;
    ip?: string;
    domain?: string;
    minSeverity?: string;
    query?: string;
    limit: number;
  };
}

export function parseAnomalyCommandArgs(store: AuditBotStore, arg: string): ParsedAnomalyArgs {
  const tokens = arg.trim().split(/\s+/).filter(Boolean);
  let category = 'all';
  let sawCategory = false;
  let domain: string | undefined;
  let minSeverity: string | undefined;
  let playerId: string | undefined;
  let ip: string | undefined;
  const free: string[] = [];

  for (const tok of tokens) {
    const key = tok.toLowerCase().replaceAll('-', '').replaceAll('_', '');
    if (!sawCategory && CATEGORY_KEYWORDS[key]) {
      category = CATEGORY_KEYWORDS[key]!;
      sawCategory = true;
      continue;
    }
    const low = tok.toLowerCase();
    if (low === 'gslive' || low === 'live') {
      domain = 'gslive';
      continue;
    }
    if (low === 'gsbuilder' || low === 'ppm' || low === 'builder') {
      domain = 'gsbuilder';
      continue;
    }
    if (low === 'fantasy402' || low === 'f402' || low === 'fantasy') {
      domain = 'fantasy402';
      continue;
    }
    if (['critical', 'high', 'medium', 'low'].includes(low)) {
      minSeverity = low;
      continue;
    }
    if (low === 'info' || low === 'allsev') {
      minSeverity = 'all';
      continue;
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(tok)) {
      ip = tok;
      continue;
    }
    const upper = tok.toUpperCase();
    if (
      store.gsPlayerById.has(upper) ||
      store.ppmPlayerById.has(upper) ||
      store.customerAuditById.has(upper)
    ) {
      playerId = upper;
      continue;
    }
    free.push(tok);
  }

  return {
    category,
    filters: {
      ...(playerId ? { playerId } : {}),
      ...(ip ? { ip } : {}),
      ...(domain ? { domain } : {}),
      ...(minSeverity ? { minSeverity } : {}),
      ...(free.length > 0 ? { query: free.join(' ') } : {}),
      limit: 50,
    },
  };
}

export function handleAnomaliesCommand(store: AuditBotStore, arg: string): BotResponse {
  const parsed = parseAnomalyCommandArgs(store, arg);
  const result = queryWagerIssues(store, {
    category: parsed.category,
    ...parsed.filters,
  });

  const byCat = (result.categoryTotals ?? result.byCategory ?? {}) as Record<string, number>;
  const allFindings = (result.findings ?? []) as WagerIssueFinding[];
  const slowCtx = (result.slowFeedContext ?? {}) as Record<string, unknown>;
  const headline = (slowCtx.betlogHeadline ?? {}) as Record<string, unknown>;

  const lines: string[] = [
    '🧪 <b>Wager Integrity &amp; Feed Anomaly Audit</b>',
    `Scope: <b>${esc(CATEGORY_LABELS[parsed.category] ?? parsed.category)}</b>${parsed.filters.domain ? ' · ' + esc(parsed.filters.domain) : ''} · Matched <b>${esc(result.totalMatched)}</b>`,
    '',
    `🎯 Past-post <b>${esc(byCat.past_posting ?? 0)}</b> · 🔁 Copy <b>${esc(byCat.sharp_copy ?? 0)}</b> · 🌐 IP <b>${esc(byCat.ip_match ?? 0)}</b>`,
    `🐢 Slow-feed <b>${esc(byCat.slow_feed ?? 0)}</b> · 🛠️ Sys-err <b>${esc(byCat.system_error ?? 0)}</b> · 🏷️ Other <b>${esc(byCat.other_flags ?? 0)}</b>`,
  ];

  const blocks: string[] = [];
  if (parsed.category === 'all') {
    const cats: WagerIssueCategory[] = [
      'past_posting',
      'sharp_copy',
      'ip_match',
      'slow_feed',
      'system_error',
      'other_flags',
    ];
    for (const cat of cats) {
      const sample = allFindings.filter((f) => f.category === cat).slice(0, 2);
      if (sample.length === 0) continue;
      blocks.push(
        `\n${categoryIcon(cat)} <b>${esc(CATEGORY_LABELS[cat])}</b>\n` +
          sample.map(fmtFindingLine).join('\n'),
      );
    }
  } else {
    for (const f of allFindings.slice(0, 10)) blocks.push('\n' + fmtFindingLine(f));
  }

  if (blocks.length === 0) {
    blocks.push('\n✅ <i>No findings matched these filters in the loaded snapshot.</i>');
  }

  const headLines = lines.join('\n');
  const feedLine =
    parsed.category === 'all' ||
    parsed.category === 'slow_feed' ||
    parsed.category === 'past_posting'
      ? `\n\n📡 <b>Feed / betlog check:</b> suppRejected <b>${esc(headline.supplementalRejectedLegs ?? 0)}</b> · non-Omega legs <b>${esc(headline.nonOmegaFeedLegs ?? 0)}</b> · elevated delay profiles <b>${esc(headline.elevatedBotDelayPlayers ?? 0)}</b>`
      : '';
  const tipLine =
    '\n\n<i>Tip: /anomalies pastpost|copy|ip|slowfeed|errors [player|IP|domain] — or ask naturally in a connected group.</i>';
  // Reserve generous space for footer + truncation notice so we never cut inside an HTML tag.
  const bodyBudget = 3900 - feedLine.length - tipLine.length - 220;

  const kept: string[] = [];
  let omitted = false;
  let length = headLines.length;
  for (const block of blocks) {
    if (length + block.length > bodyBudget) {
      omitted = true;
      break;
    }
    kept.push(block);
    length += block.length;
  }

  let notice = '';
  if (omitted) {
    notice =
      '\n\n<i>Output truncated for Telegram length limit — narrow filters or use /export.</i>';
  } else if (parsed.category !== 'all' && Number(result.totalMatched) > kept.length) {
    notice = `\n\n<i>…and ${esc(Number(result.totalMatched) - kept.length)} more. Narrow by player, IP or domain.</i>`;
  }

  const text = headLines + kept.join('') + notice + feedLine + tipLine;

  return {
    parseMode: 'HTML',
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🎯 Past-post', callback_data: 'cmd:anomalies pastpost' },
          { text: '🔁 Sharp copy', callback_data: 'cmd:anomalies copy' },
          { text: '🌐 IP match', callback_data: 'cmd:anomalies ip' },
        ],
        [
          { text: '🐢 Slow feeds', callback_data: 'cmd:anomalies slowfeed' },
          { text: '🛠️ Sys errors', callback_data: 'cmd:anomalies errors' },
          { text: '🧪 All', callback_data: 'cmd:anomalies all' },
        ],
      ],
    },
  };
}
