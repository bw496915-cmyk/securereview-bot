import { describe, expect, test } from 'bun:test';

import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import { runMcpCli } from './cli.ts';
import {
  CODEMODE_RECIPES,
  findCodeModeRecipe,
  listCodeModeRecipes,
  normalizeCodeModeResult,
  runCodeModeRecipe,
  validateCodeModeScript,
  wrapPortalCodeMode,
} from './codemode.ts';

const LIVE_ENV = { AUDIT_TOOLS_LIVE_NETWORK: '1', FANTASY402_ALLOW_LIVE: '1' };

function asFetch(
  impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(impl, { preconnect: () => undefined });
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

describe('Code Mode recipe registry, guards, and CLI', () => {
  test('recipe registry exposes unique read-only recipes and serializes params safely', () => {
    const ids = new Set(CODEMODE_RECIPES.map((r) => r.id));
    expect(ids.size).toBe(CODEMODE_RECIPES.length);
    expect(listCodeModeRecipes('portal').every((r) => r.target === 'portal')).toBe(true);
    expect(listCodeModeRecipes('cloudflare').every((r) => r.target === 'cloudflare')).toBe(true);
    expect(CODEMODE_RECIPES.every((r) => r.readOnly)).toBe(true);
    const recipeIds = CODEMODE_RECIPES.map((r) => r.id);
    for (const expectedId of [
      'cf.get_zone',
      'cf.list_dns_records',
      'cf.list_worker_domains',
      'cf.list_pages_projects',
    ]) {
      expect(recipeIds).toContain(expectedId);
    }

    const searchCode = findCodeModeRecipe('portal.search_tools')!.buildCode({
      query: 'wager"); process.exit(1); //',
      limit: 12,
    });
    expect(searchCode).toContain('"wager\\"); process.exit(1); //"');
    expect(validateCodeModeScript(searchCode, { target: 'portal', readOnly: true }).ok).toBe(true);

    expect(() => findCodeModeRecipe('portal.describe_tool')!.buildCode({})).toThrow(
      'requires params.name',
    );
    expect(() => findCodeModeRecipe('cf.get_zone')!.buildCode({})).toThrow(
      'requires params.zone or params.zoneId',
    );
    expect(() => findCodeModeRecipe('cf.list_dns_records')!.buildCode({})).toThrow(
      'requires params.zone or params.zoneId',
    );

    const dnsCode = findCodeModeRecipe('cf.list_dns_records')!.buildCode({
      zone: 'Example.COM',
      recordType: 'txt',
      prefix: 'ops.',
      limit: 10,
    });
    expect(dnsCode).toContain('"Example.COM"');
    expect(dnsCode).toContain('"example.com"');
    expect(dnsCode).toContain('"TXT"');
    expect(dnsCode).toContain('"ops."');
    expect(dnsCode).toContain('.slice(0, 10)');
    expect(validateCodeModeScript(dnsCode, { target: 'cloudflare', readOnly: true }).ok).toBe(true);

    const samples: Record<string, Record<string, unknown>> = {
      'portal.describe_tool': { name: 'x' },
      'cf.get_zone': { zone: 'example.com' },
      'cf.list_dns_records': { zoneId: 'z1' },
      'customer.profile': { playerId: 'TOWN111' },
    };
    for (const recipe of CODEMODE_RECIPES) {
      const code = recipe.buildCode(samples[recipe.id] ?? {});
      const validation = validateCodeModeScript(code, {
        target: recipe.target,
        readOnly: recipe.readOnly,
      });
      expect({ id: recipe.id, ok: validation.ok, issues: validation.issues }).toEqual({
        id: recipe.id,
        ok: true,
        issues: [],
      });
    }
  });

  test('validateCodeModeScript blocks mutating calls in read-only mode and wraps portal directive idempotently', () => {
    expect(validateCodeModeScript('', { readOnly: true }).ok).toBe(false);

    const badCf = validateCodeModeScript(
      'async () => cloudflare.request({ method: "DELETE", path: "/zones/123" })',
      { target: 'cloudflare', readOnly: true },
    );
    expect(badCf.ok).toBe(false);
    expect(badCf.readOnlyViolation).toBe(true);

    const badPortal = validateCodeModeScript('async () => portal_toggle_single_server("x")', {
      target: 'portal',
      readOnly: true,
    });
    expect(badPortal.ok).toBe(false);
    expect(badPortal.readOnlyViolation).toBe(true);

    const once = wrapPortalCodeMode('async () => 42');
    expect(once).toBe('/* @codemode unwrap-mcp-results */ async () => 42');
    expect(wrapPortalCodeMode(once)).toBe(once);

    const bunWrite = validateCodeModeScript('async () => Bun.write("/tmp/x.json", "{}")', {
      readOnly: true,
    });
    expect(bunWrite.ok).toBe(false);
    expect(bunWrite.readOnlyViolation).toBe(true);
    expect(bunWrite.issues.join(' ')).toContain('Bun.write');

    const dynamicMethod = validateCodeModeScript(
      'async () => cloudflare.request({ method: m, path: "/zones" })',
      { target: 'cloudflare', readOnly: true },
    );
    expect(dynamicMethod.ok).toBe(false);
    expect(dynamicMethod.readOnlyViolation).toBe(true);
    expect(dynamicMethod.issues.join(' ')).toContain('literal method: "GET"');

    const dynamicEval = validateCodeModeScript('async () => eval("1+1")', { readOnly: true });
    expect(dynamicEval.ok).toBe(false);
    expect(dynamicEval.readOnlyViolation).toBe(true);
  });

  test('normalizeCodeModeResult parses JSON strings and leaves plain text intact', () => {
    expect(normalizeCodeModeResult('[{"id":"z1"}]')).toEqual([{ id: 'z1' }]);
    expect(normalizeCodeModeResult('  ')).toBeNull();
    expect(normalizeCodeModeResult('plain text')).toBe('plain text');
    expect(normalizeCodeModeResult({ ok: true })).toEqual({ ok: true });
  });

  test('exposes customer, audit and domain MCP recipes and runs local audit MCP recipes', async () => {
    expect(listCodeModeRecipes('customer').map((r) => r.id)).toContain('customer.triage');
    expect(listCodeModeRecipes('audit').map((r) => r.id)).toContain('audit.overview');
    expect(listCodeModeRecipes('domains').map((r) => r.id)).toContain('domains.breakdown');
    for (const target of ['customer', 'audit', 'domains'] as const) {
      for (const recipe of listCodeModeRecipes(target)) {
        expect(recipe.target).toBe(target);
        expect(recipe.readOnly).toBe(true);
        expect(recipe.tool).toBeTruthy();
      }
    }

    const store = await loadMiniAppFixtureStore();
    const overview = await runCodeModeRecipe(
      'audit.overview',
      { includeRules: false },
      { store, env: LIVE_ENV },
    );
    expect(overview.ok).toBe(true);
    expect(overview.target).toBe('audit');
    expect(overview.mode).toBe('search');
    const overviewData = overview.data as { loadedAt?: unknown } | null;
    expect(typeof overviewData?.loadedAt).toBe('string');

    const domain = await runCodeModeRecipe(
      'domains.breakdown',
      { domain: 'gslive', limit: 2 },
      { store, env: LIVE_ENV },
    );
    expect(domain.ok).toBe(true);
    expect(domain.target).toBe('domains');
    const domainData = domain.data as { domains?: unknown[] };
    expect(Array.isArray(domainData.domains)).toBe(true);

    const contract = await runCodeModeRecipe(
      'customer.management_contract',
      {},
      { store, env: LIVE_ENV },
    );
    expect(contract.ok).toBe(true);
    expect(contract.target).toBe('customer');
    expect(contract.data).toBeTruthy();

    const missingProfile = await runCodeModeRecipe(
      'customer.profile',
      {},
      { store, env: LIVE_ENV },
    );
    expect(missingProfile.ok).toBe(false);
    expect(missingProfile.error).toContain('requires params.playerId or params.name');
    expect(missingProfile.errorCode).toBe('rpc_error');

    const liveDisabled = await runCodeModeRecipe(
      'audit.connection_health',
      { live: true },
      { store, env: LIVE_ENV },
    );
    expect(liveDisabled.ok).toBe(false);
    expect(liveDisabled.error).toContain('live probes are disabled');
  });

  test('runCodeModeRecipe executes portal and cloudflare recipes against mocked MCP endpoints', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fakeFetch = asFetch(async (input, init) => {
      const url = urlOf(input);
      const body = typeof init?.body === 'string' ? init.body : '';
      calls.push({ url, body });
      await Promise.resolve();
      const parsed = body ? (JSON.parse(body) as { id?: number; method?: string }) : {};
      if (parsed.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id ?? 1,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'mock', version: '1.0.0' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (parsed.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      if (url.includes('mcp-portal.bookdeskops.com')) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id ?? 1,
            result: {
              content: [{ type: 'text', text: JSON.stringify([{ name: 'gslive_status' }]) }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('mcp.cloudflare.com')) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id ?? 1,
            result: {
              content: [
                { type: 'text', text: JSON.stringify([{ id: 'z1', name: 'example.com' }]) },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const env = {
      MCP_BOOKDESKOPS_PORTAL_TOKEN: 'portal-tok',
      CLOUDFLARE_API_TOKEN: 'cf-tok',
      CLOUDFLARE_ACCOUNT_ID: 'acct-123',
      AUDIT_TOOLS_LIVE_NETWORK: '1',
      FANTASY402_ALLOW_LIVE: '1',
    };

    const portalRes = await runCodeModeRecipe(
      'portal.search_tools',
      { query: 'gslive' },
      { env, fetch: fakeFetch },
    );
    expect(portalRes.ok).toBe(true);
    expect(portalRes.target).toBe('portal');
    expect(portalRes.data).toEqual([{ name: 'gslive_status' }]);
    const portalSearchCall = calls.find((call) => call.body.includes('portal_codemode_search'));
    expect(portalSearchCall?.body).toContain('/* @codemode unwrap-mcp-results */');

    const cfRes = await runCodeModeRecipe(
      'cf.list_zones',
      { limit: 10 },
      { env, fetch: fakeFetch },
    );
    expect(cfRes.ok).toBe(true);
    expect(cfRes.target).toBe('cloudflare');
    expect(cfRes.data).toEqual([{ id: 'z1', name: 'example.com' }]);
    expect(calls.some((c) => c.body.includes('"account_id":"acct-123"'))).toBe(true);

    const missing = await runCodeModeRecipe('does.not.exist', {}, { env, fetch: fakeFetch });
    expect(missing.ok).toBe(false);
    expect(missing.errorCode).toBe('unknown_recipe');
  });

  test('CLI codemode list and run work cleanly', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runMcpCli(['codemode', 'list', '--json'], {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      env: LIVE_ENV,
    });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    const parsed = JSON.parse(out.join('\n')) as Array<{ id: string }>;
    expect(parsed.some((r) => r.id === 'cf.list_zones')).toBe(true);
    expect(parsed.some((r) => r.id === 'cf.get_zone')).toBe(true);
    expect(parsed.some((r) => r.id === 'cf.list_dns_records')).toBe(true);
    expect(parsed.some((r) => r.id === 'cf.list_worker_domains')).toBe(true);
    expect(parsed.some((r) => r.id === 'cf.list_pages_projects')).toBe(true);
    expect(parsed.some((r) => r.id === 'portal.search_tools')).toBe(true);
    expect(parsed.some((r) => r.id === 'customer.triage')).toBe(true);
    expect(parsed.some((r) => r.id === 'audit.overview')).toBe(true);
    expect(parsed.some((r) => r.id === 'domains.breakdown')).toBe(true);

    const auditOut: string[] = [];
    const auditErr: string[] = [];
    const auditListCode = await runMcpCli(['codemode', 'list', '--target=audit', '--json'], {
      out: (line) => auditOut.push(line),
      err: (line) => auditErr.push(line),
      env: LIVE_ENV,
    });
    expect(auditListCode).toBe(0);
    const auditRecipes = JSON.parse(auditOut.join('\n')) as Array<{
      id: string;
      target: string;
    }>;
    expect(auditRecipes.length).toBeGreaterThan(0);
    expect(auditRecipes.every((r) => r.target === 'audit')).toBe(true);

    const out2: string[] = [];
    const err2: string[] = [];
    const failCode = await runMcpCli(['codemode', 'run', 'cf.list_zones'], {
      out: (line) => out2.push(line),
      err: (line) => err2.push(line),
      env: LIVE_ENV,
    });
    expect(failCode).toBe(1);
    expect(err2.join('\n').length).toBeGreaterThan(0);
  });
});
