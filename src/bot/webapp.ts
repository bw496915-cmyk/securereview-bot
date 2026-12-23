import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { extname, normalize, resolve } from 'node:path';
import { safeFileName } from '../audit/html.ts';
import { renderAppIconImage, renderDomainBadgeImage } from '../audit/domain-art.ts';
import {
  AUDIT_DOMAIN_BRANDING,
  AUDIT_DOMAIN_LIST,
  AUDIT_DOMAIN_TABS,
  AUDIT_DOMAIN_VIEWS,
  getDomainAdapter,
  managerToolsBetHistoryUrl,
  normalizeAuditDomain,
} from '../audit/domains.ts';
import { askDeepWiki, isValidRepoName } from '../mcp/client.ts';
import { AUDIT_TOOL_DEFINITIONS } from '../audit/audit-tool-definitions.ts';
import {
  AuditToolInputError,
  callAuditTool,
  queryAuditPolicy,
  queryPlayerProfile,
  querySliceAnalytics,
} from '../audit/audit-tools.ts';
import { baseStemOf } from '../audit/profiling-data.ts';
import { mcpCatalog } from '../mcp/registry.ts';
import type { McpEnv } from '../mcp/types.ts';
import { buildMiniAppHtml } from './miniapp-html.ts';
import { buildCustomerFlagBreakdown } from './player-explainer.ts';
import type { AuditBotStore, CsvRecord } from './store.ts';

export function verifyTelegramInitData(initData: string, botToken: string): boolean {
  if (!initData || !botToken) return false;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return false;
  params.delete('hash');
  const checkString = [...params.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computed = createHmac('sha256', secretKey).update(checkString).digest('hex');
  if (computed.length !== hash.length) return false;
  return timingSafeEqual(Buffer.from(computed, 'hex'), Buffer.from(hash, 'hex'));
}

function numVal(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function optNumVal(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function filterCanonicalProfiles(
  rows: readonly CsvRecord[],
  mode: string,
  domain = '',
): CsvRecord[] {
  const m = mode.toLowerCase();
  const dom = domain.toLowerCase();
  const filtered = rows.filter((r) => {
    if (dom && !(r.domains ?? '').toLowerCase().split(';').includes(dom)) return false;
    if (m === 'multi') return numVal(r.domainCount) > 1;
    if (m === 'clv') {
      return optNumVal(r.customerPatternsClvBps) !== null || optNumVal(r.harvestClvBps) !== null;
    }
    if (m === 'ev') return optNumVal(r.ppmEvEdgeBps) !== null;
    if (m === 'latency') return optNumVal(r.gsLatencyP90Sec) !== null;
    if (m === 'slippage') return optNumVal(r.gsSlippageAvgBps) !== null;
    return true;
  });
  return [...filtered].sort((a, b) => {
    if (m === 'multi') {
      return (
        numVal(b.domainCount) - numVal(a.domainCount) ||
        Math.abs(numVal(b.playerNetUsd)) - Math.abs(numVal(a.playerNetUsd)) ||
        numVal(b.legs) - numVal(a.legs)
      );
    }
    if (m === 'clv') {
      const av = optNumVal(a.customerPatternsClvBps) ?? optNumVal(a.harvestClvBps) ?? -1e9;
      const bv = optNumVal(b.customerPatternsClvBps) ?? optNumVal(b.harvestClvBps) ?? -1e9;
      return bv - av || numVal(b.legs) - numVal(a.legs);
    }
    if (m === 'ev') {
      return (
        (optNumVal(b.ppmEvEdgeBps) ?? -1e9) - (optNumVal(a.ppmEvEdgeBps) ?? -1e9) ||
        numVal(b.ppmLegs) - numVal(a.ppmLegs)
      );
    }
    if (m === 'latency') {
      return (
        (optNumVal(b.gsLatencyP90Sec) ?? -1e9) - (optNumVal(a.gsLatencyP90Sec) ?? -1e9) ||
        numVal(b.gsLegs) - numVal(a.gsLegs)
      );
    }
    if (m === 'slippage') {
      return (
        (optNumVal(b.gsSlippageAvgBps) ?? -1e9) - (optNumVal(a.gsSlippageAvgBps) ?? -1e9) ||
        numVal(b.gsLegs) - numVal(a.gsLegs)
      );
    }
    return (
      numVal(b.playerNetUsd) - numVal(a.playerNetUsd) ||
      numVal(b.openRiskUsd) - numVal(a.openRiskUsd) ||
      numVal(b.legs) - numVal(a.legs)
    );
  });
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function mimeOf(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.csv') return 'text/csv; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.js') return 'application/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  return 'application/octet-stream';
}

export interface MiniAppServerOptions {
  getStore: () => AuditBotStore;
  getWatchlist: () => string[];
  addWatch: (id: string) => Promise<string[]>;
  removeWatch: (id: string) => Promise<string[]>;
  runAuditAndReload: () => Promise<void>;
  refreshFantasy402?: () => Promise<boolean>;
  refreshCustomerAudit?: () => Promise<boolean>;
  /** Explicit Mini App API key; falls back to MINIAPP_API_KEY env when undefined. */
  apiKey?: string;
  mcpEnv?: McpEnv;
  mcpFetch?: typeof fetch;
  mcpTimeoutMs?: number;
  port: number;
  hostname?: string;
  getWsClientCount?: () => number;
}

export type MiniAppFetchHandlerOptions = Omit<MiniAppServerOptions, 'port' | 'hostname'> & {
  port?: number;
  hostname?: string;
};

export function createMiniAppFetchHandler(options: MiniAppFetchHandlerOptions) {
  const appHtml = buildMiniAppHtml();
  const corsHeaders: Record<string, string> = {
    'access-control-allow-origin': process.env.MINIAPP_ALLOWED_ORIGIN?.trim() || '*',
    'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type,x-api-key,authorization',
    'access-control-max-age': '86400',
  };
  const apiKey =
    options.apiKey !== undefined
      ? options.apiKey.trim()
      : process.env.MINIAPP_API_KEY?.trim() || '';

  const inner = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const store = options.getStore();

    if (pathname === '/' || pathname === '/app' || pathname === '/index.html') {
      return new Response(appHtml, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    if (
      pathname === '/brand/icon' ||
      pathname === '/brand/icon.png' ||
      pathname === '/brand/icon.webp'
    ) {
      const format = pathname.endsWith('.webp') ? 'webp' : 'png';
      const icon = await renderAppIconImage({
        format,
        size: Number(url.searchParams.get('size') ?? 256),
      });
      const headers = { 'cache-control': 'public, max-age=3600', etag: icon.etag };
      if (req.headers.get('if-none-match') === icon.etag)
        return new Response(null, { status: 304, headers });
      return new Response(new Uint8Array(icon.bytes), {
        headers: { ...headers, 'content-type': icon.contentType },
      });
    }

    const brandMatch = /^\/brand\/domains\/([a-zA-Z0-9_-]+)(?:\.(png|webp|jpe?g))?$/i.exec(
      pathname,
    );
    if (brandMatch) {
      const rawDomain = brandMatch[1]!;
      const ext = (brandMatch[2] ?? '').toLowerCase();
      const queryFmt = (url.searchParams.get('format') ?? '').toLowerCase();
      const rawFormat = ext || queryFmt || 'png';
      const format =
        rawFormat === 'jpg' || rawFormat === 'jpeg'
          ? 'jpeg'
          : rawFormat === 'webp'
            ? 'webp'
            : 'png';
      const size = Number(url.searchParams.get('size') ?? 256);
      const rendered = await renderDomainBadgeImage(rawDomain, { format, size });
      if (!rendered) return json({ error: 'Unknown brand domain' }, 404);
      const cacheHeaders = {
        'cache-control': 'public, max-age=3600',
        etag: rendered.etag,
      };
      if (req.headers.get('if-none-match') === rendered.etag) {
        return new Response(null, { status: 304, headers: cacheHeaders });
      }
      return new Response(new Uint8Array(rendered.bytes), {
        headers: { ...cacheHeaders, 'content-type': rendered.contentType },
      });
    }

    if (pathname === '/api/connections') {
      const port = options.port ?? Number(process.env.MINIAPP_PORT ?? 8787);
      const hostname = options.hostname ?? process.env.MINIAPP_HOST?.trim() ?? '0.0.0.0';
      const lanUrls: string[] = [];
      for (const addresses of Object.values(networkInterfaces())) {
        for (const address of addresses ?? []) {
          const family = String(address.family);
          if ((family === 'IPv4' || family === '4') && !address.internal) {
            lanUrls.push('http://' + address.address + ':' + String(port));
          }
        }
      }
      return json({
        ok: true,
        hostname,
        port,
        localUrl: 'http://127.0.0.1:' + String(port),
        lanUrls: [...new Set(lanUrls)].sort(),
        publicUrl:
          process.env.MINIAPP_PUBLIC_URL?.trim() || process.env.TELEGRAM_MINIAPP_URL?.trim() || '',
        websocketPath: '/ws',
        websocketClients: options.getWsClientCount?.() ?? 0,
        apiKeyRequired: Boolean(apiKey),
        corsOrigin: process.env.MINIAPP_ALLOWED_ORIGIN?.trim() || '*',
        loadedAt: store.loadedAt,
        serverTime: new Date().toISOString(),
      });
    }

    if (pathname === '/api/health') {
      return json({
        ok: true,
        loadedAt: store.loadedAt,
        updatedAt: store.snapshotUpdatedAt,
        ppmDossiers: store.ppmSharps.length,
      });
    }

    if (pathname === '/api/domains') {
      return json({
        updatedAt: store.snapshotUpdatedAt,
        loadedAt: store.loadedAt,
        tabs: AUDIT_DOMAIN_TABS,
        domains: AUDIT_DOMAIN_LIST.map((spec) => {
          const adapter = getDomainAdapter(spec.id);
          return {
            id: spec.id,
            emoji: spec.emoji,
            label: spec.label,
            shortLabel: spec.shortLabel,
            longLabel: spec.longLabel,
            description: spec.description,
            managerToolsHost: spec.managerToolsHost,
            managerToolsOrigin: spec.managerToolsOrigin,
            managerToolsUrl: spec.managerToolsUrl,
            dossierDir: spec.dossierDir,
            aliases: spec.aliases,
            views: AUDIT_DOMAIN_VIEWS[spec.id],
            chipLabel: adapter?.miniApp.chipLabel,
            branding: AUDIT_DOMAIN_BRANDING[spec.id],
            dossierIndexPath: adapter?.miniApp.dossierIndexPath,
            metrics: adapter?.miniApp.metrics,
            bot: adapter?.bot,
            stats: store.domainsSummary[spec.id],
          };
        }),
      });
    }

    if (pathname === '/api/policy' && req.method === 'GET') {
      try {
        const profile = (url.searchParams.get('profile') ?? '').trim() || undefined;
        const simulate = (url.searchParams.get('simulate') ?? 'true').toLowerCase() !== 'false';
        return json({
          updatedAt: store.snapshotUpdatedAt,
          ...queryAuditPolicy(store, { profile, simulate }),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof AuditToolInputError) return json({ error: message }, 400);
        return json({ error: message }, 500);
      }
    }

    if (pathname === '/api/mcp' && req.method === 'GET') {
      return json({
        updatedAt: store.snapshotUpdatedAt,
        servers: mcpCatalog(options.mcpEnv).servers,
      });
    }

    if (pathname === '/api/mcp/ask' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as {
        repo?: unknown;
        question?: unknown;
      };
      const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!isValidRepoName(repo)) {
        return json({ error: 'Provide repo as owner/name' }, 400);
      }
      if (!question) {
        return json({ error: 'Provide a question' }, 400);
      }
      if (question.length > 2000) {
        return json({ error: 'Question is too long (max 2000 characters)' }, 400);
      }
      try {
        const answer = await askDeepWiki(repo, question, {
          env: options.mcpEnv,
          fetch: options.mcpFetch,
          timeoutMs: options.mcpTimeoutMs,
        });
        return json({ ok: true, repo, question, answer, updatedAt: store.snapshotUpdatedAt });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, 502);
      }
    }

    if (pathname === '/api/tools' && req.method === 'GET') {
      return json({ tools: AUDIT_TOOL_DEFINITIONS });
    }

    if (pathname === '/api/tools/call' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as {
        name?: unknown;
        arguments?: unknown;
      };
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) return json({ error: 'Provide tool name' }, 400);
      const rawArgs = body.arguments;
      if (
        rawArgs !== undefined &&
        (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs))
      ) {
        return json({ error: 'arguments must be a JSON object' }, 400);
      }
      try {
        const result = await callAuditTool(
          name,
          (rawArgs as Record<string, unknown> | undefined) ?? {},
          {
            store,
            mcpEnv: options.mcpEnv,
            fetch: options.mcpFetch,
          },
        );
        return json({ ok: true, tool: name, result, loadedAt: store.loadedAt });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof AuditToolInputError) return json({ error: message }, 400);
        return json({ error: message }, 500);
      }
    }

    if (pathname === '/api/summary') {
      const s = store.runSummary;
      const p = store.ppmSummary;
      const so = store.settlementSummary;
      const dedicatedIpLinks = store.ppmCoBetLinks.filter(
        (r) => r.ipCrossRefStatus === 'dedicated_ip_match',
      ).length;
      return json({
        loadedAt: store.loadedAt,
        updatedAt: store.snapshotUpdatedAt,
        gsTickets: numVal(s.tickets),
        gsPlayers: numVal(s.scoredPlayers),
        gsAlerts: numVal(s.playerAlerts),
        gsDossiers: numVal(s.dossierCount),
        gsIssues: numVal(s.deterministicIssues),
        gsBuilderLegs: numVal(p.legs),
        gsBuilderTickets: numVal(p.tickets),
        gsBuilderPlayers: numVal(p.players),
        gsBuilderDossiers: store.ppmSharps.length,
        gsBuilderPosEvLegs: numVal(p.positiveEvLegs),
        gsBuilderIssues: numVal(p.issues),
        ppmLegs: numVal(p.legs),
        ppmTickets: numVal(p.tickets),
        ppmPlayers: numVal(p.players),
        ppmDossiers: store.ppmSharps.length,
        ppmPosEvLegs: numVal(p.positiveEvLegs),
        ppmIssues: numVal(p.issues),
        chainsCount: store.ppmCoBetChains.length,
        coBetLinks: store.ppmCoBetLinks.length,
        coBetPlays: store.ppmCoBetEvidence.length,
        dedicatedIpLinks,
        settlementCoverage: numVal(so.coverageRate),
        settlementMismatches: numVal(so.mismatches),
        traderActionCount: store.traderActions.length,
        immediateActionCount: store.traderActions.filter(
          (a) => (a.urgency ?? '').toLowerCase() === 'immediate',
        ).length,
        asymmetryCount: store.asymmetries.length,
        watchlist: options.getWatchlist(),
        topChains: store.ppmCoBetChains.slice(0, 5),
        topGsAlerts: store.playerAlerts.slice(0, 8),
        topPpmSharps: store.ppmSharps.slice(0, 8),
        topGsBuilderSharps: store.ppmSharps.slice(0, 8),
        topTraderActions: store.traderActions.slice(0, 8),
        domains: store.domainsSummary,
        fantasy402: {
          summary: store.fantasy402Summary,
          topFlags: store.crossDomainSummary?.topFlags ?? [],
          topPlayers: store.crossDomainSummary?.topPlayers ?? [],
        },
        crossDomain: store.crossDomainSummary,
        profilingSummary: store.profilingSummary ?? null,
      });
    }

    if (pathname === '/api/fantasy402' && req.method === 'GET') {
      const view = (url.searchParams.get('view') ?? 'overview').toLowerCase();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const writer = (url.searchParams.get('writer') ?? '').trim().toLowerCase();
      const filter = (url.searchParams.get('filter') ?? '').trim().toLowerCase();
      const matchText = (r: Record<string, string>): boolean =>
        !q || Object.values(r).join(' ').toLowerCase().includes(q);

      const players = store.fantasy402Players.filter((p) => {
        if (!matchText(p)) return false;
        if (filter === 'flagged') return numVal(p.flagsCount) > 0;
        if (filter === 'overlap') return p.inGsLive === 'true' || p.inGsBuilder === 'true';
        if (filter === 'high')
          return p.crossDomainSeverity === 'high' || p.crossDomainSeverity === 'medium';
        return true;
      });
      const wagers = store.fantasy402Wagers.filter((w) => {
        if (!matchText(w)) return false;
        if (writer && w.writer !== writer) return false;
        if (filter === 'flagged') {
          return (
            numVal(store.fantasy402PlayerById.get((w.playerId ?? '').toUpperCase())?.flagsCount) > 0
          );
        }
        if (filter === 'overlap') {
          const k = (w.playerId ?? '').toUpperCase();
          return store.gsPlayerById.has(k) || store.ppmPlayerById.has(k);
        }
        return true;
      });
      const flags = store.fantasy402Flags.filter(matchText);

      return json({
        updatedAt: store.snapshotUpdatedAt,
        summary: store.fantasy402Summary,
        crossDomain: store.crossDomainSummary,
        view,
        counts: { players: players.length, wagers: wagers.length, flags: flags.length },
        players: view === 'wagers' ? [] : players.slice(0, 120),
        wagers: view === 'players' ? [] : wagers.slice(0, 120),
        flags:
          view === 'players' || view === 'wagers'
            ? store.fantasy402Flags.slice(0, 40)
            : flags.slice(0, 100),
      });
    }

    if (pathname === '/api/winners' && req.method === 'GET') {
      const dimension = (url.searchParams.get('dimension') ?? 'subSport').trim();
      const domain = (url.searchParams.get('domain') ?? '').trim().toLowerCase();
      const ch = (url.searchParams.get('channel') ?? '').trim().toLowerCase();
      const bt = (url.searchParams.get('betType') ?? '').trim().toLowerCase();
      const sub = (url.searchParams.get('subSport') ?? '').trim().toLowerCase();
      const mkt = (url.searchParams.get('marketId') ?? '').trim().toLowerCase();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const sort = (url.searchParams.get('sort') ?? 'risk').trim().toLowerCase();
      const limitRaw = Number(url.searchParams.get('limit') ?? 60);
      const limit = Number.isFinite(limitRaw)
        ? Math.min(500, Math.max(1, Math.floor(limitRaw)))
        : 60;
      const numV = (v: unknown): number => {
        const n = Number(v ?? 0);
        return Number.isFinite(n) ? n : 0;
      };
      const riskOf = (r: CsvRecord): number =>
        r.metricScope === 'settled' ? numV(r.riskUsd) : numV(r.openRiskUsd);

      let rows = store.winnerBreakdownRows.filter((r) => {
        if (dimension && r.dimension !== dimension) return false;
        if (domain && r.domain !== domain) return false;
        if (ch && (r.channel ?? '').toLowerCase() !== ch) return false;
        if (bt && (r.betType ?? '').toLowerCase() !== bt) return false;
        if (sub && (r.subSport ?? '').toLowerCase() !== sub) return false;
        if (mkt && (r.marketId ?? '').toLowerCase() !== mkt) return false;
        if (q) {
          const hay = [r.sliceKey, r.marketLabel, r.channel, r.betType, r.subSport, r.marketId]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      if (sort === 'winrate') {
        rows = rows.filter((r) => r.metricScope !== 'settled' || numV(r.count) >= 20);
        rows = [...rows].sort((a, b) => numV(b.winRate) - numV(a.winRate) || riskOf(b) - riskOf(a));
      } else if (sort === 'net') {
        rows = [...rows].sort((a, b) => numV(b.playerNetUsd) - numV(a.playerNetUsd));
      } else if (sort === 'hold') {
        rows = [...rows].sort((a, b) => numV(b.bookHoldPct) - numV(a.bookHoldPct));
      } else if (sort === 'count') {
        rows = [...rows].sort((a, b) => numV(b.count) - numV(a.count));
      } else {
        rows = [...rows].sort((a, b) => riskOf(b) - riskOf(a));
      }
      return json({
        updatedAt: store.snapshotUpdatedAt,
        dimension,
        domain: domain || null,
        totalMatched: rows.length,
        summary: store.winnerBreakdownSummary,
        rows: rows.slice(0, limit),
      });
    }

    if (pathname === '/api/slices' && req.method === 'GET') {
      const dimension =
        (url.searchParams.get('dimension') ?? 'sport_period').trim() || 'sport_period';
      const rawDomain = (
        url.searchParams.get('scopeDomain') ??
        url.searchParams.get('domain') ??
        'all'
      )
        .trim()
        .toLowerCase();
      const scopeDomain =
        rawDomain === 'gslive' || rawDomain === 'gsbuilder' || rawDomain === 'fantasy402'
          ? rawDomain
          : rawDomain === 'ppm'
            ? 'gsbuilder'
            : rawDomain === 'f402'
              ? 'fantasy402'
              : 'all';
      const sortBy =
        (url.searchParams.get('sortBy') ?? url.searchParams.get('sort') ?? 'netUsd').trim() ||
        'netUsd';
      const sortOrder =
        (url.searchParams.get('sortOrder') ?? 'desc').trim().toLowerCase() === 'asc'
          ? 'asc'
          : 'desc';
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const minCountRaw = Number(url.searchParams.get('minCount') ?? 5);
      const minCount = Number.isFinite(minCountRaw)
        ? Math.min(10_000, Math.max(1, Math.floor(minCountRaw)))
        : 5;
      const limitRaw = Number(url.searchParams.get('limit') ?? 40);
      const limit = Number.isFinite(limitRaw)
        ? Math.min(5000, Math.max(1, Math.floor(limitRaw)))
        : 40;
      const offsetRaw = Number(url.searchParams.get('offset') ?? 0);
      const offset = Number.isFinite(offsetRaw)
        ? Math.min(10_000_000, Math.max(0, Math.floor(offsetRaw)))
        : 0;
      const playerId = (
        url.searchParams.get('playerId') ??
        url.searchParams.get('player') ??
        ''
      ).trim();
      const includeSiblings =
        (url.searchParams.get('includeSiblings') ?? 'true').toLowerCase() !== 'false';
      const toolInput: Record<string, unknown> = {
        dimension,
        scopeDomain,
        sortBy,
        sortOrder,
        minCount,
        limit: q ? 5000 : limit,
        offset: q ? 0 : offset,
        includeSiblings,
      };
      for (const field of [
        'agent',
        'sport',
        'subSport',
        'period',
        'market',
        'marketKind',
        'marketId',
        'betType',
        'profile',
      ] as const) {
        const val = (url.searchParams.get(field) ?? '').trim();
        if (val) toolInput[field] = val;
      }
      if (playerId) toolInput.playerId = playerId;
      try {
        const res = querySliceAnalytics(store, toolInput);
        const rawRows = Array.isArray(res.rows) ? (res.rows as Array<Record<string, unknown>>) : [];
        const filteredRows = q
          ? rawRows.filter((r) => JSON.stringify(r).toLowerCase().includes(q))
          : rawRows;
        return json({
          updatedAt: store.snapshotUpdatedAt,
          ...res,
          totalMatched: filteredRows.length,
          offset,
          limit,
          rows: q ? filteredRows.slice(offset, offset + limit) : filteredRows,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof AuditToolInputError) return json({ error: message }, 400);
        return json({ error: message }, 500);
      }
    }

    if (pathname === '/api/profiling' && req.method === 'GET') {
      const idsRaw = (url.searchParams.get('ids') ?? '').trim();
      if (idsRaw) {
        try {
          const ids = idsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const res = queryPlayerProfile(store, { playerIds: ids });
          return json({ updatedAt: store.snapshotUpdatedAt, ...res });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (error instanceof AuditToolInputError) return json({ error: message }, 400);
          return json({ error: message }, 500);
        }
      }
      const mode = (url.searchParams.get('mode') ?? 'all').trim().toLowerCase();
      const rawDom = (url.searchParams.get('domain') ?? '').trim().toLowerCase();
      const normDom = rawDom ? (normalizeAuditDomain(rawDom) ?? rawDom) : '';
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const limitRaw = Number(url.searchParams.get('limit') ?? 120);
      const limit = Number.isFinite(limitRaw)
        ? Math.min(5000, Math.max(1, Math.floor(limitRaw)))
        : 120;
      const offsetRaw = Number(url.searchParams.get('offset') ?? 0);
      const offset = Number.isFinite(offsetRaw)
        ? Math.min(10_000_000, Math.max(0, Math.floor(offsetRaw)))
        : 0;
      let rows = filterCanonicalProfiles(
        store.playerProfiles ?? [],
        mode,
        normDom === 'all' ? '' : normDom,
      );
      if (q) {
        rows = rows.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q));
      }
      return json({
        updatedAt: store.snapshotUpdatedAt,
        summary: store.profilingSummary ?? null,
        mode,
        domain: normDom || null,
        totalMatched: rows.length,
        offset,
        limit,
        rows: rows.slice(offset, offset + limit),
      });
    }

    if (pathname.startsWith('/api/profile/') && req.method === 'GET') {
      const rawId = decodeURIComponent(pathname.slice('/api/profile/'.length)).trim();
      if (!rawId) return json({ error: 'Missing player ID' }, 400);
      const includeSiblings =
        (
          url.searchParams.get('siblings') ??
          url.searchParams.get('includeSiblings') ??
          'true'
        ).toLowerCase() !== 'false';
      try {
        const result = queryPlayerProfile(store, { playerId: rawId, includeSiblings });
        if (!result.found) return json({ error: 'Player profile not found' }, 404);
        return json({ updatedAt: store.snapshotUpdatedAt, ...result });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof AuditToolInputError) return json({ error: message }, 400);
        return json({ error: message }, 500);
      }
    }

    if (pathname === '/api/customers' && req.method === 'GET') {
      const rule = (url.searchParams.get('rule') ?? '').trim().toLowerCase();
      const agent = (url.searchParams.get('agent') ?? '').trim().toLowerCase();
      // Explicit rule/agent queries default to tier=all so context rules below watch (score <10) aren't hidden.
      const tier = (
        url.searchParams.get('tier') ?? (rule || agent ? 'all' : 'active')
      ).toLowerCase();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = store.customerAuditRows.filter((r) => {
        if (tier === 'active' && (r.tier ?? 'none') === 'none') return false;
        if (['high', 'medium', 'watch', 'none'].includes(tier) && r.tier !== tier) return false;
        if (rule && !(r.rules ?? '').split(';').includes(rule)) return false;
        if (
          agent &&
          (r.agent ?? '').toLowerCase() !== agent &&
          (r.masterAgent ?? '').toLowerCase() !== agent
        ) {
          return false;
        }
        if (q && !Object.values(r).join(' ').toLowerCase().includes(q)) return false;
        return true;
      });
      return json({
        updatedAt: store.snapshotUpdatedAt,
        summary: store.customerAuditSummary,
        totalMatched: rows.length,
        rows: rows.slice(0, 200),
      });
    }

    if (pathname === '/api/cross-domain' && req.method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const connections = q
        ? store.crossDomainConnections.filter((r) =>
            Object.values(r).join(' ').toLowerCase().includes(q),
          )
        : store.crossDomainConnections;
      return json({
        updatedAt: store.snapshotUpdatedAt,
        summary: store.crossDomainSummary,
        connectionsTotal: connections.length,
        connections: connections.slice(0, 150),
        infra: store.connectionAudit,
      });
    }

    if (pathname === '/api/actions') {
      const urgency = (url.searchParams.get('urgency') ?? 'all').toLowerCase();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = store.traderActions.filter((a) => {
        if (urgency !== 'all' && (a.urgency ?? '').toLowerCase() !== urgency) return false;
        if (q && !Object.values(a).join(' ').toLowerCase().includes(q)) return false;
        return true;
      });
      return json({ total: rows.length, rows });
    }

    if (pathname === '/api/asymmetry') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = q
        ? store.asymmetries.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q))
        : store.asymmetries;
      return json({ total: rows.length, rows: rows.slice(0, 150) });
    }

    if (pathname === '/api/betlogs') {
      return json({
        summary: store.betlogSummary,
        profiles: store.profileTemplates.slice(0, 50),
        slices: store.betlogSlices,
        deepEvents: store.betlogDeepEvents.slice(0, 80),
      });
    }

    if (pathname === '/api/micro') {
      return json({
        players: store.playerMicrostructure.slice(0, 100),
        collarGroups: store.collarGroups,
      });
    }

    if (pathname === '/api/chains') {
      return json({
        ppmChains: store.ppmCoBetChains,
        gsClusters: store.linkageClusters,
      });
    }

    if (pathname === '/api/cobet') {
      const flt = (url.searchParams.get('filter') ?? 'all').toLowerCase();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = store.ppmCoBetLinks.filter((r) => {
        if (flt === 'before' && r.timingRole !== 'peer_before_leader') return false;
        if (flt === 'after' && r.timingRole !== 'peer_after_follower') return false;
        if (flt === 'sync' && numVal(r.syncWithin60s) < 2) return false;
        if (flt === 'ded_ip' && r.ipCrossRefStatus !== 'dedicated_ip_match') return false;
        if (flt === 'sameprice' && r.mechanism !== 'same_price_collar_split') return false;
        if (q) {
          const hay = [
            r.sharpPlayerId,
            r.peerPlayerId,
            r.sharpAgent,
            r.peerAgent,
            r.dedicatedSharedIps,
            r.relaySharedIps,
            r.sampleMatches,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      return json({ total: rows.length, rows: rows.slice(0, 120) });
    }

    if (pathname === '/api/plays') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const rows = store.ppmCoBetEvidence.filter((p) => {
        if (!q) return true;
        const hay = [
          p.leaderId,
          p.followerId,
          p.eventId,
          p.marketId,
          p.market,
          p.eventDetails,
          p.sharedIp,
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
      return json({ total: rows.length, rows: rows.slice(0, 150) });
    }

    if (pathname === '/api/profiles') {
      const rawSource = (url.searchParams.get('source') ?? 'ppm').toLowerCase();
      const domain = normalizeAuditDomain(rawSource);
      const source = domain ?? rawSource;
      const channel = (url.searchParams.get('channel') ?? 'all').toLowerCase();
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      let rows: CsvRecord[];
      if (source === 'gslive') {
        rows = store.playerScores.filter((p) => (p.severity ?? 'none') !== 'none');
      } else if (source === 'fantasy402') {
        rows = store.fantasy402Players.filter((p) => {
          if (channel === 'flagged') return numVal(p.flagsCount) > 0;
          if (channel === 'overlap') return p.inGsLive === 'true' || p.inGsBuilder === 'true';
          if (['high', 'medium', 'watch'].includes(channel)) {
            return (p.crossDomainSeverity ?? 'none') === channel;
          }
          return true;
        });
      } else if (source === 'customers' || source === 'customer-audit') {
        rows = store.customerAuditRows
          .filter((r) => {
            if (channel === 'everything') return true;
            if (channel === 'all') return (r.tier ?? 'none') !== 'none';
            if (['high', 'medium', 'watch'].includes(channel)) return r.tier === channel;
            if (channel === 'alerts') return (r.rules ?? '').includes('book_alert_clean_elsewhere');
            if (channel === 'f402only') return (r.rules ?? '').includes('f402_alert_only_unlinked');
            if (channel === 'cross') return (r.rules ?? '').includes('cross_domain_flagged');
            if (channel === 'sharp') return (r.rules ?? '').includes('closing_line_sharp');
            return (r.tier ?? 'none') !== 'none';
          })
          .map((r) => ({
            ...r,
            playerId: r.customerId ?? '',
            severity: r.tier ?? 'none',
          }));
      } else if (source === 'canonical' || source === 'profiling') {
        rows = filterCanonicalProfiles(store.playerProfiles ?? [], channel).map((r) => ({
          ...r,
          severity:
            numVal(r.domainCount) > 1
              ? 'watch'
              : numVal(r.playerNetUsd) >= 1000
                ? 'high'
                : numVal(r.playerNetUsd) >= 250
                  ? 'medium'
                  : 'none',
          profit: r.playerNetUsd ?? '0',
        }));
      } else if (source === 'watchlist') {
        const watched = options.getWatchlist();
        rows = watched.map((id) => {
          const ppm = store.ppmPlayerById.get(id);
          const gs = store.gsPlayerById.get(id);
          return (
            ppm ??
            gs ?? {
              playerId: id,
              agent: '—',
              severity: 'watch',
              profit: '0',
              roi: '0',
              tickets: '0',
              winZ: '0',
              profitZ: '0',
            }
          );
        });
      } else {
        rows = store.ppmSharps.filter((p) => {
          if (
            channel !== 'all' &&
            !(p.qualificationChannels ?? '').toLowerCase().includes(channel)
          ) {
            return false;
          }
          return true;
        });
      }
      if (q) {
        rows = rows.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q));
      }
      return json({ total: rows.length, rows: rows.slice(0, 120) });
    }

    if (pathname === '/api/ip') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const ppmDedicated = store.ppmCoBetLinks.filter(
        (r) =>
          r.ipCrossRefStatus === 'dedicated_ip_match' &&
          (!q || Object.values(r).join(' ').toLowerCase().includes(q)),
      );
      const ppmRelay = store.ppmCoBetLinks.filter(
        (r) =>
          r.ipCrossRefStatus === 'relay_ip_match' &&
          (!q || Object.values(r).join(' ').toLowerCase().includes(q)),
      );
      const gsDedicated = store.linkageEdges.filter(
        (e) =>
          (e.dedicatedIps ?? '').trim() !== '' &&
          (!q || Object.values(e).join(' ').toLowerCase().includes(q)),
      );
      return json({ ppmDedicated, ppmRelay, gsDedicated });
    }

    if (pathname === '/api/ev') {
      return json({
        markets: store.ppmMarkets.filter((m) => numVal(m.positiveEvLegs) > 0).slice(0, 25),
        events: store.ppmEvents.filter((e) => numVal(e.positiveEvLegs) > 0).slice(0, 25),
        pricingExceptions: store.pricingExceptions,
      });
    }

    if (pathname === '/api/issues') {
      const source = (url.searchParams.get('source') ?? 'gslive').toLowerCase();
      const domain = normalizeAuditDomain(source);
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const base =
        source === 'all'
          ? [...store.issues, ...store.ppmIssues, ...store.fantasy402Flags]
          : domain === 'gsbuilder' || source === 'ppm'
            ? store.ppmIssues
            : domain === 'fantasy402'
              ? store.fantasy402Flags
              : store.issues;
      const rows = q
        ? base.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q))
        : base;
      return json({ source: domain ?? source, total: rows.length, rows: rows.slice(0, 100) });
    }

    if (pathname === '/api/search') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      if (!q) return json({ players: [], ipMatches: [], events: [] });
      const seen = new Set<string>();
      const players: Array<{ playerId: string; agent: string; severity: string; profit: number }> =
        [];
      for (const p of store.ppmPlayers) {
        if (
          (p.playerId ?? '').toLowerCase().includes(q) ||
          (p.agent ?? '').toLowerCase().includes(q)
        ) {
          const id = p.playerId!;
          if (!seen.has(id.toUpperCase())) {
            seen.add(id.toUpperCase());
            players.push({
              playerId: id,
              agent: p.agent ?? '',
              severity: p.severity ?? 'none',
              profit: numVal(p.profit),
            });
          }
        }
        if (players.length >= 20) break;
      }
      if (players.length < 25) {
        for (const p of store.fantasy402Players) {
          if (
            (p.playerId ?? '').toLowerCase().includes(q) ||
            (p.agent ?? '').toLowerCase().includes(q)
          ) {
            const id = p.playerId!;
            if (!seen.has(id.toUpperCase())) {
              seen.add(id.toUpperCase());
              players.push({
                playerId: id,
                agent: p.agent ?? '',
                severity: numVal(p.flagsCount) > 0 ? 'watch' : 'none',
                profit: 0,
              });
            }
          }
          if (players.length >= 25) break;
        }
      }
      if (players.length < 25) {
        for (const p of store.playerScores) {
          if (
            (p.playerId ?? '').toLowerCase().includes(q) ||
            (p.agent ?? '').toLowerCase().includes(q)
          ) {
            const id = p.playerId!;
            if (!seen.has(id.toUpperCase())) {
              seen.add(id.toUpperCase());
              players.push({
                playerId: id,
                agent: p.agent ?? '',
                severity: p.severity ?? 'none',
                profit: numVal(p.profit),
              });
            }
          }
          if (players.length >= 25) break;
        }
      }
      const ipMatches: Array<{ ip: string; a: string; b: string }> = [];
      for (const r of store.ppmCoBetLinks) {
        const ips = [r.dedicatedSharedIps, r.relaySharedIps].filter(Boolean).join(';');
        if (ips.toLowerCase().includes(q)) {
          ipMatches.push({ ip: ips, a: r.sharpPlayerId ?? '', b: r.peerPlayerId ?? '' });
        }
      }
      for (const e of store.linkageEdges) {
        const ips = [e.dedicatedIps, e.relayIps].filter(Boolean).join(';');
        if (ips.toLowerCase().includes(q)) {
          ipMatches.push({ ip: ips, a: e.playerA ?? '', b: e.playerB ?? '' });
        }
      }
      const events = store.ppmEvents
        .filter(
          (e) =>
            (e.eventId ?? '').toLowerCase().includes(q) ||
            (e.matchup ?? '').toLowerCase().includes(q),
        )
        .slice(0, 12);
      return json({ players, ipMatches: ipMatches.slice(0, 15), events });
    }

    if (pathname.startsWith('/api/player/')) {
      const rawId = decodeURIComponent(pathname.slice('/api/player/'.length));
      const key = rawId.trim().toUpperCase();
      const canonicalKey = baseStemOf(key) || key;
      const gs = store.gsPlayerById.get(key) ?? null;
      const ppm = store.ppmPlayerById.get(key) ?? null;
      const f402 = store.fantasy402PlayerById.get(key) ?? null;
      const customerAudit = store.customerAuditById.get(key) ?? null;
      const canonicalProfile =
        store.playerProfileById?.get(key) ?? store.playerProfileById?.get(canonicalKey) ?? null;
      const crossDomainProfile =
        (store.profileLegs?.length ?? 0) > 0
          ? (queryPlayerProfile(store, { playerId: key, includeSiblings: true })
              .crossDomainProfile ?? null)
          : null;
      if (
        !gs &&
        !ppm &&
        !f402 &&
        !customerAudit &&
        !canonicalProfile &&
        !(crossDomainProfile && (crossDomainProfile as { found?: boolean }).found)
      ) {
        return json({ error: 'Player not found' }, 404);
      }
      const playerId =
        ppm?.playerId ||
        gs?.playerId ||
        f402?.playerId ||
        customerAudit?.customerId ||
        canonicalProfile?.playerId ||
        rawId;
      const agent =
        ppm?.agent ||
        gs?.agent ||
        f402?.agent ||
        customerAudit?.agent ||
        (canonicalProfile?.agents ?? '').split(';').filter(Boolean)[0] ||
        '—';
      const coBetLinks = store.ppmCoBetLinks
        .filter(
          (r) => r.sharpPlayerId?.toUpperCase() === key || r.peerPlayerId?.toUpperCase() === key,
        )
        .map((r) => {
          if (r.sharpPlayerId?.toUpperCase() === key) return r;
          const flippedRole =
            r.timingRole === 'peer_before_leader'
              ? 'peer_after_follower'
              : r.timingRole === 'peer_after_follower'
                ? 'peer_before_leader'
                : r.timingRole;
          return {
            ...r,
            sharpPlayerId: r.peerPlayerId,
            peerPlayerId: r.sharpPlayerId,
            peerBeforeCount: r.peerAfterCount,
            peerAfterCount: r.peerBeforeCount,
            medianDeltaSec: r.medianDeltaSec ? String(-Number(r.medianDeltaSec)) : '',
            timingRole: flippedRole,
          };
        });
      const coBetPlays = store.ppmCoBetEvidence.filter(
        (p) => p.leaderId?.toUpperCase() === key || p.followerId?.toUpperCase() === key,
      );
      const breakdown = buildCustomerFlagBreakdown(store, playerId);
      return json({
        playerId,
        agent,
        combinedProfit: numVal(gs?.profit) + numVal(ppm?.profit),
        whyFlagged: {
          isFlagged: breakdown.isFlagged,
          headline: breakdown.headline,
          reasons: breakdown.reasons,
          gsFlagLabels: breakdown.gsFlagLabels,
          ppmChannelLabels: breakdown.ppmChannelLabels,
          patternHighlights: breakdown.patternHighlights,
        },
        gslive: gs,
        gsbuilder: ppm,
        ppm,
        fantasy402: f402,
        customerAudit,
        canonicalProfile,
        crossDomainProfile,
        fantasy402Wagers: (store.fantasy402WagersByPlayer.get(key) ?? []).slice(0, 30),
        fantasy402Flags: store.fantasy402Flags
          .filter((r) => (';' + (r.playerIds ?? '') + ';').includes(';' + key + ';'))
          .slice(0, 20),
        domainsActive: breakdown.activeDomains,
        managerToolsUrls: Object.fromEntries(
          AUDIT_DOMAIN_LIST.map((spec) => [
            spec.id,
            managerToolsBetHistoryUrl(spec.id, { partnerUserId: playerId }),
          ]),
        ),
        statistics: store.gsStatById?.get(key) ?? null,
        forensic: store.gsForensicById.get(key) ?? null,
        pattern: store.gsPatternById.get(key) ?? null,
        prediction: store.gsPredById.get(key) ?? null,
        diagnostic: store.gsDiagById.get(key) ?? null,
        microstructure: store.gsMicroById?.get(key) ?? null,
        betlog: store.gsBetlogById?.get(key) ?? null,
        linkage: store.gsLinkageById?.get(key) ?? null,
        ringCluster: breakdown.ringCluster,
        collarGroup: breakdown.collarGroup,
        traderAction: breakdown.traderAction,
        asymmetry: breakdown.asymmetry,
        gsEdges: breakdown.gsEdges,
        ppmLegs: (store.ppmLegsByPlayer.get(key) ?? []).slice(0, 200),
        ppmBuckets: store.ppmBucketsByPlayer.get(key) ?? [],
        gsEvidence: (store.gsEvidenceByPlayer.get(key) ?? []).slice(0, 100),
        coBetLinks,
        coBetPlays: coBetPlays.slice(0, 60),
        gsDossierUrl: store.hasGsDossier(playerId)
          ? '/reports/dossiers/' + encodeURIComponent(safeFileName(playerId) + '.html')
          : null,
        gsBuilderDossierUrl: store.hasPpmDossier(playerId)
          ? '/reports/gsbuilder-dossiers/' + encodeURIComponent(safeFileName(playerId) + '.html')
          : null,
        ppmDossierUrl: store.hasPpmDossier(playerId)
          ? '/reports/ppm-dossiers/' + encodeURIComponent(safeFileName(playerId) + '.html')
          : null,
      });
    }

    if (pathname === '/api/watchlist' && req.method === 'GET') {
      return json({ watchlist: options.getWatchlist() });
    }
    if (pathname === '/api/watchlist' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { id?: string };
      if (!body.id?.trim()) return json({ error: 'Missing id' }, 400);
      const watchlist = await options.addWatch(body.id.trim());
      return json({ watchlist });
    }
    if (pathname.startsWith('/api/watchlist/') && req.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/watchlist/'.length));
      const watchlist = await options.removeWatch(id);
      return json({ watchlist });
    }

    if (pathname === '/api/runaudit' && req.method === 'POST') {
      await options.runAuditAndReload();
      return json({ ok: true, loadedAt: options.getStore().loadedAt });
    }

    if (pathname === '/api/fantasy402/refresh' && req.method === 'POST') {
      if (options.refreshFantasy402) {
        await options.refreshFantasy402();
      }
      return json({
        ok: true,
        refreshed: Boolean(options.refreshFantasy402),
        summary: options.getStore().fantasy402Summary,
      });
    }

    if (pathname === '/api/customers/refresh' && req.method === 'POST') {
      if (options.refreshCustomerAudit) {
        await options.refreshCustomerAudit();
      }
      return json({
        ok: true,
        refreshed: Boolean(options.refreshCustomerAudit),
        summary: options.getStore().customerAuditSummary,
      });
    }

    // Serve static report files safely under /reports/* (with /reports/gsbuilder-dossiers/* alias)
    if (pathname.startsWith('/reports/')) {
      const rawRel = decodeURIComponent(pathname.slice('/reports/'.length));
      const rel = rawRel.replace(/^gsbuilder-dossiers(?=\/|$)/i, 'ppm-dossiers');
      const baseDir = resolve(store.outDir);
      const target = resolve(baseDir, normalize(rel));
      if (!target.startsWith(baseDir) || !existsSync(target)) {
        return new Response('Not found', { status: 404 });
      }
      return new Response(Bun.file(target), {
        headers: { 'content-type': mimeOf(target), 'cache-control': 'no-cache' },
      });
    }

    return new Response('Not found', { status: 404 });
  };

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    const requestUrl = new URL(req.url);
    if (
      apiKey &&
      (requestUrl.pathname.startsWith('/api/') || requestUrl.pathname.startsWith('/reports/'))
    ) {
      const supplied = req.headers.get('x-api-key') || requestUrl.searchParams.get('api_key') || '';
      if (supplied !== apiKey) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json; charset=utf-8', ...corsHeaders },
        });
      }
    }
    const response = await inner(req);
    for (const [key, value] of Object.entries(corsHeaders)) response.headers.set(key, value);
    return response;
  };
}

export function broadcastMiniAppEvent(server: unknown, event: Record<string, unknown>): boolean {
  const publisher = (server as { publish?: (topic: string, data: string) => void }).publish;
  if (typeof publisher !== 'function') return false;
  publisher.call(
    server,
    'audit',
    JSON.stringify({ ...event, serverTime: new Date().toISOString() }),
  );
  return true;
}

export function startMiniAppServer(options: MiniAppServerOptions) {
  let wsClients = 0;
  const hostname = options.hostname ?? process.env.MINIAPP_HOST?.trim() ?? '0.0.0.0';
  const apiKey =
    options.apiKey !== undefined
      ? options.apiKey.trim()
      : process.env.MINIAPP_API_KEY?.trim() || '';
  let broadcastEvent: (payload: Record<string, unknown>) => void = () => {};
  const runtimeOptions: MiniAppFetchHandlerOptions = {
    ...options,
    port: options.port,
    hostname,
    getWsClientCount: () => wsClients,
    runAuditAndReload: async () => {
      await options.runAuditAndReload();
      broadcastEvent({ type: 'audit_reloaded', loadedAt: options.getStore().loadedAt });
    },
    ...(options.refreshFantasy402
      ? {
          refreshFantasy402: async () => {
            const ok = await options.refreshFantasy402!();
            broadcastEvent({
              type: 'fantasy402_refreshed',
              ok,
              loadedAt: options.getStore().loadedAt,
            });
            return ok;
          },
        }
      : {}),
    ...(options.refreshCustomerAudit
      ? {
          refreshCustomerAudit: async () => {
            const ok = await options.refreshCustomerAudit!();
            broadcastEvent({
              type: 'customer_audit_refreshed',
              ok,
              loadedAt: options.getStore().loadedAt,
            });
            return ok;
          },
        }
      : {}),
  };
  const fetchHandler = createMiniAppFetchHandler(runtimeOptions);
  const httpServer = Bun.serve({
    port: options.port,
    hostname,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/ws') {
        if (apiKey) {
          const supplied = req.headers.get('x-api-key') || url.searchParams.get('api_key') || '';
          if (supplied !== apiKey) {
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
              status: 401,
              headers: { 'content-type': 'application/json; charset=utf-8' },
            });
          }
        }
        if (srv.upgrade(req)) return undefined;
        return new Response('WebSocket upgrade failed', { status: 400 });
      }
      return fetchHandler(req);
    },
    websocket: {
      idleTimeout: 120,
      maxPayloadLength: 64 * 1024,
      open(ws) {
        wsClients += 1;
        ws.subscribe('audit');
        ws.send(
          JSON.stringify({
            type: 'connected',
            channel: 'audit',
            clients: wsClients,
            serverTime: new Date().toISOString(),
          }),
        );
      },
      message(ws, message) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(message));
        } catch {
          ws.send(JSON.stringify({ type: 'error', error: 'invalid_json' }));
          return;
        }
        const payload =
          parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
        const type = typeof payload.type === 'string' ? payload.type : '';
        if (type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', serverTime: new Date().toISOString() }));
          return;
        }
        if (type === 'status') {
          ws.send(
            JSON.stringify({
              type: 'status',
              clients: wsClients,
              serverTime: new Date().toISOString(),
            }),
          );
          return;
        }
        if (
          (type === 'subscribe' || type === 'unsubscribe') &&
          typeof payload.channel === 'string' &&
          /^[a-z0-9_-]{1,32}$/i.test(payload.channel)
        ) {
          if (type === 'subscribe') ws.subscribe(payload.channel);
          else ws.unsubscribe(payload.channel);
          ws.send(JSON.stringify({ type: type + 'd', channel: payload.channel }));
          return;
        }
        ws.send(JSON.stringify({ type: 'error', error: 'unknown_message' }));
      },
      close() {
        wsClients = Math.max(0, wsClients - 1);
      },
    },
  });
  runtimeOptions.port = httpServer.port;
  broadcastEvent = (payload) => {
    broadcastMiniAppEvent(httpServer, payload);
  };
  return httpServer;
}
