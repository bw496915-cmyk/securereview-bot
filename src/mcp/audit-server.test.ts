import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { type AuditBotStore, loadAuditBotStore } from '../bot/store.ts';
import { readCustomerAuditRows } from '../tools/customer-audit-rows.ts';
import {
  AUDIT_MCP_SERVER_INFO,
  AUDIT_MCP_SERVER_INSTRUCTIONS,
  createAuditMcpRequestHandler,
  defaultAuditOutDir,
  defaultStoreFingerprint,
  startAuditMcpStdioServer,
} from './audit-server.ts';
import { createMcpClient } from './client.ts';

let baseStore: AuditBotStore;
let tempOutDir = '';
const tempDirs: string[] = [];

const handlerInit = async () => {
  if (!baseStore) {
    tempOutDir = await mkdtemp(join(tmpdir(), 'audit-mcp-store-'));
    tempDirs.push(tempOutDir);
    baseStore = await loadAuditBotStore(tempOutDir);
  }
  return baseStore;
};

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function rpc(
  id: number | string | null | undefined,
  method: string,
  params?: unknown,
): Record<string, unknown> {
  const msg: Record<string, unknown> = { jsonrpc: '2.0', method };
  if (id !== undefined) msg.id = id;
  if (params !== undefined) msg.params = params;
  return msg;
}

describe('Audit MCP JSON-RPC request handler', () => {
  test('defaultAuditOutDir honors AUDIT_OUT_DIR or falls back to project reports directory', () => {
    expect(defaultAuditOutDir({ AUDIT_OUT_DIR: '  C:/tmp/custom  ' })).toBe('C:/tmp/custom');
    expect(defaultAuditOutDir({ AUDIT_OUT_DIR: '   ' })).toContain('reports');
    expect(defaultAuditOutDir({})).toContain('audit');
  });

  test('handles initialize, ping, notifications and protocol errors', async () => {
    const store = await handlerInit();
    const h = createAuditMcpRequestHandler({ getStore: () => store, env: {} });

    const init = await h.handleMessage(rpc(1, 'initialize', { protocolVersion: '2025-11-25' }));
    expect(init).not.toBeNull();
    const initRes = init!.result as Record<string, unknown>;
    expect(initRes.protocolVersion).toBe('2025-11-25');
    expect(initRes.instructions).toBe(AUDIT_MCP_SERVER_INSTRUCTIONS);
    expect((initRes.serverInfo as Record<string, unknown>).name).toBe(AUDIT_MCP_SERVER_INFO.name);

    const initDefault = await h.handleMessage(rpc('abc', 'initialize'));
    expect((initDefault!.result as Record<string, unknown>).protocolVersion).toBe('2025-03-26');
    expect(initDefault!.id).toBe('abc');

    expect(await h.handleMessage(rpc(2, 'ping'))).toMatchObject({ id: 2, result: {} });
    expect(await h.handleMessage(rpc(undefined, 'notifications/initialized'))).toBeNull();
    expect(await h.handleMessage(rpc(3, 'notifications/custom'))).toBeNull();
    expect(await h.handleMessage(rpc(undefined, 'ping'))).toBeNull();

    expect(await h.handleMessage(null)).toMatchObject({ error: { code: -32600 } });
    expect(await h.handleMessage('nope')).toMatchObject({ error: { code: -32600 } });
    expect(await h.handleMessage({ jsonrpc: '2.0', id: 4 })).toMatchObject({
      id: 4,
      error: { code: -32600, message: 'Missing method' },
    });
    expect(await h.handleMessage({ jsonrpc: '2.0', method: 123 })).toBeNull();
    expect(await h.handleMessage(rpc(5, 'server/discover'))).toMatchObject({
      error: { code: -32601 },
    });
    expect(await h.handleMessage(rpc(null, 'unknown/method'))).toBeNull(); // null id treated as notification-less
    const nullIdInit = await h.handleMessage({ jsonrpc: '2.0', id: null, method: 'ping' });
    expect(nullIdInit).toBeNull();
    expect(await h.handleMessage(rpc(6, 'unknown/method'))).toMatchObject({
      id: 6,
      error: { code: -32601 },
    });
  });

  test('advertises and serves Manager Tools contract resources', async () => {
    const store = await handlerInit();
    const h = createAuditMcpRequestHandler({ getStore: () => store, env: {} });
    const init = await h.handleMessage(rpc(20, 'initialize', { protocolVersion: '2025-11-25' }));
    const caps = (init!.result as { capabilities: Record<string, unknown> }).capabilities;
    expect(caps).toMatchObject({ resources: { listChanged: false } });

    const listed = await h.handleMessage(rpc(21, 'resources/list', {}));
    const resources = (listed!.result as { resources: Array<{ uri: string }> }).resources;
    expect(resources.length).toBeGreaterThanOrEqual(10);
    expect(resources.map((r) => r.uri)).toContain('linepros-manager-tools://contract');
    expect(resources.map((r) => r.uri)).toContain('linepros-manager-tools://routes');
    expect(resources.map((r) => r.uri)).toContain('linepros-manager-tools://player-signals');
    expect(resources.map((r) => r.uri)).toContain('linepros-manager-tools://customer-management');
    expect(resources.map((r) => r.uri)).toContain('linepros-manager-tools://lp-data-service');

    const read = await h.handleMessage(
      rpc(22, 'resources/read', { uri: 'linepros-manager-tools://routes' }),
    );
    const contents = (read!.result as { contents: Array<{ mimeType: string; text: string }> })
      .contents;
    expect(contents[0]?.mimeType).toBe('application/json');
    const parsed = JSON.parse(contents[0]?.text ?? '{}') as {
      tool: string;
      topic: string;
      routes: { count: number };
    };
    expect(parsed).toMatchObject({ tool: 'manager_tools_contract', topic: 'routes' });
    expect(parsed.routes.count).toBe(39);

    const lpRead = await h.handleMessage(
      rpc(24, 'resources/read', { uri: 'linepros-manager-tools://lp-data-service' }),
    );
    const lpParsed = JSON.parse(
      (lpRead!.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? '{}',
    ) as {
      tool: string;
      topic: string;
      lpDataService?: { roomContracts: Record<string, unknown>; gsLiveCfg: unknown };
    };
    expect(lpParsed).toMatchObject({ tool: 'manager_tools_contract', topic: 'lp_data_service' });
    expect(Object.keys(lpParsed.lpDataService?.roomContracts ?? {})).toHaveLength(18);
    expect(lpParsed.lpDataService?.gsLiveCfg).toBeTruthy();

    const missing = await h.handleMessage(
      rpc(23, 'resources/read', { uri: 'linepros-manager-tools://nope' }),
    );
    expect(missing).toMatchObject({ error: { code: -32602 } });
  });

  test('lists and calls tools via MCP envelopes, returning structuredContent and isError on failures', async () => {
    const store = await handlerInit();
    const h = createAuditMcpRequestHandler({ getStore: () => store, env: {} });

    const listed = await h.handleMessage(rpc(10, 'tools/list', {}));
    const tools = (listed!.result as { tools: unknown[] }).tools;
    expect(tools).toHaveLength(16);
    expect((tools as Array<{ name: string }>).map((t) => t.name)).toContain(
      'manager_tools_contract',
    );
    expect((tools as Array<{ name: string }>).map((t) => t.name)).toContain('data_inventory');

    const called = await h.handleMessage(
      rpc(11, 'tools/call', {
        name: 'wager_issues',
        arguments: { category: 'past_posting', limit: 1 },
      }),
    );
    const res = called!.result as {
      content: Array<{ text: string }>;
      structuredContent: { totalMatched: number };
      isError?: boolean;
    };
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent.totalMatched).toBeGreaterThanOrEqual(0);
    const parsedText = JSON.parse(res.content[0]!.text) as { filters: { category: string } };
    expect(parsedText.filters.category).toBe('past_posting');

    const noArgs = await h.handleMessage(rpc(12, 'tools/call', { name: 'overview' }));
    expect(noArgs!.result).toHaveProperty('structuredContent');

    const badArgsType = await h.handleMessage(
      rpc(13, 'tools/call', { name: 'overview', arguments: [1, 2] }),
    );
    expect(badArgsType!.result).toMatchObject({ isError: true });

    const unknownTool = await h.handleMessage(rpc(14, 'tools/call', { name: 'nope' }));
    expect(unknownTool!.result).toMatchObject({ isError: true });

    const badInput = await h.handleMessage(
      rpc(15, 'tools/call', { name: 'winners', arguments: { limit: -5 } }),
    );
    expect(badInput!.result).toMatchObject({ isError: true });

    expect(await h.handleMessage(rpc(16, 'tools/call', {}))).toMatchObject({
      error: { code: -32602 },
    });
    expect(await h.handleMessage(rpc(17, 'tools/call', 'bad-params'))).toMatchObject({
      error: { code: -32602 },
    });
  });

  test('store cache TTL, in-flight dedupe, failure retry and getStore override', async () => {
    const store = await handlerInit();
    let clock = 1000;
    let calls = 0;
    const h = createAuditMcpRequestHandler({
      outDir: 'custom-out-dir',
      storeTtlMs: 100,
      now: () => clock,
      loadStore: async (dir) => {
        expect(dir).toBe('custom-out-dir');
        calls += 1;
        if (calls === 1) throw new Error('transient load failure');
        await Bun.sleep(10);
        return store;
      },
    });

    // Two concurrent tool calls after a failed load — first fails, second succeeds.
    const [fail, ok] = await Promise.all([
      h.handleMessage(rpc(20, 'tools/call', { name: 'overview' })),
      h.handleMessage(rpc(21, 'tools/call', { name: 'overview' })),
    ]);
    // Both share one in-flight promise, so both see the rejection result or one reloads depending on timing.
    expect([fail, ok].some((r) => (r?.result as { isError?: boolean } | undefined)?.isError)).toBe(
      true,
    );

    // Sequential retry succeeds and caches.
    const r1 = await h.handleMessage(rpc(22, 'tools/call', { name: 'overview' }));
    expect((r1!.result as { isError?: boolean }).isError).toBeUndefined();
    const callsAfterFirstSuccess = calls;
    await h.handleMessage(rpc(23, 'tools/call', { name: 'overview' }));
    expect(calls).toBe(callsAfterFirstSuccess); // served from cache

    clock += 200; // expire TTL
    await h.handleMessage(rpc(24, 'tools/call', { name: 'overview' }));
    expect(calls).toBe(callsAfterFirstSuccess + 1);

    // In-flight dedupe on cache miss: fire two concurrent calls after expiry.
    clock += 200;
    const concurrent = await Promise.all([h.resolveStore(), h.resolveStore()]);
    expect(concurrent[0]).toBe(concurrent[1]);

    // Explicit getStore takes precedence and never invokes loadStore.
    let customLoads = 0;
    const h2 = createAuditMcpRequestHandler({
      getStore: () => store,
      loadStore: () => {
        customLoads += 1;
        return Promise.resolve(store);
      },
    });
    await h2.handleMessage(rpc(25, 'tools/call', { name: 'overview' }));
    expect(customLoads).toBe(0);

    // Fingerprint-gated reload skips loadStore when on-disk snapshot is unchanged after TTL.
    let fp = 'run_summary.json:100:50';
    let fpLoads = 0;
    let fpClock = 1000;
    const h3 = createAuditMcpRequestHandler({
      outDir: '/unused',
      storeTtlMs: 100,
      now: () => fpClock,
      fingerprintStore: () => Promise.resolve(fp),
      loadStore: () => {
        fpLoads += 1;
        return Promise.resolve(store);
      },
    });
    await h3.resolveStore();
    expect(fpLoads).toBe(1);
    fpClock += 500;
    await h3.resolveStore();
    expect(fpLoads).toBe(1); // unchanged fingerprint reuses cachedStore
    fp = 'run_summary.json:200:55';
    fpClock += 500;
    await h3.resolveStore();
    expect(fpLoads).toBe(2); // changed fingerprint triggers reload
  });

  test('defaultStoreFingerprint tracks canonical summaries and loadAuditBotStore falls back cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-fp-'));
    tempDirs.push(dir);
    expect(await defaultStoreFingerprint(dir)).toBeNull();

    await writeFile(
      join(dir, 'customer_audit_summary.json'),
      JSON.stringify({ totalCustomers: 11, generatedAt: '2026-12-25T00:00:00Z' }),
      'utf8',
    );
    await writeFile(
      join(dir, 'customer_profiles_harvest.json'),
      JSON.stringify({ rows: [{ playerId: 'LEGACY1' }] }),
      'utf8',
    );
    const legacyStore = await loadAuditBotStore(dir);
    expect(legacyStore.customerAuditSummary?.totalCustomers).toBe(11);
    expect(legacyStore.customerProfilesHarvest).toHaveLength(1);

    const fp1 = await defaultStoreFingerprint(dir);
    expect(fp1).toContain('customer_audit_summary.json:');
    await writeFile(
      join(dir, 'customer-audit-summary.json'),
      JSON.stringify({ totalCustomers: 22, generatedAt: '2026-12-25T01:00:00Z' }),
      'utf8',
    );
    await writeFile(
      join(dir, 'customer-profiles-harvest.json'),
      JSON.stringify({ rows: [{ playerId: 'CANON1' }, { playerId: 'CANON2' }] }),
      'utf8',
    );
    const fp2 = await defaultStoreFingerprint(dir);
    expect(fp2).not.toBe(fp1);
    expect(fp2).toContain('customer-audit-summary.json:');

    const canonicalStore = await loadAuditBotStore(dir);
    expect(canonicalStore.customerAuditSummary?.totalCustomers).toBe(22);
    expect(canonicalStore.customerProfilesHarvest).toHaveLength(2);

    await writeFile(join(dir, 'fantasy402_summary.json'), JSON.stringify({ openCount: 5 }), 'utf8');
    const fp3 = await defaultStoreFingerprint(dir);
    expect(fp3).not.toBe(fp2);
    expect(fp3).toContain('fantasy402_summary.json:');
  });

  test('handleLine parses single, batch, empty and invalid JSON lines', async () => {
    const store = await handlerInit();
    const h = createAuditMcpRequestHandler({ getStore: () => store });
    expect(await h.handleLine('   ')).toBeNull();
    expect(await h.handleLine('{not json')).toMatchObject({ error: { code: -32700 } });
    expect(
      await h.handleLine(
        JSON.stringify([rpc(30, 'ping'), rpc(undefined, 'notifications/initialized')]),
      ),
    ).toHaveLength(1);
    expect(
      await h.handleLine(JSON.stringify([rpc(undefined, 'notifications/initialized'), null])),
    ).toHaveLength(1);
    expect(await h.handleLine(JSON.stringify([]))).toBeNull();
    expect(await h.handleLine(JSON.stringify(rpc(31, 'ping')))).toMatchObject({ id: 31 });
  });
});

describe('MCP stdio transport and real child process', () => {
  test('startAuditMcpStdioServer serializes newline-delimited JSON-RPC over streams and cleans up', async () => {
    const store = await handlerInit();
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (chunk: unknown) => {
      if (typeof chunk === 'string') chunks.push(chunk);
      else if (chunk instanceof Uint8Array) chunks.push(new TextDecoder().decode(chunk));
    });

    const running = startAuditMcpStdioServer({
      getStore: () => store,
      input,
      output,
    });

    input.write('\n');
    input.write('   \n');
    input.write('{invalid json\n');
    input.write(JSON.stringify(rpc(1, 'initialize')) + '\n');
    input.write(JSON.stringify(rpc(undefined, 'notifications/initialized')) + '\n');
    input.write(JSON.stringify([rpc(2, 'ping'), rpc(3, 'tools/list')]) + '\n');
    input.write(JSON.stringify(rpc(4, 'tools/call', { name: 'overview', arguments: {} })) + '\n');

    // Separately verify catch-recovery when output.write throws synchronously on one frame.
    const recoverInput = new PassThrough();
    const recoverOutput = new PassThrough();
    const recoverChunks: string[] = [];
    let writeAttempts = 0;
    recoverOutput.on('data', (c: unknown) => {
      if (c instanceof Uint8Array) recoverChunks.push(new TextDecoder().decode(c));
    });
    const origWrite = recoverOutput.write.bind(recoverOutput);
    const customOutput = {
      write(line: string): boolean {
        writeAttempts += 1;
        if (writeAttempts === 1) throw new Error('broken pipe once');
        return origWrite(line);
      },
    };
    const recoverRun = startAuditMcpStdioServer({
      getStore: () => store,
      input: recoverInput,
      output: customOutput as unknown as PassThrough,
    });
    recoverInput.write(JSON.stringify(rpc(100, 'ping')) + '\n');
    recoverInput.write(JSON.stringify(rpc(101, 'ping')) + '\n');
    await Bun.sleep(50);
    recoverRun.close();
    await recoverRun.done;
    expect(writeAttempts).toBe(2);
    expect(recoverChunks.join('')).toContain('"id":101');

    await Bun.sleep(80);
    input.end();
    const donePromise = running.done;
    running.close();
    await donePromise;

    const lines = chunks.join('').trim().split('\n').filter(Boolean);
    const parsed = lines.map((l) => JSON.parse(l) as unknown);
    const messages: Record<string, unknown>[] = [];
    for (const item of parsed) {
      if (Array.isArray(item)) {
        for (const sub of item) {
          if (sub && typeof sub === 'object') messages.push(sub as Record<string, unknown>);
        }
      } else if (item && typeof item === 'object') {
        messages.push(item as Record<string, unknown>);
      }
    }
    expect(messages.some((m) => (m.error as { code?: number } | undefined)?.code === -32700)).toBe(
      true,
    );
    expect(messages.some((m) => m.id === 1)).toBe(true);
    expect(messages.some((m) => m.id === 2)).toBe(true);
    expect(messages.some((m) => m.id === 3)).toBe(true);
    expect(messages.some((m) => m.id === 4)).toBe(true);
    expect(messages.some((m) => m.method === 'notifications/initialized')).toBe(false);
  });

  test('real spawned audit-mcp-server.ts works end-to-end with StdioMcpClient', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-sub-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'run_summary.json'),
      JSON.stringify({ generatedAt: '2026-12-22T00:00:00Z', tickets: 12 }),
      'utf8',
    );
    await writeFile(
      join(dir, 'data_quality_issues.csv'),
      'ticketId,betId,playerId,eventId,sport,marketId,marketKind,market,severity,code,message,evidence\nT1,B1,PL1,E1,NBA,5,total,OU,high,LOW_TIME_UNTIL_SCORE,within 15s,"{""timeUntilScoreSec"":8}"\n',
      'utf8',
    );

    const server = {
      id: 'local-audit-server',
      label: 'Local Audit MCP',
      description: '',
      transport: 'stdio' as const,
      command: process.execPath,
      args: [join(import.meta.dir, '..', '..', 'audit-mcp-server.ts')],
      env: { AUDIT_OUT_DIR: dir },
      headers: {},
      status: 'ready' as const,
      requiresToken: false,
      tokenEnvs: [],
      capabilities: ['tools'],
      source: 'custom' as const,
    };

    const client = createMcpClient(server, { timeoutMs: 20_000 });
    try {
      const init = await client.initialize();
      expect(init.serverInfo?.name).toBe('securereview-audit');
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toContain('wager_issues');

      const res = await client.callTool('wager_issues', { category: 'past_posting', limit: 5 });
      expect(res.isError).toBeFalsy();
      const structured = res.structuredContent as {
        totalMatched: number;
        findings: Array<{ playerIds: string[] }>;
      };
      expect(structured.totalMatched).toBe(1);
      expect(structured.findings[0]?.playerIds).toEqual(['PL1']);

      const err = await client.callTool('telegram_command', { command: '/runaudit' });
      expect(err.isError).toBe(true);
    } finally {
      client.close();
    }
  }, 30_000);

  test('audit-mcp-server.ts drains piped initialize + winners call before exiting on stdin EOF', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-eof-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'winner_breakdowns_summary.json'),
      JSON.stringify({ windowText: 'test window', domainCards: [] }),
      'utf8',
    );
    await writeFile(
      join(dir, 'winner_breakdowns.csv'),
      [
        'dimension,domain,sliceKey,channel,betType,subSport,marketId,metricScope,count,playerNetUsd,riskUsd,openRiskUsd,winRate,bookHoldPct',
        'subSport,gslive,NBA,live,straight,NBA,,settled,25,1250,5000,0,0.56,-25',
      ].join('\n') + '\n',
      'utf8',
    );

    const payload =
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25' },
      }) +
      '\n' +
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'winners', arguments: { domain: 'gslive', dimension: 'subSport' } },
      }) +
      '\n';

    const proc = Bun.spawn(
      [process.execPath, join(import.meta.dir, '..', '..', 'audit-mcp-server.ts')],
      {
        stdin: new Blob([payload]),
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
        env: { ...process.env, AUDIT_OUT_DIR: dir },
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { id?: number; result?: Record<string, unknown> });
    expect(lines).toHaveLength(2);
    expect(lines[0]?.id).toBe(1);
    expect(lines[1]?.id).toBe(2);
    expect(lines[1]?.result?.isError).toBeFalsy();
    const structured = lines[1]?.result?.structuredContent as {
      totalMatched: number;
      rows: Array<{ sliceKey: string }>;
    };
    expect(structured.totalMatched).toBe(1);
    expect(structured.rows[0]?.sliceKey).toBe('NBA');
  }, 30_000);

  test('winners cold fast path matches full callAuditTool path across valid, edge-case, and malformed inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-winners-parity-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'winner_breakdowns_summary.json'),
      JSON.stringify({
        windowText: 'parity window',
        domainCards: [{ domain: 'gslive', label: 'LinePros Live' }],
        subSportComparison: [{ subSport: 'NBA' }],
        basisNotes: ['basis note'],
        sourceWarnings: ['sample warning'],
      }),
      'utf8',
    );
    await writeFile(
      join(dir, 'winner_breakdowns.csv'),
      [
        'dimension,domain,sliceKey,channel,betType,subSport,marketId,metricScope,unitBasis,count,wins,losses,winRate,riskUsd,playerNetUsd,bookHoldPct,openTickets,openRiskUsd,openToWinUsd,evSumUsd,distinctTickets,customers,sampleFlag',
        'subSport,gslive,NBA,live,straight,NBA,5,settled,tickets,40,22,18,0.55,10000,1200,-12,0,0,0,300,40,12,ok',
        'subSport,gslive,NFL,live,parlay,NFL,6,settled,tickets,10,4,6,0.4,5000,-800,16,0,0,0,-100,10,5,low',
        'channel,gsbuilder,sgp,sgp,sgp,NBA,7,settled,legs,25,10,15,0.4,4000,,,-1,0,0,0,25,9,ok',
        'domain,fantasy402,fantasy402,internet,straight,MLB,8,open_liability,wagers,15,,,,0,,0,15,7500,9000,0,15,7,open',
      ].join('\n') + '\n',
      'utf8',
    );

    const loadedStore = await loadAuditBotStore(dir);
    const fastHandler = createAuditMcpRequestHandler({ outDir: dir, env: {} });
    const fullHandler = createAuditMcpRequestHandler({ getStore: () => loadedStore, env: {} });

    const cases: Array<{ label: string; args: unknown }> = [
      { label: 'default args', args: {} },
      {
        label: 'filtered gslive subSport',
        args: { domain: 'gslive', dimension: 'subSport', limit: 20 },
      },
      { label: 'empty domain', args: { domain: '' } },
      { label: 'all domains', args: { domain: 'all' } },
      { label: 'f402 alias', args: { domain: 'f402' } },
      { label: 'invalid / host-smuggling domain', args: { domain: 'evilbookdeskops.com' } },
      { label: 'wrong-type limit', args: { limit: 'not-a-number' } },
      { label: 'out-of-range limit 0', args: { limit: 0 } },
      { label: 'null sortBy', args: { sortBy: null } },
      { label: 'bogus sortBy', args: { sortBy: 'bogus' } },
      { label: 'bogus sortOrder', args: { sortOrder: 'bogus' } },
      { label: 'negative minCount', args: { minCount: -1 } },
      { label: 'unknown arg', args: { bogus: 1 } },
      { label: 'string arguments', args: 'raw-string' },
      { label: 'array arguments', args: ['a', 'b'] },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i]!;
      const req = rpc(100 + i, 'tools/call', { name: 'winners', arguments: tc.args });
      const fastRes = await fastHandler.handleMessage(req);
      const fullRes = await fullHandler.handleMessage(req);
      expect(fastRes, tc.label).toEqual(fullRes);
    }
  });

  test('readCustomerAuditRows prefers canonical summary, falls back to legacy, and checks required columns', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-customer-rows-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'customer_audit.csv'),
      'customerId,agent,tier,auditScore,domainsCount,rules\nC1,AG1,high,80,2,closing_line_sharp\n',
      'utf8',
    );
    await writeFile(
      join(dir, 'customer_audit_summary.json'),
      JSON.stringify({ totalCustomers: 1, flaggedOrWatchCustomers: 1, byTier: { high: 1 } }),
      'utf8',
    );
    const legacy = await readCustomerAuditRows(dir);
    expect(legacy.customerAuditRows).toHaveLength(1);
    expect(legacy.customerAuditSummary?.totalCustomers).toBe(1);

    await writeFile(
      join(dir, 'customer-audit-summary.json'),
      JSON.stringify({ totalCustomers: 99, flaggedOrWatchCustomers: 2, byTier: { high: 2 } }),
      'utf8',
    );
    const canonical = await readCustomerAuditRows(dir);
    expect(canonical.customerAuditSummary?.totalCustomers).toBe(99);

    const noSummary = await readCustomerAuditRows(dir, { includeSummary: false });
    expect(noSummary.customerAuditSummary).toBeNull();

    const badDir = await mkdtemp(join(tmpdir(), 'audit-customer-rows-bad-'));
    tempDirs.push(badDir);
    await writeFile(join(badDir, 'customer_audit.csv'), 'customerId,agent\nC1,AG1\n', 'utf8');
    await expect(readCustomerAuditRows(badDir)).rejects.toThrow(/schema mismatch/i);
  });

  test('customer_base cold fast path matches full callAuditTool path across valid, edge-case, and malformed inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-customer-parity-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'customer-audit-summary.json'),
      JSON.stringify({
        totalCustomers: 4,
        flaggedOrWatchCustomers: 3,
        byTier: { high: 1, medium: 1, watch: 1, none: 1 },
        bookAlertCleanElsewhereCount: 0,
        crossDomainFlaggedCount: 1,
        closingLineSharpCount: 1,
        ringCustomerCount: 0,
        unthrottledSharpCount: 1,
        customerPatternsAgeDays: 1,
        customerPatternsStale: false,
        customerPatternsGeneratedAt: '2026-12-26T00:00:00Z',
        f402TickerAsOf: '2026-12-26T00:00:00Z',
        sourceWarnings: ['parity warning'],
      }),
      'utf8',
    );
    await writeFile(
      join(dir, 'customer_audit.csv'),
      [
        'priorityRank,customerId,agent,masterAgent,baseStem,handles,tier,auditScore,ruleCount,rules,reasons,domainsCount,inGsLive,inGsBuilder,inF402Live,inCustomerPatterns,cpStyles,cpSharpAxis,cpClvBps,cpNetUsd,gsSeverity,gsProfit,gsThrottle,ppmSeverity,ppmProfit,ppmPosEvLegs,f402Wagers,f402OpenRisk,f402AlertWagers,f402BlockedWagers,f402CrossWriterWagers,f402Flags,f402Rules',
        '1,CUST1,AG1,MA1,CUST1,CUST1,high,85,1,closing_line_sharp,Strong CLV,3,true,true,true,true,sharp,90,120,5000,high,1000,none,medium,200,5,4,300,1,0,0,1,alert',
        '2,CUST2,AG1,MA1,CUST2,CUST2,medium,55,1,cross_domain_flagged,Two domains,2,true,true,false,false,,0,,,medium,400,none,watch,100,2,0,0,0,0,0,0,',
        '3,CUST3,AG2,MA2,CUST3,CUST3,watch,30,1,settlement_or_profile_anomaly,Check profile,1,true,false,false,false,,0,,,watch,50,none,none,0,0,0,0,0,0,0,0,',
        '4,CUST4,AG3,MA3,CUST4,CUST4,none,5,0,,Clean,1,true,false,false,false,,0,,,none,-20,none,none,0,0,0,0,0,0,0,0,',
      ].join('\n') + '\n',
      'utf8',
    );

    const loadedStore = await loadAuditBotStore(dir);
    const fastHandler = createAuditMcpRequestHandler({ outDir: dir, env: {} });
    const fullHandler = createAuditMcpRequestHandler({ getStore: () => loadedStore, env: {} });

    const normalize = (res: Record<string, unknown> | null) => {
      if (!res) return res;
      const result = res.result as
        | {
            isError?: boolean;
            content?: Array<{ type: string; text: string }>;
            structuredContent?: Record<string, unknown>;
          }
        | undefined;
      if (!result || result.isError || !result.structuredContent) return res;
      const clone = structuredClone(res) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent: Record<string, unknown>;
        };
      };
      expect(typeof clone.result.structuredContent.snapshotLoadedAt).toBe('string');
      clone.result.structuredContent.snapshotLoadedAt = '<ISO>';
      clone.result.content[0]!.text = JSON.stringify(clone.result.structuredContent, null, 2);
      return clone;
    };

    const cases: Array<{ label: string; args: unknown }> = [
      { label: 'default args', args: {} },
      { label: 'tier high', args: { tier: 'high' } },
      { label: 'tier flagged', args: { tier: 'flagged' } },
      { label: 'rule filter', args: { rule: 'closing_line_sharp' } },
      { label: 'agent filter', args: { agent: 'ag1' } },
      { label: 'query filter', args: { query: 'strong clv' } },
      { label: 'minScore filter', args: { minScore: 50 } },
      { label: 'minDomains filter', args: { minDomains: 3 } },
      { label: 'limit 2', args: { limit: 2 } },
      { label: 'aggressive policy', args: { policyProfile: 'aggressive' } },
      { label: 'malformed tier evilbookdeskops.com', args: { tier: 'evilbookdeskops.com' } },
      { label: 'limit 0', args: { limit: 0 } },
      { label: 'negative minScore', args: { minScore: -1 } },
      { label: 'unknown arg', args: { bogus: 1 } },
      { label: 'non-object args', args: 'raw-string' },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i]!;
      const req = rpc(200 + i, 'tools/call', { name: 'customer_base', arguments: tc.args });
      const fastRes = await fastHandler.handleMessage(req);
      const fullRes = await fullHandler.handleMessage(req);
      expect(normalize(fastRes), tc.label).toEqual(normalize(fullRes));
    }
  });

  test('audit_policy cold fast path matches full callAuditTool path across valid, edge-case, and malformed inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-policy-parity-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'customer_audit.csv'),
      ['customerId,tier,auditScore', 'C1,high,75', 'C2,medium,50', 'C3,watch,25', 'C4,none,5'].join(
        '\n',
      ) + '\n',
      'utf8',
    );

    const loadedStore = await loadAuditBotStore(dir);
    const fastHandler = createAuditMcpRequestHandler({ outDir: dir, env: {} });
    const fullHandler = createAuditMcpRequestHandler({ getStore: () => loadedStore, env: {} });

    const cases: Array<{ label: string; args: unknown }> = [
      { label: 'default args (simulate true)', args: {} },
      { label: 'simulate false (0 files)', args: { simulate: false } },
      { label: 'conservative simulate true', args: { profile: 'conservative', simulate: true } },
      { label: 'aggressive simulate false', args: { profile: 'aggressive', simulate: false } },
      {
        label: 'custom overrides',
        args: {
          profile: 'balanced',
          overrides: { tierCutoffs: { high: 60, medium: 35, watch: 15 } },
        },
      },
      { label: 'invalid profile evilbookdeskops.com', args: { profile: 'evilbookdeskops.com' } },
      { label: 'wrong-type simulate', args: { simulate: 'maybe' } },
      { label: 'unknown arg', args: { bogus: 1 } },
      { label: 'non-object args', args: ['a'] },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i]!;
      const req = rpc(300 + i, 'tools/call', { name: 'audit_policy', arguments: tc.args });
      const fastRes = await fastHandler.handleMessage(req);
      const fullRes = await fullHandler.handleMessage(req);
      expect(fastRes, tc.label).toEqual(fullRes);
    }
  });

  test('manager_tools_contract cold fast path matches full callAuditTool path across valid, edge-case, and malformed inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-contract-parity-'));
    tempDirs.push(dir);
    const loadedStore = await loadAuditBotStore(dir);
    const fastHandler = createAuditMcpRequestHandler({ outDir: dir, env: {} });
    const fullHandler = createAuditMcpRequestHandler({ getStore: () => loadedStore, env: {} });

    const cases: Array<{ label: string; args: unknown }> = [
      { label: 'default args', args: {} },
      { label: 'channels topic', args: { topic: 'channels' } },
      { label: 'routes + gslive domain', args: { topic: 'routes', domain: 'gslive' } },
      { label: 'wagerId classification', args: { wagerId: '123456' } },
      { label: 'invalid topic', args: { topic: 'bogus' } },
      { label: 'invalid domain evilbookdeskops.com', args: { domain: 'evilbookdeskops.com' } },
      { label: 'unknown arg', args: { bogus: 1 } },
      { label: 'non-object args', args: 'raw' },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i]!;
      const req = rpc(400 + i, 'tools/call', {
        name: 'manager_tools_contract',
        arguments: tc.args,
      });
      const fastRes = await fastHandler.handleMessage(req);
      const fullRes = await fullHandler.handleMessage(req);
      expect(fastRes, tc.label).toEqual(fullRes);
    }
  });

  test('data_inventory cold fast path matches full callAuditTool path across valid, edge-case, and malformed inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-inventory-parity-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'run_summary.json'),
      JSON.stringify({
        generatedAt: '2026-12-26T12:00:00Z',
        tickets: 10,
        sourceCoverage: {
          reportWindow: { from: '2026-12-20T00:00:00Z', to: '2026-12-26T00:00:00Z' },
          sourceWindowShortfalls: [],
          scoring: { suppressedRules: [], reasons: [] },
        },
      }),
      'utf8',
    );
    await writeFile(join(dir, 'ppm_summary.json'), JSON.stringify({ tickets: 5 }), 'utf8');
    await writeFile(
      join(dir, 'customer-audit-summary.json'),
      JSON.stringify({ totalCustomers: 2 }),
      'utf8',
    );
    await writeFile(join(dir, 'profiling_summary.json'), JSON.stringify({ legs: 10 }), 'utf8');

    const loadedStore = await loadAuditBotStore(dir);
    const fastHandler = createAuditMcpRequestHandler({ outDir: dir, env: {} });
    const fullHandler = createAuditMcpRequestHandler({ getStore: () => loadedStore, env: {} });

    const normalize = (res: Record<string, unknown> | null) => {
      if (!res) return res;
      const result = res.result as
        | {
            isError?: boolean;
            content?: Array<{ type: string; text: string }>;
            structuredContent?: Record<string, unknown>;
          }
        | undefined;
      if (!result || result.isError || !result.structuredContent) return res;
      const clone = structuredClone(res) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent: Record<string, unknown>;
        };
      };
      const scrub = (obj: unknown): void => {
        if (!obj || typeof obj !== 'object') return;
        const rec = obj as Record<string, unknown>;
        for (const [k, v] of Object.entries(rec)) {
          if (
            (k === 'generatedAt' || k === 'checkedAt' || k === 'ageSec' || k === 'ageSeconds') &&
            (typeof v === 'string' || typeof v === 'number')
          ) {
            rec[k] = '<NOW>';
          } else if (v && typeof v === 'object') {
            scrub(v);
          }
        }
      };
      scrub(clone.result.structuredContent);
      clone.result.content[0]!.text = JSON.stringify(clone.result.structuredContent, null, 2);
      return clone;
    };

    const cases: Array<{ label: string; args: unknown }> = [
      { label: 'default args', args: {} },
      { label: 'no rollup no sessions', args: { includeRollup: false, includeSessions: false } },
      { label: 'custom staleAfterHours and maxDepth', args: { staleAfterHours: 12, maxDepth: 2 } },
      { label: 'out-of-range maxDepth', args: { maxDepth: 99 } },
      { label: 'unknown arg', args: { bogus: 1 } },
      { label: 'non-object args', args: 'raw' },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i]!;
      const req = rpc(500 + i, 'tools/call', { name: 'data_inventory', arguments: tc.args });
      const fastRes = await fastHandler.handleMessage(req);
      const fullRes = await fullHandler.handleMessage(req);
      expect(normalize(fastRes), tc.label).toEqual(normalize(fullRes));
    }
  });

  test('overview cold fast path matches full callAuditTool path across valid, edge-case, fallback, and malformed inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-overview-parity-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'run_summary.json'),
      JSON.stringify({
        generatedAt: '2026-12-26T12:00:00Z',
        reconciliationGatePassed: false,
        reconciliationGateReason: 'synthetic gap',
        reportErrors: { ppm: 'sample warning' },
        droppedBetRows: 3,
        sourceCoverage: {
          reportWindow: { from: '2026-12-20T00:00:00Z', to: '2026-12-26T00:00:00Z' },
          sourceWindowShortfalls: [],
          scoring: { suppressedRules: [], reasons: [] },
        },
      }),
      'utf8',
    );
    await writeFile(
      join(dir, 'data_quality_issues.csv'),
      'code,severity\nPAST_POST,high\nPAST_POST,medium\nREGRADE,low\n',
      'utf8',
    );
    await writeFile(
      join(dir, 'ppm_player_scores.csv'),
      'playerId,severity\nP1,high\nP2,none\n',
      'utf8',
    );
    await writeFile(
      join(dir, 'ppm_cobet_linkage.csv'),
      'sharpPlayerId,peerPlayerId,ipCrossRefStatus\nP1,P2,dedicated_ip_match\n',
      'utf8',
    );
    await writeFile(join(dir, 'linkage_clusters.csv'), 'clusterId,members\nC1,P1;P2\n', 'utf8');

    const loadedStore = await loadAuditBotStore(dir);
    const fastHandler = createAuditMcpRequestHandler({ outDir: dir, env: {} });
    const fullHandler = createAuditMcpRequestHandler({ getStore: () => loadedStore, env: {} });

    const normalize = (res: Record<string, unknown> | null) => {
      if (!res) return res;
      const result = res.result as
        | {
            isError?: boolean;
            content?: Array<{ type: string; text: string }>;
            structuredContent?: Record<string, unknown>;
          }
        | undefined;
      if (!result || result.isError || !result.structuredContent) return res;
      const clone = structuredClone(res) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent: Record<string, unknown>;
        };
      };
      clone.result.structuredContent.loadedAt = '<NOW>';
      const dc = clone.result.structuredContent.dataCompleteness as
        Record<string, unknown> | undefined;
      if (dc && typeof dc.generatedAt === 'string') dc.generatedAt = '<NOW>';
      clone.result.content[0]!.text = JSON.stringify(clone.result.structuredContent, null, 2);
      return clone;
    };

    const cases: Array<{ label: string; args: unknown }> = [
      { label: 'default args (no domains_summary fallback)', args: {} },
      { label: 'includeRules true', args: { includeRules: true } },
      { label: 'includeRules false', args: { includeRules: false } },
      { label: 'includeRules string true', args: { includeRules: 'true' } },
      { label: 'malformed includeRules', args: { includeRules: 'maybe' } },
      { label: 'unknown arg', args: { bogus: 1 } },
      { label: 'evilbookdeskops.com domain arg', args: { domain: 'evilbookdeskops.com' } },
      { label: 'non-object args', args: 'raw' },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i]!;
      const req = rpc(600 + i, 'tools/call', { name: 'overview', arguments: tc.args });
      const fastRes = await fastHandler.handleMessage(req);
      const fullRes = await fullHandler.handleMessage(req);
      expect(normalize(fastRes), tc.label).toEqual(normalize(fullRes));
    }

    // With domains_summary.json present, fast path matches full path directly without reading ppm_player_scores.csv.
    const withRollupDir = await mkdtemp(join(tmpdir(), 'audit-mcp-overview-rollup-'));
    tempDirs.push(withRollupDir);
    await writeFile(
      join(withRollupDir, 'run_summary.json'),
      JSON.stringify({
        generatedAt: '2026-12-26T12:00:00Z',
        sourceCoverage: {
          reportWindow: { from: '2026-12-20T00:00:00Z', to: '2026-12-26T00:00:00Z' },
          sourceWindowShortfalls: [],
          scoring: { suppressedRules: [], reasons: [] },
        },
      }),
      'utf8',
    );
    await writeFile(
      join(withRollupDir, 'domains_summary.json'),
      JSON.stringify({
        gslive: { label: 'LinePros Live', tickets: 42 },
        gsbuilder: { label: 'LinePros Props & SGP', tickets: 7 },
      }),
      'utf8',
    );
    const rollupStore = await loadAuditBotStore(withRollupDir);
    const rollupFast = createAuditMcpRequestHandler({ outDir: withRollupDir, env: {} });
    const rollupFull = createAuditMcpRequestHandler({ getStore: () => rollupStore, env: {} });
    expect(
      normalize(
        await rollupFast.handleMessage(rpc(620, 'tools/call', { name: 'overview', arguments: {} })),
      ),
      'with domains_summary.json',
    ).toEqual(
      normalize(
        await rollupFull.handleMessage(rpc(620, 'tools/call', { name: 'overview', arguments: {} })),
      ),
    );

    // Custom-store override defers to injected store instead of disk fast path.
    const customStore = {
      ...rollupStore,
      runSummary: { ...rollupStore.runSummary, droppedBetRows: 999 },
    };
    const customHandler = createAuditMcpRequestHandler({
      outDir: withRollupDir,
      getStore: () => customStore,
      env: {},
    });
    const customRes = (await customHandler.handleMessage(
      rpc(621, 'tools/call', { name: 'overview', arguments: {} }),
    )) as { result: { structuredContent: { dataQuality: { droppedBetRows: number } } } };
    expect(customRes.result.structuredContent.dataQuality.droppedBetRows, 'custom getStore').toBe(
      999,
    );
  });

  test('ip_lookup cold fast path matches full callAuditTool path across 4-file, 7-file, edge, and malformed inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-mcp-ip-parity-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'ppm_cobet_linkage.csv'),
      [
        'sharpPlayerId,peerPlayerId,sharpAgent,peerAgent,ipCrossRefStatus,dedicatedSharedIps,relaySharedIps,matchingPlays,medianDeltaSec,timingRole,confidenceScore',
        'P1,P2,AG1,AG2,dedicated_ip_match,5.5.5.5,,4,12,leader,92',
        'P3,P4,AG3,AG4,relay_only,,10.0.0.1,2,30,follower,55',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      join(dir, 'linkage_edges.csv'),
      [
        'playerA,playerB,agentA,agentB,dedicatedIps,relayIps,confidenceScore,primarySignal,syncCoBets',
        'P1,P2,AG1,AG2,1.2.3.4,,88,shared_ip,3',
        'P3,P4,AG3,AG4,,10.0.0.1,42,relay_ip,1',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      join(dir, 'ppm_cobet_evidence.csv'),
      [
        'eventId,sharedIp,sharpPlayerId,peerPlayerId,leaderId,followerId,leaderBetTimeIso,followerBetTimeIso,deltaSec,oddsMove,priceImpact,market',
        'E1,5.5.5.5,P1,P2,P1,P2,2026-12-26T12:00:00Z,2026-12-26T12:00:12Z,12,5,high,points',
        'E2,10.0.0.1,P3,P4,P3,P4,2026-12-26T12:05:00Z,2026-12-26T12:05:30Z,30,2,low,rebounds',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      join(dir, 'linkage_clusters.csv'),
      [
        'clusterId,label,members,dedicatedIps,combinedProfit',
        'C1,Cluster One,P1;P2,5.5.5.5,1200',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      join(dir, 'account_linkage.csv'),
      ['playerId,canonicalKey,linkedCount', 'P1,CAN_P1,2'].join('\n'),
      'utf8',
    );
    await writeFile(
      join(dir, 'player_scores.csv'),
      ['playerId,agent,severity,tickets,profit', 'P1,AG1,high,25,1500'].join('\n'),
      'utf8',
    );
    await writeFile(
      join(dir, 'player_forensics.csv'),
      ['playerId,ipCount,sameIpFlaggedPeers,userGroupIds', 'P1,3,P2,G1'].join('\n'),
      'utf8',
    );

    const loadedStore = await loadAuditBotStore(dir);
    const fastHandler = createAuditMcpRequestHandler({ outDir: dir, env: {} });
    const fullHandler = createAuditMcpRequestHandler({ getStore: () => loadedStore, env: {} });

    const cases: Array<{ label: string; args: unknown }> = [
      { label: '4-file default args', args: {} },
      { label: '4-file ip 5.5.5.5', args: { ip: '5.5.5.5' } },
      { label: '4-file ip 10.0.0.1 limit 2', args: { ip: '10.0.0.1', limit: 2 } },
      { label: '4-file ip no match', args: { ip: '192.0.2.99' } },
      { label: '7-file playerId P1', args: { playerId: 'P1' } },
      {
        label: '7-file lowercase p1 + ip + limit 1',
        args: { playerId: 'p1', ip: '1.2.3.4', limit: 1 },
      },
      { label: '7-file unknown playerId', args: { playerId: 'UNKNOWN_X' } },
      { label: 'malformed limit 0', args: { limit: 0 } },
      { label: 'malformed limit 201', args: { limit: 201 } },
      { label: 'ip evilbookdeskops.com', args: { ip: 'evilbookdeskops.com' } },
      { label: 'unknown arg', args: { unknownKey: 1 } },
      { label: 'non-object args', args: 'raw' },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i]!;
      const req = rpc(700 + i, 'tools/call', { name: 'ip_lookup', arguments: tc.args });
      const fastRes = await fastHandler.handleMessage(req);
      const fullRes = await fullHandler.handleMessage(req);
      expect(fastRes, tc.label).toEqual(fullRes);
    }

    // Custom-store override defers to injected store instead of disk fast path.
    const customStore = { ...loadedStore, ppmCoBetLinks: [] };
    const customHandler = createAuditMcpRequestHandler({
      outDir: dir,
      getStore: () => customStore,
      env: {},
    });
    const customRes = (await customHandler.handleMessage(
      rpc(720, 'tools/call', { name: 'ip_lookup', arguments: { ip: '5.5.5.5' } }),
    )) as { result: { structuredContent: { summary: { ppmLinksMatched: number } } } };
    expect(customRes.result.structuredContent.summary.ppmLinksMatched, 'custom getStore').toBe(0);
  });
});
