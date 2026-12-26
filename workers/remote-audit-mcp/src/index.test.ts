import { describe, expect, test } from 'bun:test';

import worker, { type RemoteAuditWorkerEnv, type SnapshotR2Bucket } from './index.ts';

const VALID_TOKEN = 'worker-test-token-0123456789abcd';

function makeMockBucket(initial: Record<string, unknown>): SnapshotR2Bucket {
  const store = new Map<string, string>();
  for (const [k, v] of Object.entries(initial)) {
    store.set(k, JSON.stringify(v));
  }
  return {
    get: (key: string) => {
      const value = store.get(key);
      if (value === undefined) return Promise.resolve(null);
      return Promise.resolve({ text: () => Promise.resolve(value) });
    },
    list: (opts) => {
      const prefix = opts?.prefix ?? '';
      const limit = opts?.limit ?? 100;
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      const slice = keys.slice(0, limit);
      return Promise.resolve({
        objects: slice.map((key) => ({
          key,
          size: (store.get(key) ?? '').length,
          uploaded: new Date('2026-12-26T12:00:00Z'),
        })),
        truncated: keys.length > limit,
      });
    },
  };
}

function makeEnv(overrides: Partial<RemoteAuditWorkerEnv> = {}): RemoteAuditWorkerEnv {
  return {
    SNAPSHOT_BUCKET: makeMockBucket({
      'latest/overview.json': {
        domains: { gslive: { tickets: 10 }, fantasy402: { openLiability: 500 } },
      },
      'latest/freshness.json': {
        sourceCoverage: {
          sourceWindowShortfalls: [],
          scoring: { suppressedRules: [], reasons: [] },
        },
      },
      'latest/data_inventory.json': { ok: true, mode: 'sanitized-aggregate' },
    }),
    REMOTE_MCP_BEARER_TOKEN: VALID_TOKEN,
    SNAPSHOT_PREFIX: 'latest/',
    REQUIRE_CF_ACCESS: 'true',
    ...overrides,
  };
}

function postMcp(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://remote-mcp.example.com/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${VALID_TOKEN}`,
      'cf-access-client-id': 'test-client-id',
      'cf-access-client-secret': 'test-client-secret',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('Cloudflare Worker remote audit MCP', () => {
  test('serves /health and enforces CF-Access + Bearer auth fail-closed', async () => {
    const env = makeEnv();
    const health = await worker.fetch(new Request('https://remote-mcp.example.com/health'), env);
    expect(health.status).toBe(200);
    expect(((await health.json()) as { mode: string }).mode).toBe('sanitized-r2-read-only');

    const missingAccess = await worker.fetch(
      postMcp(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { 'cf-access-client-id': '', 'cf-access-client-secret': '' },
      ),
      env,
    );
    expect(missingAccess.status).toBe(401);

    const wrongToken = await worker.fetch(
      postMcp(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { authorization: 'Bearer wrong-token-0123456789abcdef' },
      ),
      env,
    );
    expect(wrongToken.status).toBe(401);

    const noSecretEnv = await worker.fetch(
      postMcp({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      makeEnv({ REMOTE_MCP_BEARER_TOKEN: '' }),
    );
    expect(noSecretEnv.status).toBe(503);
  });

  test('handles initialize, tools/list, R2 tools, resources, and missing objects cleanly', async () => {
    const env = makeEnv();

    const init = await worker.fetch(
      postMcp({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }),
      env,
    );
    expect(init.status).toBe(200);
    expect(init.headers.get('mcp-session-id')).toMatch(/^[0-9a-f-]{36}$/);

    const list = await worker.fetch(postMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), env);
    const listBody = (await list.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listBody.result.tools.map((t) => t.name)).toContain('remote_freshness');

    const ov = await worker.fetch(
      postMcp({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'remote_overview', arguments: {} },
      }),
      env,
    );
    const ovBody = (await ov.json()) as {
      result: { isError: boolean; structuredContent: { domains: { gslive: { tickets: number } } } };
    };
    expect(ovBody.result.isError).toBe(false);
    expect(ovBody.result.structuredContent.domains.gslive.tickets).toBe(10);

    const listSnaps = await worker.fetch(
      postMcp({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'remote_list_snapshots', arguments: { limit: 10 } },
      }),
      env,
    );
    const snapBody = (await listSnaps.json()) as {
      result: { structuredContent: { objects: Array<{ key: string }> } };
    };
    expect(snapBody.result.structuredContent.objects).toHaveLength(3);

    const missingContract = await worker.fetch(
      postMcp({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'remote_contract_summary', arguments: {} },
      }),
      env,
    );
    const missingBody = (await missingContract.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(missingBody.result.isError).toBe(true);
    expect(missingBody.result.content[0]?.text).toContain('not found');

    const unknownTool = await worker.fetch(
      postMcp({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'write_file', arguments: {} },
      }),
      env,
    );
    expect(((await unknownTool.json()) as { error: { code: number } }).error.code).toBe(-32601);

    const resList = await worker.fetch(
      postMcp({ jsonrpc: '2.0', id: 7, method: 'resources/list' }),
      env,
    );
    expect(
      ((await resList.json()) as { result: { resources: unknown[] } }).result.resources,
    ).toHaveLength(4);

    const resRead = await worker.fetch(
      postMcp({
        jsonrpc: '2.0',
        id: 8,
        method: 'resources/read',
        params: { uri: 'securereview://sanitized/freshness' },
      }),
      env,
    );
    expect(
      ((await resRead.json()) as { result: { contents: Array<{ mimeType: string }> } }).result
        .contents[0]?.mimeType,
    ).toBe('application/json');
  });

  test('rejects invalid JSON and oversized bodies', async () => {
    const env = makeEnv();
    const badJson = await worker.fetch(postMcp('{not-json'), env);
    expect(badJson.status).toBe(400);
    expect(((await badJson.json()) as { error: { code: number } }).error.code).toBe(-32700);

    const huge = await worker.fetch(postMcp('x'.repeat(70 * 1024)), env);
    expect(huge.status).toBe(413);

    const fiftyItemBatch = Array.from({ length: 50 }, (_, i) => ({
      jsonrpc: '2.0',
      id: i + 1,
      method: 'ping',
    }));
    const oversizedBatch = await worker.fetch(postMcp(fiftyItemBatch), env);
    expect(oversizedBatch.status).toBe(413);
  });
});
