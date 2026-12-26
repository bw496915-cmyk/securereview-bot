import { describe, expect, test } from 'bun:test';

import { loadTestStore } from '../test-support/test-store.ts';
import { routeBotCallback, routeBotMessage } from './audit-handlers.ts';
import {
  handleMcpCommandAsync,
  isMcpBotMessage,
  mcpErrorResponse,
  mcpStatusResponse,
  parseMcpBotArg,
  truncateMcpText,
} from './mcp-commands.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

const LIVE_ENV = { AUDIT_TOOLS_LIVE_NETWORK: '1', FANTASY402_ALLOW_LIVE: '1' };

type JsonRpcRequest = {
  id?: number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
};

interface FakeFetchOptions {
  tools?: unknown[];
  serverInfo?: Record<string, unknown> | null;
  toolResult?: (name: string, args: Record<string, unknown>) => unknown;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function asFetch(fn: FetchLike): typeof fetch {
  return fn as unknown as typeof fetch;
}

function rpcBody(init?: RequestInit): JsonRpcRequest {
  const raw = init?.body;
  return JSON.parse(typeof raw === 'string' ? raw : '{}') as JsonRpcRequest;
}

function makeRpcFetch(options: FakeFetchOptions = {}): typeof fetch {
  return asFetch((_input, init) => {
    const req = rpcBody(init);
    if (req.method === 'notifications/initialized') {
      return Promise.resolve(new Response('', { status: 202 }));
    }
    const send = (payload: unknown): Promise<Response> =>
      Promise.resolve(
        new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...(payload as object) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    if (req.method === 'initialize') {
      const result: Record<string, unknown> = {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
      };
      if (options.serverInfo !== null) result.serverInfo = options.serverInfo ?? { name: 'fake' };
      return send({ result });
    }
    if (req.method === 'tools/list') {
      const tools = options.tools ?? [
        { name: 'echo', description: 'Echo text from the fake MCP server' },
        { name: 'plain' },
      ];
      return send({ result: { tools } });
    }
    if (req.method === 'tools/call') {
      const name = req.params?.name ?? '';
      const args = req.params?.arguments ?? {};
      const result = options.toolResult
        ? options.toolResult(name, args)
        : { content: [{ type: 'text', text: 'called:' + name }] };
      if (result instanceof Response) return Promise.resolve(result);
      return send({ result });
    }
    return send({ error: { message: 'unexpected method ' + req.method } });
  });
}

function deepWikiFetch(toolResult?: FakeFetchOptions['toolResult']): typeof fetch {
  return makeRpcFetch({
    toolResult:
      toolResult ??
      ((name, args) => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({ result: name + ':' + JSON.stringify(args) }),
          },
        ],
      })),
  });
}

describe('MCP bot commands', () => {
  test('detects /mcp messages, parses args and truncates text', () => {
    expect(isMcpBotMessage('/mcp')).toBe(true);
    expect(isMcpBotMessage('  /mcp@securereview_bot ask owner/repo question  ')).toBe(true);
    expect(isMcpBotMessage('/mcpstatus')).toBe(false);
    expect(isMcpBotMessage('hello /mcp')).toBe(false);
    expect(parseMcpBotArg('/mcp ask owner/repo how does it work?')).toBe(
      'ask owner/repo how does it work?',
    );
    expect(parseMcpBotArg('   ')).toBe('');
    expect(truncateMcpText('  short  ')).toBe('short');
    const long = 'x'.repeat(80);
    const truncated = truncateMcpText(long, 40);
    expect(truncated).toContain('...[truncated]');
    expect(truncated.length).toBeLessThanOrEqual(40);
    expect(truncateMcpText('abcde', 2)).toContain('...[truncated]');
  });

  test('renders MCP status for ready, token-needed and misconfigured servers', () => {
    const status = mcpStatusResponse({
      MCP_SERVERS: JSON.stringify([{ id: 'broken' }]),
    });
    expect(status.parseMode).toBe('HTML');
    expect(status.text).toContain('MCP Integrations');
    expect(status.text).toContain('ready');
    expect(status.text).toContain('needs token');
    expect(status.text).toContain('misconfigured');
    expect(status.text).toContain('Missing or invalid url');
    expect(status.text).toContain('/mcp tools');
    expect(status.text).toContain('DeepWiki');
    expect(status.text).toContain('repo-qa');

    const noCapabilities = mcpStatusResponse({ MCP_SERVERS: 'not json' });
    expect(noCapabilities.text).toContain('MCP_SERVERS config');
  });

  test('handles status, help, admin guard and unknown actions', async () => {
    const denied = await handleMcpCommandAsync('status', { groupAdmin: false });
    expect(denied.text).toContain('Only Telegram group admins');

    const defaultStatus = await handleMcpCommandAsync('', {}, { env: LIVE_ENV });
    expect(defaultStatus.text).toContain('MCP Integrations');

    const help = await handleMcpCommandAsync('help', {}, { env: LIVE_ENV });
    expect(help.text).toContain('/mcp ask');

    const unknown = await handleMcpCommandAsync('badaction arg', {}, { env: LIVE_ENV });
    expect(unknown.text).toContain('Unknown');
    expect(unknown.text).toContain('badaction');
  });

  test('handles DeepWiki ask and wiki actions', async () => {
    const fetchImpl = deepWikiFetch();
    const ask = await handleMcpCommandAsync(
      'ask owner/repo how does auth work?',
      {},
      { env: LIVE_ENV, fetch: fetchImpl },
    );
    expect(ask.text).toContain('DeepWiki');
    expect(ask.text).toContain('ask_wiki_question');

    const askMissing = await handleMcpCommandAsync('ask owner/repo', {}, { env: LIVE_ENV });
    expect(askMissing.text).toContain('Usage:');
    const askEmpty = await handleMcpCommandAsync('ask', {}, { env: LIVE_ENV });
    expect(askEmpty.text).toContain('Usage:');

    const askError = await handleMcpCommandAsync('ask bad question', {}, { env: LIVE_ENV });
    expect(askError.text).toContain('MCP error');
    expect(askError.text).toContain('Invalid repository name');

    const wikiDefault = await handleMcpCommandAsync(
      'wiki owner/repo',
      {},
      { env: LIVE_ENV, fetch: fetchImpl },
    );
    expect(wikiDefault.text).toContain('structure');
    expect(wikiDefault.text).toContain('read_wiki_structure');

    const wikiContents = await handleMcpCommandAsync(
      'wiki owner/repo CONTENTS',
      {},
      { env: LIVE_ENV, fetch: fetchImpl },
    );
    expect(wikiContents.text).toContain('contents');
    expect(wikiContents.text).toContain('read_wiki_contents');

    const wikiMissing = await handleMcpCommandAsync('wiki', {}, { env: LIVE_ENV });
    expect(wikiMissing.text).toContain('Usage:');
    const wikiBadMode = await handleMcpCommandAsync('wiki owner/repo other', {}, { env: LIVE_ENV });
    expect(wikiBadMode.text).toContain('Usage:');

    const wikiError = await handleMcpCommandAsync('wiki bad', {}, { env: LIVE_ENV });
    expect(wikiError.text).toContain('MCP error');

    const askServerError = await handleMcpCommandAsync(
      'ask owner/repo question',
      {},
      {
        env: LIVE_ENV,
        fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))),
      },
    );
    expect(askServerError.text).toContain('MCP error');
    expect(askServerError.text).toContain('HTTP 500');
  });

  test('handles tools and call actions including errors', async () => {
    const fetchImpl = makeRpcFetch({
      tools: [
        { name: 'echo', description: 'Echo text' },
        { name: 'plain' },
        { name: 'long', description: 'd'.repeat(200) },
      ],
      toolResult: (name) => {
        if (name === 'fail')
          return { isError: true, content: [{ type: 'text', text: 'tool failed' }] };
        if (name === 'empty') return {};
        return { content: [{ type: 'text', text: 'called:' + name }] };
      },
    });

    const tools = await handleMcpCommandAsync(
      'tools deepwiki',
      {},
      { env: LIVE_ENV, fetch: fetchImpl },
    );
    expect(tools.text).toContain('MCP tools');
    expect(tools.text).toContain('echo');
    expect(tools.text).toContain('Echo text');
    expect(tools.text).toContain('plain');

    const toolsMissing = await handleMcpCommandAsync('tools', {}, { env: LIVE_ENV });
    expect(toolsMissing.text).toContain('Usage:');

    const toolsUnknown = await handleMcpCommandAsync('tools nope', {}, { env: LIVE_ENV });
    expect(toolsUnknown.text).toContain('Unknown MCP server');
    expect(toolsUnknown.text).toContain('deepwiki');

    const toolsUnavailable = await handleMcpCommandAsync(
      'tools deepwiki',
      {},
      { env: LIVE_ENV, fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))) },
    );
    expect(toolsUnavailable.text).toContain('MCP error');

    const call = await handleMcpCommandAsync(
      'call deepwiki echo {"a":1}',
      {},
      { env: LIVE_ENV, fetch: fetchImpl },
    );
    expect(call.text).toContain('MCP deepwiki');
    expect(call.text).toContain('called:echo');

    const callDefaultArgs = await handleMcpCommandAsync(
      'call deepwiki echo',
      {},
      { env: LIVE_ENV, fetch: fetchImpl },
    );
    expect(callDefaultArgs.text).toContain('called:echo');

    const callMissing = await handleMcpCommandAsync('call deepwiki', {}, { env: LIVE_ENV });
    expect(callMissing.text).toContain('Usage:');

    const callBadJson = await handleMcpCommandAsync(
      'call deepwiki echo {oops',
      {},
      { env: LIVE_ENV },
    );
    expect(callBadJson.text).toContain('Invalid JSON arguments');

    const callNotObject = await handleMcpCommandAsync(
      'call deepwiki echo []',
      {},
      { env: LIVE_ENV },
    );
    expect(callNotObject.text).toContain('JSON object');

    const callUnknown = await handleMcpCommandAsync('call nope echo', {}, { env: LIVE_ENV });
    expect(callUnknown.text).toContain('Unknown MCP server');

    const callToolError = await handleMcpCommandAsync(
      'call deepwiki fail',
      {},
      { env: LIVE_ENV, fetch: fetchImpl },
    );
    expect(callToolError.text).toContain('MCP tool error');
    expect(callToolError.text).toContain('deepwiki/fail');
    expect(callToolError.text).toContain('tool failed');

    const callEmpty = await handleMcpCommandAsync(
      'call deepwiki empty',
      {},
      { env: LIVE_ENV, fetch: fetchImpl },
    );
    expect(callEmpty.text).toContain('MCP deepwiki');

    const callError = await handleMcpCommandAsync(
      'call deepwiki echo',
      {},
      { env: LIVE_ENV, fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))) },
    );
    expect(callError.text).toContain('MCP error');
  });

  test('handles Cloudflare Docs and BookDeskOps f402 MCP actions', async () => {
    const docsFetch = makeRpcFetch({
      toolResult: () => ({
        content: [
          {
            type: 'text',
            text: '<result><url>https://developers.cloudflare.com/access/</url><title>Access</title><text>Use CF-Access-Client-Id</text></result>',
          },
        ],
      }),
    });
    const docs = await handleMcpCommandAsync(
      'docs access tokens',
      {},
      { env: LIVE_ENV, fetch: docsFetch },
    );
    expect(docs.text).toContain('Cloudflare Docs MCP');
    expect(docs.text).toContain('CF-Access-Client-Id');

    const docsEmpty = await handleMcpCommandAsync('docs', {}, { env: LIVE_ENV });
    expect(docsEmpty.text).toContain('Usage:');
    const docsFail = await handleMcpCommandAsync(
      'docs access',
      {},
      { env: LIVE_ENV, fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))) },
    );
    expect(docsFail.text).toContain('MCP error');

    const env = {
      BOOKDESKOPS_CF_ACCESS_CLIENT_ID: 'cid',
      BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET: 'sec',
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
    };
    const texts: Record<string, string> = {
      f402_pending_summary: JSON.stringify({
        rows: Array.from({ length: 12 }, (_, i) => ({
          id: i,
          totalCents: 12345,
          nested: { a: 1 },
          k3: {},
          k4: {},
          k5: {},
        })),
        counts: { total: 12 },
        note: null,
        ok: true,
        nested: { ignored: true },
      }),
      agent_lookup: JSON.stringify(
        Array.from({ length: 12 }, (_, i) => ({
          index: i,
          active: i % 2 === 0,
          extra: { nested: true },
        })),
      ),
      wager_query: JSON.stringify({
        results: [{ wager: 1 }, { wager: 2 }, { nested: { a: 1 }, extra: { b: 2 } }],
        customerId: 'C1',
      }),
      customer_pattern_search: JSON.stringify({
        matched: [{ customerId: 'A', styles: ['closing_line_sharp'] }],
        matchedCount: 1,
        warnings: ['stale snapshot', { code: 'W1' }],
      }),
      wager_describe: JSON.stringify({
        version: 3,
        schema: { a: 1 },
        freshness: { stale: true },
        warnings: ['historical window'],
      }),
      ops_freshness_summary: JSON.stringify({
        checkedAt: '2026-12-22T00:00:00Z',
        slaMinutes: 60,
        counts: { fresh: 1, stale: 2, missing: 1 },
        keys: [
          { key: 'live-wagers/latest.json', status: 'FRESH', ageMinutes: 2 },
          { key: 'customer-patterns/latest.json', status: 'STALE', ageMinutes: 30 },
          { key: 'grading/status.json', status: 'STALE' },
          { key: 'ppm-live-ticks/latest.json', status: 'MISSING' },
        ],
      }),
    };
    const f402Fetch = makeRpcFetch({
      toolResult: (name) => ({
        content: [{ type: 'text', text: texts[name] ?? '{}' }],
      }),
    });

    const pending = await handleMcpCommandAsync('f402 pending NFL', {}, { env, fetch: f402Fetch });
    expect(pending.text).toContain('F402 Pending Summary');
    expect(pending.text).toContain('$123');
    expect(pending.text).toContain('…and 2 more');

    const agents = await handleMcpCommandAsync('f402 agents rome', {}, { env, fetch: f402Fetch });
    expect(agents.text).toContain('Agent Lookup');
    expect(agents.text).toContain('…and 2 more');

    const wagers = await handleMcpCommandAsync(
      'f402 wagers customer=123',
      {},
      { env, fetch: f402Fetch },
    );
    expect(wagers.text).toContain('R2 Wager Query');
    expect(wagers.text).toContain('results');

    const patterns = await handleMcpCommandAsync(
      'f402 patterns closing_line_sharp',
      {},
      { env, fetch: f402Fetch },
    );
    expect(patterns.text).toContain('Data warnings');
    expect(patterns.text).toContain('stale snapshot');

    const describe = await handleMcpCommandAsync('f402 describe', {}, { env, fetch: f402Fetch });
    expect(describe.text).toContain('Wager Snapshots Schema');
    expect(describe.text).toContain('version');

    const primitiveFetch = makeRpcFetch({
      toolResult: () => ({ content: [{ type: 'text', text: JSON.stringify('plain result') }] }),
    });
    const primitive = await handleMcpCommandAsync(
      'f402 describe',
      {},
      { env, fetch: primitiveFetch },
    );
    expect(primitive.text).toContain('plain result');

    const freshness = await handleMcpCommandAsync('f402 freshness', {}, { env, fetch: f402Fetch });
    expect(freshness.text).toContain('30.0m');
    expect(freshness.text).toContain('n/a');

    const allFreshFetch = makeRpcFetch({
      toolResult: () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              keys: [{ key: 'live-wagers/latest.json', status: 'FRESH', ageMinutes: 1 }],
              counts: { fresh: 1, stale: 0, missing: 0 },
            }),
          },
        ],
      }),
    });
    const allFresh = await handleMcpCommandAsync(
      'f402 freshness',
      {},
      { env, fetch: allFreshFetch },
    );
    expect(allFresh.text).toContain('All checked R2 ops keys are within SLA');

    const badMode = await handleMcpCommandAsync('f402 nope', {}, { env, fetch: f402Fetch });
    expect(badMode.text).toContain('Usage:');

    const f402Error = await handleMcpCommandAsync(
      'f402 pending',
      {},
      { env, fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))) },
    );
    expect(f402Error.text).toContain('MCP error');
  });

  test('handles MCP audit findings, info/critical severities and failure paths', async () => {
    const inventory = {
      fetchedAt: '2026-12-22T00:00:00Z',
      source: 'test',
      zones: [{ id: 'z1', name: 'bookdeskops.com', status: 'active' }],
      dnsRecords: [],
      workerDomains: [],
      tunnels: [],
      accessApps: [
        {
          name: 'MCP Portal',
          domain: 'mcp-portal.bookdeskops.com',
          type: 'mcp_portal',
          aud: 'portal-aud',
          policies: [{ decision: 'allow' }],
        },
      ],
      pagesProjects: [],
    };
    const r2Keys = [
      { key: 'live-wagers/latest.json', status: 'STALE', ageMinutes: 5 },
      ...Array.from({ length: 12 }, (_, i) => ({
        key: `other-${i}/latest.json`,
        status: 'STALE',
        ageMinutes: 5 + i,
      })),
    ];
    const audit = await handleMcpCommandAsync(
      'audit',
      {},
      {
        env: LIVE_ENV,
        auditInventory: inventory,
        auditTargets: [{ host: 'dashboard.example.test' }],
        auditDnsLookup: () => Promise.resolve([{}]),
        r2Freshness: { keys: r2Keys },
        fetch: asFetch(() => Promise.resolve(Response.json({ ok: true }))),
      },
    );
    expect(audit.text).toContain('Live Cross-Domain &amp; Cloudflare Connection Audit');
    expect(audit.text).toContain('🔴');
    expect(audit.text).toContain('🟠');
    expect(audit.text).toContain('🟡');
    expect(audit.text).toContain('ℹ️');
    expect(audit.text).toContain('more. Tap Full Infra Card');

    const auditError = await handleMcpCommandAsync(
      'audit',
      {},
      {
        env: LIVE_ENV,
        auditInventory: null,
        r2Freshness: null,
        auditTargets: {
          [Symbol.iterator]() {
            throw new Error('audit exploded');
          },
        } as unknown as readonly { host: string; url?: string }[],
      },
    );
    expect(auditError.text).toContain('MCP error');
    expect(auditError.text).toContain('audit exploded');
  });

  test('formats error responses from Error and non-Error values', () => {
    expect(mcpErrorResponse(new Error('boom')).text).toContain('boom');
    expect(mcpErrorResponse('plain failure').text).toContain('plain failure');
    expect(mcpErrorResponse(new Error('x'.repeat(1200))).text.length).toBeLessThan(1500);
  });

  test('routes synchronous /mcp commands and callbacks with group admin guard', async () => {
    const store = await loadTestStore();
    const status = routeBotMessage('/mcp', store, {});
    expect(status.text).toContain('MCP Integrations');
    const denied = routeBotMessage('/mcp', store, { groupAdmin: false });
    expect(denied.text).toContain('Only Telegram group admins');
    const callback = routeBotCallback('cmd:mcp', store, {});
    expect(callback.text).toContain('MCP Integrations');
  });
});

describe('Mini App MCP endpoints', () => {
  test('returns MCP catalog and serves safe DeepWiki Q&A', async () => {
    const store = await loadTestStore();
    store.snapshotUpdatedAt = '2026-12-22T20:00:00.000Z';
    const fetchImpl = makeRpcFetch({
      toolResult: (name) => ({
        content: [{ type: 'text', text: JSON.stringify({ result: 'answer from ' + name }) }],
      }),
    });
    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      mcpEnv: {
        MCP_SERVERS: JSON.stringify([{ id: 'broken' }]),
        AUDIT_TOOLS_LIVE_NETWORK: '1',
      },
      mcpFetch: fetchImpl,
      mcpTimeoutMs: 2000,
    });

    const htmlRes = await handler(new Request('http://localhost/'));
    const html = await htmlRes.text();
    expect(html).toContain('MCP Integrations');
    expect(html).toContain('/api/mcp/ask');

    const catalogRes = await handler(new Request('http://localhost/api/mcp'));
    expect(catalogRes.status).toBe(200);
    const catalog = (await catalogRes.json()) as {
      updatedAt: string;
      servers: { id: string; status: string }[];
    };
    expect(catalog.updatedAt).toBeTruthy();
    expect(catalog.servers.map((s) => s.id)).toContain('deepwiki');
    expect(catalog.servers.find((s) => s.id === 'broken')?.status).toBe('misconfigured');

    const invalidBody = await handler(
      new Request('http://localhost/api/mcp/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not-json',
      }),
    );
    expect(invalidBody.status).toBe(400);

    const badRepo = await handler(
      new Request('http://localhost/api/mcp/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repo: 'not-a-repo', question: 'why?' }),
      }),
    );
    expect(badRepo.status).toBe(400);

    const missingQuestion = await handler(
      new Request('http://localhost/api/mcp/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repo: 'owner/repo', question: '   ' }),
      }),
    );
    expect(missingQuestion.status).toBe(400);

    const longQuestion = await handler(
      new Request('http://localhost/api/mcp/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repo: 'owner/repo', question: 'q'.repeat(2001) }),
      }),
    );
    expect(longQuestion.status).toBe(400);

    const okRes = await handler(
      new Request('http://localhost/api/mcp/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repo: ' owner/repo ', question: ' how does it work? ' }),
      }),
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      repo: string;
      question: string;
      answer: string;
      updatedAt: string;
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.repo).toBe('owner/repo');
    expect(okJson.question).toBe('how does it work?');
    expect(okJson.answer).toBe('answer from ask_wiki_question');
    expect(okJson.updatedAt).toBeTruthy();
  });

  test('returns 502 when DeepWiki fails from the Mini App', async () => {
    const store = await loadTestStore();
    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      mcpEnv: {},
      mcpFetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))),
    });
    const res = await handler(
      new Request('http://localhost/api/mcp/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repo: 'owner/repo', question: 'why?' }),
      }),
    );
    expect(res.status).toBe(502);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('Upstream request failed');
  });

  test('supports /mcp probe, cf, portal, and sportsdesk (gslive/r2/search) bot commands and extended Mini App MCP APIs', async () => {
    const mcpEnv = {
      SPORTSDESK_CF_ACCESS_CLIENT_ID: 'cid',
      SPORTSDESK_CF_ACCESS_CLIENT_SECRET: 'sec',
      CLOUDFLARE_API_TOKEN: 'cf-tok',
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
    };
    const rpcFetch = makeRpcFetch({
      tools: [
        { name: 'gslive_tally_summary', description: 'Read gsLive tally' },
        { name: 'r2_list_reports', description: 'List R2 keys' },
      ],
      toolResult: (name, args) => {
        if (name === 'search_cloudflare_documentation') {
          return {
            content: [
              {
                type: 'text',
                text: '<result><url>https://developers.cloudflare.com/access</url><title>Access Service Tokens</title><text>Use CF-Access-Client-Id headers.</text></result>',
              },
            ],
          };
        }
        if (name === 'portal_list_servers') {
          return {
            content: [{ type: 'text', text: 'Available MCP Servers:\n- desk (Desk) - enabled' }],
          };
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ tool: name, args, keys: ['a.json'] }) }],
        };
      },
    });

    const probeRes = await handleMcpCommandAsync(
      'probe sportsdesk',
      {},
      { env: mcpEnv, fetch: rpcFetch },
    );
    expect(probeRes.text).toContain('Live MCP Probe');
    expect(probeRes.text).toContain('bookdeskops');

    const cfRes = await handleMcpCommandAsync('cf status', {}, { env: mcpEnv, fetch: rpcFetch });
    expect(cfRes.text).toContain('Cloudflare MCP Stack Status');

    const portalRes = await handleMcpCommandAsync(
      'portal list',
      {},
      { env: mcpEnv, fetch: rpcFetch },
    );
    expect(portalRes.text).toContain('Cloudflare MCP Portal Upstreams');
    expect(portalRes.text).toContain('desk');

    const gsTallyRes = await handleMcpCommandAsync(
      'sportsdesk gslive',
      {},
      { env: mcpEnv, fetch: rpcFetch },
    );
    expect(gsTallyRes.text).toContain('gsLive Tally');

    const r2Res = await handleMcpCommandAsync(
      'sportsdeskmcp r2 f402',
      {},
      { env: mcpEnv, fetch: rpcFetch },
    );
    expect(r2Res.text).toContain('R2 Ops Reports Bucket');

    const store = await loadTestStore();
    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      mcpEnv,
      mcpFetch: rpcFetch,
    });

    const probed = await handler(new Request('http://localhost/api/mcp?probe=1'));
    expect(probed.status).toBe(200);
    const probedJson = (await probed.json()) as {
      probed: boolean;
      servers: Array<{ id: string; probe?: { ok: boolean; toolCount?: number } }>;
    };
    expect(probedJson.probed).toBe(true);
    expect(probedJson.servers.find((s) => s.id === 'bookdeskops')?.probe?.ok).toBe(true);

    const toolsRes = await handler(new Request('http://localhost/api/mcp/tools?server=sportsdesk'));
    expect(toolsRes.status).toBe(200);
    expect(((await toolsRes.json()) as { server: string; tools: unknown[] }).server).toBe(
      'bookdeskops',
    );

    const callRes = await handler(
      new Request('http://localhost/api/mcp/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          server: 'sportsdesk',
          tool: 'r2_list_reports',
          arguments: { prefix: 'f402' },
        }),
      }),
    );
    expect(callRes.status).toBe(200);
    expect(((await callRes.json()) as { ok: boolean; server: string }).server).toBe('bookdeskops');

    const docsRes = await handler(
      new Request('http://localhost/api/mcp/docs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'Access service token' }),
      }),
    );
    expect(docsRes.status).toBe(200);
    expect(((await docsRes.json()) as { chunks: Array<{ title: string }> }).chunks[0]?.title).toBe(
      'Access Service Tokens',
    );

    const sdRes = await handler(new Request('http://localhost/api/mcp/sportsdesk?op=gslive'));
    expect(sdRes.status).toBe(200);
    expect(((await sdRes.json()) as { tool: string }).tool).toBe('gslive_tally_summary');

    const portalApiRes = await handler(new Request('http://localhost/api/mcp/portal?op=list'));
    expect(portalApiRes.status).toBe(200);
    expect(((await portalApiRes.json()) as { servers: Array<{ id: string }> }).servers[0]?.id).toBe(
      'desk',
    );
  });
});
