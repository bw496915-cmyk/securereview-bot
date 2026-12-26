import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildFantasy402Report, emptyFantasy402PeerContext } from '../audit/fantasy402.ts';
import { buildPlatformRollup } from '../audit/platform-rollup.ts';
import type { ConnectionAuditReport } from '../mcp/cloudflare-audit.ts';
import { HAS_AUDIT_SNAPSHOT, loadTestStore } from '../test-support/test-store.ts';
import { BOT_COMMANDS, routeBotCallback, routeBotMessage } from './audit-handlers.ts';
import { classifyAuditQuestion, shouldHandleGroupMessage } from './group-qa.ts';
import { handleMcpCommandAsync } from './mcp-commands.ts';
import { applyFantasy402Report, type AuditBotStore } from './store.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const d of tempDirs.splice(0)) {
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

type JsonRpcReq = {
  id?: number;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
};

function makeMcpFetch(
  onToolCall?: (name: string, args: Record<string, unknown>) => unknown,
  onHeaders?: (h: Headers) => void,
  sse = false,
): typeof fetch {
  return ((_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (init?.headers) onHeaders?.(new Headers(init.headers));
    const rawBody = typeof init?.body === 'string' ? init.body : '{}';
    const req = JSON.parse(rawBody) as JsonRpcReq;
    if (req.method === 'notifications/initialized') {
      return Promise.resolve(new Response('', { status: 202 }));
    }
    const result =
      req.method === 'initialize'
        ? { protocolVersion: '2025-03-26', capabilities: { tools: {} } }
        : req.method === 'tools/list'
          ? { tools: [{ name: 'echo' }] }
          : {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    onToolCall?.(req.params?.name ?? '', req.params?.arguments ?? {}) ?? {},
                  ),
                },
              ],
            };
    const payload = JSON.stringify({ jsonrpc: '2.0', id: req.id, result });
    return Promise.resolve(
      new Response(sse ? 'event: message\ndata: ' + payload + '\n\n' : payload, {
        status: 200,
        headers: { 'content-type': sse ? 'text/event-stream' : 'application/json' },
      }),
    );
  }) as unknown as typeof fetch;
}

function syntheticReportWithSoloPlayer(): ReturnType<typeof buildFantasy402Report> {
  const bundle = {
    version: 1 as const,
    fetchedAt: '2026-12-22T19:00:00.000Z',
    sourceUrl: 'test',
    liveWagers: {
      wagers: [
        {
          wagerNumber: 9001,
          customerId: 'F402SOLO99',
          agentLogin: 'F402AGENT',
          wagerType: 'S',
          amountWagered: 123400,
          toWinAmount: 110000,
          volumeAmount: 100000,
          writer: 'internet',
          legs: [{ sport: 'Basketball', raw: 'NBA #555 Test Team -5' }],
        },
      ],
      flags: [
        {
          rule: 'clone_bet',
          severity: 'warning',
          evidence: { wagerNumbers: [9001] },
          wagerNumbers: [9001],
        },
      ],
    },
    liveBets: { summary: { totalPending: 2, totalWagered: 50000, totalToWin: 40000 } },
    kpis: {},
  };
  return buildFantasy402Report(bundle, emptyFantasy402PeerContext());
}

describe('Fantasy402 Telegram bot domain & cross-domain flows', () => {
  test.skipIf(!HAS_AUDIT_SNAPSHOT)(
    'routes /fantasy402 subviews, aliases, callbacks, /crossdomain and /summary',
    async () => {
      const store = await loadTestStore();
      const ctx = { miniAppUrl: 'https://example.trycloudflare.com' };

      const ov = routeBotMessage('/fantasy402', store, ctx);
      expect(ov.text).toContain('Fantasy402 (Buckeye PPH) Domain');
      expect(ov.text).toContain('https://fantasy402.com');
      expect(ov.text).toContain('Open book risk');
      expect(
        ov.replyMarkup?.inline_keyboard.some((row) =>
          row.some((b) => b.callback_data === 'f402:wagers'),
        ),
      ).toBe(true);

      expect(routeBotMessage('/f402', store, ctx).text).toContain(
        'Fantasy402 (Buckeye PPH) Domain',
      );
      expect(routeBotMessage('/fantasy402 wagers', store, ctx).text).toContain(
        'Fantasy402 Live Ticker Wagers',
      );
      expect(routeBotMessage('/fantasy402 wagers gslive', store, ctx).text).toContain('(gslive)');
      const flagsMsg = routeBotMessage('/fantasy402 flags', store, ctx);
      expect(flagsMsg.text).toContain('Fantasy402 Rule Flags');
      expect(flagsMsg.text).toContain('Fantasy402 Controls (v43.0.27)');
      expect(routeBotMessage('/fantasy402 pending', store, ctx).text).toContain(
        'Fantasy402 Pending Liability',
      );
      expect(routeBotMessage('/fantasy402 links', store, ctx).text).toContain(
        'Fantasy402 Cross-Domain Connections',
      );
      expect(routeBotMessage('/fantasy402 bridge', store, ctx).text).toContain(
        'Bridge, Gates &amp; R2 Pipeline Health',
      );

      expect(routeBotMessage('/fantasy402 refresh', store, ctx).triggerFantasy402Refresh).toBe(
        true,
      );
      expect(routeBotCallback('f402:refresh', store, ctx).triggerFantasy402Refresh).toBe(true);
      expect(routeBotCallback('f402:flags', store, ctx).text).toContain('Fantasy402 Rule Flags');

      const cd = routeBotMessage('/crossdomain', store, ctx);
      expect(cd.text).toContain('Cross-Domain Audit &amp; Connections');
      expect(routeBotMessage('/connections', store, ctx).text).toContain('Cross-Domain Audit');

      const infra = routeBotMessage('/crossdomain infra', store, ctx);
      expect(infra.text).toContain('Cross-Domain Infrastructure &amp; Cloudflare Connections');
      expect(infra.text).toContain('Findings:');
      expect(routeBotCallback('crossdomain:infra-live', store, ctx).triggerConnectionAudit).toBe(
        true,
      );

      expect(routeBotMessage('/summary', store, ctx).text).toContain('Cross-Domain Connections');
      expect(routeBotMessage('/summary', store, ctx).text).toContain('Fantasy402');
      expect(routeBotMessage('/issues fantasy402', store, ctx).text).toContain(
        'Fantasy402 Rule Flags by Code',
      );
      expect(routeBotMessage('/issues clone_bet', store, ctx).text).toContain('clone_bet');

      // Export entries exist for the new reports
      expect(
        routeBotMessage('/export fantasy402-flags', store, ctx).documents?.[0]?.path,
      ).toContain('fantasy402_flags.csv');
      expect(
        routeBotMessage('/export cross-domain-connections', store, ctx).documents?.[0]?.path,
      ).toContain('cross_domain_connections.csv');
      expect(routeBotMessage('/export fantasy402-html', store, ctx).documents?.[0]?.path).toContain(
        'index.html',
      );

      // Command menu includes fantasy402 and crossdomain without exceeding Telegram limits
      expect(BOT_COMMANDS.some((c) => c.command === 'fantasy402')).toBe(true);
      expect(BOT_COMMANDS.some((c) => c.command === 'crossdomain')).toBe(true);
      expect(new Set(BOT_COMMANDS.map((c) => c.command)).size).toBe(BOT_COMMANDS.length);
    },
  );

  test.skipIf(!HAS_AUDIT_SNAPSHOT)(
    'integrates fantasy402 into group Q&A, /domain options and unified player/agent cards',
    async () => {
      const store: AuditBotStore = await loadTestStore();
      applyFantasy402Report(store, syntheticReportWithSoloPlayer());

      const groupCtx = {
        chatId: -100987,
        chatType: 'supergroup',
        chatTitle: 'F402 Q&A',
        groupAdmin: true,
        botUsername: 'securereview_bot',
      };

      const dom = routeBotMessage('/domain fantasy402', store, groupCtx);
      expect(dom.groupAction).toEqual({ op: 'domain', defaultDomain: 'fantasy402' });

      const domDefaultAsk = routeBotMessage('/ask summary', store, {
        ...groupCtx,
        defaultDomain: 'fantasy402',
      });
      expect(domDefaultAsk.text).toContain('[🔵 Fantasy402]');
      expect(domDefaultAsk.text).toContain('Fantasy402 (Buckeye PPH) Domain');
      expect(routeBotMessage('/ask fantasy402 flags', store, groupCtx).text).toContain(
        'Fantasy402 Rule Flags',
      );

      expect(classifyAuditQuestion('what are the fantasy402 flags?', store).command).toBe(
        'fantasy402',
      );
      expect(classifyAuditQuestion('cross-domain overlap', store).command).toBe('crossdomain');
      expect(classifyAuditQuestion('dns tunnels status', store).arg).toBe('infra');

      // F402-only player resolves via /player and smart text lookup
      const solo = routeBotMessage('/player F402SOLO99', store, {});
      expect(solo.text).toContain('Unified Profile');
      expect(solo.text).toContain('Fantasy402 (Buckeye PPH)');
      expect(solo.text).toContain('clone_bet');
      expect(
        solo.replyMarkup?.inline_keyboard.some((row) =>
          row.some((b) => b.url === 'https://fantasy402.com/manager.html?player=F402SOLO99'),
        ),
      ).toBe(true);
      expect(routeBotMessage('F402SOLO99', store, {}).text).toContain('F402SOLO99');
      expect(routeBotMessage('/tickets F402SOLO99', store, {}).text).toContain(
        'Fantasy402 Open Wagers',
      );
      expect(routeBotMessage('/agent F402AGENT', store, {}).text).toContain('Fantasy402:');
      expect(routeBotMessage('/search F402SOLO99', store, {}).text).toContain('F402SOLO99');

      expect(
        shouldHandleGroupMessage({
          text: 'F402SOLO99',
          chatType: 'supergroup',
          qaMode: 'open',
          store,
        }),
      ).toBe(true);
      expect(
        shouldHandleGroupMessage({
          text: 'tell me about F402SOLO99',
          chatType: 'supergroup',
          qaMode: 'open',
          store,
        }),
      ).toBe(true);
    },
  );

  test.skipIf(!HAS_AUDIT_SNAPSHOT)(
    'serves fantasy402 and cross-domain Mini App APIs and HTML report',
    async () => {
      const store = await loadTestStore();
      let refreshed = 0;
      const handler = createMiniAppFetchHandler({
        allowUnauthenticated: true,
        getStore: () => store,
        getWatchlist: () => [],
        addWatch: (id) => Promise.resolve([id]),
        removeWatch: () => Promise.resolve([]),
        runAuditAndReload: () => Promise.resolve(),
        refreshFantasy402: () => {
          refreshed += 1;
          return Promise.resolve(true);
        },
      });

      const domJson = (await (
        await handler(new Request('http://localhost/api/domains'))
      ).json()) as {
        domains: Array<{ id: string; dossierIndexPath: string }>;
      };
      expect(domJson.domains.map((d) => d.id)).toEqual(['gslive', 'gsbuilder', 'fantasy402']);
      expect(domJson.domains[2]?.dossierIndexPath).toBe('/reports/fantasy402/index.html');

      const fRes = await handler(new Request('http://localhost/api/fantasy402'));
      expect(fRes.status).toBe(200);
      const fJson = (await fRes.json()) as {
        summary: { wagers: number };
        wagers: unknown[];
        flags: unknown[];
        manualReference: { softwareVersion: string };
        remediations: unknown[];
        pitfalls: unknown[];
      };
      expect(fJson.summary.wagers).toBeGreaterThan(0);
      expect(fJson.wagers.length).toBeGreaterThan(0);
      expect(fJson.manualReference.softwareVersion).toBe('43.0.27');
      expect(Array.isArray(fJson.remediations)).toBe(true);
      expect(Array.isArray(fJson.pitfalls)).toBe(true);

      const wOnly = (await (
        await handler(new Request('http://localhost/api/fantasy402?view=wagers&writer=gslive'))
      ).json()) as { players: unknown[]; wagers: Array<{ writer: string }> };
      expect(wOnly.players).toHaveLength(0);
      expect(wOnly.wagers.every((w) => w.writer === 'gslive')).toBe(true);

      const cdJson = (await (
        await handler(new Request('http://localhost/api/cross-domain'))
      ).json()) as {
        summary: { overlap: { threeWay: number } } | null;
        connections: unknown[];
        infra: ConnectionAuditReport | null;
      };
      expect(cdJson.summary).not.toBeNull();
      expect(cdJson.infra).not.toBeNull();
      expect(typeof cdJson.infra?.summary.criticalCount).toBe('number');

      const profJson = (await (
        await handler(new Request('http://localhost/api/profiles?source=fantasy402'))
      ).json()) as { total: number; rows: Array<{ openRisk?: string }> };
      expect(profJson.total).toBeGreaterThan(0);
      expect(profJson.rows[0]?.openRisk).toBeDefined();

      const issJson = (await (
        await handler(new Request('http://localhost/api/issues?source=fantasy402'))
      ).json()) as { source: string; total: number };
      expect(issJson.source).toBe('fantasy402');
      expect(issJson.total).toBe(store.fantasy402Flags.length);

      const fPlayerRow = store.fantasy402Players[0];
      const fPlayerId = fPlayerRow?.playerId ?? '';
      const pJson = (await (
        await handler(new Request('http://localhost/api/player/' + encodeURIComponent(fPlayerId)))
      ).json()) as {
        fantasy402: Record<string, string> | null;
        managerToolsUrls: { fantasy402: string };
      };
      expect(pJson.fantasy402).not.toBeNull();
      expect(pJson.managerToolsUrls.fantasy402).toContain('manager.html?player=');

      const pausedRefRes = await handler(
        new Request('http://localhost/api/fantasy402/refresh', { method: 'POST' }),
      );
      expect(pausedRefRes.status).toBe(503);
      expect(refreshed).toBe(0);

      const prevLive = process.env.AUDIT_TOOLS_LIVE_NETWORK;
      const prevF402 = process.env.FANTASY402_ALLOW_LIVE;
      process.env.AUDIT_TOOLS_LIVE_NETWORK = '1';
      process.env.FANTASY402_ALLOW_LIVE = '1';
      try {
        const refRes = await handler(
          new Request('http://localhost/api/fantasy402/refresh', { method: 'POST' }),
        );
        expect(refRes.status).toBe(200);
        expect(refreshed).toBe(1);
      } finally {
        if (prevLive === undefined) delete process.env.AUDIT_TOOLS_LIVE_NETWORK;
        else process.env.AUDIT_TOOLS_LIVE_NETWORK = prevLive;
        if (prevF402 === undefined) delete process.env.FANTASY402_ALLOW_LIVE;
        else process.env.FANTASY402_ALLOW_LIVE = prevF402;
      }

      const htmlRes = await handler(new Request('http://localhost/reports/fantasy402/index.html'));
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain('Fantasy402 Domain &amp; Cross-Domain Audit');

      // Mini App HTML contains the new domain chip and cross-domain container
      const appHtml = await (await handler(new Request('http://localhost/'))).text();
      expect(appHtml).toContain('data-dom="fantasy402"');
      expect(appHtml).toContain('id="ov-cross-domain"');
      expect(appHtml).toContain('renderProfChannels');
    },
  );
});

describe('MCP Telegram commands for Cloudflare & BookDeskOps', () => {
  test('mcp status lists Cloudflare Docs and BookDeskOps servers', async () => {
    const res = await handleMcpCommandAsync('status', {}, { env: {} });
    expect(res.text).toContain('cloudflare-docs');
    expect(res.text).toContain('bookdeskops');
    expect(res.text).toContain('/mcp audit');
    expect(res.text).toContain('/mcp docs');
  });

  test('mcp docs searches Cloudflare Docs MCP and formats HTML safely', async () => {
    const xml =
      '<result><url>https://developers.cloudflare.com/tokens/</url><title>Service Tokens &amp; Access</title><text>Use CF-Access-Client-Id headers for bots.</text></result>';
    const fakeFetch = ((_i: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const req = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        id?: number;
        method?: string;
      };
      if (req.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      const result =
        req.method === 'initialize'
          ? { protocolVersion: '2025-03-26', capabilities: {} }
          : { content: [{ type: 'text', text: xml }] };
      return Promise.resolve(
        new Response(
          'event: message\ndata: ' +
            JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) +
            '\n\n',
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          },
        ),
      );
    }) as unknown as typeof fetch;

    const res = await handleMcpCommandAsync(
      'docs service tokens',
      {},
      { fetch: fakeFetch, env: { AUDIT_TOOLS_LIVE_NETWORK: '1' } },
    );
    expect(res.text).toContain('Cloudflare Docs MCP');
    expect(res.text).toContain('Service Tokens &amp; Access');
    expect(res.text).not.toContain('<result>');
  });

  test('mcp f402 explains Access setup when unauthenticated and calls tools with CF Access headers when configured', async () => {
    const noAuth = await handleMcpCommandAsync('f402 freshness', {}, { env: {} });
    expect(noAuth.text).toContain('BookDeskOps R2 Ops MCP');
    expect(noAuth.text).toContain('BOOKDESKOPS_CF_ACCESS_CLIENT_ID');
    expect(noAuth.text).toContain('/fantasy402');

    const seenHeaders: Headers[] = [];
    const fakeFetch = makeMcpFetch(
      (name) => ({
        tool: name,
        results: [{ key: 'f402-bet-ticker', status: 'fresh', ageMinutes: 4 }],
      }),
      (h) => seenHeaders.push(h),
    );
    const env = {
      BOOKDESKOPS_CF_ACCESS_CLIENT_ID: 'bot-cid',
      BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET: 'bot-sec',
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
    };
    const res = await handleMcpCommandAsync('f402 freshness', {}, { env, fetch: fakeFetch });
    expect(res.text).toContain('Ops R2 Freshness Summary');
    expect(res.text).toContain('f402-bet-ticker');
    expect(
      seenHeaders.some(
        (h) =>
          h.get('cf-access-client-id') === 'bot-cid' &&
          h.get('cf-access-client-secret') === 'bot-sec',
      ),
    ).toBe(true);

    const pending = await handleMcpCommandAsync('f402 pending NFL', {}, { env, fetch: fakeFetch });
    expect(pending.text).toContain('F402 Pending Summary');
  });

  test('mcp audit runs a hermetic live connection audit and stores report on bot store', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'mcp-audit-out-'));
    const cacheDir = await mkdtemp(join(tmpdir(), 'mcp-audit-cache-'));
    tempDirs.push(outDir, cacheDir);

    const store = await loadTestStore();
    store.outDir = outDir;

    const srv = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => Response.json({ ok: true }),
    });
    try {
      const res = await handleMcpCommandAsync(
        'audit',
        {},
        {
          store,
          env: { AUDIT_TOOLS_LIVE_NETWORK: '1' },
          auditTargets: [{ host: '127.0.0.1', url: `http://127.0.0.1:${srv.port}/` }],
          auditInventoryPath: join(cacheDir, 'missing-cache.json'),
        },
      );
      expect(res.text).toContain('Live Cross-Domain &amp; Cloudflare Connection Audit');
      expect(res.text).toContain('Probed <b>1</b> hosts');
      expect(store.connectionAudit?.summary.hostsProbed).toBe(1);
      expect(
        res.replyMarkup?.inline_keyboard[0]?.some((b) => b.callback_data === 'crossdomain:infra'),
      ).toBe(true);
    } finally {
      await srv.stop(true);
    }
  });

  test('applyFantasy402Report syncs store.runSummary so buildPlatformRollup reflects live refresh', async () => {
    const store = await loadTestStore();
    store.runSummary = {
      rawLegs: 100,
      crossDomainUniqueFlaggedPlayers: 1,
      domains: {
        gslive: {
          id: 'gslive',
          label: 'gsLive',
          managerToolsOrigin: 'https://plive.sportswidgets.pro',
          tickets: 80,
          legs: 100,
          scoredPlayers: 10,
          playerAlerts: 1,
          deterministicIssues: 2,
        },
        gsbuilder: {
          id: 'gsbuilder',
          label: 'gsBuilder',
          managerToolsOrigin: 'https://ppm.sportswidgets.pro',
          tickets: 20,
          legs: 40,
          players: 5,
          overlapPlayers: 2,
          gsliveFlaggedOverlap: 1,
          sharpCandidates: 1,
          issues: 1,
        },
      },
    };
    store.playerScores = [{ playerId: 'SHARED1', severity: 'high' }];
    store.ppmPlayers = [{ playerId: 'SHARED1', severity: 'medium' }];
    store.ppmSharps = [{ playerId: 'SHARED1', severity: 'medium' }];

    const report = syntheticReportWithSoloPlayer();
    applyFantasy402Report(store, report);

    const rollup = buildPlatformRollup(store.runSummary);
    const f402Row = rollup.rows.find((r) => r.domain === 'fantasy402')!;
    expect(store.runSummary.fantasy402Wagers).toBe(report.summary.wagers);
    expect(store.runSummary.fantasy402Customers).toBe(report.summary.customers);
    expect(store.runSummary.fantasy402Flags).toBe(report.summary.flagsCount);
    expect(store.runSummary.crossDomainMultiDomainPlayers).toBe(
      report.crossDomain.overlap.multiDomainPlayers,
    );
    expect(f402Row.wagers).toBe(report.summary.wagers);
    expect(f402Row.legs).toBe(report.summary.legs);
    expect(f402Row.players).toBe(report.summary.customers);
    expect(rollup.grandTotal.legs).toBe(140 + report.summary.legs);
    expect(rollup.grandTotal.flaggedCountMode).toBe('unique');
    expect(rollup.grandTotal.flagged).toBe(
      1 + report.players.filter((p) => p.customerFlagsCount > 0).length,
    );
  });
});
