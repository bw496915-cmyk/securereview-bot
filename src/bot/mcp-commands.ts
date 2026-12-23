import { writeFile } from 'node:fs/promises';

import {
  askDeepWiki,
  callBookdeskOpsTool,
  callMcpTool,
  extractMcpText,
  listMcpTools,
  listPortalServers,
  type McpToolOptions,
  probeMcpServer,
  probeMcpServers,
  readDeepWikiContents,
  readDeepWikiStructure,
  searchCloudflareDocs,
  searchPortalTools,
  togglePortalServer,
} from '../mcp/client.ts';
import {
  type CloudflareInventory,
  defaultConnectionAuditReportPath,
  type DnsLookup,
  type ProbeTarget,
  runCloudflareConnectionAudit,
} from '../mcp/cloudflare-audit.ts';
import { findMcpServer, mcpCatalog } from '../mcp/registry.ts';
import type { McpEnv } from '../mcp/types.ts';
import type { BotResponse, BotRouteContext } from './bot-types.ts';
import { escapeHtml } from './branding.ts';
import { applyConnectionAuditReport, type AuditBotStore } from './store.ts';

export interface McpCommandOptions extends McpToolOptions {
  store?: AuditBotStore;
  auditTargets?: readonly ProbeTarget[];
  auditInventory?: CloudflareInventory | null;
  auditInventoryPath?: string;
  auditDnsLookup?: DnsLookup;
  r2Freshness?: unknown;
}

export function truncateMcpText(text: string, max = 3500): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = Math.max(0, max - 20);
  return trimmed.slice(0, cut).trimEnd() + '\n...[truncated]';
}

function f402McpKeyboard(): NonNullable<BotResponse['replyMarkup']> {
  return {
    inline_keyboard: [
      [
        { text: '📊 R2 Freshness', callback_data: 'mcp:f402 freshness' },
        { text: '🟢 gsLive Tally', callback_data: 'mcp:f402 gslive' },
        { text: '⏳ F402 Pending', callback_data: 'mcp:f402 pending' },
      ],
      [
        { text: '🕸 Agent Tree', callback_data: 'mcp:f402 agents' },
        { text: '🔍 Wager Schema', callback_data: 'mcp:f402 describe' },
        { text: '📦 R2 Keys', callback_data: 'mcp:f402 r2' },
      ],
      [
        { text: '👥 Sharp Patterns', callback_data: 'mcp:f402 patterns closing_line_sharp' },
        { text: '🎟 Recent Wagers', callback_data: 'mcp:f402 wagers' },
      ],
      [
        { text: '🛰 Probe MCP', callback_data: 'mcp:probe' },
        { text: '🌐 Infra + R2 Audit', callback_data: 'mcp:audit' },
        { text: '☁️ CF Portal', callback_data: 'mcp:portal list' },
      ],
    ],
  };
}

export function mcpStatusResponse(env?: McpEnv): BotResponse {
  const catalog = mcpCatalog(env);
  const lines = ['🔌 <b>MCP Integrations</b>', ''];
  for (const server of catalog.servers) {
    const badge =
      server.status === 'ready'
        ? '✅ ready'
        : server.status === 'needs_token'
          ? '🔑 needs token'
          : '⚠️ misconfigured';
    const authTag =
      server.authMethod === 'cf-access'
        ? ' [CF Access]'
        : server.authMethod === 'bearer'
          ? ' [Bearer]'
          : '';
    lines.push(
      `• <b>${escapeHtml(server.label)}</b> <code>${escapeHtml(server.id)}</code> — ${badge}${authTag}` +
        (server.statusDetail && server.status !== 'ready'
          ? ' — ' + escapeHtml(server.statusDetail.slice(0, 110))
          : '') +
        `\n  <code>${escapeHtml(server.endpoint)}</code>` +
        (server.capabilities.length
          ? ' · ' + escapeHtml(server.capabilities.slice(0, 6).join(', '))
          : ''),
    );
  }
  lines.push(
    '',
    '<b>Commands:</b>',
    '/mcp status · /mcp probe [server] — offline readiness or live handshake + tool count',
    '/mcp audit — live cross-domain infra, DNS, Access &amp; tunnel audit',
    '/mcp cf [status|tools|docs &lt;q&gt;|audit] — Cloudflare API, Docs &amp; Portal hub',
    '/mcp portal [list|tools|toggle &lt;id&gt;|untoggle &lt;id&gt;] — Cloudflare MCP Portal upstreams',
    '/mcp docs &lt;query&gt; — search Cloudflare Docs MCP (no token needed)',
    '/mcp sportsdesk [freshness|gslive|pending|agents|wagers|search|patterns|describe|r2] — SportsDesk / BookDeskOps R2 MCP (alias /mcp f402)',
    '/mcp tools &lt;server&gt; · /mcp call &lt;server&gt; &lt;tool&gt; {json}',
    '/mcp ask &lt;owner/repo&gt; &lt;q&gt; · /mcp wiki &lt;owner/repo&gt; — DeepWiki',
  );
  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🛰 Probe Live', callback_data: 'mcp:probe' },
          { text: '🌐 Run Infra Audit', callback_data: 'mcp:audit' },
        ],
        [
          { text: '📊 R2 Freshness', callback_data: 'mcp:f402 freshness' },
          { text: '🟢 gsLive Tally', callback_data: 'mcp:f402 gslive' },
          { text: '⏳ F402 Pending', callback_data: 'mcp:f402 pending' },
        ],
        [
          { text: '☁️ CF Stack', callback_data: 'mcp:cf status' },
          { text: '🚪 CF Portal', callback_data: 'mcp:portal list' },
          { text: '📚 CF Docs', callback_data: 'mcp:docs Access service token' },
        ],
      ],
    },
  };
}

export function isMcpBotMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return false;
  const cmd = (trimmed.split(/\s+/)[0] ?? '').slice(1).split('@')[0]!.toLowerCase();
  return cmd === 'mcp';
}

export function parseMcpBotArg(text: string): string {
  return text.trim().split(/\s+/).slice(1).join(' ').trim();
}

export function mcpErrorResponse(error: unknown): BotResponse {
  const message = error instanceof Error ? error.message : String(error);
  return {
    parseMode: 'HTML',
    text: '⚠️ <b>MCP error</b>\n<code>' + escapeHtml(truncateMcpText(message, 900)) + '</code>',
  };
}

function usageResponse(usage: string): BotResponse {
  return { parseMode: 'HTML', text: 'Usage: <code>' + escapeHtml(usage) + '</code>' };
}

function titledResponse(title: string, body: string): BotResponse {
  return {
    parseMode: 'HTML',
    text: '<b>' + escapeHtml(title) + '</b>\n\n' + escapeHtml(truncateMcpText(body)),
  };
}

function splitFirst(value: string): { head: string; tail: string } {
  const trimmed = value.trim();
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return { head: '', tail: '' };
  return { head: match[1] ?? '', tail: (match[2] ?? '').trim() };
}

async function handleWiki(rest: string, options: McpCommandOptions): Promise<BotResponse> {
  const first = splitFirst(rest);
  if (!first.head) return usageResponse('/mcp wiki <owner/repo> [structure|contents]');
  const mode = first.tail ? splitFirst(first.tail).head.toLowerCase() : 'structure';
  if (mode !== 'structure' && mode !== 'contents') {
    return usageResponse('/mcp wiki <owner/repo> [structure|contents]');
  }
  try {
    const text =
      mode === 'structure'
        ? await readDeepWikiStructure(first.head, options)
        : await readDeepWikiContents(first.head, options);
    return titledResponse('📚 DeepWiki · ' + first.head + ' (' + mode + ')', text);
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

async function handleTools(rest: string, options: McpCommandOptions): Promise<BotResponse> {
  const serverId = splitFirst(rest).head;
  if (!serverId) return usageResponse('/mcp tools <server>');
  const server = findMcpServer(serverId, options.env);
  if (!server) {
    const available = mcpCatalog(options.env)
      .servers.map((item) => item.id)
      .join(', ');
    return {
      parseMode: 'HTML',
      text: `Unknown MCP server <code>${escapeHtml(serverId)}</code>. Available: ${escapeHtml(available)}`,
    };
  }
  try {
    const result = await listMcpTools(server, options);
    const lines = result.tools.map(
      (tool) =>
        '• <code>' +
        escapeHtml(tool.name) +
        '</code>' +
        (tool.description ? ' — ' + escapeHtml(tool.description.slice(0, 120)) : ''),
    );
    const body = lines.length > 0 ? lines.join('\n') : '(no tools returned)';
    return {
      parseMode: 'HTML',
      text: `<b>🔧 MCP tools · ${escapeHtml(result.server)}</b>\n\n${body}`,
    };
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

async function handleCall(rest: string, options: McpCommandOptions): Promise<BotResponse> {
  const first = splitFirst(rest);
  const second = splitFirst(first.tail);
  const serverId = first.head;
  const toolName = second.head;
  if (!serverId || !toolName) {
    return usageResponse('/mcp call <server> <tool> [json-args]');
  }
  let args: Record<string, unknown> = {};
  if (second.tail) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(second.tail);
    } catch {
      return {
        parseMode: 'HTML',
        text: 'Invalid JSON arguments for <code>/mcp call</code>.',
      };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {
        parseMode: 'HTML',
        text: 'MCP tool arguments must be a JSON object.',
      };
    }
    args = parsed as Record<string, unknown>;
  }
  const server = findMcpServer(serverId, options.env);
  if (!server) {
    return {
      parseMode: 'HTML',
      text: `Unknown MCP server <code>${escapeHtml(serverId)}</code>.`,
    };
  }
  try {
    const result = await callMcpTool(server, toolName, args, options);
    const text = extractMcpText(result) || JSON.stringify(result, null, 2);
    if (result.isError) {
      return {
        parseMode: 'HTML',
        text:
          '⚠️ <b>MCP tool error</b> (<code>' +
          escapeHtml(server.id + '/' + toolName) +
          '</code>)\n<code>' +
          escapeHtml(truncateMcpText(text, 900)) +
          '</code>',
      };
    }
    return titledResponse('🔧 MCP ' + server.id + ' · ' + toolName, text);
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

async function handleAsk(rest: string, options: McpCommandOptions): Promise<BotResponse> {
  const first = splitFirst(rest);
  if (!first.head || !first.tail) {
    return usageResponse('/mcp ask <owner/repo> <question>');
  }
  try {
    const answer = await askDeepWiki(first.head, first.tail, options);
    return titledResponse('🧠 DeepWiki · ' + first.head, answer);
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

async function handleDocs(rest: string, options: McpCommandOptions): Promise<BotResponse> {
  if (!rest.trim())
    return usageResponse('/mcp docs <query> — e.g. /mcp docs Access service token headers');
  try {
    const chunks = await searchCloudflareDocs(rest, options);
    const blocks = chunks.slice(0, 4).map((c) => {
      const snippet = c.text.replace(/\s+/g, ' ').trim().slice(0, 260);
      return (
        `📘 <b>${escapeHtml(c.title || 'Cloudflare Docs')}</b>\n` +
        `${escapeHtml(snippet)}` +
        (c.url ? `\n<code>${escapeHtml(c.url)}</code>` : '')
      );
    });
    return {
      parseMode: 'HTML',
      text: truncateMcpText(
        `🔎 <b>Cloudflare Docs MCP</b> — <i>${escapeHtml(rest.trim())}</i>\n\n` +
          (blocks.length ? blocks.join('\n\n') : 'No matching documentation chunks returned.'),
        3600,
      ),
    };
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

function formatBrief(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value.slice(0, 80);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value).slice(0, 80);
  }
  if (typeof value !== 'object') return '';
  if (Array.isArray(value)) return `[${value.length} items]`;
  const rec = value as Record<string, unknown>;
  const entries = Object.entries(rec).filter(([, v]) => v === null || typeof v !== 'object');
  if (entries.length === 0) {
    const sub = Object.keys(rec).slice(0, 4);
    return '{' + sub.join(', ') + (Object.keys(rec).length > 4 ? ', …' : '') + '}';
  }
  return entries
    .slice(0, 6)
    .map(([k, v]) => {
      if (k.endsWith('Cents') && typeof v === 'number') {
        const rounded = Math.round(v / 100);
        const dollars = (rounded === 0 ? 0 : rounded).toLocaleString('en-US');
        const label = k
          .replace(/Cents$/, '')
          .replace(/^total/, 'total')
          .toLowerCase();
        return `${label}=$${dollars}`;
      }
      return `${k}=${String(v).slice(0, 32)}`;
    })
    .join(' · ');
}

function summarizeMcpData(value: unknown, maxItems = 10): string {
  const warningsBlock = (body: string): string => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const w = (value as Record<string, unknown>).warnings;
      if (Array.isArray(w) && w.length > 0) {
        const wLines = w
          .slice(0, 3)
          .map(
            (item) =>
              '• ⚠️ ' +
              escapeHtml(
                String(typeof item === 'string' ? item : JSON.stringify(item)).slice(0, 220),
              ),
          )
          .join('\n');
        return `<b>⚠️ Data warnings</b>\n${wLines}\n\n` + body;
      }
    }
    return body;
  };
  if (Array.isArray(value)) {
    const head = value.slice(0, maxItems).map((item) => '• ' + formatBrief(item));
    if (value.length > maxItems) head.push(`…and ${value.length - maxItems} more`);
    return warningsBlock(head.length ? head.join('\n') : '(empty list)');
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    // Find an array property with rows to display
    for (const key of [
      'results',
      'items',
      'rows',
      'cells',
      'feeds',
      'checks',
      'agents',
      'matched',
      'sources',
      'reports',
      'keys',
    ]) {
      if (Array.isArray(rec[key])) {
        const arr = rec[key] as unknown[];
        const headerBits = Object.entries(rec)
          .filter(
            ([k, v]) =>
              k !== key &&
              (v === null ||
                typeof v === 'string' ||
                typeof v === 'number' ||
                typeof v === 'boolean' ||
                k === 'counts'),
          )
          .slice(0, 5)
          .map(([k, v]) => {
            if (k === 'counts' && v && typeof v === 'object') {
              return `counts: <b>${escapeHtml(formatBrief(v))}</b>`;
            }
            const text =
              typeof v === 'string'
                ? v
                : typeof v === 'number' || typeof v === 'boolean'
                  ? String(v)
                  : v === null
                    ? 'null'
                    : JSON.stringify(v);
            return `${escapeHtml(k)}: <b>${escapeHtml(text)}</b>`;
          })
          .join(' · ');
        const body = arr
          .slice(0, maxItems)
          .map((r) => '• ' + escapeHtml(formatBrief(r)))
          .join('\n');
        return warningsBlock(
          (headerBits ? headerBits + '\n\n' : '') +
            `<b>${escapeHtml(key)}</b> (${arr.length} total)\n` +
            (body || '(empty)') +
            (arr.length > maxItems ? `\n<i>…and ${arr.length - maxItems} more</i>` : ''),
        );
      }
    }
    const lines = Object.entries(rec)
      .filter(([k]) => k !== 'warnings' && k !== 'freshness')
      .slice(0, 14)
      .map(([k, v]) => `• <b>${escapeHtml(k)}</b>: ${escapeHtml(formatBrief(v))}`);
    return warningsBlock(lines.join('\n'));
  }
  return warningsBlock(escapeHtml(String(value)));
}

export function formatF402Freshness(data: unknown): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const rec = data as Record<string, unknown>;
  if (!Array.isArray(rec.keys)) return null;
  const keys = rec.keys.filter(
    (k): k is Record<string, unknown> => Boolean(k) && typeof k === 'object',
  );
  const counts =
    rec.counts && typeof rec.counts === 'object' ? (rec.counts as Record<string, unknown>) : {};
  const nonFresh = keys.filter(
    (k) => String(typeof k.status === 'string' ? k.status : '').toUpperCase() !== 'FRESH',
  );
  nonFresh.sort((a, b) => {
    const sa = String(a.status).toUpperCase() === 'MISSING' ? 1 : 0;
    const sb = String(b.status).toUpperCase() === 'MISSING' ? 1 : 0;
    if (sa !== sb) return sb - sa;
    return Number(b.ageMinutes ?? 0) - Number(a.ageMinutes ?? 0);
  });
  const staleKeysCount = nonFresh.filter((k) => String(k.status).toUpperCase() === 'STALE').length;
  const missingKeysCount = nonFresh.filter(
    (k) => String(k.status).toUpperCase() !== 'STALE',
  ).length;
  const freshCount =
    typeof counts.fresh === 'number' ? counts.fresh : keys.length - nonFresh.length;
  const staleCount = typeof counts.stale === 'number' ? counts.stale : staleKeysCount;
  const missingCount = typeof counts.missing === 'number' ? counts.missing : missingKeysCount;
  const slaMinutes = typeof rec.slaMinutes === 'number' ? String(rec.slaMinutes) : '60';
  const checkedAt = typeof rec.checkedAt === 'string' ? rec.checkedAt : 'n/a';
  const lines = [
    '<b>📡 R2 Ops Pipeline SLA Audit (bookdeskops MCP)</b>',
    `SLA: <b>${escapeHtml(slaMinutes)}m</b> · Checked: <code>${escapeHtml(checkedAt)}</code>`,
    `Status: ✅ <b>${freshCount}</b> fresh · ⚠️ <b>${staleCount}</b> stale · ❌ <b>${missingCount}</b> missing`,
    '',
  ];
  if (nonFresh.length > 0) {
    lines.push(
      `<b>⚠️ Non-fresh / missing keys (${nonFresh.length})</b> — impacting MCP tools reading these snapshots:`,
    );
    for (const k of nonFresh.slice(0, 12)) {
      const status = String(typeof k.status === 'string' ? k.status : 'UNKNOWN').toUpperCase();
      const keyName = String(typeof k.key === 'string' ? k.key : '');
      const age = Number(k.ageMinutes);
      const ageText =
        status === 'MISSING'
          ? 'not present in R2'
          : Number.isFinite(age)
            ? age >= 1440
              ? `~${(age / 1440).toFixed(1)}d`
              : `${age.toFixed(1)}m`
            : 'n/a';
      const icon = status === 'MISSING' ? '❌' : '⚠️';
      lines.push(
        `• ${icon} <code>${escapeHtml(keyName)}</code> — <b>${escapeHtml(status)}</b> (${escapeHtml(ageText)})`,
      );
    }
    lines.push('');
  } else {
    lines.push('✅ All checked R2 ops keys are within SLA.', '');
  }
  const freshKeys = keys
    .filter((k) => String(typeof k.status === 'string' ? k.status : '').toUpperCase() === 'FRESH')
    .slice(0, 5)
    .map((k) => escapeHtml(String(typeof k.key === 'string' ? k.key : '')));
  if (freshKeys.length > 0) {
    lines.push('<b>Sample fresh keys</b>', ...freshKeys.map((k) => `• <code>${k}</code>`));
  }
  lines.push(
    '',
    '<i>Live infra + R2 findings: <code>/mcp audit</code> or <code>/crossdomain infra</code></i>',
  );
  return lines.join('\n');
}

async function handleBookdeskOpsF402(
  rest: string,
  options: McpCommandOptions,
): Promise<BotResponse> {
  const server = findMcpServer('bookdeskops', options.env);
  if (!server || server.status !== 'ready') {
    return {
      parseMode: 'HTML',
      text: [
        '🔑 <b>BookDeskOps R2 Ops MCP</b> (<code>bookdeskops</code>) — ' +
          escapeHtml(server?.status ?? 'not configured'),
        escapeHtml(
          server?.statusDetail ?? 'Set MCP_BOOKDESKOPS_TOKEN or CF Access service token env',
        ),
        '',
        '<b>To enable machine-to-machine access through Cloudflare Access:</b>',
        '• Set <code>BOOKDESKOPS_CF_ACCESS_CLIENT_ID</code> + <code>BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET</code> (or shared <code>CF_ACCESS_CLIENT_ID</code> + <code>CF_ACCESS_CLIENT_SECRET</code>) from a Cloudflare Access service token with a Service Auth policy on <code>mcp.bookdeskops.com</code>.',
        '• Or set <code>MCP_BOOKDESKOPS_TOKEN</code> if a Bearer token is accepted.',
        '',
        '<i>Tip: <code>/fantasy402</code> already pulls live ticker, flags &amp; bridge KPIs from the HTTP bridge without MCP tokens. <code>/mcp docs …</code> also works without credentials.</i>',
      ].join('\n'),
    };
  }

  const first = splitFirst(rest);
  const mode = (first.head || 'freshness').toLowerCase();
  const subArg = first.tail;
  try {
    let title = 'BookDeskOps Ops MCP';
    let data: unknown;
    if (mode === 'freshness' || mode === 'sla' || mode === 'health') {
      data = await callBookdeskOpsTool('ops_freshness_summary', {}, options);
      const formatted = formatF402Freshness(data);
      if (formatted) {
        return {
          parseMode: 'HTML',
          text: truncateMcpText(formatted, 3600),
          replyMarkup: f402McpKeyboard(),
        };
      }
      title = '📡 Ops R2 Freshness Summary (SLA audit)';
    } else if (mode === 'gslive' || mode === 'tally') {
      title = '🟢 gsLive Tally & Wagers-by-State (R2)';
      data = await callBookdeskOpsTool('gslive_tally_summary', { includeCells: true }, options);
    } else if (mode === 'pending') {
      title = '📊 F402 Pending Summary';
      const args: Record<string, unknown> = { limit: 10 };
      const sportMatch = subArg.match(/\b(?:sport=|sport\s+)(\S+)/i);
      const rotMatch = subArg.match(/\b(?:rot|rotation)=([^\s]+)/i);
      const periodMatch = subArg.match(/\bperiod=([^\s]+)/i);
      if (sportMatch?.[1]) args.sport = sportMatch[1];
      else if (subArg && !subArg.includes('=')) args.sport = subArg.split(/\s+/)[0]!.toUpperCase();
      if (rotMatch?.[1]) args.rotation = rotMatch[1];
      if (periodMatch?.[1]) args.period = periodMatch[1];
      data = await callBookdeskOpsTool('f402_pending_summary', args, options);
    } else if (mode === 'agents' || mode === 'agent') {
      title = '🕸 Agent Lookup';
      data = await callBookdeskOpsTool(
        'agent_lookup',
        subArg ? { query: subArg, limit: 8 } : { limit: 8 },
        options,
      );
    } else if (mode === 'wagers' || mode === 'wager') {
      title = '🎟 R2 Wager Query';
      const custMatch = subArg.match(/\b(?:customer|customerid)=([^\s]+)/i);
      const rotMatch = subArg.match(/\b(?:rot|rotnum)=([^\s]+)/i);
      const fromMatch = subArg.match(/\bfrom=([^\s]+)/i);
      const toMatch = subArg.match(/\bto=([^\s]+)/i);
      const stateMatch = subArg.match(/\bstate=([^\s]+)/i);
      const cleanTail = subArg
        .replace(/\b(?:customer|customerid|rot|rotnum|from|to|state)=[^\s]+/gi, '')
        .trim();
      const args: Record<string, unknown> = { limit: 8 };
      if (custMatch?.[1]) args.customerId = custMatch[1];
      else if (cleanTail) args.customerId = cleanTail.split(/\s+/)[0]!;
      if (rotMatch?.[1]) args.rotNum = rotMatch[1];
      if (fromMatch?.[1]) args.from = fromMatch[1];
      if (toMatch?.[1]) args.to = toMatch[1];
      if (stateMatch?.[1]) args.state = stateMatch[1];
      data = await callBookdeskOpsTool('wager_query', args, options);
    } else if (mode === 'search') {
      title = '🔎 R2 Wager Substring Search';
      const rotMatch = subArg.match(/\b(?:rot|rotnum)=([^\s]+)/i);
      const clean = subArg.replace(/\b(?:rot|rotnum)=[^\s]+/gi, '').trim();
      const args: Record<string, unknown> = { limit: 10 };
      if (rotMatch?.[1]) args.rotNum = rotMatch[1];
      if (clean) args.customerId = clean;
      data = await callBookdeskOpsTool('wager_search', args, options);
    } else if (mode === 'r2' || mode === 'reports' || mode === 'keys') {
      const sub = splitFirst(subArg);
      const subCmd = sub.head.toLowerCase();
      if (subCmd === 'head' && sub.tail) {
        title = '📦 R2 Object Metadata';
        data = await callBookdeskOpsTool('r2_head_object', { key: sub.tail }, options);
      } else if (subCmd === 'get' && sub.tail) {
        title = '📦 R2 JSON Report';
        data = await callBookdeskOpsTool('r2_get_json_report', { key: sub.tail }, options);
      } else {
        title = '📦 R2 Ops Reports Bucket';
        data = await callBookdeskOpsTool(
          'r2_list_reports',
          { ...(subArg ? { prefix: subArg } : {}), limit: 25 },
          options,
        );
      }
    } else if (mode === 'patterns' || mode === 'pattern' || mode === 'styles') {
      title = '👥 Customer Patterns Search (R2)';
      const custMatch = subArg.match(/\b(?:customer|customerid)=([^\s]+)/i);
      const styleMatch = subArg.match(/\bstyle=([^\s]+)/i);
      const ringMatch = subArg.match(/\bring(?:clusterid)?=([^\s]+)/i);
      const knownStyles = new Set([
        'closing_line_sharp',
        'recreational',
        'square',
        'key_number_buyer',
        'football_key_number_discipline',
      ]);
      const cleanTail = subArg
        .replace(/\b(?:customer|customerid|style|ring(?:clusterid)?)=[^\s]+/gi, '')
        .trim();
      const args: Record<string, unknown> = { limit: 10 };
      if (custMatch?.[1]) args.customerId = custMatch[1];
      if (styleMatch?.[1]) args.style = styleMatch[1].toLowerCase();
      else if (cleanTail && knownStyles.has(cleanTail.toLowerCase()))
        args.style = cleanTail.toLowerCase();
      if (ringMatch?.[1]) args.ringClusterId = ringMatch[1];
      if (cleanTail && !knownStyles.has(cleanTail.toLowerCase()) && !styleMatch)
        args.query = cleanTail;
      data = await callBookdeskOpsTool('customer_pattern_search', args, options);
    } else if (mode === 'describe' || mode === 'schema') {
      title = '🔍 R2 Wager Snapshots Schema';
      data = await callBookdeskOpsTool('wager_describe', {}, options);
    } else {
      return usageResponse(
        '/mcp sportsdesk [freshness|gslive|pending|agents <q>|wagers [customer=X rot=Y from=Z]|search <q>|patterns [style|query|ring=X]|describe|r2 [prefix|head <k>|get <k>]]',
      );
    }
    return {
      parseMode: 'HTML',
      text: truncateMcpText(`<b>${escapeHtml(title)}</b>\n\n${summarizeMcpData(data)}`, 3500),
      replyMarkup: f402McpKeyboard(),
    };
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

async function handleConnectionAuditCommand(options: McpCommandOptions): Promise<BotResponse> {
  try {
    const report = await runCloudflareConnectionAudit({
      env: options.env,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs ?? 8000,
      targets: options.auditTargets,
      inventory: options.auditInventory,
      cachedInventoryPath: options.auditInventoryPath,
      dnsLookup: options.auditDnsLookup,
      r2Freshness: options.r2Freshness,
    });
    if (options.store) {
      applyConnectionAuditReport(options.store, report);
      await writeFile(
        defaultConnectionAuditReportPath(options.store.outDir),
        JSON.stringify(report, null, 2) + '\n',
        'utf8',
      ).catch(() => {});
    }
    const s = report.summary;
    const lines = [
      '🌐 <b>Live Cross-Domain &amp; Cloudflare Connection Audit</b>',
      `Inventory: <code>${escapeHtml(s.inventorySource)}</code> · Probed <b>${s.hostsProbed}</b> hosts (${s.dnsOkCount} DNS OK, ${s.cfAccessProtectedCount} protected by Access/OAuth)`,
      `Findings: 🔴 <b>${s.criticalCount}</b> critical · 🟠 <b>${s.highCount}</b> high · 🟡 <b>${s.mediumCount}</b> medium · ℹ️ ${s.infoCount} info`,
      '',
    ];
    if (report.findings.length === 0) {
      lines.push('✅ No connection issues found.');
    }
    for (const f of report.findings.slice(0, 10)) {
      const icon =
        f.severity === 'critical'
          ? '🔴'
          : f.severity === 'high'
            ? '🟠'
            : f.severity === 'medium'
              ? '🟡'
              : 'ℹ️';
      lines.push(
        `${icon} <code>${escapeHtml(f.domain)}</code> — <b>${escapeHtml(f.title)}</b>`,
        `   ${escapeHtml(f.recommendation.slice(0, 120))}`,
      );
    }
    if (report.findings.length > 10) {
      lines.push(
        `<i>…and ${report.findings.length - 10} more. Tap Full Infra Card or export JSON below.</i>`,
      );
    }
    return {
      parseMode: 'HTML',
      text: truncateMcpText(lines.join('\n'), 3900),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🌐 Full Infra Card', callback_data: 'crossdomain:infra' },
            { text: '📥 Audit JSON', callback_data: 'export:infra-audit' },
          ],
          [
            { text: '🔌 MCP Status', callback_data: 'cmd:mcp' },
            { text: '🔵 Fantasy402 Bridge', callback_data: 'f402:bridge' },
          ],
        ],
      },
    };
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

async function handleProbeCommand(rest: string, options: McpCommandOptions): Promise<BotResponse> {
  const target = splitFirst(rest).head;
  try {
    if (target) {
      const server = findMcpServer(target, options.env);
      if (!server) {
        return {
          parseMode: 'HTML',
          text: `Unknown MCP server <code>${escapeHtml(target)}</code>.`,
        };
      }
      const probe = await probeMcpServer(server, {
        fetch: options.fetch,
        timeoutMs: options.timeoutMs ?? 8000,
      });
      const icon = probe.ok ? '✅' : probe.status === 'needs_token' ? '🔑' : '❌';
      const toolsPreview = probe.toolNames?.length
        ? `\nTools (${probe.toolCount ?? probe.toolNames.length}): <code>${escapeHtml(probe.toolNames.slice(0, 12).join(', '))}</code>`
        : '';
      return {
        parseMode: 'HTML',
        text: [
          `🛰 <b>Live MCP Probe · ${escapeHtml(server.label)}</b> (<code>${escapeHtml(server.id)}</code>)`,
          `${icon} Status: <b>${escapeHtml(probe.status)}</b> · ${probe.latencyMs}ms` +
            (probe.serverInfo?.name
              ? ` · ${escapeHtml(probe.serverInfo.name)} ${escapeHtml(probe.serverInfo.version ?? '')}`.trimEnd()
              : ''),
          probe.error ? `Error: <code>${escapeHtml(probe.error.slice(0, 300))}</code>` : '',
          toolsPreview,
        ]
          .filter(Boolean)
          .join('\n'),
      };
    }

    const probes = await probeMcpServers(undefined, {
      env: options.env,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs ?? 8000,
    });
    const okCount = probes.filter((p) => p.ok).length;
    const lines = [
      `🛰 <b>Live MCP Connection Probe</b> (<b>${okCount}/${probes.length}</b> reachable)`,
      '',
    ];
    for (const p of probes) {
      const icon = p.ok ? '✅' : p.status === 'needs_token' ? '🔑' : '❌';
      const detail = p.ok
        ? `<b>${p.toolCount ?? 0} tools</b> · ${p.latencyMs}ms` +
          (p.serverInfo?.name ? ` (${escapeHtml(p.serverInfo.name)})` : '')
        : escapeHtml((p.error ?? p.status).slice(0, 110));
      lines.push(`• ${icon} <code>${escapeHtml(p.id)}</code> — ${detail}`);
    }
    return {
      parseMode: 'HTML',
      text: truncateMcpText(lines.join('\n'), 3600),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🔄 Re-Probe', callback_data: 'mcp:probe' },
            { text: '📊 R2 Freshness', callback_data: 'mcp:f402 freshness' },
            { text: '☁️ CF Portal', callback_data: 'mcp:portal list' },
          ],
        ],
      },
    };
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

async function handlePortalCommand(rest: string, options: McpCommandOptions): Promise<BotResponse> {
  const first = splitFirst(rest);
  const sub = (first.head || 'list').toLowerCase();
  const tail = first.tail;
  const server = findMcpServer('bookdeskops-portal', options.env);
  if (!server || server.status !== 'ready') {
    return {
      parseMode: 'HTML',
      text: [
        '🔑 <b>BookDeskOps Cloudflare MCP Portal</b> (<code>bookdeskops-portal</code>) — ' +
          escapeHtml(server?.status ?? 'not configured'),
        escapeHtml(
          server?.statusDetail ?? 'Set CF Access service token or MCP_BOOKDESKOPS_PORTAL_TOKEN',
        ),
      ].join('\n'),
    };
  }
  try {
    if (sub === 'list' || sub === 'servers' || sub === 'status') {
      const res = await listPortalServers(options);
      const lines = [
        '🚪 <b>Cloudflare MCP Portal Upstreams</b> (<code>bookdeskops-portal</code>)',
        '',
      ];
      if (res.servers.length > 0) {
        for (const s of res.servers) {
          lines.push(
            `• ${s.enabled ? '✅' : '⚪'} <code>${escapeHtml(s.id)}</code> — ${escapeHtml(s.name)}`,
          );
        }
      } else {
        const rawText = typeof res.raw === 'string' ? res.raw.trim() : JSON.stringify(res.raw);
        lines.push(escapeHtml(truncateMcpText(rawText || '(no upstream servers enabled)', 1500)));
      }
      lines.push(
        '',
        '<i>Use <code>/mcp portal tools</code> or <code>/mcp portal toggle &lt;server_id&gt;</code>.</i>',
      );
      return {
        parseMode: 'HTML',
        text: lines.join('\n'),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '🔄 Refresh Upstreams', callback_data: 'mcp:portal list' },
              { text: '🔧 Portal Tools', callback_data: 'mcp:portal tools' },
            ],
            [
              { text: '🛰 Probe All', callback_data: 'mcp:probe' },
              { text: '🌐 CF Infra Audit', callback_data: 'mcp:audit' },
            ],
          ],
        },
      };
    }
    if (sub === 'tools') {
      const data = await searchPortalTools(tail || undefined, options);
      return {
        parseMode: 'HTML',
        text: truncateMcpText(
          `<b>🔧 Cloudflare MCP Portal Tools</b>\n\n${summarizeMcpData(data)}`,
          3500,
        ),
      };
    }
    if (sub === 'toggle' || sub === 'untoggle') {
      const target = splitFirst(tail).head;
      if (!target) return usageResponse(`/mcp portal ${sub} <server_id>`);
      const data = await togglePortalServer(target, sub, options);
      return {
        parseMode: 'HTML',
        text: truncateMcpText(
          `<b>🚪 Portal ${escapeHtml(sub)} · <code>${escapeHtml(target)}</code></b>\n\n${summarizeMcpData(data)}`,
          3500,
        ),
      };
    }
    return usageResponse('/mcp portal [list|tools|toggle <server_id>|untoggle <server_id>]');
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

async function handleCloudflareHubCommand(
  rest: string,
  options: McpCommandOptions,
): Promise<BotResponse> {
  const first = splitFirst(rest);
  const sub = (first.head || 'status').toLowerCase();
  const tail = first.tail;
  if (sub === 'docs') return await handleDocs(tail, options);
  if (sub === 'audit') return await handleConnectionAuditCommand(options);
  if (sub === 'tools') return await handleTools('cloudflare', options);
  if (sub === 'portal') return await handlePortalCommand(tail, options);
  if (sub === 'status' || sub === 'probe') {
    const probes = await probeMcpServers(['cloudflare', 'cloudflare-docs', 'bookdeskops-portal'], {
      env: options.env,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs ?? 8000,
    });
    const lines = ['☁️ <b>Cloudflare MCP Stack Status</b>', ''];
    for (const p of probes) {
      const icon = p.ok ? '✅' : p.status === 'needs_token' ? '🔑' : '❌';
      const detail = p.ok
        ? `<b>${p.toolCount ?? 0} tools</b> · ${p.latencyMs}ms`
        : escapeHtml((p.error ?? p.status).slice(0, 120));
      lines.push(`• ${icon} <code>${escapeHtml(p.id)}</code> — ${detail}`);
    }
    lines.push(
      '',
      '<b>Quick actions:</b> <code>/mcp cf docs &lt;q&gt;</code> · <code>/mcp cf audit</code> · <code>/mcp portal list</code>',
    );
    return {
      parseMode: 'HTML',
      text: lines.join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🌐 Run CF Infra Audit', callback_data: 'mcp:audit' },
            { text: '🚪 Portal Upstreams', callback_data: 'mcp:portal list' },
          ],
          [
            { text: '📚 Docs: MCP Portals', callback_data: 'mcp:docs MCP portals' },
            { text: '📊 SportsDesk R2 SLA', callback_data: 'mcp:f402 freshness' },
          ],
        ],
      },
    };
  }
  return usageResponse('/mcp cf [status|tools|docs <query>|portal|audit]');
}

export async function handleMcpCommandAsync(
  arg: string,
  ctx: BotRouteContext = {},
  options: McpCommandOptions = {},
): Promise<BotResponse> {
  if (ctx.groupAdmin === false) {
    return {
      parseMode: 'HTML',
      text: '🔒 Only Telegram group admins can use <code>/mcp</code> commands.',
    };
  }
  const first = splitFirst(arg);
  const action = (first.head || 'status').toLowerCase();
  const rest = first.tail;
  if (action === 'status' || action === 'help') return mcpStatusResponse(options.env);
  if (action === 'probe' || action === 'ping') return await handleProbeCommand(rest, options);
  if (action === 'audit' || action === 'connections' || action === 'cf-audit') {
    return await handleConnectionAuditCommand(options);
  }
  if (action === 'cf' || action === 'cloudflare') {
    return await handleCloudflareHubCommand(rest, options);
  }
  if (action === 'portal' || action === 'mcp-portal') {
    return await handlePortalCommand(rest, options);
  }
  if (action === 'docs' || action === 'cf-docs') return await handleDocs(rest, options);
  if (
    action === 'f402' ||
    action === 'ops' ||
    action === 'bookdeskops' ||
    action === 'sportsdesk' ||
    action === 'sportsdeskmcp'
  ) {
    return await handleBookdeskOpsF402(rest, options);
  }
  if (action === 'ask') return await handleAsk(rest, options);
  if (action === 'wiki') return await handleWiki(rest, options);
  if (action === 'tools') return await handleTools(rest, options);
  if (action === 'call') return await handleCall(rest, options);
  return {
    parseMode: 'HTML',
    text:
      'Unknown <code>/mcp</code> action <code>' +
      escapeHtml(action) +
      '</code>. Try <code>/mcp status</code>, <code>/mcp probe</code>, <code>/mcp cf</code>, <code>/mcp portal</code>, <code>/mcp audit</code>, <code>/mcp docs workers</code>, <code>/mcp sportsdesk</code>, or <code>/mcp call server tool {}</code>.',
  };
}
