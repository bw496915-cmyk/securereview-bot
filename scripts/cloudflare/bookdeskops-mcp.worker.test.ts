import { describe, expect, test } from 'bun:test';

import worker from './bookdeskops-mcp.worker.js';

const mcpWorker: {
  fetch: (req: Request, env: Record<string, unknown>) => Promise<Response>;
} = worker;

interface MockObj {
  json: unknown;
  uploaded: string;
}

function makeMockBucket(initial: Record<string, MockObj>) {
  const store = new Map<string, MockObj>(Object.entries(initial));
  const metaOf = (k: string, o: MockObj) => ({
    key: k,
    size: JSON.stringify(o.json).length,
    uploaded: new Date(o.uploaded),
    etag: 'etag-' + k,
    customMetadata: {},
  });
  return {
    get(k: string) {
      const entry = store.get(k);
      if (!entry) return Promise.resolve(null);
      return Promise.resolve({
        ...metaOf(k, entry),
        json() {
          return Promise.resolve(JSON.parse(JSON.stringify(entry.json)) as unknown);
        },
        text() {
          return Promise.resolve(JSON.stringify(entry.json));
        },
      });
    },
    head(k: string) {
      const entry = store.get(k);
      return Promise.resolve(entry ? metaOf(k, entry) : null);
    },
    list(opts?: { prefix?: string; limit?: number }) {
      const prefix = opts?.prefix ?? '';
      const objs = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .slice(0, opts?.limit ?? 100)
        .map(([k, o]) => ({
          key: k,
          size: JSON.stringify(o.json).length,
          uploaded: new Date(o.uploaded),
        }));
      return Promise.resolve({ objects: objs, truncated: false });
    },
  };
}

async function callTool(
  bucket: ReturnType<typeof makeMockBucket>,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const res = await mcpWorker.fetch(
    new Request('https://mcp.local/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
    { REPORTS_BUCKET: bucket },
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
    error?: { message?: string };
  };
  expect(body.error).toBeUndefined();
  expect(body.result?.isError).not.toBe(true);
  const text = body.result?.content?.[0]?.text ?? '{}';
  return JSON.parse(text) as Record<string, unknown>;
}

function patternFixture() {
  const oldDate = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  return {
    uploaded: oldDate,
    json: {
      schemaVersion: 1,
      generatedAt: oldDate,
      windowDays: 30,
      rowCount: 4,
      rows: [
        {
          customerId: 'AL1183',
          agentId: 'BRENTA',
          masterAgentId: 'NOLAWOLF',
          styles: ['closing_line_sharp'],
          ringClusterId: 'ring-NOLAWOLF',
          clvBps: 136,
        },
        {
          customerId: '36401_8',
          agentId: 'DANHOFER',
          masterAgentId: 'NOLAWOLF',
          styles: ['closing_line_sharp'],
          ringClusterId: 'ring-NOLAWOLF',
          clvBps: 2880,
        },
        {
          customerId: 'ABP202',
          agentId: 'ABP101',
          masterAgentId: 'ABP101',
          styles: ['closing_line_sharp'],
          ringClusterId: null,
          clvBps: 763,
        },
        {
          customerId: 'REC100',
          agentId: 'BROBOA50',
          masterAgentId: null,
          styles: ['recreational'],
          ringClusterId: null,
          clvBps: null,
        },
      ],
    },
  };
}

describe('bookdeskops-mcp Worker v1.2.3', () => {
  test('health and initialize report version 1.2.3 with 12 tools', async () => {
    const bucket = makeMockBucket({});
    const hRes = await mcpWorker.fetch(new Request('https://mcp.local/healthz'), {
      REPORTS_BUCKET: bucket,
    });
    expect(hRes.status).toBe(200);
    const hJson = (await hRes.json()) as { version?: string; toolCount?: number };
    expect(hJson.version).toBe('1.2.3');
    expect(hJson.toolCount).toBe(12);

    const initRes = await mcpWorker.fetch(
      new Request('https://mcp.local/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      }),
      { REPORTS_BUCKET: bucket },
    );
    const initJson = (await initRes.json()) as { result?: { serverInfo?: { version?: string } } };
    expect(initJson.result?.serverInfo?.version).toBe('1.2.3');
  });

  test('customer_pattern_search reads rows array (not just legacy keys), supports filters, and warns on staleness', async () => {
    const bucket = makeMockBucket({ 'customer-patterns/latest.json': patternFixture() });

    const all = (await callTool(bucket, 'customer_pattern_search', {})) as unknown as {
      rowsKey: string;
      totalRows: number;
      matchedCount: number;
      returnedCount: number;
      freshness: { stale: boolean; uploadStale: boolean };
      warnings?: string[];
    };
    expect(all.rowsKey).toBe('rows');
    expect(all.totalRows).toBe(4);
    expect(all.matchedCount).toBe(4);
    expect(all.returnedCount).toBe(4);
    expect(all.freshness.stale).toBe(true);
    expect(all.freshness.uploadStale).toBe(true);
    expect((all.warnings ?? []).length).toBeGreaterThan(0);

    const byCust = (await callTool(bucket, 'customer_pattern_search', {
      customerId: 'al1183',
    })) as unknown as { matchedCount: number; matched: Array<{ customerId: string }> };
    expect(byCust.matchedCount).toBe(1);
    expect(byCust.matched[0]?.customerId).toBe('AL1183');

    const byStyle = (await callTool(bucket, 'customer_pattern_search', {
      style: 'closing_line_sharp',
      limit: 1,
    })) as unknown as { matchedCount: number; returnedCount: number; truncated: boolean };
    expect(byStyle.matchedCount).toBe(3);
    expect(byStyle.returnedCount).toBe(1);
    expect(byStyle.truncated).toBe(true);

    const byRing = (await callTool(bucket, 'customer_pattern_search', {
      ringClusterId: 'ring-NOLAWOLF',
    })) as unknown as { matchedCount: number };
    expect(byRing.matchedCount).toBe(2);

    const freshObj = {
      uploaded: new Date().toISOString(),
      json: {
        generatedAt: new Date().toISOString(),
        rows: [{ customerId: 'NEW1', styles: ['recreational'] }],
      },
    };
    const freshBucket = makeMockBucket({ 'customer-patterns/latest.json': freshObj });
    const fresh = (await callTool(freshBucket, 'customer_pattern_search', {})) as unknown as {
      freshness: { stale: boolean };
      warnings?: string[];
    };
    expect(fresh.freshness.stale).toBe(false);
    expect(fresh.warnings).toBeUndefined();
  });

  test('wager_query and wager_describe detect stale row content dates despite fresh R2 upload', async () => {
    const freshUpload = new Date().toISOString();
    const bucket = makeMockBucket({
      'live-wagers/latest.json': {
        uploaded: freshUpload,
        json: {
          LIST: [
            {
              WagerNumber: 1,
              CustomerID: 'C1',
              InsertDateTime: '2026-12-14 10:00:00.000',
              AmountWagered: 5000,
              ShortDesc: 'NFL #901',
            },
            {
              WagerNumber: 2,
              CustomerID: 'C2',
              InsertDateTime: '2026-12-15 12:30:00.000',
              AmountWagered: 10000,
              ShortDesc: 'NBA #902',
            },
          ],
        },
      },
      'f402-bet-ticker/latest.json': {
        uploaded: freshUpload,
        json: { schemaVersion: 1, kind: 'f402-bet-ticker', rowCount: 5 },
      },
    });

    const q = (await callTool(bucket, 'wager_query', { limit: 10 })) as unknown as {
      matchedCount: number;
      returnedCount: number;
      sources: Array<{ key: string; contentWindow?: { minDate: string; maxDate: string } | null }>;
      freshness: {
        stale: boolean;
        uploadStale: boolean;
        contentStale: boolean;
        contentMaxDate: string;
      };
      warnings?: string[];
    };
    expect(q.matchedCount).toBe(2);
    expect(q.freshness.uploadStale).toBe(false);
    expect(q.freshness.contentStale).toBe(true);
    expect(q.freshness.stale).toBe(true);
    expect(q.freshness.contentMaxDate).toBe('2026-12-15');
    expect(q.warnings?.join(' ')).toContain('2026-12-15');

    const d = (await callTool(bucket, 'wager_describe', {})) as unknown as {
      freshness: { contentStale: boolean };
      sources: unknown[];
    };
    expect(d.freshness.contentStale).toBe(true);
    expect(d.sources).toHaveLength(2);

    const s = (await callTool(bucket, 'wager_search', { customerId: 'C1' })) as unknown as Record<
      string,
      { matched?: unknown[]; freshness?: { contentStale?: boolean } }
    >;
    const sLive = s['live-wagers/latest.json'];
    expect(sLive?.matched?.length).toBe(1);
    expect(sLive?.freshness?.contentStale).toBe(true);
  });
});
