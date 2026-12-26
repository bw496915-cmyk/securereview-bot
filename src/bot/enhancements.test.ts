import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildFantasy402Report } from '../audit/fantasy402.ts';
import { analyzeR2OpsFreshness, runCloudflareConnectionAudit } from '../mcp/cloudflare-audit.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import { routeBotMessage } from './audit-handlers.ts';
import { formatInfraConnectionAudit } from './format-fantasy402.ts';
import { handleMcpCommandAsync, mcpStatusResponse } from './mcp-commands.ts';
import { applyFantasy402Report } from './store.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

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

function mcpToolFetch(resultPayload: unknown): typeof fetch {
  return ((_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const raw = typeof init?.body === 'string' ? init.body : '{}';
    const req = JSON.parse(raw) as { id?: number; method?: string };
    if (req.method === 'notifications/initialized') {
      return Promise.resolve(new Response('', { status: 202 }));
    }
    const result =
      req.method === 'initialize'
        ? { protocolVersion: '2025-03-26', capabilities: { tools: {} } }
        : { content: [{ type: 'text', text: JSON.stringify(resultPayload) }] };
    return Promise.resolve(Response.json({ jsonrpc: '2.0', id: req.id, result }));
  }) as unknown as typeof fetch;
}

const slaFixture = {
  checkedAt: '2026-12-22T20:00:00.000Z',
  slaMinutes: 60,
  counts: { fresh: 1, stale: 2, missing: 1 },
  keys: [
    { key: 'live-wagers/latest.json', status: 'FRESH', ageMinutes: 3 },
    // Non-fresh keys placed at the END to verify they are not hidden by slicing the head.
    { key: 'customer-patterns/latest.json', status: 'STALE', ageMinutes: 9920 },
    { key: 'grading/status.json', status: 'STALE', ageMinutes: 11630 },
    { key: 'ppm-live-ticks/latest.json', status: 'MISSING' },
  ],
};

describe('R2 SLA integration and freshness visibility', () => {
  test('formatF402Freshness surfaces non-fresh keys before fresh ones with ages in days/hours', async () => {
    const fakeFetch = mcpToolFetch(slaFixture);
    const env = {
      BOOKDESKOPS_CF_ACCESS_CLIENT_ID: 'cid',
      BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET: 'sec',
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
    };
    const card = await handleMcpCommandAsync('f402 freshness', {}, { env, fetch: fakeFetch });
    expect(card.text).toContain('Non-fresh / missing keys (3)');
    expect(card.text).toContain('customer-patterns/latest.json');
    expect(card.text).toContain('ppm-live-ticks/latest.json');
    expect(card.text).toContain('~6.9d');
    expect(card.text.indexOf('customer-patterns/latest.json')).toBeLessThan(
      card.text.indexOf('Sample fresh keys'),
    );
    expect(
      card.replyMarkup?.inline_keyboard.some((row) =>
        row.some((b) => b.callback_data === 'mcp:audit'),
      ),
    ).toBe(true);

    const status = mcpStatusResponse({});
    expect(
      status.replyMarkup?.inline_keyboard.some((row) =>
        row.some((b) => b.callback_data === 'mcp:audit'),
      ),
    ).toBe(true);
    expect(
      status.replyMarkup?.inline_keyboard.some((row) =>
        row.some((b) => b.callback_data === 'mcp:f402 freshness'),
      ),
    ).toBe(true);
  });

  test('analyzeR2OpsFreshness classifies severities and runCloudflareConnectionAudit merges R2 findings', async () => {
    const r2Findings = analyzeR2OpsFreshness(slaFixture);
    expect(r2Findings).toHaveLength(3);
    const liveFinding = r2Findings.find((f) => f.domain === 'live-wagers/latest.json');
    expect(liveFinding).toBeUndefined(); // FRESH core key produces no finding

    const coreStale = analyzeR2OpsFreshness({
      keys: [{ key: 'live-wagers/latest.json', status: 'STALE', ageMinutes: 200 }],
    });
    expect(coreStale[0]?.severity).toBe('high');
    expect(coreStale[0]?.category).toBe('r2');

    const patFinding = r2Findings.find((f) => f.domain === 'customer-patterns/latest.json');
    expect(patFinding?.severity).toBe('medium');
    expect(patFinding?.recommendation).toContain('customer_pattern_search');

    const dir = await mkdtemp(join(tmpdir(), 'r2-audit-test-'));
    try {
      const report = await runCloudflareConnectionAudit({
        env: { AUDIT_TOOLS_LIVE_NETWORK: '1', FANTASY402_ALLOW_LIVE: '1' },
        targets: [],
        inventory: null,
        r2Freshness: slaFixture,
        cachedInventoryPath: join(dir, 'no-cache.json'),
      });
      expect(report.summary.r2SlaSummary).toEqual({ fresh: 1, stale: 2, missing: 1 });
      expect(report.summary.mediumCount).toBe(3);
      expect(report.findings.some((f) => f.category === 'r2')).toBe(true);

      const store = await loadTestStore();
      // Isolate outDir to temp so hermetic test reports never write into project reports/audit/latest.
      store.outDir = dir;
      store.connectionAudit = report;
      const card = formatInfraConnectionAudit(store);
      expect(card.text).toContain('R2 Ops SLA (bookdeskops MCP)');
      expect(card.text).toContain('customer-patterns/latest.json');

      // Hermetic /mcp audit with explicit null r2Freshness and zero targets
      const auditCmd = await handleMcpCommandAsync(
        'audit',
        {},
        {
          store,
          env: { AUDIT_TOOLS_LIVE_NETWORK: '1', FANTASY402_ALLOW_LIVE: '1' },
          r2Freshness: null,
          auditTargets: [],
          auditInventoryPath: join(dir, 'no-cache-2.json'),
        },
      );
      expect(auditCmd.text).toContain('Live Cross-Domain &amp; Cloudflare Connection Audit');
      expect(existsSync(join(dir, 'cloudflare_connection_audit.json'))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('runCloudflareConnectionAudit automatically calls bookdeskops MCP when r2Freshness omitted and server ready', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-auto-test-'));
    try {
      const fakeFetch = mcpToolFetch(slaFixture);
      const env = {
        BOOKDESKOPS_CF_ACCESS_CLIENT_ID: 'cid',
        BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET: 'sec',
        AUDIT_TOOLS_LIVE_NETWORK: '1',
        FANTASY402_ALLOW_LIVE: '1',
      };
      const report = await runCloudflareConnectionAudit({
        env,
        fetch: fakeFetch,
        targets: [],
        inventory: null,
        cachedInventoryPath: join(dir, 'missing.json'),
      });
      expect(report.summary.r2SlaSummary).toEqual({ fresh: 1, stale: 2, missing: 1 });
      expect(report.findings.filter((f) => f.category === 'r2')).toHaveLength(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Sibling sub-account handles & Mini App API key auth', () => {
  test('sibling sub-account stems are surfaced as context without merging exact overlap counts', async () => {
    const report = buildFantasy402Report(
      {
        version: 1,
        fetchedAt: '2026-12-22T20:00:00.000Z',
        sourceUrl: 'test',
        liveWagers: {
          wagers: [
            {
              wagerNumber: 1,
              customerId: 'ST117_1',
              agentLogin: 'AG1',
              amountWagered: 10000,
              writer: 'internet',
              legs: [],
            },
            {
              wagerNumber: 2,
              customerId: 'SOLO100',
              agentLogin: 'AG2',
              amountWagered: 5000,
              writer: 'internet',
              legs: [],
            },
          ],
          flags: [],
        },
        liveBets: null,
        kpis: null,
      },
      {
        gslivePlayers: new Map([['ST117_0', { severity: 'high' }]]),
        gsbuilderPlayers: new Map([['ST117_0', { severity: 'medium' }]]),
        gsliveAgents: new Set(['AG1']),
        gsbuilderAgents: new Set(['AG1']),
      },
    );
    const st = report.players.find((p) => p.playerId === 'ST117_1');
    expect(st?.siblingIds).toBe('ST117_0');
    expect(st?.inGsLive).toBe('false'); // exact identity is NOT merged with ST117_0
    const solo = report.players.find((p) => p.playerId === 'SOLO100');
    expect(solo?.siblingIds).toBe('');
    expect(report.summary.siblingLinkCustomers).toBe(1);
    expect(report.summary.overlapGsLive).toBe(0); // exact overlap unchanged by sibling context

    const store = await loadTestStore();
    applyFantasy402Report(store, report);
    const pCard = routeBotMessage('/player ST117_1', store);
    expect(pCard.text).toContain('Sibling sub-account handles');
    expect(pCard.text).toContain('ST117_0');
  });

  test('Mini App enforces API key on /api and /reports (header or api_key query), leaving shell HTML public', async () => {
    const store = await loadTestStore();
    const reportDir = await mkdtemp(join(tmpdir(), 'miniapp-key-reports-'));
    await mkdir(join(reportDir, 'fantasy402'), { recursive: true });
    await writeFile(join(reportDir, 'fantasy402', 'index.html'), '<html>fantasy402</html>');
    store.outDir = reportDir;
    let ran = 0;
    const key = 'unit-test-miniapp-key-98765';
    const handler = createMiniAppFetchHandler({
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => {
        ran += 1;
        return Promise.resolve();
      },
      apiKey: key,
    });

    expect((await handler(new Request('http://localhost/api/summary'))).status).toBe(401);
    expect((await handler(new Request('http://localhost/api/summary?api_key=' + key))).status).toBe(
      200,
    );
    expect(
      (
        await handler(
          new Request('http://localhost/api/summary', { headers: { 'x-api-key': key } }),
        )
      ).status,
    ).toBe(200);

    expect(
      (await handler(new Request('http://localhost/api/runaudit', { method: 'POST' }))).status,
    ).toBe(401);
    expect(ran).toBe(0);
    expect(
      (
        await handler(
          new Request('http://localhost/api/runaudit', {
            method: 'POST',
            headers: { 'x-api-key': key },
          }),
        )
      ).status,
    ).toBe(200);
    expect(ran).toBe(1);

    expect(
      (await handler(new Request('http://localhost/reports/fantasy402/index.html'))).status,
    ).toBe(401);
    expect(
      (await handler(new Request('http://localhost/reports/fantasy402/index.html?api_key=' + key)))
        .status,
    ).toBe(200);

    const htmlRes = await handler(new Request('http://localhost/'));
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("headers['x-api-key']");
    expect(html).toContain('rewriteReportLinks');
    // Client API helper checks r.ok / HTTP status before trusting the parsed body,
    // so a plain-text 500 never reaches r.json().
    expect(html).not.toContain('r.json()');
    const apiBody = html.slice(
      html.indexOf('async function api('),
      html.indexOf('async function api(') + 1400,
    );
    expect(apiBody).toContain('await r.text()');
    expect(apiBody.indexOf('await r.text()')).toBeLessThan(apiBody.indexOf('if (!r.ok)'));
    expect(html).toContain("api('/api/mcp/audit'");
    expect(html).toContain("api('/api/mcp/docs'");
    expect(html).toContain("api('/api/mcp/ask'");

    // Telegram web_app deep links carry api_key when miniAppApiKey is set in route context
    const start = routeBotMessage('/start', store, {
      miniAppUrl: 'https://abc.trycloudflare.com',
      miniAppApiKey: 'ctx-key-42',
    });
    const btnUrl = start.replyMarkup?.inline_keyboard[0]?.[0]?.web_app?.url ?? '';
    expect(btnUrl).toContain('api_key=ctx-key-42');
    const app = routeBotMessage('/app', store, {
      miniAppUrl: 'https://abc.trycloudflare.com',
      miniAppApiKey: 'ctx-key-42',
    });
    const f402Btn = app.replyMarkup?.inline_keyboard[0]?.find((b) =>
      b.text?.includes('Fantasy402'),
    );
    expect(f402Btn?.web_app?.url).toContain('domain=fantasy402');
    expect(f402Btn?.web_app?.url).toContain('api_key=ctx-key-42');
  });
});
