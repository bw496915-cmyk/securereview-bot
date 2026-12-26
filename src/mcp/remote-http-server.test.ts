import { describe, expect, test } from 'bun:test';

import type { AuditBotStore } from '../bot/store.ts';
import {
  createAuditMcpHttpFetchHandler,
  isLoopbackHostname,
  parseRemoteMcpToolAllowlist,
  REMOTE_MCP_DEFAULT_TOOL_ALLOWLIST,
  startAuditMcpHttpServer,
  verifyBearerTokenConstantTime,
} from './remote-http-server.ts';

const VALID_TOKEN = 'test-bearer-alpha-0123456789abcd';
const ROTATED_TOKEN = 'test-bearer-bravo-fedcba98765432';

function makeMinimalStore(): AuditBotStore {
  return {
    loadedAt: '2026-12-26T12:00:00Z',
    outDir: 'reports/audit/latest',
    runSummary: {
      generatedAt: '2026-12-26T12:00:00Z',
      sourceCoverage: {
        reportWindow: { from: '2026-12-20T00:00:00Z', to: '2026-12-26T00:00:00Z' },
        sourceWindowShortfalls: [],
        scoring: { suppressedRules: [], reasons: [] },
      },
    },
    customers: [],
    wagers: [],
    flagged: [],
    winners: [],
    domains: {},
  } as unknown as AuditBotStore;
}

function mcpPost(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://127.0.0.1:8791/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${VALID_TOKEN}`,
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('remote Streamable HTTP MCP server', () => {
  test('recognizes loopback hostnames accurately', () => {
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('127.0.0.5')).toBe(true);
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('::1')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('0.0.0.0')).toBe(false);
    expect(isLoopbackHostname('192.168.1.10')).toBe(false);
    expect(isLoopbackHostname('127.999.0.1')).toBe(false);
  });

  test('verifies Bearer tokens in constant time and rejects length/value mismatches', async () => {
    expect(await verifyBearerTokenConstantTime(VALID_TOKEN, [VALID_TOKEN, ROTATED_TOKEN])).toBe(
      true,
    );
    expect(await verifyBearerTokenConstantTime(ROTATED_TOKEN, [VALID_TOKEN, ROTATED_TOKEN])).toBe(
      true,
    );
    expect(await verifyBearerTokenConstantTime('short', [VALID_TOKEN])).toBe(false);
    expect(await verifyBearerTokenConstantTime(VALID_TOKEN + 'x', [VALID_TOKEN])).toBe(false);
    expect(await verifyBearerTokenConstantTime('', [VALID_TOKEN])).toBe(false);
  });

  test('fails closed when no valid Bearer tokens are provided', () => {
    expect(() =>
      createAuditMcpHttpFetchHandler({
        bearerTokens: [],
        env: {},
      }),
    ).toThrow(/Bearer token/i);
  });

  test('refuses non-loopback bind unless allowNonLoopback is set', async () => {
    await expect(
      startAuditMcpHttpServer({
        hostname: '0.0.0.0',
        port: 0,
        bearerTokens: [VALID_TOKEN],
      }),
    ).rejects.toThrow(/non-loopback/i);
  });

  test('serves metadata-only /health without auth and gates /mcp with Bearer + CF-Access', async () => {
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: true,
      getStore: () => Promise.resolve(makeMinimalStore()),
    });

    const health = await handler.fetch(new Request('http://127.0.0.1:8791/health'));
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as Record<string, unknown>;
    expect(healthBody.ok).toBe(true);
    expect(healthBody.liveNetwork).toBe('off');
    expect(healthBody.requireCfAccess).toBe(true);

    const noAccess = await handler.fetch(mcpPost({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    expect(noAccess.status).toBe(401);

    const badBearer = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        {
          authorization: 'Bearer wrong-token-0123456789abcdef',
          'cf-access-client-id': 'test-client-id',
          'cf-access-client-secret': 'test-client-secret',
        },
      ),
    );
    expect(badBearer.status).toBe(401);
    expect(badBearer.headers.get('www-authenticate')).toContain('Bearer');

    const ok = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        {
          'cf-access-client-id': 'test-client-id',
          'cf-access-client-secret': 'test-client-secret',
        },
      ),
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
  });

  test('enforces read-only tool allowlist on tools/list and tools/call and issues Mcp-Session-Id', async () => {
    const logs: Array<{ status: number; rpcMethod?: string; toolName?: string }> = [];
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      getStore: () => Promise.resolve(makeMinimalStore()),
      onLog: (entry) => logs.push(entry),
    });

    const initRes = await handler.fetch(
      mcpPost({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }),
    );
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get('mcp-session-id')).toMatch(/^[0-9a-f-]{36}$/);

    const listRes = await handler.fetch(mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    const names = listJson.result.tools.map((t) => t.name);
    expect(names).toContain('manager_tools_contract');
    expect(names).not.toContain('manager_tools_session');
    expect(names).not.toContain('telegram_command');

    const blockedCall = await handler.fetch(
      mcpPost({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'manager_tools_session', arguments: { action: 'status' } },
      }),
    );
    const blockedJson = (await blockedCall.json()) as { error?: { code: number; message: string } };
    expect(blockedJson.error?.code).toBe(-32601);
    expect(blockedJson.error?.message).toContain('not permitted');

    const okCall = await handler.fetch(
      mcpPost({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'manager_tools_contract', arguments: { topic: 'channels' } },
      }),
    );
    expect(okCall.status).toBe(200);
    const okJson = (await okCall.json()) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    expect(okJson.result?.isError ?? false).toBe(false);
    expect(okJson.result?.content?.[0]?.text).toContain('channels');
    expect(logs.some((l) => l.toolName === 'manager_tools_contract' && l.status === 200)).toBe(
      true,
    );
  });

  test('enforces method rules, content-type, body cap, origin check, and rate limit', async () => {
    let clock = 1_000_000;
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      allowedOrigin: 'https://sandbox.example.com',
      maxBodyBytes: 128,
      rateLimitPerMinute: 3,
      now: () => clock,
      getStore: () => Promise.resolve(makeMinimalStore()),
    });

    const badOrigin = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' }),
    );
    expect(badOrigin.status).toBe(403);

    const getMcp = await handler.fetch(
      new Request('http://127.0.0.1:8791/mcp', {
        method: 'GET',
        headers: { authorization: `Bearer ${VALID_TOKEN}` },
      }),
    );
    expect(getMcp.status).toBe(405);

    const badCt = await handler.fetch(
      new Request('http://127.0.0.1:8791/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${VALID_TOKEN}`,
          'content-type': 'text/plain',
        },
        body: '{}',
      }),
    );
    expect(badCt.status).toBe(415);

    const tooBig = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 2, method: 'ping', pad: 'x'.repeat(200) }),
    );
    expect(tooBig.status).toBe(413);

    const limited = await handler.fetch(mcpPost({ jsonrpc: '2.0', id: 3, method: 'ping' }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    clock += 61_000;
    const del = await handler.fetch(
      new Request('http://127.0.0.1:8791/mcp', {
        method: 'DELETE',
        headers: { authorization: `Bearer ${VALID_TOKEN}` },
      }),
    );
    expect(del.status).toBe(204);
  });

  test('parseRemoteMcpToolAllowlist ignores wildcards and unknown tool names', () => {
    expect(parseRemoteMcpToolAllowlist('*,unknown_tool,overview,winners')).toEqual([
      'overview',
      'winners',
    ]);
    expect(parseRemoteMcpToolAllowlist('*')).toEqual([...REMOTE_MCP_DEFAULT_TOOL_ALLOWLIST]);
  });

  test('fails closed on requireCfAccess by default (matching Worker) and honors REMOTE_MCP_REQUIRE_CF_ACCESS=false', async () => {
    const defaultHandler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      env: {},
      getStore: () => Promise.resolve(makeMinimalStore()),
    });
    expect(defaultHandler.requireCfAccess).toBe(true);

    const noAccess = await defaultHandler.fetch(mcpPost({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    expect(noAccess.status).toBe(401);

    const withAccess = await defaultHandler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        {
          'cf-access-client-id': 'test-client-id',
          'cf-access-client-secret': 'test-client-secret',
        },
      ),
    );
    expect(withAccess.status).toBe(200);

    const optedOutHandler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      env: { REMOTE_MCP_REQUIRE_CF_ACCESS: 'false' },
      getStore: () => Promise.resolve(makeMinimalStore()),
    });
    expect(optedOutHandler.requireCfAccess).toBe(false);
    const optedOutRes = await optedOutHandler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    );
    expect(optedOutRes.status).toBe(200);
  });

  test('bounds rate-limit buckets against spoofed x-forwarded-for floods with expired-first LRU eviction', async () => {
    let clock = 5_000_000;
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      rateLimitPerMinute: 2,
      maxRateLimitBuckets: 3,
      now: () => clock,
      getStore: () => Promise.resolve(makeMinimalStore()),
    });

    for (let i = 0; i < 10; i += 1) {
      const res = await handler.fetch(
        mcpPost({ jsonrpc: '2.0', id: i, method: 'ping' }, { 'x-forwarded-for': `203.0.113.${i}` }),
      );
      expect(res.status).toBe(200);
      expect(handler.rateBucketCount()).toBeLessThanOrEqual(3);
    }
    expect(handler.rateBucketCount()).toBe(3);

    // Active client in the retained LRU window still hits 429 on its 3rd request.
    const r2 = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 20, method: 'ping' }, { 'x-forwarded-for': '203.0.113.9' }),
    );
    expect(r2.status).toBe(200);
    const r3 = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 21, method: 'ping' }, { 'x-forwarded-for': '203.0.113.9' }),
    );
    expect(r3.status).toBe(429);

    // Advancing past the 60s window prunes expired entries before inserting the next client.
    clock += 61_000;
    const afterExpiry = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 22, method: 'ping' }, { 'x-forwarded-for': '198.51.100.1' }),
    );
    expect(afterExpiry.status).toBe(200);
    expect(handler.rateBucketCount()).toBe(1);
  });
});
