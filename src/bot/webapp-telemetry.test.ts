import { describe, expect, test } from 'bun:test';

import type { CronJobLedgerEntry } from '../core/cron-scheduler.ts';
import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import { startMiniAppServer } from './webapp.ts';

const API_KEY = 'telemetry-test-key';

const SAMPLE_CRONS: CronJobLedgerEntry[] = [
  {
    id: 'cron:f402',
    cronExpr: '* * * * *',
    running: false,
    runs: 3,
    skippedOverlaps: 1,
    successes: 2,
    failures: 1,
    consecutiveFailures: 0,
    lastRunAt: '2026-01-01T00:02:00.000Z',
    lastOkAt: '2026-01-01T00:02:01.000Z',
    lastErrorAt: '2026-01-01T00:01:01.000Z',
    lastDurationMs: 42.5,
    lastError: null,
    coolingDownUntil: null,
    rateLimitedCount: 0,
  },
];

describe('Mini App /api/telemetry endpoint', () => {
  test('requires API key and returns diagnostics, crons, stage timings, and memory', async () => {
    const store = await loadMiniAppFixtureStore();
    store.runSummary.stageTimingsMs = { loadInput: 1.2, normalize: 2.3 };
    store.runSummary.totalDurationMs = 3.5;

    const server = startMiniAppServer({
      port: 0,
      hostname: '127.0.0.1',
      apiKey: API_KEY,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: () => Promise.resolve([]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
      getCronStatus: () => SAMPLE_CRONS,
    });

    try {
      const url = `http://127.0.0.1:${server.port}/api/telemetry`;
      const unauth = await fetch(url);
      expect(unauth.status).toBe(401);

      const res = await fetch(url, { headers: { 'x-api-key': API_KEY } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        serverTime: string;
        diagnostics: {
          fetchStatus: Record<string, number>;
          fetchTtfb: Record<string, number>;
          fetchTotal: Record<string, number>;
          sqliteQuery: Record<string, number>;
        };
        crons: CronJobLedgerEntry[];
        stageTimingsMs: Record<string, number> | null;
        totalDurationMs: number | null;
        memory: { rssMb: number; heapUsedMb: number };
      };
      expect(body.ok).toBe(true);
      expect(typeof body.serverTime).toBe('string');
      expect(body.diagnostics).toBeDefined();
      expect(body.diagnostics.fetchStatus).toBeDefined();
      expect(body.diagnostics.fetchTtfb).toBeDefined();
      expect(body.diagnostics.fetchTotal).toBeDefined();
      expect(body.diagnostics.sqliteQuery).toBeDefined();
      expect(body.crons).toEqual(SAMPLE_CRONS);
      expect(body.stageTimingsMs).toEqual({ loadInput: 1.2, normalize: 2.3 });
      expect(body.totalDurationMs).toBe(3.5);
      expect(typeof body.memory.rssMb).toBe('number');
      expect(typeof body.memory.heapUsedMb).toBe('number');
    } finally {
      await server.stop(true);
    }
  });
});
