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

  test('M1: rejects oversized JSON-RPC batches and charges batch length against rate limit atomically', async () => {
    let calls = 0;
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      maxBodyBytes: 64 * 1024,
      maxBatchSize: 20,
      rateLimitPerMinute: 4,
      getStore: () => {
        calls += 1;
        return Promise.resolve(makeMinimalStore());
      },
    });

    const fiftyItems = Array.from({ length: 50 }, (_, i) => ({
      jsonrpc: '2.0',
      id: i + 1,
      method: 'tools/call',
      params: { name: 'overview', arguments: {} },
    }));
    const oversized = await handler.fetch(mcpPost(fiftyItems, { 'x-forwarded-for': '10.0.0.1' }));
    expect(oversized.status).toBe(413);
    expect(calls).toBe(0);

    const makePingBatch = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' }));
    const first = await handler.fetch(mcpPost(makePingBatch(3), { 'x-forwarded-for': '10.0.0.2' }));
    expect(first.status).toBe(200);
    expect(((await first.json()) as unknown[]).length).toBe(3);

    const second = await handler.fetch(
      mcpPost(makePingBatch(3), { 'x-forwarded-for': '10.0.0.2' }),
    );
    expect(second.status).toBe(429);
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // Remaining 1 token is untouched by the rejected 3-item batch.
    const single = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 99, method: 'ping' }, { 'x-forwarded-for': '10.0.0.2' }),
    );
    expect(single.status).toBe(200);
  });

  test('M1: enforces atomic batch consumption under concurrent requests', async () => {
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      maxBodyBytes: 64 * 1024,
      maxBatchSize: 20,
      rateLimitPerMinute: 120,
      getStore: () => Promise.resolve(makeMinimalStore()),
    });

    const makePingBatch = (count: number, offset = 0) =>
      Array.from({ length: count }, (_, i) => ({
        jsonrpc: '2.0',
        id: offset + i + 1,
        method: 'ping',
      }));

    // Warm bucket for 10.0.0.3 to count = 100 (five 20-item batches).
    for (let i = 0; i < 5; i += 1) {
      const warm = await handler.fetch(
        mcpPost(makePingBatch(20, i * 20), { 'x-forwarded-for': '10.0.0.3' }),
      );
      expect(warm.status).toBe(200);
    }

    // Two concurrent 15-item batches compete for the remaining 20 tokens.
    const [resA, resB] = await Promise.all([
      handler.fetch(mcpPost(makePingBatch(15, 200), { 'x-forwarded-for': '10.0.0.3' })),
      handler.fetch(mcpPost(makePingBatch(15, 300), { 'x-forwarded-for': '10.0.0.3' })),
    ]);
    expect([resA.status, resB.status].sort((a, b) => a - b)).toEqual([200, 429]);

    // Exactly 5 tokens remain (120 - 100 - 15).
    const tail = await handler.fetch(
      mcpPost(makePingBatch(5, 400), { 'x-forwarded-for': '10.0.0.3' }),
    );
    expect(tail.status).toBe(200);
  });

  test('M2: blocks unauthenticated floods with a separate pre-auth bucket without draining post-auth quota', async () => {
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      rateLimitPerMinute: 2,
      preAuthRateLimitPerMinute: 10,
      getStore: () => Promise.resolve(makeMinimalStore()),
    });

    const statuses: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const res = await handler.fetch(
        mcpPost(
          { jsonrpc: '2.0', id: i, method: 'ping' },
          {
            authorization: 'Bearer wrong-token-0123456789abcdef',
            'x-forwarded-for': '198.51.100.7',
          },
        ),
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10).every((s) => s === 429)).toBe(true);
    expect(handler.preAuthBucketCount()).toBe(1);
    expect(handler.rateBucketCount()).toBe(0);

    // Different IP is unaffected; original IP is blocked pre-auth until window expires.
    const otherIp = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 101, method: 'ping' }, { 'x-forwarded-for': '198.51.100.8' }),
    );
    expect(otherIp.status).toBe(200);

    // Post-auth bucket for the flooded IP was never drained.
    let clock = 10_000_000;
    const timed = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      rateLimitPerMinute: 2,
      preAuthRateLimitPerMinute: 10,
      now: () => clock,
      getStore: () => Promise.resolve(makeMinimalStore()),
    });
    for (let i = 0; i < 10; i += 1) {
      const bad = await timed.fetch(
        mcpPost(
          { jsonrpc: '2.0', id: i, method: 'ping' },
          {
            authorization: 'Bearer wrong-token-0123456789abcdef',
            'x-forwarded-for': '198.51.100.9',
          },
        ),
      );
      expect(bad.status).toBe(401);
    }
    clock += 61_000;
    const ok1 = await timed.fetch(
      mcpPost({ jsonrpc: '2.0', id: 200, method: 'ping' }, { 'x-forwarded-for': '198.51.100.9' }),
    );
    const ok2 = await timed.fetch(
      mcpPost({ jsonrpc: '2.0', id: 201, method: 'ping' }, { 'x-forwarded-for': '198.51.100.9' }),
    );
    expect(ok1.status).toBe(200);
    expect(ok2.status).toBe(200);
  });

  test('M3: falls back to x-forwarded-for when cf-connecting-ip is empty or whitespace', async () => {
    const loggedTags: string[] = [];
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      rateLimitPerMinute: 1,
      onLog: (entry) => loggedTags.push(entry.clientTag),
      getStore: () => Promise.resolve(makeMinimalStore()),
    });

    const a1 = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { 'cf-connecting-ip': '', 'x-forwarded-for': '1.2.3.4, 9.9.9.9' },
      ),
    );
    expect(a1.status).toBe(200);

    const b1 = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 2, method: 'ping' },
        { 'cf-connecting-ip': '   ', 'x-forwarded-for': '5.6.7.8' },
      ),
    );
    expect(b1.status).toBe(200);

    const a2 = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 3, method: 'ping' },
        { 'cf-connecting-ip': '', 'x-forwarded-for': '1.2.3.4' },
      ),
    );
    expect(a2.status).toBe(429);
    expect(loggedTags).toEqual(['1.2.3.4', '5.6.7.8', '1.2.3.4']);
  });

  test('rejects spoofed proxy headers from non-loopback peers and canonicalizes IPv6 rate-limit keys', async () => {
    const loggedTags: string[] = [];
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      rateLimitPerMinute: 1,
      onLog: (entry) => loggedTags.push(entry.clientTag),
      getStore: () => Promise.resolve(makeMinimalStore()),
    });

    // IPv6 formatting variants must hit the same canonical rate-limit bucket
    const v6First = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { 'cf-connecting-ip': '2001:0db8:0000::0001' },
      ),
    );
    expect(v6First.status).toBe(200);
    const v6Second = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 2, method: 'ping' }, { 'cf-connecting-ip': '2001:db8::1' }),
    );
    expect(v6Second.status).toBe(429);

    // Non-loopback server peer must ignore spoofed cf-connecting-ip / x-forwarded-for
    const fakeExternalServer = {
      requestIP: () => ({ address: '::ffff:203.0.113.44', family: 'IPv6', port: 54321 }),
    } as unknown as Bun.Server<unknown>;
    const ext1 = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 3, method: 'ping' },
        { 'cf-connecting-ip': '198.51.100.1', 'x-forwarded-for': '198.51.100.2' },
      ),
      fakeExternalServer,
    );
    expect(ext1.status).toBe(200);
    const ext2 = await handler.fetch(
      mcpPost({ jsonrpc: '2.0', id: 4, method: 'ping' }, { 'cf-connecting-ip': '198.51.100.99' }),
      fakeExternalServer,
    );
    expect(ext2.status).toBe(429);
    expect(loggedTags).toEqual(['2001:db8::1', '2001:db8::1', '203.0.113.44', '203.0.113.44']);
  });

  test('M4: documents presence-only CF Access header check with Bearer token as server-side gate', async () => {
    const handler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: true,
      getStore: () => Promise.resolve(makeMinimalStore()),
    });

    const missingAccess = await handler.fetch(mcpPost({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    expect(missingAccess.status).toBe(401);

    const presencePlusBadBearer = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 2, method: 'ping' },
        {
          'cf-access-jwt-assertion': 'edge-verified-jwt-placeholder',
          authorization: 'Bearer invalid-token-0123456789abcdef',
        },
      ),
    );
    expect(presencePlusBadBearer.status).toBe(401);

    const presencePlusGoodBearer = await handler.fetch(
      mcpPost(
        { jsonrpc: '2.0', id: 3, method: 'ping' },
        { 'cf-access-jwt-assertion': 'edge-verified-jwt-placeholder' },
      ),
    );
    expect(presencePlusGoodBearer.status).toBe(200);
  });

  test('rejects out-of-range ports and returns sanitized 500 on unexpected handler errors', async () => {
    for (const port of [-1, 65536, Number.NaN, 1.5]) {
      await expect(
        startAuditMcpHttpServer({
          hostname: '127.0.0.1',
          port,
          bearerTokens: [VALID_TOKEN],
          getStore: () => Promise.resolve(makeMinimalStore()),
        }),
      ).rejects.toThrow(/Invalid Remote MCP HTTP port/i);
    }

    let callCount = 0;
    const midFlightThrowHandler = createAuditMcpHttpFetchHandler({
      bearerTokens: [VALID_TOKEN],
      requireCfAccess: false,
      now: () => {
        callCount += 1;
        if (callCount === 2) throw new Error('sensitive internal stack detail');
        return 1_000_000;
      },
      onLog: () => {
        // no-op
      },
      getStore: () => Promise.resolve(makeMinimalStore()),
    });
    const res = await midFlightThrowHandler.fetch(
      new Request('http://127.0.0.1:8791/health', { method: 'GET' }),
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body).toEqual({ error: 'Internal Server Error' });
    expect(JSON.stringify(body)).not.toContain('sensitive internal stack detail');
  });

  test('exposes separated server address properties on startAuditMcpHttpServer', async () => {
    const running = await startAuditMcpHttpServer({
      hostname: '127.0.0.1',
      port: 0,
      bearerTokens: [VALID_TOKEN],
      getStore: () => Promise.resolve(makeMinimalStore()),
    });
    try {
      expect(running.server).toMatchObject({
        protocol: 'http',
        hostname: '127.0.0.1',
        port: running.port,
        isLoopback: true,
        isIpLiteral: true,
        isIpv6: false,
      });
      expect(running.url).toBe(`${running.server.origin}/mcp`);
    } finally {
      await running.stop();
    }
  });
});
