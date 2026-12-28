import { describe, expect, test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import { loadAuditBotStore } from './store.ts';
import { createMiniAppFetchHandler, startMiniAppServer } from './webapp.ts';

const API_KEY = 'routing-validation-key';
const AUTH = { 'x-api-key': API_KEY };

async function makeHandler(
  mcpEnv?: Record<string, string | undefined>,
): Promise<(req: Request) => Promise<Response>> {
  const store = await loadMiniAppFixtureStore();
  return createMiniAppFetchHandler({
    getStore: () => store,
    getWatchlist: () => [],
    addWatch: (id: string) => Promise.resolve([id]),
    removeWatch: () => Promise.resolve([]),
    runAuditAndReload: () => Promise.resolve(),
    apiKey: API_KEY,
    ...(mcpEnv ? { mcpEnv } : {}),
  });
}

describe('Mini App HTTP query validation (400s)', () => {
  test('rejects unknown enum values instead of silently falling back', async () => {
    const handler = await makeHandler();
    const cases: Array<[path: string, param: string]> = [
      ['/api/customers?tier=bogus', 'tier'],
      ['/api/winners?dimension=bogus', 'dimension'],
      ['/api/winners?sort=bogus', 'sort'],
      ['/api/winners?domain=bogus', 'domain'],
      ['/api/slices?scopeDomain=bogus', 'scopeDomain'],
      ['/api/profiling?mode=bogus', 'mode'],
      ['/api/profiling?domain=bogus', 'domain'],
      ['/api/lookalikes', 'domain'],
      ['/api/lookalikes?domain=bogus', 'domain'],
      ['/api/issues?source=bogus', 'source'],
      ['/api/fantasy402?view=bogus', 'view'],
      ['/api/fantasy402?filter=bogus', 'filter'],
      ['/api/actions?urgency=bogus', 'urgency'],
      ['/api/cobet?filter=bogus', 'filter'],
      ['/api/profiles?source=bogus', 'source'],
      ['/api/slices?sortOrder=bogus', 'sortOrder'],
      ['/api/customers?limit=abc', 'limit'],
      ['/api/winners?limit=0', 'limit'],
      ['/api/profiling?offset=-1', 'offset'],
      ['/api/lookalikes?domain=gslive&limit=abc', 'limit'],
      ['/api/slices?minCount=x', 'minCount'],
      ['/api/slices?offset=1.5', 'offset'],
      ['/api/mcp/f402?limit=abc', 'limit'],
      ['/api/mcp/sportsdesk?limit=0', 'limit'],
      ['/api/mcp/sportsdesk?limit=101', 'limit'],
      ['/api/mcp/sportsdesk?op=bogus', 'op'],
      ['/api/manager-tools?limit=abc', 'limit'],
      ['/api/manager-tools?limit=0', 'limit'],
      ['/api/manager-tools?limit=1.5', 'limit'],
      ['/api/manager-tools?limit=201', 'limit'],
      ['/api/mcp/portal?op=bogus', 'op'],
      ['/api/profiles?source=fantasy402&channel=bogus', 'channel'],
      ['/api/profiles?source=customers&channel=bogus', 'channel'],
      ['/api/profiles?source=canonical&channel=bogus', 'channel'],
      ['/api/policy?simulate=bogus', 'simulate'],
      ['/api/mcp?probe=bogus', 'probe'],
      ['/api/slices?includeSiblings=bogus', 'includeSiblings'],
      ['/api/lookalikes?domain=gslive&unflaggedOnly=bogus', 'unflaggedOnly'],
      ['/api/profile/TOWN111?siblings=bogus', 'siblings'],
      ['/api/profile/TOWN111?includeSiblings=bogus', 'includeSiblings'],
      ['/api/profile/TOWN111?siblings=true&includeSiblings=bogus', 'includeSiblings'],
    ];
    for (const [path, param] of cases) {
      const res = await handler(new Request('http://local' + path, { headers: AUTH }));
      expect({ path, status: res.status }).toEqual({ path, status: 400 });
      const body = (await res.json()) as { error?: string };
      expect(body.error ?? '').toContain(param);
    }

    const badToggle = await handler(
      new Request('http://local/api/mcp/portal/toggle', {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: JSON.stringify({ serverId: 'srv', action: 'bogus' }),
      }),
    );
    expect(badToggle.status).toBe(400);
    expect(((await badToggle.json()) as { error?: string }).error ?? '').toContain('action');

    const badToggleType = await handler(
      new Request('http://local/api/mcp/portal/toggle', {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: JSON.stringify({ serverId: 'srv', action: 123 }),
      }),
    );
    expect(badToggleType.status).toBe(400);
    expect(((await badToggleType.json()) as { error?: string }).error ?? '').toContain('action');
  });

  test('auth still wins over validation (401 before 400)', async () => {
    const handler = await makeHandler();
    const res = await handler(new Request('http://local/api/customers?tier=bogus'));
    expect(res.status).toBe(401);
  });

  test('accepts canonical enum values and domain aliases', async () => {
    const handler = await makeHandler();
    for (const path of [
      '/api/customers?tier=flagged',
      '/api/customers?tier=none',
      '/api/winners?dimension=domain&domain=all&sort=net',
      '/api/winners?dimension=channel&domain=ppm',
      '/api/winners?dimension=subSport',
      '/api/winners?dimension=subsport',
      '/api/winners?dimension=subSport_marketId',
      '/api/slices?scopeDomain=all',
      '/api/slices?scopeDomain=ppm',
      '/api/profiling?mode=top',
      '/api/profiling?domain=all',
      '/api/lookalikes?domain=gslive',
      '/api/lookalikes?domain=gsbuilder',
      '/api/lookalikes?domain=ppm',
      '/api/issues?source=all',
      '/api/issues?source=ppm',
      '/api/fantasy402?view=wagers&filter=flagged&writer=gslive',
      '/api/fantasy402?view=players&filter=high',
      '/api/actions?urgency=high',
      '/api/cobet?filter=ded_ip',
      '/api/profiles?source=customers',
      '/api/profiles?source=ppm',
      '/api/slices?sortOrder=asc&limit=5&offset=0&minCount=1',
      '/api/customers?limit=5&offset=0',
      '/api/winners?limit=5',
      '/api/profiling?limit=5&offset=0',
      '/api/policy?simulate=false',
      '/api/policy?simulate=0',
      '/api/policy?simulate=1',
      '/api/mcp?probe=0',
      '/api/mcp?probe=false',
      '/api/slices?includeSiblings=false',
      '/api/slices?includeSiblings=1',
      '/api/lookalikes?domain=gslive&unflaggedOnly=false',
      '/api/lookalikes?domain=gslive&unflaggedOnly=0',
      '/api/profile/TOWN111?siblings=false',
      '/api/profile/TOWN111?includeSiblings=1',
      '/api/profile/TOWN111?siblings=&includeSiblings=false',
      '/api/profiles?source=fantasy402&channel=flagged',
      '/api/profiles?source=customers&channel=alerts',
      '/api/profiles?source=canonical&channel=multi',
      '/api/profiles?source=gslive&channel=alerts',
      '/api/customers?tier=',
      '/api/issues?source=',
      '/api/manager-tools?action=status&limit=5',
    ]) {
      const res = await handler(new Request('http://local' + path, { headers: AUTH }));
      expect({ path, status: res.status }).toEqual({ path, status: 200 });
      await res.arrayBuffer();
    }
  });

  test('lookalikes is domain-scoped and exposes matches as rows', async () => {
    const handler = await makeHandler();
    const res = await handler(
      new Request('http://local/api/lookalikes?domain=gsbuilder', { headers: AUTH }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      domain?: string;
      rows?: unknown[];
      matches?: unknown[];
    };
    expect(body.domain).toBe('gsbuilder');
    expect(Array.isArray(body.rows)).toBe(true);
    expect(Array.isArray(body.matches)).toBe(true);
    expect(body.rows).toEqual(body.matches);

    const winnersRes = await handler(
      new Request('http://local/api/winners?dimension=subsport', { headers: AUTH }),
    );
    expect(winnersRes.status).toBe(200);
    expect(((await winnersRes.json()) as { dimension?: string }).dimension).toBe('subSport');

    const lookalikesAliasRes = await handler(
      new Request('http://local/api/lookalikes?domain=ppm', { headers: AUTH }),
    );
    expect(lookalikesAliasRes.status).toBe(200);
    expect(((await lookalikesAliasRes.json()) as { domain?: string }).domain).toBe('gsbuilder');

    const emptySiblingsRes = await handler(
      new Request('http://local/api/profile/TOWN111?siblings=&includeSiblings=false', {
        headers: AUTH,
      }),
    );
    expect(emptySiblingsRes.status).toBe(200);
    expect(((await emptySiblingsRes.json()) as { includeSiblings?: boolean }).includeSiblings).toBe(
      false,
    );

    for (const query of [
      'domain=gslive&playerId=TOWN111',
      'domain=gslive&anchor=TOWN111',
      'domain=gslive&anchorPlayerId=OTHER111&playerId=TOWN111',
    ]) {
      const res = await handler(
        new Request('http://local/api/lookalikes?' + query, { headers: AUTH }),
      );
      expect({ query, status: res.status }).toEqual({ query, status: 200 });
      const body = (await res.json()) as {
        anchorPlayerId?: string | null;
        explanation?: { playerId?: string } | null;
        anchor?: { playerId?: string } | null;
      };
      expect(body.anchorPlayerId).toBe(
        query.includes('anchorPlayerId=OTHER111') ? 'OTHER111' : 'TOWN111',
      );
      expect(body.explanation?.playerId).toBe('TOWN111');
      expect(body.anchor?.playerId).toBe('TOWN111');
    }
  });
});

describe('Mini App /api/summary domain skew metadata', () => {
  test('populates per-domain sources and requires customeraudit completeness', async () => {
    const base = await loadMiniAppFixtureStore();
    const now = new Date().toISOString();
    const customerAuditSummary =
      base.customerAuditSummary ??
      ({ generatedAt: now } as NonNullable<typeof base.customerAuditSummary>);
    const store = {
      ...base,
      loadedAt: now,
      snapshotUpdatedAt: now,
      runSummary: {
        ...base.runSummary,
        generatedAt: now,
        dataDir: 'C:\\Users\\bobby\\Downloads',
        ppmDir: 'C:\\Users\\bobby\\dev\\apps\\my-app\\data\\ppm',
      },
      fantasy402Summary: {
        ...base.fantasy402Summary,
        asOf: now,
        source: 'live:/cloud/api/Manager/getBetTicker@' + now,
      },
      customerAuditSummary: { ...customerAuditSummary, generatedAt: now },
    };
    const handler = createMiniAppFetchHandler({
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id: string) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      apiKey: API_KEY,
    });
    const res = await handler(new Request('http://local/api/summary', { headers: AUTH }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      domainSkew?: {
        domains?: Array<{ domain: string; source?: string }>;
        expectedDomains?: string[];
        missingDomains?: string[];
        skewed?: boolean;
      };
    };
    expect(body.domainSkew?.expectedDomains).toEqual([
      'gslive',
      'gsbuilder',
      'fantasy402',
      'customeraudit',
    ]);
    expect(body.domainSkew?.missingDomains).toEqual([]);
    expect(body.domainSkew?.skewed).toBe(false);
    const sources = Object.fromEntries(
      (body.domainSkew?.domains ?? []).map((row) => [row.domain, row.source]),
    );
    expect(sources.gslive).toBe('~/Downloads');
    expect(sources.gsbuilder).toBe('~/dev/apps/my-app/data/ppm');
    expect(sources.fantasy402).toBe('live:/cloud/api/Manager/getBetTicker@' + now);
    expect(sources.customeraudit).toBe(
      'customer-patterns/latest.json + wagers-by-state/latest.json + fantasy402 live',
    );

    const healthRes = await handler(new Request('http://local/api/health', { headers: AUTH }));
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as {
      coherent?: boolean;
      freshness?: { artifacts?: unknown[] };
      domainSkew?: {
        expectedDomains?: string[];
        domains?: Array<{ domain: string; source?: string }>;
      };
    };
    expect(healthBody.domainSkew?.expectedDomains).toEqual([
      'gslive',
      'gsbuilder',
      'fantasy402',
      'customeraudit',
    ]);
    expect(Array.isArray(healthBody.domainSkew?.domains)).toBe(true);
    expect(typeof healthBody.coherent).toBe('boolean');
    expect(Array.isArray(healthBody.freshness?.artifacts)).toBe(true);

    const missingHandler = createMiniAppFetchHandler({
      getStore: () => ({ ...store, customerAuditSummary: null }),
      getWatchlist: () => [],
      addWatch: (id: string) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      apiKey: API_KEY,
    });
    const missingRes = await missingHandler(
      new Request('http://local/api/summary', { headers: AUTH }),
    );
    const missingBody = (await missingRes.json()) as {
      domainSkew?: { missingDomains?: string[]; skewed?: boolean };
    };
    expect(missingBody.domainSkew?.missingDomains).toEqual(['customeraudit']);
    expect(missingBody.domainSkew?.skewed).toBe(true);
  });
});

describe('Mini App fallback router (URLPattern, 405, HEAD)', () => {
  test('returns JSON 404 for unknown paths and 405 + Allow for wrong methods', async () => {
    const handler = await makeHandler();
    for (const path of ['/api/does-not-exist', '/not-a-route']) {
      const res = await handler(new Request('http://local' + path, { headers: AUTH }));
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe('Not Found');
    }

    const wrongMethodCases: Array<[method: string, path: string, allowPart: string]> = [
      ['POST', '/api/summary', 'GET, HEAD, OPTIONS'],
      ['PUT', '/api/customers', 'GET, HEAD, OPTIONS'],
      ['POST', '/api/lookalikes', 'GET, HEAD, OPTIONS'],
      ['POST', '/api/player/TOWN111', 'GET, HEAD, OPTIONS'],
      ['GET', '/api/watchlist/TOWN111', 'DELETE, OPTIONS'],
      ['PUT', '/api/watchlist', 'GET, HEAD'],
      ['POST', '/reports/index.html', 'GET, HEAD, OPTIONS'],
      ['POST', '/', 'GET, HEAD, OPTIONS'],
      ['POST', '/health', 'GET, HEAD, OPTIONS'],
    ];
    for (const [method, path, allowPart] of wrongMethodCases) {
      const res = await handler(new Request('http://local' + path, { method, headers: AUTH }));
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 405 });
      expect(res.headers.get('allow') ?? '').toContain(allowPart);
      await res.arrayBuffer();
    }
  });

  test('HEAD mirrors GET headers without a body; URLPattern decodes :id params', async () => {
    const handler = await makeHandler();

    const head = await handler(
      new Request('http://local/api/health', { method: 'HEAD', headers: AUTH }),
    );
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type') ?? '').toContain('application/json');
    expect(await head.text()).toBe('');

    const headUnauth = await handler(new Request('http://local/api/health', { method: 'HEAD' }));
    expect(headUnauth.status).toBe(401);

    const player = await handler(
      new Request('http://local/api/player/%54OWN111', { headers: AUTH }),
    );
    expect(player.status).toBe(200);
    expect(((await player.json()) as { playerId: string }).playerId).toBe('TOWN111');

    const literalPercent = await handler(
      new Request('http://local/api/player/100%ZZ', { headers: AUTH }),
    );
    expect(literalPercent.status).toBe(404);
    expect(((await literalPercent.json()) as { error: string }).error).toBe('Player not found');
  });
});

describe('Mini App native Bun.serve catch-all fallback', () => {
  test('routes unmatched methods and paths through the same guarded dispatcher', async () => {
    const store = await loadMiniAppFixtureStore();
    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: API_KEY,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: () => Promise.resolve([]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });
    try {
      const base = 'http://127.0.0.1:' + String(server.port);

      const head = await fetch(base + '/api/health', { method: 'HEAD', headers: AUTH });
      expect(head.status).toBe(200);
      expect(head.headers.get('content-type') ?? '').toContain('application/json');
      expect(await head.text()).toBe('');

      const wrongMethod = await fetch(base + '/api/summary', { method: 'POST', headers: AUTH });
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get('allow') ?? '').toContain('GET');

      const unknownApi = await fetch(base + '/api/definitely-not-a-route');
      expect(unknownApi.status).toBe(401);
      const unknownApiAuth = await fetch(base + '/api/definitely-not-a-route', { headers: AUTH });
      expect(unknownApiAuth.status).toBe(404);
      expect(((await unknownApiAuth.json()) as { error: string }).error).toBe('Not Found');

      const unknown = await fetch(base + '/definitely-not-a-route');
      expect(unknown.status).toBe(404);
      expect(((await unknown.json()) as { error: string }).error).toBe('Not Found');

      // The more specific Bun routes must still win over the catch-all.
      const player = await fetch(base + '/api/player/%54OWN111', { headers: AUTH });
      expect(player.status).toBe(200);
      expect(((await player.json()) as { playerId: string }).playerId).toBe('TOWN111');

      const playerWrongMethod = await fetch(base + '/api/player/TOWN111', {
        method: 'POST',
        headers: AUTH,
      });
      expect(playerWrongMethod.status).toBe(405);

      const report = await fetch(base + '/reports/index.html');
      expect(report.status).toBe(401);

      for (const staticPath of ['/health', '/ready', '/manifest.webmanifest']) {
        const postStatic = await fetch(base + staticPath, { method: 'POST' });
        expect({ staticPath, status: postStatic.status }).toEqual({ staticPath, status: 405 });
        expect(postStatic.headers.get('allow') ?? '').toContain('GET, HEAD, OPTIONS');
      }

      const getHealth = await fetch(base + '/health');
      expect(getHealth.status).toBe(200);
      expect(await getHealth.text()).toBe('OK');

      const headHealth = await fetch(base + '/health', { method: 'HEAD' });
      expect(headHealth.status).toBe(200);
      expect(await headHealth.text()).toBe('');

      const headWatchlistItem = await fetch(base + '/api/watchlist/TOWN111', {
        method: 'HEAD',
        headers: AUTH,
      });
      expect(headWatchlistItem.status).toBe(405);
      expect(headWatchlistItem.headers.get('allow') ?? '').toContain('DELETE, OPTIONS');
    } finally {
      await server.stop(true);
    }
  });
});

describe('Mini App missing report snapshot shell', () => {
  test('serves a polished 503 HTML page for report index paths and 404 for other missing files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-missing-report-'));
    const store = await loadAuditBotStore(dir);
    const handler = createMiniAppFetchHandler({
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id: string) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      apiKey: '',
      allowUnauthenticated: true,
    });

    for (const path of ['/reports/', '/reports/index.html', '/reports/audit/latest/index.html']) {
      const res = await handler(
        new Request('http://local' + path, { headers: { accept: 'text/html' } }),
      );
      expect(res.status).toBe(503);
      expect(res.headers.get('content-type') ?? '').toContain('text/html');
      expect(res.headers.get('x-report-status')).toBe('missing');
      expect(res.headers.get('retry-after')).toBe('30');
      const body = await res.text();
      expect(body).toContain('Report snapshot not generated yet');
      expect(body).toContain('data-report-status="missing"');
      expect(body).toContain('bun run audit:refresh');
      expect(body).toContain('/status');
    }

    const head = await handler(new Request('http://local/reports/index.html', { method: 'HEAD' }));
    expect(head.status).toBe(503);
    expect(await head.text()).toBe('');

    const other = await handler(new Request('http://local/reports/missing.csv'));
    expect(other.status).toBe(404);
    expect(await other.text()).toBe('Not found');
  });
});

describe('Mini App /api/mcp/call read-only allowlist', () => {
  test('denies write-capable and custom tools with 403 before any upstream call', async () => {
    const handler = await makeHandler();
    const cases: Array<[server: string, tool: string]> = [
      ['github', 'create_issue'],
      ['cloudflare', 'execute'],
      ['bookdeskops-portal', 'portal_codemode_execute'],
      ['bookdeskops-portal', 'portal_toggle_single_server'],
      ['bookdeskops', 'unknown_write_tool'],
    ];
    for (const [server, tool] of cases) {
      const res = await handler(
        new Request('http://local/api/mcp/call', {
          method: 'POST',
          headers: { ...AUTH, 'content-type': 'application/json' },
          body: JSON.stringify({ server, tool, arguments: {} }),
        }),
      );
      expect({ server, tool, status: res.status }).toEqual({ server, tool, status: 403 });
      const body = (await res.json()) as {
        error?: string;
        allowed?: string[];
        server?: string;
      };
      expect(body.error ?? '').toContain('read-only Mini App allowlist');
      expect(Array.isArray(body.allowed)).toBe(true);
    }

    // A configured custom MCP server is denied by default (opt-in via env allowlist only).
    const customHandler = await makeHandler({
      MCP_SERVERS: JSON.stringify([{ id: 'custom', url: 'https://custom.example.test/mcp' }]),
    });
    const customRes = await customHandler(
      new Request('http://local/api/mcp/call', {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: JSON.stringify({ server: 'custom', tool: 'anything', arguments: {} }),
      }),
    );
    expect(customRes.status).toBe(403);
    const customBody = (await customRes.json()) as { allowed?: string[] };
    expect(customBody.allowed).toEqual([]);
  });

  test('returns 404 for unknown servers and 401 without the API key', async () => {
    const handler = await makeHandler();
    const unknown = await handler(
      new Request('http://local/api/mcp/call', {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: JSON.stringify({ server: 'no-such-server', tool: 'x', arguments: {} }),
      }),
    );
    expect(unknown.status).toBe(404);

    const unauth = await handler(
      new Request('http://local/api/mcp/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          server: 'deepwiki',
          tool: 'ask_wiki_question',
          arguments: {},
        }),
      }),
    );
    expect(unauth.status).toBe(401);
  });

  test('rejects oversized JSON POST bodies with 413 Payload Too Large', async () => {
    const handler = await makeHandler();
    const res = await handler(
      new Request('http://local/api/watchlist', {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'x'.repeat(70 * 1024) }),
      }),
    );
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error?: string };
    expect(body.error ?? '').toContain('Payload Too Large');
  });
});
