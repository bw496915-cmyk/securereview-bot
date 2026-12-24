import { describe, expect, test } from 'bun:test';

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

    const searchCode = findCodeModeRecipe('portal.search_tools')!.buildCode({
      query: 'wager"); process.exit(1); //',
      limit: 12,
    });
    expect(searchCode).toContain('"wager\\"); process.exit(1); //"');
    expect(validateCodeModeScript(searchCode, { target: 'portal', readOnly: true }).ok).toBe(true);

    expect(() => findCodeModeRecipe('portal.describe_tool')!.buildCode({})).toThrow(
      'requires params.name',
    );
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
  });

  test('normalizeCodeModeResult parses JSON strings and leaves plain text intact', () => {
    expect(normalizeCodeModeResult('[{"id":"z1"}]')).toEqual([{ id: 'z1' }]);
    expect(normalizeCodeModeResult('  ')).toBeNull();
    expect(normalizeCodeModeResult('plain text')).toBe('plain text');
    expect(normalizeCodeModeResult({ ok: true })).toEqual({ ok: true });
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
    };

    const portalRes = await runCodeModeRecipe(
      'portal.search_tools',
      { query: 'gslive' },
      { env, fetch: fakeFetch },
    );
    expect(portalRes.ok).toBe(true);
    expect(portalRes.target).toBe('portal');
    expect(portalRes.data).toEqual([{ name: 'gslive_status' }]);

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
      env: {},
    });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    const parsed = JSON.parse(out.join('\n')) as Array<{ id: string }>;
    expect(parsed.some((r) => r.id === 'cf.list_zones')).toBe(true);
    expect(parsed.some((r) => r.id === 'portal.search_tools')).toBe(true);

    const out2: string[] = [];
    const err2: string[] = [];
    const failCode = await runMcpCli(['codemode', 'run', 'cf.list_zones'], {
      out: (line) => out2.push(line),
      err: (line) => err2.push(line),
      env: {},
    });
    expect(failCode).toBe(1);
    expect(err2.join('\n').length).toBeGreaterThan(0);
  });
});
