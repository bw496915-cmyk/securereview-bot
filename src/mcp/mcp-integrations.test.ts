import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LIVE_ENV = { AUDIT_TOOLS_LIVE_NETWORK: '1', FANTASY402_ALLOW_LIVE: '1' };

import { publishTarGzCas } from '../core/r2-cas-publish.ts';
import { readTlsServerName } from '../core/remote-url.ts';
import { lookupHostWithBunDns } from './bun-dns.ts';
import { runMcpCli } from './cli.ts';
import {
  callBookdeskOpsTool,
  callSportsDeskTool,
  executeCloudflareApi,
  executePortalCode,
  getBookdeskOpsGsLiveTally,
  listBookdeskOpsR2Reports,
  listMcpTools,
  listPortalServers,
  McpError,
  parseCloudflareDocsXml,
  parsePortalServersText,
  probeMcpServer,
  searchCloudflareApi,
  searchCloudflareDocs,
  searchPortalTools,
  togglePortalServer,
} from './client.ts';
import {
  analyzeCloudflareConnections,
  type CloudflareInventory,
  fetchCloudflareInventoryViaMcp,
  fetchCloudflareInventoryViaRest,
  loadCachedCloudflareInventory,
  lookupHostDirect,
  probeConnectionHost,
  type ProbeTarget,
  runCloudflareConnectionAudit,
  saveCachedCloudflareInventory,
  summarizeConnectionAudit,
} from './cloudflare-audit.ts';
import {
  checkManagerToolsSession,
  fetchManagerToolsJson,
  probeManagerToolsSession,
  signInManagerTools,
} from './manager-tools-session.ts';
import { findMcpServer, mcpStatusView, resolveMcpServers } from './registry.ts';

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const asFetch = (fn: FetchLike): typeof fetch => fn as unknown as typeof fetch;

const tempDirs: string[] = [];

afterEach(async () => {
  for (const d of tempDirs.splice(0)) {
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

function fixtureInventory(): CloudflareInventory {
  return {
    fetchedAt: '2026-12-22T00:00:00.000Z',
    source: 'test-fixture',
    accountId: 'acc1',
    zones: [
      { id: 'z1', name: 'bookdeskops.com', status: 'active' },
      { id: 'z2', name: 'misson-control.com', status: 'active' },
      { id: 'z3', name: 'factory-wager.com', status: 'active' },
    ],
    dnsRecords: [
      { zone: 'bookdeskops.com', type: 'AAAA', name: 'bookdeskops.com', content: '100::' },
      { zone: 'bookdeskops.com', type: 'AAAA', name: 'mcp.bookdeskops.com', content: '100::' },
      {
        zone: 'bookdeskops.com',
        type: 'CNAME',
        name: 'dashboard.bookdeskops.com',
        content: 'tun-a-1111.cfargotunnel.com',
      },
      {
        zone: 'bookdeskops.com',
        type: 'CNAME',
        name: 'dsh.bookdeskops.com',
        content: 'tun-down-2222.cfargotunnel.com',
      },
      {
        zone: 'bookdeskops.com',
        type: 'CNAME',
        name: 'desk-ws.bookdeskops.com',
        content: 'tun-sidecar-3333.cfargotunnel.com',
      },
      {
        zone: 'misson-control.com',
        type: 'CNAME',
        name: 'dashboards.misson-control.com',
        content: 'fantasy402-dashboards.pages.dev',
      },
      {
        zone: 'misson-control.com',
        type: 'CNAME',
        name: 'www.misson-control.com',
        content: 'miniapp.misson-control.com',
      },
    ],
    workerDomains: [{ hostname: 'mcp.bookdeskops.com', service: 'bookdeskops-mcp' }],
    tunnels: [
      {
        id: 'tun-a-1111',
        name: 'sportsdesk-dashboard',
        status: 'healthy',
        ingress: [{ hostname: 'dashboard.bookdeskops.com', service: 'http://127.0.0.1:4020' }],
      },
      {
        id: 'tun-vps-4444',
        name: 'sportsdesk-dashboard-vps',
        status: 'healthy',
        ingress: [
          {
            hostname: 'dashboard.bookdeskops.com',
            service: 'http://127.0.0.1:3387',
            audTag: ['wrong-aud-tag'],
            accessRequired: true,
          },
        ],
      },
      {
        id: 'tun-down-2222',
        name: 'dsh-web',
        status: 'down',
        ingress: [{ hostname: 'dsh.bookdeskops.com', service: 'http://127.0.0.1:3080' }],
      },
      {
        id: 'tun-sidecar-3333',
        name: 'desk-sidecar',
        status: 'healthy',
        ingress: [
          {
            hostname: 'desk-ws.bookdeskops.com',
            service: 'http://127.0.0.1:8091',
            audTag: ['good-aud-tag'],
            accessRequired: true,
          },
        ],
      },
      {
        id: 'tun-st-5555',
        name: 'st-production',
        status: 'healthy',
        ingress: [{ hostname: 'terminal.factory-wager.com', service: 'http://proxy:3000' }],
      },
    ],
    accessApps: [
      {
        name: 'Desk WS',
        domain: 'desk-ws.bookdeskops.com',
        type: 'self_hosted',
        aud: 'good-aud-tag',
        policies: [{ decision: 'allow' }],
      },
      {
        name: 'Ticker',
        domain: 'ticker.bookdeskops.com',
        type: 'self_hosted',
        aud: 'ticker-aud',
        policies: [{ decision: 'allow' }],
      },
      {
        name: 'MCP Portal',
        domain: 'mcp-portal.bookdeskops.com',
        type: 'mcp_portal',
        aud: 'portal-aud',
        policies: [{ decision: 'allow' }],
      },
      {
        name: 'Ops MCP',
        domain: 'mcp.bookdeskops.com',
        type: 'self_hosted',
        aud: 'mcp-aud',
        policies: [{ decision: 'allow' }, { decision: 'non_identity' }],
      },
    ],
    pagesProjects: [
      {
        name: 'bet-ticker-ui',
        subdomain: 'bet-ticker-ui.pages.dev',
        domains: ['bet-ticker-ui.pages.dev'],
      },
    ],
  };
}

describe('MCP registry Cloudflare Access & header env auth', () => {
  test('resolves BookDeskOps MCP via CF Access service token headers, bearer token or partial state', () => {
    const cfEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
      BOOKDESKOPS_CF_ACCESS_CLIENT_ID: 'cid',
      BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET: 'sec',
    };
    const withCf = findMcpServer('bookdeskops', cfEnv);
    expect(withCf?.status).toBe('ready');
    expect(withCf?.headers['CF-Access-Client-Id']).toBe('cid');
    expect(withCf?.headers['CF-Access-Client-Secret']).toBe('sec');
    expect(mcpStatusView(withCf!).authMethod).toBe('cf-access');

    const sharedCf = findMcpServer('bookdeskops-portal', {
      CF_ACCESS_CLIENT_ID: 'shared-id',
      CF_ACCESS_CLIENT_SECRET: 'shared-sec',
    });
    expect(sharedCf?.status).toBe('ready');
    expect(sharedCf?.headers['CF-Access-Client-Id']).toBe('shared-id');

    const partial = findMcpServer('bookdeskops', { BOOKDESKOPS_CF_ACCESS_CLIENT_ID: 'only-id' });
    expect(partial?.status).toBe('misconfigured');
    expect(partial?.statusDetail).toContain('Incomplete Cloudflare Access service token');

    const bearer = findMcpServer('bookdeskops', { MCP_BOOKDESKOPS_TOKEN: 'btok', ...cfEnv });
    expect(bearer?.status).toBe('ready');
    expect(bearer?.headers.Authorization).toBe('Bearer btok');
    expect(bearer?.headers['CF-Access-Client-Id']).toBeUndefined();
    expect(mcpStatusView(bearer!).authMethod).toBe('bearer');
  });

  test('supports custom MCP_SERVERS headerEnvs without putting secrets in config JSON', () => {
    const raw = JSON.stringify([
      {
        id: 'custom-access',
        url: 'https://custom.example.test/mcp',
        headerEnvs: { 'CF-Access-Client-Id': 'MY_CID', 'CF-Access-Client-Secret': 'MY_SECRET' },
      },
    ]);
    const readyServers = resolveMcpServers({ MCP_SERVERS: raw, MY_CID: 'a', MY_SECRET: 'b' });
    const custom = readyServers.find((s) => s.id === 'custom-access');
    expect(custom?.status).toBe('ready');
    expect(custom?.headers['CF-Access-Client-Id']).toBe('a');
    expect(custom?.headers['CF-Access-Client-Secret']).toBe('b');

    const missing = resolveMcpServers({ MCP_SERVERS: raw, MY_CID: 'a' }).find(
      (s) => s.id === 'custom-access',
    );
    expect(missing?.status).toBe('needs_token');
    expect(missing?.statusDetail).toContain('MY_SECRET');
  });

  test('detects Cloudflare Access HTML login pages as unauthorized instead of invalid JSON', async () => {
    const server = {
      id: 'test-cf-access',
      label: 'Test',
      description: '',
      transport: 'http' as const,
      url: 'https://mcp.example.test/mcp',
      headers: {},
      status: 'ready' as const,
      requiresToken: true,
      tokenEnvs: [],
      capabilities: [],
      source: 'custom' as const,
    };
    const loginFetch = asFetch(() =>
      Promise.resolve(
        new Response('<html><head><title>Sign in ・ Cloudflare Access</title></head></html>', {
          status: 200,
          headers: { 'content-type': 'text/html;charset=UTF-8' },
        }),
      ),
    );
    const probe = await probeMcpServer(server, { fetch: loginFetch, env: LIVE_ENV });
    expect(probe.ok).toBe(false);
    expect(probe.status).toBe('needs_token');
    expect(probe.error).toContain('Cloudflare Access');
  });

  test('flags invalid CF Access URL and explains CF Access / OAuth auth challenges', async () => {
    const badUrl = findMcpServer('bookdeskops', { MCP_BOOKDESKOPS_URL: 'not a url' });
    expect(badUrl?.status).toBe('misconfigured');
    expect(badUrl?.statusDetail).toContain('Invalid URL in MCP_BOOKDESKOPS_URL');

    const server = {
      id: 'test-auth',
      label: 'Test',
      description: '',
      transport: 'http' as const,
      url: 'https://mcp.example.test/mcp',
      headers: {},
      status: 'ready' as const,
      requiresToken: true,
      tokenEnvs: [],
      capabilities: [],
      source: 'custom' as const,
    };
    const cfAccessFetch = asFetch(() =>
      Promise.resolve(
        new Response('denied', {
          status: 401,
          headers: { 'www-authenticate': 'Cloudflare-Access' },
        }),
      ),
    );
    await expect(listMcpTools(server, { fetch: cfAccessFetch, env: LIVE_ENV })).rejects.toThrow(
      'blocked by Cloudflare Access',
    );
    const oauthFetch = asFetch(() =>
      Promise.resolve(
        new Response('denied', {
          status: 401,
          headers: { 'www-authenticate': 'Bearer realm="OAuth"' },
        }),
      ),
    );
    await expect(listMcpTools(server, { fetch: oauthFetch, env: LIVE_ENV })).rejects.toThrow(
      'OAuth/Bearer required',
    );
  });
});

describe('Cloudflare Docs MCP & connection audit', () => {
  test('parses Cloudflare Docs XML result blocks and searches via mocked SSE MCP server', async () => {
    const xml =
      '<result><url>https://developers.cloudflare.com/a/</url><title>Access &amp; Tokens</title><text>Use CF-Access-Client-Id</text></result>' +
      '<result><url>https://developers.cloudflare.com/b/</url><title>Tunnels</title><text>Tunnel ingress</text></result>';
    expect(parseCloudflareDocsXml(xml)).toHaveLength(2);
    expect(parseCloudflareDocsXml(xml)[0]?.title).toBe('Access & Tokens');

    const fakeFetch = asFetch((_input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        id?: number;
        method?: string;
      };
      if (body.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      const result =
        body.method === 'initialize'
          ? { protocolVersion: '2025-03-26', capabilities: { tools: {} } }
          : { content: [{ type: 'text', text: xml }] };
      return Promise.resolve(
        new Response(
          'event: message\ndata: ' +
            JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) +
            '\n\n',
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          },
        ),
      );
    });
    const chunks = await searchCloudflareDocs('access tokens', { fetch: fakeFetch, env: LIVE_ENV });
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.url).toBe('https://developers.cloudflare.com/a/');
  });

  test('covers Cloudflare Docs and BookDeskOps MCP fallback and error paths', async () => {
    const mcpTextFetch = (text: string, isError = false): typeof fetch =>
      asFetch((_input, init) => {
        const req = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          id?: number;
          method?: string;
        };
        if (req.method === 'notifications/initialized') {
          return Promise.resolve(new Response('', { status: 202 }));
        }
        const result =
          req.method === 'initialize'
            ? { protocolVersion: '2025-03-26', capabilities: { tools: {} } }
            : {
                content: [{ type: 'text', text }],
                ...(isError ? { isError: true } : {}),
              };
        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      });

    await expect(searchCloudflareDocs('   ', { env: LIVE_ENV })).rejects.toThrow(
      'Provide a search query',
    );
    await expect(
      searchCloudflareDocs('docs', { env: LIVE_ENV, fetch: mcpTextFetch('denied', true) }),
    ).rejects.toThrow('Cloudflare Docs search failed: denied');

    const rawArray = JSON.stringify([
      { url: 'https://example.test/a', title: 'A', text: 'Alpha' },
      { url: 'https://example.test/b' },
      42,
    ]);
    const jsonChunks = await searchCloudflareDocs('docs', {
      env: LIVE_ENV,
      fetch: mcpTextFetch(rawArray),
    });
    expect(jsonChunks).toHaveLength(2);
    expect(jsonChunks[1]).toEqual({
      url: 'https://example.test/b',
      title: '',
      text: rawArray,
    });

    const plainChunks = await searchCloudflareDocs('docs', {
      env: LIVE_ENV,
      fetch: mcpTextFetch('plain docs answer'),
    });
    expect(plainChunks).toEqual([{ url: '', title: 'Cloudflare Docs', text: 'plain docs answer' }]);

    const env = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
      BOOKDESKOPS_CF_ACCESS_CLIENT_ID: 'cid',
      BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET: 'sec',
    };
    await expect(
      callBookdeskOpsTool('ops_freshness_summary', {}, { env, fetch: mcpTextFetch('bad', true) }),
    ).rejects.toThrow('bookdeskops ops_freshness_summary failed: bad');
    expect(
      await callBookdeskOpsTool(
        'ops_freshness_summary',
        {},
        { env, fetch: mcpTextFetch('plain text') },
      ),
    ).toBe('plain text');
  });

  test('detects dangling CNAMEs, tunnel conflicts, unmatched audTags, missing DNS & open ops endpoints', () => {
    const findings = analyzeCloudflareConnections({
      inventory: fixtureInventory(),
      probes: [
        {
          host: 'dashboard.bookdeskops.com',
          url: 'https://dashboard.bookdeskops.com/',
          dnsOk: true,
          httpStatus: 200,
          cfAccess: false,
          authChallenge: false,
          latencyMs: 10,
        },
        {
          host: 'mcp.bookdeskops.com',
          url: 'https://mcp.bookdeskops.com/',
          dnsOk: true,
          httpStatus: 302,
          cfAccess: true,
          authChallenge: false,
          latencyMs: 5,
        },
        {
          host: 'mcp-portal.bookdeskops.com',
          url: 'https://mcp-portal.bookdeskops.com/mcp',
          dnsOk: true,
          httpStatus: 401,
          cfAccess: false,
          authChallenge: true,
          latencyMs: 5,
        },
        {
          host: 'ticker.bookdeskops.com',
          url: 'https://ticker.bookdeskops.com/',
          dnsOk: false,
          httpStatus: null,
          cfAccess: false,
          authChallenge: false,
          latencyMs: 2,
          error: 'ENOTFOUND',
        },
      ],
      corsOriginHosts: [],
    });

    const byKey = (cat: string, domain: string): (typeof findings)[number] | undefined =>
      findings.find((f) => f.category === cat && f.domain === domain);

    expect(
      findings.some(
        (f) =>
          f.category === 'access' &&
          f.domain === 'dashboard.bookdeskops.com' &&
          f.severity === 'critical' &&
          f.title.includes('without Cloudflare Access'),
      ),
    ).toBe(true);
    expect(byKey('tunnel', 'dashboard.bookdeskops.com')?.severity).toBe('high');
    expect(
      findings.some(
        (f) =>
          f.category === 'access' &&
          f.domain === 'dashboard.bookdeskops.com' &&
          f.title.includes('audTag'),
      ),
    ).toBe(true);

    // Matching audTag on desk-ws must NOT be flagged as mismatch
    expect(
      findings.some((f) => f.domain === 'desk-ws.bookdeskops.com' && f.title.includes('audTag')),
    ).toBe(false);

    expect(byKey('cname', 'dashboards.misson-control.com')?.title).toContain(
      'Dangling Pages CNAME',
    );
    expect(byKey('cname', 'www.misson-control.com')?.title).toContain('non-existent host');
    expect(byKey('tunnel', 'dsh.bookdeskops.com')?.title).toContain('down');
    expect(byKey('dns', 'ticker.bookdeskops.com')?.title).toBe(
      'Host "ticker.bookdeskops.com" has no DNS record',
    );
    expect(byKey('dns', 'terminal.factory-wager.com')).toBeDefined();

    // No duplicate DNS findings for CNAME/Tunnel root-caused hosts
    expect(byKey('dns', 'dashboards.misson-control.com')).toBeUndefined();
    // Healthy Access/OAuth protected probes produce no http error findings
    expect(byKey('http', 'mcp.bookdeskops.com')).toBeUndefined();
    expect(byKey('http', 'mcp-portal.bookdeskops.com')).toBeUndefined();
    // MCP Portal without service token policy gets an info finding; Ops MCP with non_identity does not
    expect(byKey('mcp', 'mcp-portal.bookdeskops.com')?.severity).toBe('info');
    expect(byKey('mcp', 'mcp.bookdeskops.com')).toBeUndefined();

    const summary = summarizeConnectionAudit(findings, [], fixtureInventory(), 12, 'test');
    expect(summary.criticalCount).toBe(1);
    expect(summary.inventorySource).toBe('test');
  });

  test('does not emit critical open-ops findings when Access inventory is missing or incomplete', () => {
    const opsProbe = {
      host: 'dashboard.bookdeskops.com',
      url: 'https://dashboard.bookdeskops.com/',
      dnsOk: true,
      httpStatus: 200,
      cfAccess: false,
      authChallenge: false,
      latencyMs: 10,
    };
    const noInventory = analyzeCloudflareConnections({
      inventory: null,
      probes: [opsProbe],
      corsOriginHosts: [],
    });
    expect(
      noInventory.some(
        (f) => f.id === 'open-ops-dashboard.bookdeskops.com' && f.severity === 'critical',
      ),
    ).toBe(false);

    const partialInventory = { ...fixtureInventory(), warnings: ['access/apps'] };
    const partial = analyzeCloudflareConnections({
      inventory: partialInventory,
      probes: [opsProbe],
      corsOriginHosts: [],
    });
    expect(
      partial.some(
        (f) => f.id === 'open-ops-dashboard.bookdeskops.com' && f.severity === 'critical',
      ),
    ).toBe(false);
  });

  test('probes loopback HTTP endpoints for 200, Access redirect, OAuth challenge and NXDOMAIN', async () => {
    const srv = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const p = new URL(req.url).pathname;
        if (p === '/login') {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/127.0.0.1',
            },
          });
        }
        if (p === '/oauth') {
          return new Response('{"error":"invalid_token"}', {
            status: 401,
            headers: { 'www-authenticate': 'Bearer realm="OAuth"' },
          });
        }
        return Response.json({ ok: true });
      },
    });
    try {
      const base = `http://127.0.0.1:${srv.port}`;
      const ok = await probeConnectionHost(
        { host: '127.0.0.1', url: base + '/ok' },
        { env: LIVE_ENV },
      );
      expect(ok.dnsOk).toBe(true);
      expect(ok.httpStatus).toBe(200);
      expect(ok.cfAccess).toBe(false);

      const login = await probeConnectionHost(
        { host: '127.0.0.1', url: base + '/login' },
        { env: LIVE_ENV },
      );
      expect(login.cfAccess).toBe(true);
      expect(login.httpStatus).toBe(302);

      const oauth = await probeConnectionHost(
        { host: '127.0.0.1', url: base + '/oauth' },
        { env: LIVE_ENV },
      );
      expect(oauth.authChallenge).toBe(true);
      expect(oauth.httpStatus).toBe(401);
    } finally {
      await srv.stop(true);
    }

    const nx = await probeConnectionHost(
      { host: `nxdomain-${Date.now()}.invalid` },
      { env: LIVE_ENV },
    );
    expect(nx.dnsOk).toBe(false);
  });

  test('resolves hosts through Effect BunDns and preserves IP-literal behavior', async () => {
    expect(await lookupHostWithBunDns('127.0.0.1')).toEqual(['127.0.0.1']);
    expect(await lookupHostWithBunDns('[::1]')).toEqual(['[::1]']);
    expect((await lookupHostWithBunDns('localhost')).length).toBeGreaterThan(0);
  });

  test('resolves hosts through native Bun.dns.lookup and preserves IP-literal behavior', async () => {
    expect(await lookupHostDirect('127.0.0.1')).toEqual(['127.0.0.1']);
    expect(await lookupHostDirect('[::1]')).toEqual(['[::1]']);
    expect((await lookupHostDirect('localhost')).length).toBeGreaterThan(0);
  });

  test('fetches Cloudflare inventory via REST and via Cloudflare MCP execute tool', async () => {
    const seenAuth: string[] = [];
    const restFetch = asFetch((input, init) => {
      seenAuth.push(new Headers(init?.headers).get('authorization') ?? '');
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      let result: unknown = [];
      if (url.includes('/zones?')) {
        result = [{ id: 'z1', name: 'bookdeskops.com', status: 'active' }];
      } else if (url.includes('/dns_records')) {
        result = [{ type: 'AAAA', name: 'mcp.bookdeskops.com', content: '100::', proxied: true }];
      } else if (url.includes('/workers/domains')) {
        result = [{ hostname: 'mcp.bookdeskops.com', service: 'bookdeskops-mcp' }];
      } else if (url.endsWith('/cfd_tunnel')) {
        result = [{ id: 't1', name: 'tun1', status: 'healthy' }];
      } else if (url.includes('/configurations')) {
        result = {
          config: {
            ingress: [
              {
                hostname: 'a.bookdeskops.com',
                service: 'http://localhost:1',
                originRequest: { access: { audTag: ['aud-1'], required: true } },
              },
            ],
          },
        };
      } else if (url.includes('/access/apps')) {
        result = [
          {
            id: 'app1',
            name: 'App',
            domain: 'a.bookdeskops.com',
            type: 'self_hosted',
            aud: 'aud-1',
            policies: [{ decision: 'allow' }],
          },
        ];
      } else if (url.includes('/pages/projects')) {
        result = [{ name: 'p1', subdomain: 'p1.pages.dev', domains: ['p1.pages.dev'] }];
      }
      return Promise.resolve(Response.json({ success: true, result }));
    });

    const inv = await fetchCloudflareInventoryViaRest({
      env: LIVE_ENV,
      token: 'cf-token',
      accountId: 'acc1',
      fetch: restFetch,
    });
    expect(inv.zones).toHaveLength(1);
    expect(inv.dnsRecords[0]?.name).toBe('mcp.bookdeskops.com');
    expect(inv.tunnels[0]?.ingress[0]?.audTag).toEqual(['aud-1']);
    expect(inv.tunnels[0]?.ingress[0]?.accessRequired).toBe(true);
    expect(inv.accessApps[0]?.policies[0]?.decision).toBe('allow');
    expect(inv.pagesProjects[0]?.name).toBe('p1');
    expect(seenAuth.every((h) => h === 'Bearer cf-token')).toBe(true);

    // Via Cloudflare MCP execute tool
    const mcpServerNames: Array<string | undefined> = [];
    const mcpFetch = asFetch((_input, init) => {
      mcpServerNames.push(readTlsServerName(init));
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: { code?: string } };
      };
      if (body.method === 'notifications/initialized')
        return Promise.resolve(new Response('', { status: 202 }));
      let result: unknown = {};
      if (body.method === 'initialize') {
        result = { protocolVersion: '2025-03-26', capabilities: { tools: {} } };
      } else if (body.method === 'tools/call') {
        expect(body.params?.name).toBe('execute');
        expect(body.params?.arguments?.code).toContain('cloudflare.request');
        result = { content: [{ type: 'text', text: JSON.stringify(inv) }] };
      }
      return Promise.resolve(Response.json({ jsonrpc: '2.0', id: body.id, result }));
    });
    const viaMcp = await fetchCloudflareInventoryViaMcp({
      env: { CLOUDFLARE_API_TOKEN: 'cf-token', AUDIT_TOOLS_LIVE_NETWORK: '1' },
      fetch: mcpFetch,
    });
    expect(viaMcp?.zones[0]?.name).toBe('bookdeskops.com');
    expect(mcpServerNames.length).toBeGreaterThan(0);
    expect(mcpServerNames.every((n) => n === 'mcp.cloudflare.com')).toBe(true);
    expect(await fetchCloudflareInventoryViaMcp({ env: LIVE_ENV })).toBeNull();
  });

  test('runCloudflareConnectionAudit works from cached inventory with explicit target overrides', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cf-inv-cache-test-'));
    tempDirs.push(dir);
    const cachePath = join(dir, 'cloudflare-inventory.json');
    const inv = fixtureInventory();
    await saveCachedCloudflareInventory(inv, cachePath);
    expect((await loadCachedCloudflareInventory(cachePath))?.zones.length).toBe(3);
    expect(await loadCachedCloudflareInventory(join(dir, 'missing.json'))).toBeNull();

    const report = await runCloudflareConnectionAudit({
      env: LIVE_ENV,
      targets: [],
      cachedInventoryPath: cachePath,
    });
    expect(report.summary.inventorySource).toContain('cached');
    expect(report.summary.hostsProbed).toBe(0);
    expect(report.findings.some((f) => f.category === 'cname')).toBe(true);
  });

  test('covers connection audit edge cases: missing tunnel, string audTag, probe failures and extra DNS', async () => {
    const inv = fixtureInventory();
    inv.zones.push({ id: 'z4', name: 'example.test', status: 'active' });
    inv.dnsRecords.push({
      zone: 'example.test',
      type: 'CNAME',
      name: 'ghost.example.test',
      content: 'dead.cfargotunnel.com',
    });
    inv.tunnels.push({
      id: 'tun-string-9999',
      name: 'string-aud',
      status: 'healthy',
      ingress: [
        {
          hostname: 'string-aud.example.test',
          service: 'http://127.0.0.1:9000',
          audTag: 'single-aud-tag',
          accessRequired: true,
        },
        {
          hostname: 'no-aud.example.test',
          service: 'http://127.0.0.1:9001',
          accessRequired: true,
        },
      ],
    });
    inv.accessApps.push({
      name: 'String Aud App',
      domain: 'string-aud.example.test',
      type: 'self_hosted',
      aud: 'single-aud-tag',
      policies: [{ decision: 'allow' }],
    });

    const findings = analyzeCloudflareConnections({
      inventory: inv,
      corsOriginHosts: [],
      extraMissingDnsHosts: ['extra.example.test'],
      probes: [
        {
          host: 'unknown.example.test',
          url: 'https://unknown.example.test/',
          dnsOk: false,
          httpStatus: null,
          cfAccess: false,
          authChallenge: false,
          latencyMs: 1,
          error: 'NXDOMAIN',
        },
        {
          host: 'broken.example.test',
          url: 'https://broken.example.test/',
          dnsOk: true,
          httpStatus: 503,
          cfAccess: false,
          authChallenge: false,
          latencyMs: 1,
        },
        {
          host: 'down.example.test',
          url: 'https://down.example.test/',
          dnsOk: true,
          httpStatus: null,
          cfAccess: false,
          authChallenge: false,
          latencyMs: 1,
          error: 'ECONNREFUSED',
        },
      ],
    });
    expect(findings.some((f) => f.id === 'missing-tunnel-ghost.example.test')).toBe(true);
    expect(
      findings.some((f) => f.title.includes('Host "extra.example.test" has no DNS record')),
    ).toBe(true);
    expect(findings.some((f) => f.id === 'aud-mismatch-string-aud-string-aud.example.test')).toBe(
      false,
    );
    expect(findings.some((f) => f.id === 'probe-dns-unknown.example.test')).toBe(true);
    expect(findings.some((f) => f.id === 'probe-5xx-broken.example.test')).toBe(true);
    expect(findings.some((f) => f.id === 'probe-unreachable-down.example.test')).toBe(true);

    let posted = false;
    const okFetch = asFetch((_input, init) => {
      if (init?.method === 'POST') {
        posted = true;
        expect(typeof init.body === 'string' ? init.body : '').toContain('"initialize"');
      }
      return Promise.resolve(Response.json({ ok: true }));
    });
    const mcpProbe = await probeConnectionHost(
      { host: 'mcp.example.test', url: 'https://mcp.example.test/mcp' },
      { fetch: okFetch, dnsLookup: () => Promise.resolve([{}]), env: LIVE_ENV },
    );
    expect(posted).toBe(true);
    expect(mcpProbe.httpStatus).toBe(200);

    const throwFetch = asFetch(() => Promise.reject(new Error('socket hang up')));
    const failedProbe = await probeConnectionHost(
      { host: 'fail.example.test' },
      { fetch: throwFetch, dnsLookup: () => Promise.resolve([{}]), env: LIVE_ENV },
    );
    expect(failedProbe.httpStatus).toBeNull();
    expect(failedProbe.error).toBe('socket hang up');

    const nonErrorString: unknown = 'plain-fetch-failure';
    const nonErrorReason = nonErrorString as Error;
    const stringThrowFetch = asFetch(() => Promise.reject(nonErrorReason));
    const stringFailedProbe = await probeConnectionHost(
      { host: 'fail2.example.test' },
      { fetch: stringThrowFetch, dnsLookup: () => Promise.resolve([{}]), env: LIVE_ENV },
    );
    expect(stringFailedProbe.error).toBe('plain-fetch-failure');

    let dnsCalled = false;
    let fetchCalled = false;
    const guardDns = () => {
      dnsCalled = true;
      return Promise.resolve([{}]);
    };
    const guardFetch = asFetch(() => {
      fetchCalled = true;
      return Promise.resolve(Response.json({ ok: true }));
    });
    for (const pausedHost of [
      'fantasy402.com',
      'fantasy402.net',
      'dashboard.bookdeskops.com',
      'ticker.bookdeskops.com',
      'terminal.factory-wager.com',
    ]) {
      const pausedProbe = await probeConnectionHost(
        { host: pausedHost },
        { env: { AUDIT_TOOLS_LIVE_NETWORK: '1' }, dnsLookup: guardDns, fetch: guardFetch },
      );
      expect(pausedProbe.error).toContain('[PAUSED]');
      expect(pausedProbe.httpStatus).toBeNull();
    }
    expect(dnsCalled).toBe(false);
    expect(fetchCalled).toBe(false);
  });

  test('covers Cloudflare REST/MCP edge cases and inventory cache failures', async () => {
    const fetchError = await fetchCloudflareInventoryViaMcp({
      env: { CLOUDFLARE_API_TOKEN: 'cf-token' },
      fetch: asFetch(() => Promise.reject(new Error('offline'))),
    });
    expect(fetchError).toBeNull();

    const errorResultFetch = asFetch((_input, init) => {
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
          : { isError: true, content: [{ type: 'text', text: 'nope' }] };
      return Promise.resolve(Response.json({ jsonrpc: '2.0', id: req.id, result }));
    });
    expect(
      await fetchCloudflareInventoryViaMcp({
        env: { CLOUDFLARE_API_TOKEN: 'cf-token' },
        fetch: errorResultFetch,
      }),
    ).toBeNull();

    const sparseFetch = asFetch((input) => {
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      let result: unknown = [];
      if (url.includes('/zones?')) {
        result = [{ id: 1, name: 'example.test', status: 'active' }];
      } else if (url.includes('/dns_records')) {
        result = [{ type: 'CNAME', name: 'a.example.test', content: 'b.example.test' }];
      } else if (url.includes('/workers/domains')) {
        result = [{}];
      } else if (url.endsWith('/cfd_tunnel')) {
        result = [{ id: 't1', name: 't1', status: 'healthy' }];
      } else if (url.includes('/configurations')) {
        result = {
          config: {
            ingress: [
              {
                hostname: 'a.example.test',
                service: 123,
                originRequest: { access: { audTag: 'aud-str', required: true } },
              },
              { hostname: 'b.example.test', service: 'http://127.0.0.1:9' },
            ],
          },
        };
      } else if (url.includes('/access/apps')) {
        result = [
          { id: 'a1', name: 'A', domain: 'a.example.test', type: 'self_hosted', aud: 'aud-str' },
        ];
      } else if (url.includes('/pages/projects')) {
        result = [{ name: 'p1' }];
      }
      return Promise.resolve(Response.json({ success: true, result }));
    });
    const sparse = await fetchCloudflareInventoryViaRest({
      env: LIVE_ENV,
      token: 'tok',
      accountId: 'acc',
      fetch: sparseFetch,
    });
    expect(sparse.zones[0]?.id).toBe('1');
    expect(sparse.tunnels[0]?.ingress[0]?.audTag).toBe('aud-str');
    expect(sparse.tunnels[0]?.ingress[1]?.accessRequired).toBe(false);
    expect(sparse.accessApps[0]?.policies).toEqual([]);

    const failedRest = asFetch(() => Promise.resolve(new Response('{}', { status: 500 })));
    await expect(
      fetchCloudflareInventoryViaRest({
        token: 'tok',
        accountId: 'acc',
        fetch: failedRest,
        env: LIVE_ENV,
      }),
    ).rejects.toThrow('Cloudflare API /zones failed (HTTP 500)');

    let dnsCalls = 0;
    const rateLimitedRest = asFetch((input, init) => {
      expect(readTlsServerName(init)).toBe('api.cloudflare.com');
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      if (url.includes('/dns_records')) dnsCalls += 1;
      if (url.includes('/workers/domains')) {
        return Promise.resolve(
          new Response('rate limited', { status: 429, headers: { 'retry-after': '12' } }),
        );
      }
      if (url.includes('/zones')) {
        return Promise.resolve(
          Response.json({
            success: true,
            result: [{ id: 'z1', name: 'x.test', status: 'active' }],
          }),
        );
      }
      return Promise.resolve(Response.json({ success: true, result: [] }));
    });
    await expect(
      fetchCloudflareInventoryViaRest({
        token: 'tok',
        accountId: 'acc',
        fetch: rateLimitedRest,
        env: LIVE_ENV,
      }),
    ).rejects.toThrow(/HTTP 429.*Retry-After: 12s/);
    expect(dnsCalls).toBe(0);

    // Sibling in-flight REST requests are aborted via shared AbortSignal on 429.
    const cfSiblingSignals: AbortSignal[] = [];
    const cfAbortFetch = asFetch((input, init) => {
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      if (url.includes('/workers/domains')) {
        return new Promise<Response>((resolve) => {
          queueMicrotask(() =>
            resolve(new Response('limit', { status: 429, headers: { 'retry-after': '15' } })),
          );
        });
      }
      const sig = init?.signal;
      if (sig) {
        cfSiblingSignals.push(sig);
        return new Promise<Response>((_resolve, reject) => {
          sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          });
        });
      }
      return Promise.resolve(Response.json({ success: true, result: [] }));
    });
    await expect(
      fetchCloudflareInventoryViaRest({
        token: 'tok',
        accountId: 'acc',
        fetch: cfAbortFetch,
        env: LIVE_ENV,
      }),
    ).rejects.toThrow(/HTTP 429.*Retry-After: 15s/);
    expect(cfSiblingSignals.length).toBeGreaterThanOrEqual(3);
    expect(cfSiblingSignals.every((s) => s.aborted)).toBe(true);

    // analyzeCloudflareConnections flags HTTP 429 probes as high severity.
    const rateFindings = analyzeCloudflareConnections({
      probes: [
        {
          host: 'dashboard.bookdeskops.com',
          url: 'https://dashboard.bookdeskops.com/',
          dnsOk: true,
          httpStatus: 429,
          cfAccess: false,
          authChallenge: false,
          rateLimited: true,
          latencyMs: 12,
        },
      ],
    });
    expect(
      rateFindings.some(
        (f) => f.id === 'probe-rate-limited-dashboard.bookdeskops.com' && f.severity === 'high',
      ),
    ).toBe(true);

    const dir = await mkdtemp(join(tmpdir(), 'cf-inv-bad-'));
    tempDirs.push(dir);
    const badPath = join(dir, 'bad.json');
    await Bun.write(badPath, '{not json');
    expect(await loadCachedCloudflareInventory(badPath)).toBeNull();
  });

  test('runs inventory acquisition paths and R2 summaries without external network', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cf-audit-paths-'));
    tempDirs.push(dir);
    const inv = fixtureInventory();

    const mcpInventoryFetch = asFetch((_input, init) => {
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
          : { content: [{ type: 'text', text: JSON.stringify(inv) }] };
      return Promise.resolve(Response.json({ jsonrpc: '2.0', id: req.id, result }));
    });
    const mcpCache = join(dir, 'mcp-cache.json');
    const viaMcp = await runCloudflareConnectionAudit({
      env: {
        CLOUDFLARE_API_TOKEN: 'cf-token',
        CLOUDFLARE_ACCOUNT_ID: 'acc1',
        AUDIT_TOOLS_LIVE_NETWORK: '1',
      },
      fetch: mcpInventoryFetch,
      targets: [],
      cachedInventoryPath: mcpCache,
      r2Freshness: null,
    });
    expect(viaMcp.summary.inventorySource).toBe('cloudflare-mcp');
    expect((await loadCachedCloudflareInventory(mcpCache))?.source).toBe('test-fixture');

    const restFetch = asFetch((input, init) => {
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      if (url.includes('mcp.cloudflare.com')) {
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
            : { isError: true, content: [{ type: 'text', text: 'unavailable' }] };
        return Promise.resolve(Response.json({ jsonrpc: '2.0', id: req.id, result }));
      }
      let result: unknown = [];
      if (url.includes('/zones?'))
        result = [{ id: 'z1', name: 'bookdeskops.com', status: 'active' }];
      else if (url.includes('/dns_records')) result = [];
      else if (url.includes('/workers/domains')) result = [];
      else if (url.endsWith('/cfd_tunnel')) result = [];
      else if (url.includes('/access/apps')) result = [];
      else if (url.includes('/pages/projects')) result = [];
      return Promise.resolve(Response.json({ success: true, result }));
    });
    const restCache = join(dir, 'rest-cache.json');
    const viaRest = await runCloudflareConnectionAudit({
      env: {
        CLOUDFLARE_API_TOKEN: 'cf-token',
        CLOUDFLARE_ACCOUNT_ID: 'acc1',
        AUDIT_TOOLS_LIVE_NETWORK: '1',
      },
      fetch: restFetch,
      targets: [],
      cachedInventoryPath: restCache,
      r2Freshness: null,
    });
    expect(viaRest.summary.inventorySource).toBe('cloudflare-api');
    expect((await loadCachedCloudflareInventory(restCache))?.source).toBe('cloudflare-api');

    const failingRestFetch = asFetch((input, init) => {
      const url =
        input instanceof URL ? input.toString() : input instanceof Request ? input.url : input;
      if (url.includes('mcp.cloudflare.com')) {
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
            : { isError: true };
        return Promise.resolve(Response.json({ jsonrpc: '2.0', id: req.id, result }));
      }
      return Promise.resolve(new Response('{}', { status: 500 }));
    });
    const failedCache = join(dir, 'missing-cache.json');
    const restFailure = await runCloudflareConnectionAudit({
      env: {
        CLOUDFLARE_API_TOKEN: 'cf-token',
        CLOUDFLARE_ACCOUNT_ID: 'acc1',
        AUDIT_TOOLS_LIVE_NETWORK: '1',
      },
      fetch: failingRestFetch,
      targets: [],
      cachedInventoryPath: failedCache,
      r2Freshness: null,
    });
    expect(restFailure.summary.inventorySource).toBe('probes-only');
    expect(await loadCachedCloudflareInventory(failedCache)).toBeNull();

    // Auto-expanded CNAME targets with mocked DNS and probes.
    const expanded = await runCloudflareConnectionAudit({
      env: LIVE_ENV,
      inventory: inv,
      fetch: asFetch(() => Promise.resolve(Response.json({ ok: true }))),
      dnsLookup: () => Promise.resolve([]),
      r2Freshness: null,
      cachedInventoryPath: failedCache,
    });
    expect(expanded.hostProbes.some((p) => p.host === 'dashboards.misson-control.com')).toBe(true);

    // R2 auto lookup failure is swallowed and key-only summaries are counted.
    const r2Failure = await runCloudflareConnectionAudit({
      env: {
        AUDIT_TOOLS_LIVE_NETWORK: '1',
        FANTASY402_ALLOW_LIVE: '1',
        BOOKDESKOPS_CF_ACCESS_CLIENT_ID: 'cid',
        BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET: 'sec',
      },
      fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))),
      targets: [],
      inventory: null,
      cachedInventoryPath: failedCache,
    });
    expect(r2Failure.summary.r2SlaSummary).toBeUndefined();

    const keyOnly = await runCloudflareConnectionAudit({
      env: LIVE_ENV,
      targets: [],
      inventory: null,
      cachedInventoryPath: failedCache,
      r2Freshness: {
        keys: [
          { key: 'live-wagers/latest.json', status: 'MISSING' },
          { key: 'customer-patterns/latest.json', status: 'STALE' },
          { key: 'grading/status.json', status: 'STALE', ageMinutes: 5 },
        ],
      },
    });
    expect(keyOnly.summary.r2SlaSummary).toEqual({ fresh: 0, stale: 2, missing: 1 });
  });

  test('runs MCP CLI docs and audit commands including JSON, findings and failures', async () => {
    const capture = (): {
      out: string[];
      err: string[];
      io: { out: (l: string) => void; err: (l: string) => void };
    } => {
      const out: string[] = [];
      const err: string[] = [];
      return {
        out,
        err,
        io: {
          out: (line: string) => out.push(line),
          err: (line: string) => err.push(line),
        },
      };
    };
    const mcpTextFetch = (text: string): typeof fetch =>
      asFetch((_input, init) => {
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
            : {
                content: [
                  {
                    type: 'text',
                    text,
                  },
                ],
              };
        return Promise.resolve(Response.json({ jsonrpc: '2.0', id: req.id, result }));
      });

    const docsMissing = capture();
    expect(await runMcpCli(['docs'], { ...docsMissing.io, env: LIVE_ENV })).toBe(1);
    expect(docsMissing.err.join('\n')).toContain('Usage: bun mcp-cli.ts docs <query>');

    const docsOk = capture();
    expect(
      await runMcpCli(['docs', 'access', 'tokens'], {
        ...docsOk.io,
        env: LIVE_ENV,
        fetch: mcpTextFetch(
          '<result><url>https://developers.cloudflare.com/access/</url><title>Access</title><text>Use CF-Access-Client-Id</text></result>',
        ),
      }),
    ).toBe(0);
    expect(docsOk.out.join('\n')).toContain('Access');
    expect(docsOk.out.join('\n')).toContain('CF-Access-Client-Id');

    const docsFail = capture();
    expect(
      await runMcpCli(['docs', 'access'], {
        ...docsFail.io,
        env: LIVE_ENV,
        fetch: asFetch(() => Promise.resolve(new Response('', { status: 500 }))),
      }),
    ).toBe(1);
    expect(docsFail.err.join('\n')).toContain('HTTP 500');

    const dir = await mkdtemp(join(tmpdir(), 'mcp-cli-audit-'));
    tempDirs.push(dir);
    const auditJson = capture();
    expect(
      await runMcpCli(['audit', '--json'], {
        ...auditJson.io,
        env: LIVE_ENV,
        auditTargets: [],
        auditInventory: null,
        auditInventoryPath: join(dir, 'missing.json'),
        auditR2Freshness: null,
      }),
    ).toBe(0);
    const parsed = JSON.parse(auditJson.out[0] ?? '') as { summary: { inventorySource: string } };
    expect(parsed.summary.inventorySource).toBe('none');

    const auditText = capture();
    expect(
      await runMcpCli(['audit'], {
        ...auditText.io,
        env: LIVE_ENV,
        auditTargets: [{ host: 'dashboard.example.test' }],
        auditInventory: fixtureInventory(),
        auditInventoryPath: join(dir, 'missing.json'),
        auditR2Freshness: {
          keys: [
            { key: 'live-wagers/latest.json', status: 'STALE', ageMinutes: 5 },
            { key: 'customer-patterns/latest.json', status: 'STALE' },
          ],
        },
        auditDnsLookup: () => Promise.resolve([{}]),
        fetch: asFetch(() => Promise.resolve(Response.json({ ok: true }))),
      }),
    ).toBe(2);
    expect(auditText.out.join('\n')).toContain('Connection audit');
    expect(auditText.out.join('\n')).toContain('[CRITICAL] dashboard.example.test');

    const auditFail = capture();
    expect(
      await runMcpCli(['audit'], {
        ...auditFail.io,
        env: LIVE_ENV,
        auditInventory: null,
        auditInventoryPath: join(dir, 'missing.json'),
        auditR2Freshness: null,
        auditTargets: {
          [Symbol.iterator]() {
            throw new Error('bad targets');
          },
        } as unknown as readonly ProbeTarget[],
      }),
    ).toBe(1);
    expect(auditFail.err.join('\n')).toContain('bad targets');
  });

  test('resolves sportsdesk/cf/portal aliases, retries transient 503, recovers expired 404 session, and wraps CF/Portal/SportsDesk tools', async () => {
    const aliasEnv = {
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
      SPORTSDESK_CF_ACCESS_CLIENT_ID: 'sd-id',
      SPORTSDESK_CF_ACCESS_CLIENT_SECRET: 'sd-sec',
      CF_API_TOKEN: 'cf-tok',
      CLOUDFLARE_ACCOUNT_ID: 'acct-123',
    };
    expect(findMcpServer('sportsdeskmcp', aliasEnv)?.id).toBe('bookdeskops');
    expect(findMcpServer('sportsdesk', aliasEnv)?.headers['CF-Access-Client-Id']).toBe('sd-id');
    expect(findMcpServer('portal', aliasEnv)?.id).toBe('bookdeskops-portal');
    expect(findMcpServer('cf', aliasEnv)?.id).toBe('cloudflare');
    expect(findMcpServer('cf', aliasEnv)?.headers.Authorization).toBe('Bearer cf-tok');
    expect(findMcpServer('cf-docs', aliasEnv)?.id).toBe('cloudflare-docs');
    expect(callSportsDeskTool).toBe(callBookdeskOpsTool);

    // Transient 503 retry + expired 404 session auto-reinitialize
    let initCount = 0;
    let callAttempts = 0;
    const resilientFetch = asFetch((_url, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (body.method === 'initialize') {
        initCount += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: {},
                serverInfo: { name: 'ops' },
              },
            }),
            {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'mcp-session-id': 'sess-' + String(initCount),
              },
            },
          ),
        );
      }
      if (body.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      if (body.method === 'tools/call') {
        callAttempts += 1;
        if (callAttempts === 1) {
          return Promise.resolve(new Response('unavailable', { status: 503 }));
        }
        if (callAttempts === 2) {
          return Promise.resolve(new Response('session expired', { status: 404 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      ok: true,
                      tool: body.params?.name,
                      args: body.params?.arguments,
                    }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response('bad', { status: 400 }));
    });

    const tally = (await getBookdeskOpsGsLiveTally(true, {
      env: { ...aliasEnv, AUDIT_TOOLS_LIVE_NETWORK: '1', FANTASY402_ALLOW_LIVE: '1' },
      fetch: resilientFetch,
    })) as { ok: boolean; tool: string };
    expect(tally.ok).toBe(true);
    expect(tally.tool).toBe('gslive_tally_summary');
    expect(initCount).toBe(2);
    expect(callAttempts).toBe(3);

    // Portal parser + Cloudflare & Portal Code Mode helpers
    const parsedServers = parsePortalServersText(
      'Available MCP Servers:\n- desk-mcp (BookDeskOps Desk) - enabled\n- graph-search - disabled\n',
    );
    expect(parsedServers).toHaveLength(2);
    expect(parsedServers[0]?.enabled).toBe(true);
    expect(parsedServers[1]?.enabled).toBe(false);

    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const echoFetch = asFetch((_url, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (body.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      if (body.method === 'initialize') {
        return Promise.resolve(
          Response.json({
            jsonrpc: '2.0',
            id: body.id,
            result: { protocolVersion: '2025-03-26', capabilities: {} },
          }),
        );
      }
      if (body.method === 'tools/call') {
        const name = body.params?.name ?? '';
        const args = body.params?.arguments ?? {};
        calls.push({ name, args });
        const payload =
          name === 'portal_list_servers'
            ? 'Available MCP Servers:\n- desk (Desk MCP) - enabled'
            : JSON.stringify({ echoed: name, args });
        return Promise.resolve(
          Response.json({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: payload }] },
          }),
        );
      }
      return Promise.resolve(new Response('bad', { status: 400 }));
    });

    await listBookdeskOpsR2Reports({ prefix: 'f402-' }, { env: aliasEnv, fetch: echoFetch });
    await searchCloudflareApi('async () => []', { env: aliasEnv, fetch: echoFetch });
    await executeCloudflareApi('async () => 1', { env: aliasEnv, fetch: echoFetch });
    const portalList = await listPortalServers({ env: aliasEnv, fetch: echoFetch });
    expect(portalList.servers).toHaveLength(1);
    await togglePortalServer('desk', 'toggle', { env: aliasEnv, fetch: echoFetch });
    await searchPortalTools(undefined, { env: aliasEnv, fetch: echoFetch });
    await executePortalCode('async () => 42', { env: aliasEnv, fetch: echoFetch });

    expect(calls.find((c) => c.name === 'execute')?.args.account_id).toBe('acct-123');
    expect(String(calls.find((c) => c.name === 'portal_codemode_execute')?.args.code)).toStartWith(
      '/* @codemode unwrap-mcp-results */ ',
    );

    // CLI sportsdesk, portal, and cf commands
    const outLines: string[] = [];
    const errLines: string[] = [];
    const cliIo = {
      out: (line: string) => outLines.push(line),
      err: (line: string) => errLines.push(line),
      env: aliasEnv,
      fetch: echoFetch,
    };
    expect(await runMcpCli(['sportsdesk', 'gslive'], cliIo)).toBe(0);
    expect(await runMcpCli(['portal', 'list'], cliIo)).toBe(0);
    expect(await runMcpCli(['cf', 'search', 'async () => []'], cliIo)).toBe(0);
    expect(outLines.join('\n')).toContain('gslive_tally_summary');
    expect(errLines).toEqual([]);
  });

  test('HttpMcpClient fails fast on HTTP 429 without retrying even when retries=3', async () => {
    let fetchCount = 0;
    const rateLimitedFetch = asFetch(() => {
      fetchCount += 1;
      return Promise.resolve(
        new Response('Too Many Requests', {
          status: 429,
          headers: { 'retry-after': '60' },
        }),
      );
    });

    let caught: unknown;
    try {
      await listMcpTools(
        {
          id: 'rate-limited-test',
          label: 'Rate Limited Test',
          description: 'Offline 429 test server',
          transport: 'http',
          url: 'https://mcp.invalid/mcp',
          headers: {},
          requiresToken: false,
          tokenEnvs: [],
          capabilities: [],
          status: 'ready',
          statusDetail: 'test',
          source: 'custom',
        },
        { fetch: rateLimitedFetch, retries: 3, retryDelayMs: 1, env: LIVE_ENV },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(McpError);
    expect((caught as McpError).httpStatus).toBe(429);
    expect((caught as McpError).message).toContain('Retry-After: 60');
    expect((caught as McpError).message).toContain('not retrying');
    expect(fetchCount).toBe(1);
  });

  test('all outbound API clients fail closed by default with zero fetch invocations', async () => {
    let calls = 0;
    const spyFetch = asFetch(() => {
      calls += 1;
      return Promise.reject(new Error('unexpected outbound fetch'));
    });

    await expect(
      listMcpTools(
        {
          id: 'offline-test',
          label: 'Offline Test',
          description: 'Fail-closed regression server',
          transport: 'http',
          url: 'https://mcp.example.test/mcp',
          headers: {},
          requiresToken: false,
          tokenEnvs: [],
          capabilities: [],
          status: 'ready',
          statusDetail: 'test',
          source: 'custom',
        },
        { env: {}, fetch: spyFetch },
      ),
    ).rejects.toThrow(/AUDIT_TOOLS_LIVE_NETWORK/);

    const signIn = await signInManagerTools('gslive', { env: {}, fetch: spyFetch });
    expect(signIn.ok).toBe(false);
    expect(signIn.error).toContain('AUDIT_TOOLS_LIVE_NETWORK');

    const check = await checkManagerToolsSession('gslive', { env: {}, fetch: spyFetch });
    expect(check.authenticated).toBe(false);
    expect(check.error).toContain('AUDIT_TOOLS_LIVE_NETWORK');

    const probeMt = await probeManagerToolsSession('gslive', { env: {}, fetch: spyFetch });
    expect(probeMt.authenticated).toBe(false);
    expect(probeMt.detail).toContain('AUDIT_TOOLS_LIVE_NETWORK');

    const mtJson = await fetchManagerToolsJson('gslive', '/manager-tools/partnerConfig/', {
      env: {},
      fetch: spyFetch,
    });
    expect(mtJson.ok).toBe(false);
    expect(mtJson.error).toContain('AUDIT_TOOLS_LIVE_NETWORK');

    const probeHost = await probeConnectionHost(
      { host: 'example.com' },
      { env: {}, fetch: spyFetch, dnsLookup: () => Promise.resolve([{}]) },
    );
    expect(probeHost.dnsOk).toBe(false);
    expect(probeHost.error).toContain('AUDIT_TOOLS_LIVE_NETWORK');

    await expect(
      fetchCloudflareInventoryViaRest({
        token: 'tok',
        accountId: 'acc',
        env: {},
        fetch: spyFetch,
      }),
    ).rejects.toThrow(/AUDIT_TOOLS_LIVE_NETWORK/);

    await expect(
      publishTarGzCas({
        key: 'test/artifact.tar.gz',
        body: new Uint8Array([1, 2, 3]),
        env: {},
      }),
    ).rejects.toThrow(/AUDIT_TOOLS_LIVE_NETWORK/);

    expect(calls).toBe(0);
  });
});
