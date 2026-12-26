import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCustomerAuditReport, writeCustomerAuditOutputs } from '../audit/customer-audit.ts';
import type { CustomerAuditSummary } from '../audit/customer-audit.ts';
import { buildFantasy402Report } from '../audit/fantasy402.ts';
import { BOT_COMMANDS, routeBotCallback, routeBotMessage } from './audit-handlers.ts';
import { refreshCustomerAuditFromMcp } from './customer-audit-service.ts';
import { handleCustomersCommand } from './format-customer-audit.ts';
import { classifyAuditQuestion, shouldHandleGroupMessage } from './group-qa.ts';
import { handleMcpCommandAsync } from './mcp-commands.ts';
import {
  applyCustomerAuditReport,
  applyFantasy402Report,
  type AuditBotStore,
  loadAuditBotStore,
} from './store.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

const tempDirs: string[] = [];
let prevLiveNetEnv: string | undefined;
let prevF402AllowEnv: string | undefined;
beforeAll(() => {
  prevLiveNetEnv = process.env.AUDIT_TOOLS_LIVE_NETWORK;
  prevF402AllowEnv = process.env.FANTASY402_ALLOW_LIVE;
  process.env.AUDIT_TOOLS_LIVE_NETWORK = '1';
  process.env.FANTASY402_ALLOW_LIVE = '1';
});
afterAll(() => {
  if (prevLiveNetEnv === undefined) delete process.env.AUDIT_TOOLS_LIVE_NETWORK;
  else process.env.AUDIT_TOOLS_LIVE_NETWORK = prevLiveNetEnv;
  if (prevF402AllowEnv === undefined) delete process.env.FANTASY402_ALLOW_LIVE;
  else process.env.FANTASY402_ALLOW_LIVE = prevF402AllowEnv;
});

afterEach(async () => {
  for (const d of tempDirs.splice(0)) {
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

async function buildPopulatedStore(options: { patternAgeDays?: number } = {}): Promise<{
  store: AuditBotStore;
  outDir: string;
  cacheDir: string;
}> {
  const outDir = await mkdtemp(join(tmpdir(), 'ca-bot-out-'));
  const cacheDir = await mkdtemp(join(tmpdir(), 'ca-bot-cache-'));
  tempDirs.push(outDir, cacheDir);

  const store = await loadAuditBotStore(outDir);
  expect(store.outDir).toBe(outDir);
  expect(store.customerAuditSummary).toBeNull();

  const f402Report = buildFantasy402Report(
    {
      version: 1,
      fetchedAt: '2026-12-22T20:00:00Z',
      sourceUrl: 'https://example.test/api',
      liveWagers: {
        wagers: [
          {
            wagerNumber: 'W1',
            customerId: 'ALERT_ACTIVE',
            agentId: 'FRANK',
            amountWagered: 50000,
            writer: 'alert',
          },
          {
            wagerNumber: 'W2',
            customerId: 'ALERT_ACTIVE',
            agentId: 'FRANK',
            amountWagered: 50000,
            writer: 'alert',
          },
          {
            wagerNumber: 'W3',
            customerId: 'ALERT_ACTIVE',
            agentId: 'FRANK',
            amountWagered: 50000,
            writer: 'alert',
          },
          {
            wagerNumber: 'W4',
            customerId: 'ALERT_ONLY',
            agentId: 'FRANK',
            amountWagered: 50000,
            writer: 'alert',
          },
          {
            wagerNumber: 'W5',
            customerId: 'SHARP_X',
            agentId: 'FRANK',
            amountWagered: 100000,
            writer: 'internet',
          },
          {
            wagerNumber: 'W6',
            customerId: 'CLEAN_Y',
            agentId: 'OTHER',
            amountWagered: 10000,
            writer: 'internet',
          },
        ],
        flags: [],
      },
      liveBets: {},
      kpis: {},
    },
    {
      gslivePlayers: new Map(),
      gsbuilderPlayers: new Map(),
      gsliveAgents: new Set(),
      gsbuilderAgents: new Set(),
    },
  );
  applyFantasy402Report(store, f402Report);

  // ALERT_ACTIVE is present & unflagged on gsLive (true cross-book blind spot);
  // ALERT_ONLY is absent from gsLive/gsBuilder (F402-only bucket).
  store.playerScores.push({
    playerId: 'ALERT_ACTIVE',
    agent: 'FRANK',
    severity: 'none',
    tickets: '12',
    profit: '-100',
    winZ: '0.4',
    profitZ: '-0.2',
  });
  store.playerScores.push({
    playerId: 'SHARP_X',
    agent: 'FRANK',
    severity: 'medium',
    tickets: '20',
    profit: '1500',
    winZ: '2.9',
    profitZ: '3.0',
  });
  store.playerBetlogMeta.push({
    playerId: 'SHARP_X',
    throttleStatus: 'unthrottled_sharp',
    profileSwitched: 'false',
    suppRejectedLegs: '0',
    regradeClawbackLegs: '0',
  });

  const customerPatterns = {
    generatedAt: new Date(Date.now() - (options.patternAgeDays ?? 0) * 86_400_000).toISOString(),
    uploadedAt: new Date(Date.now() - (options.patternAgeDays ?? 0) * 86_400_000).toISOString(),
    windowDays: 30,
    rowCount: 2,
    rows: [
      {
        customerId: 'SHARP_X',
        agentId: 'FRANK',
        styles: ['closing_line_sharp'],
        sharpAxisScore: 80,
        clvBps: 620,
        ringClusterId: 'ring-FRANK',
      },
      {
        customerId: 'CLEAN_Y',
        agentId: 'OTHER',
        styles: ['recreational'],
        sharpAxisScore: 40,
        clvBps: null,
      },
    ],
  };
  const wagersByState = {
    capturedAt: new Date().toISOString(),
    totals: { wagers: 1200, wagerRisk: 200000 },
    quality: {
      coherenceViolations: { winResultNonPositive: 2, loseResultNonNegative: 5 },
      gradeLagMinutes: { p50: 3, p90: 20 },
    },
  };

  const report = buildCustomerAuditReport({
    customerPatterns,
    wagersByState,
    fantasy402Report: {
      summary: { asOf: '2026-12-22T20:00:00Z' },
      players: f402Report.players,
      flags: f402Report.flags,
    },
    gsLivePlayers: new Map(store.playerScores.map((p) => [(p.playerId ?? '').toUpperCase(), p])),
    gsBetlog: new Map(store.playerBetlogMeta.map((p) => [(p.playerId ?? '').toUpperCase(), p])),
    gsPatterns: new Map(),
    gsBuilderPlayers: new Map(),
  });
  applyCustomerAuditReport(store, report);
  await writeCustomerAuditOutputs(outDir, report);
  return { store, outDir, cacheDir };
}

describe('customer audit bot, Mini App and MCP integration', () => {
  test('/customers command subviews, detail cards, callbacks, exports and /player enrichment', async () => {
    const { store, outDir } = await buildPopulatedStore();
    expect(BOT_COMMANDS.some((c) => c.command === 'customers')).toBe(true);

    const overview = routeBotMessage('/customers', store, {
      miniAppUrl: 'https://mini.example.test',
      miniAppApiKey: 'k123',
    });
    expect(overview.text).toContain('Customer Audit (Cross-Book)');
    expect(overview.text).not.toContain('STALE');
    const webAppUrls = (overview.replyMarkup?.inline_keyboard ?? [])
      .flat()
      .map((b) => b.web_app?.url ?? '')
      .filter(Boolean);
    expect(
      webAppUrls.some((u) => u.includes('api_key=k123') && u.includes('source=customers')),
    ).toBe(true);

    const alerts = routeBotMessage('/customers alerts', store);
    expect(alerts.text).toContain('ALERT_ACTIVE');
    expect(alerts.text).not.toContain('ALERT_ONLY');
    expect(alerts.text).toContain('ALERT');

    const fOnly = routeBotMessage('/customers f402-only', store);
    expect(fOnly.text).toContain('ALERT_ONLY');
    expect(fOnly.text).not.toContain('ALERT_ACTIVE');

    const high = handleCustomersCommand(store, 'high');
    expect(high.text).toContain('High-Priority');

    const sharp = routeBotMessage('/customers sharp', store);
    expect(sharp.text).toContain('SHARP_X');

    const rules = routeBotMessage('/customers rules', store);
    expect(rules.text).toContain('f402_clone_or_replay');

    const agents = routeBotMessage('/customers agent FRANK', store);
    expect(agents.text).toContain('FRANK');
    expect(agents.text).toContain('ALERT_ACTIVE');

    const detail = routeBotMessage('/customers ALERT_ACTIVE', store);
    expect(detail.text).toContain('ALERT_ACTIVE');
    expect(detail.text).toContain('ALERT writer');

    const pipe = routeBotMessage('/customers pipeline', store);
    expect(pipe.text).toContain('wagers-by-state');

    const refresh = routeBotMessage('/customers refresh', store);
    expect(refresh.triggerCustomerAuditRefresh).toBe(true);

    const cb = routeBotCallback('cmd:customers high', store);
    expect(cb.text).toContain('High-Priority');
    const cb2 = routeBotCallback('cust:alerts', store);
    expect(cb2.text).toContain('ALERT_ACTIVE');

    const player = routeBotMessage('/player ALERT_ACTIVE', store);
    expect(player.text).toContain('Customer Audit');
    const hasAuditBtn = (player.replyMarkup?.inline_keyboard ?? [])
      .flat()
      .some((b) => b.callback_data === 'cmd:customers ALERT_ACTIVE');
    expect(hasAuditBtn).toBe(true);

    // Customer-only player (not in gsLive, PPM or F402) still gets /player and audit card
    store.playerScores.push({
      playerId: 'GS_ONLY_99',
      agent: 'GSAG',
      severity: 'low',
      tickets: '5',
      profit: '300',
      winZ: '2.1',
    });
    // rebuild audit so GS_ONLY_99 is in customerAuditById via gsLive map? Simpler: use SHARP_X and a synthetic row
    store.customerAuditRows.push({
      customerId: 'CP_ONLY_77',
      agent: 'CPAGENT',
      tier: 'medium',
      auditScore: '30',
      ruleCount: '1',
      rules: 'closing_line_sharp',
      reasons: 'Sharp style [closing_line_sharp]',
    });
    store.customerAuditById.set(
      'CP_ONLY_77',
      store.customerAuditRows[store.customerAuditRows.length - 1]!,
    );
    const cpOnlyPlayer = routeBotMessage('/player CP_ONLY_77', store);
    expect(cpOnlyPlayer.text).toContain('CP_ONLY_77');

    // Exports read strictly from store.outDir (isolated temp dir)
    const exp = routeBotMessage('/export customer-audit', store);
    expect(exp.documents?.[0]?.path).toBe(join(outDir, 'customer_audit.csv'));
    expect(existsSync(join(outDir, 'customer_audit.csv'))).toBe(true);
    const expHtml = routeBotCallback('export:customer-audit-html', store);
    expect(expHtml.documents?.[0]?.path).toBe(join(outDir, 'customer_audit', 'index.html'));

    const start = routeBotMessage('/start', store);
    expect(
      (start.replyMarkup?.inline_keyboard ?? [])
        .flat()
        .some((b) => b.callback_data === 'cmd:customers'),
    ).toBe(true);
  });

  test('stale customer-patterns are surfaced as STALE and do not score sharp/ring rules', async () => {
    const { store } = await buildPopulatedStore({ patternAgeDays: 6 });
    const overview = routeBotMessage('/customers', store, {
      miniAppUrl: 'https://mini.example.test',
      miniAppApiKey: 'k123',
    });
    expect(overview.text).toContain('STALE');
    expect(store.customerAuditSummary?.customerPatternsStale).toBe(true);
    expect(store.customerAuditSummary?.sourceWarnings.join(' ')).toContain(
      'scoring are suppressed until a fresh snapshot is loaded',
    );
    const sharpRow = store.customerAuditById.get('SHARP_X');
    expect(sharpRow?.rules ?? '').not.toContain('closing_line_sharp');
    expect(sharpRow?.rules ?? '').not.toContain('ring_cluster_member');
    // Historical style/CLV context is retained on the row.
    expect(sharpRow?.cpStyles ?? '').toContain('closing_line_sharp');
  });

  test('group Q&A intents route customer audit questions properly', async () => {
    const { store } = await buildPopulatedStore();
    expect(classifyAuditQuestion('show me customer audit high', store)).toMatchObject({
      command: 'customers',
      arg: 'high',
    });
    expect(classifyAuditQuestion('who is book alert clean elsewhere?', store).arg).toBe('alerts');
    expect(classifyAuditQuestion('closing line sharp customers', store).arg).toBe('sharp');
    expect(classifyAuditQuestion('ALERT_ACTIVE customer audit', store)).toMatchObject({
      command: 'customers',
      arg: 'ALERT_ACTIVE',
    });
    expect(
      shouldHandleGroupMessage({ text: 'ALERT_ACTIVE', chatType: 'group', qaMode: 'open', store }),
    ).toBe(true);
  });

  test('Mini App API enforces key on /api/customers and serves customerAudit profiles & drawers', async () => {
    const { store } = await buildPopulatedStore();
    let refreshCalls = 0;
    const handler = createMiniAppFetchHandler({
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id: string) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      refreshCustomerAudit: () => {
        refreshCalls += 1;
        return Promise.resolve(true);
      },
      apiKey: 'secret-test-key',
    });

    const unauth = await handler(new Request('http://local/api/customers'));
    expect(unauth.status).toBe(401);

    const okRes = await handler(
      new Request('http://local/api/customers?tier=high', {
        headers: { 'x-api-key': 'secret-test-key' },
      }),
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      summary: { totalCustomers: number; byTier: { high: number } };
      totalMatched: number;
      rows: Array<{ customerId: string; tier: string }>;
    };
    expect(okJson.summary.totalCustomers).toBe(store.customerAuditSummary?.totalCustomers ?? -1);
    expect(okJson.totalMatched).toBeGreaterThan(0);
    expect(okJson.rows.every((r) => r.tier === 'high')).toBe(true);

    const byRule = (await (
      await handler(
        new Request('http://local/api/customers?rule=book_alert_clean_elsewhere', {
          headers: { 'x-api-key': 'secret-test-key' },
        }),
      )
    ).json()) as { rows: Array<{ customerId: string }> };
    expect(byRule.rows.some((r) => r.customerId === 'ALERT_ACTIVE')).toBe(true);
    expect(byRule.rows.some((r) => r.customerId === 'ALERT_ONLY')).toBe(false);

    const byFOnlyRule = (await (
      await handler(
        new Request('http://local/api/customers?rule=f402_alert_only_unlinked', {
          headers: { 'x-api-key': 'secret-test-key' },
        }),
      )
    ).json()) as { rows: Array<{ customerId: string }> };
    expect(byFOnlyRule.rows.some((r) => r.customerId === 'ALERT_ONLY')).toBe(true);

    const prof = (await (
      await handler(
        new Request('http://local/api/profiles?source=customers&channel=alerts', {
          headers: { 'x-api-key': 'secret-test-key' },
        }),
      )
    ).json()) as { rows: Array<{ customerId: string; playerId: string; severity: string }> };
    expect(prof.rows.length).toBeGreaterThan(0);
    expect(prof.rows[0]?.playerId).toBe(prof.rows[0]?.customerId);
    expect(prof.rows.some((r) => r.customerId === 'ALERT_ACTIVE')).toBe(true);
    expect(prof.rows.some((r) => r.customerId === 'ALERT_ONLY')).toBe(false);

    // Drawer for a customer present ONLY in customerAuditById (not gsLive/ppm/f402)
    store.customerAuditById.set('CP_ONLY_88', {
      customerId: 'CP_ONLY_88',
      agent: 'AGX',
      tier: 'watch',
      auditScore: '12',
      rules: 'ring_cluster_member',
      reasons: 'Ring/cluster member',
    });
    const drawerRes = await handler(
      new Request('http://local/api/player/CP_ONLY_88', {
        headers: { 'x-api-key': 'secret-test-key' },
      }),
    );
    expect(drawerRes.status).toBe(200);
    const drawerJson = (await drawerRes.json()) as { customerAudit: { customerId: string } | null };
    expect(drawerJson.customerAudit?.customerId).toBe('CP_ONLY_88');

    const refRes = await handler(
      new Request('http://local/api/customers/refresh', {
        method: 'POST',
        headers: { 'x-api-key': 'secret-test-key' },
      }),
    );
    expect(refRes.status).toBe(200);
    expect(refreshCalls).toBe(1);

    const html = await (await handler(new Request('http://local/'))).text();
    expect(html).toContain('data-src="customers"');
    expect(html).toContain('Customer Audit');
  });

  test('/mcp f402 patterns uses patched customer_pattern_search and surfaces warnings', async () => {
    const { store } = await buildPopulatedStore();
    const seenArgs: Array<Record<string, unknown>> = [];
    const mockFetch = ((_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (body.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      if (body.method === 'initialize') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id ?? 1,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'bookdeskops-mcp', version: '1.2.3' },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      const name = body.params?.name ?? '';
      const args = body.params?.arguments ?? {};
      if (name === 'customer_pattern_search') {
        seenArgs.push(args);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id ?? 1,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      exists: true,
                      totalRows: 2470,
                      matchedCount: 1,
                      matched: [
                        {
                          customerId: 'AL1183',
                          styles: ['closing_line_sharp'],
                          clvBps: 136,
                          sharpAxisScore: 61,
                        },
                      ],
                      warnings: [
                        'customer-patterns snapshot is stale: ~6.9 days old — not current behavior.',
                      ],
                    }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      if (name === 'wager_query') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id ?? 1,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      matchedCount: 0,
                      matched: [],
                      warnings: ['Row content window ends at 2026-12-15 (before today 2026-12-22)'],
                    }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
      );
    }) as typeof fetch;

    const env = {
      MCP_BOOKDESKOPS_URL: 'https://mock-bookdeskops.local/mcp',
      MCP_BOOKDESKOPS_TOKEN: 'test-token',
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
    };

    const res = await handleMcpCommandAsync(
      'f402 patterns closing_line_sharp',
      {},
      { env, fetch: mockFetch, store },
    );
    expect(res.text).toContain('Customer Patterns Search');
    expect(res.text).toContain('AL1183');
    expect(res.text).toContain('Data warnings');
    expect(res.text).toContain('stale');
    expect(seenArgs[0]).toMatchObject({ style: 'closing_line_sharp', limit: 10 });

    const cbStyle = await handleMcpCommandAsync(
      'f402 patterns style=closing_line_sharp limit=5',
      {},
      { env, fetch: mockFetch },
    );
    expect(cbStyle.text).toContain('AL1183');

    const wag = await handleMcpCommandAsync('f402 wagers', {}, { env, fetch: mockFetch });
    expect(wag.text).toContain('Row content window ends at 2026-12-15');
  });

  test('refreshCustomerAuditFromMcp updates in-memory store and writes caches/outputs to isolated temp dirs only', async () => {
    const { store, outDir, cacheDir } = await buildPopulatedStore();
    store.customerAuditRows = [];
    store.customerAuditSummary = null;

    const mockFetch = ((_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        id?: number;
        method?: string;
        params?: { arguments?: { key?: string } };
      };
      if (body.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      if (body.method === 'initialize') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id ?? 1,
              result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      const key = body.params?.arguments?.key ?? '';
      const result =
        key === 'customer-patterns/latest.json'
          ? {
              found: true,
              uploaded: new Date().toISOString(),
              data: {
                generatedAt: new Date().toISOString(),
                windowDays: 30,
                rowCount: 1,
                rows: [
                  {
                    customerId: 'LIVE_CP_1',
                    agentId: 'NEWAG',
                    styles: ['closing_line_sharp'],
                    clvBps: 410,
                  },
                ],
              },
            }
          : { found: true, uploaded: new Date().toISOString(), data: { totals: { wagers: 77 } } };
      return Promise.resolve(
        new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id ?? 1,
            result: { content: [{ type: 'text', text: JSON.stringify(result) }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }) as typeof fetch;

    const env = {
      MCP_BOOKDESKOPS_URL: 'https://mock-bdo.local/mcp',
      MCP_BOOKDESKOPS_TOKEN: 'tok',
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
    };
    const report = await refreshCustomerAuditFromMcp(store, cacheDir, outDir, {
      env,
      fetch: mockFetch,
    });
    expect(report.summary.customerPatternsStale).toBe(false);
    expect(store.customerAuditById.has('LIVE_CP_1')).toBe(true);
    const readSummary = (s: AuditBotStore): CustomerAuditSummary | null => s.customerAuditSummary;
    const afterSummary = readSummary(store);
    expect(afterSummary).not.toBeNull();
    expect(afterSummary?.byRule.closing_line_sharp).toBe(1);
    expect(existsSync(join(cacheDir, 'customer-patterns.json'))).toBe(true);
    expect(existsSync(join(outDir, 'customer_audit.csv'))).toBe(true);

    // Reloading store from the isolated temp outDir picks up CSV + summary JSON from disk
    const reloaded = await loadAuditBotStore(outDir);
    expect(reloaded.customerAuditSummary?.totalCustomers).toBe(report.summary.totalCustomers);
    expect(reloaded.customerAuditById.has('LIVE_CP_1')).toBe(true);
  });
});
