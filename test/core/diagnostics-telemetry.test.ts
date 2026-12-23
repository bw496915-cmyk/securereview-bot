import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import dc from 'node:diagnostics_channel';
import { DatabaseSync } from 'node:sqlite';

import {
  type DiagnosticsTelemetry,
  installDiagnosticsTelemetry,
} from '../../src/core/diagnostics-telemetry.ts';

const SUBSCRIBED_CHANNELS = [
  'undici:request:create',
  'undici:request:headers',
  'undici:request:trailers',
  'undici:request:error',
  'sqlite.db.query',
] as const;

describe('installDiagnosticsTelemetry', () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = '';
  let telemetry: DiagnosticsTelemetry | null = null;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const { pathname } = new URL(req.url);
        if (pathname === '/ok') return new Response('ok', { status: 200 });
        if (pathname === '/not-found') return new Response('missing', { status: 404 });
        if (pathname === '/boom') return new Response('err', { status: 500 });
        if (pathname === '/slow-hang') {
          return new Promise<Response>((resolve) => {
            const timer = setTimeout(() => resolve(new Response('late')), 2_000);
            req.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                resolve(new Response(null, { status: 499 }));
              },
              { once: true },
            );
          });
        }
        return new Response('unknown', { status: 400 });
      },
    });
    baseUrl = server.url.origin;
  });

  afterEach(() => {
    telemetry?.dispose();
    telemetry = null;
  });

  afterAll(() => {
    void server.stop(true);
  });

  test('records fetch TTFB, total latency, status buckets, and errors', async () => {
    telemetry = installDiagnosticsTelemetry({ capacity: 16, slowFetchUs: 500_000 });
    const r200 = await fetch(`${baseUrl}/ok`);
    await r200.text();
    const r404 = await fetch(`${baseUrl}/not-found`);
    await r404.text();
    const r500 = await fetch(`${baseUrl}/boom`);
    await r500.text();
    await expect(
      fetch(`${baseUrl}/slow-hang`, { signal: AbortSignal.timeout(20) }),
    ).rejects.toThrow();

    const snap = telemetry.snapshot();
    expect(snap.fetchStatus.s2xx).toBe(1);
    expect(snap.fetchStatus.s4xx).toBe(1);
    expect(snap.fetchStatus.s5xx).toBe(1);
    expect(snap.fetchStatus.errors).toBe(1);
    expect(snap.fetchTtfb.count).toBe(3);
    expect(snap.fetchTotal.count).toBe(3);
    expect(snap.fetchTtfb.maxUs).toBeGreaterThanOrEqual(0);
    expect(snap.fetchTotal.maxUs).toBeGreaterThanOrEqual(snap.fetchTtfb.p50Us);
  });

  test('records real SQLite query durations and deterministic ring percentiles', () => {
    telemetry = installDiagnosticsTelemetry({ capacity: 4, slowSqliteUs: 5_000 });
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE ticks (id INTEGER PRIMARY KEY, price INTEGER);');
      db.prepare('INSERT INTO ticks (price) VALUES (?)').run(105);
      db.prepare('SELECT price FROM ticks WHERE id = ?').get(1);
    } finally {
      db.close();
    }
    expect(telemetry.snapshot().sqliteQuery.count).toBeGreaterThanOrEqual(3);

    telemetry.reset();
    const ch = dc.channel('sqlite.db.query');
    for (const duration of [1_000_000, 2_000_000, 3_000_000, 6_000_000, 10_000_000])
      ch.publish({ duration });
    const q = telemetry.snapshot().sqliteQuery;
    expect(q.count).toBe(5);
    expect(q.window).toBe(4);
    expect(q.maxUs).toBe(10_000);
    expect(q.slowCount).toBe(2);
    expect(q.p95Us).toBe(6_000);
    expect(q.p99Us).toBe(6_000);
  });

  test('disposes cleanly via dispose() and Symbol.dispose with zero leaked subscribers', async () => {
    {
      using scoped = installDiagnosticsTelemetry({ capacity: 8 });
      for (const name of SUBSCRIBED_CHANNELS) expect(dc.hasSubscribers(name)).toBe(true);
      const res = await fetch(`${baseUrl}/ok`);
      await res.text();
      expect(scoped.snapshot().fetchTotal.count).toBe(1);
    }
    for (const name of SUBSCRIBED_CHANNELS) expect(dc.hasSubscribers(name)).toBe(false);

    telemetry = installDiagnosticsTelemetry({ capacity: 8 });
    telemetry.dispose();
    telemetry.dispose();
    const res = await fetch(`${baseUrl}/ok`);
    await res.text();
    dc.channel('sqlite.db.query').publish({ duration: 4_000_000 });
    const snap = telemetry.snapshot();
    expect(snap.fetchTotal.count).toBe(0);
    expect(snap.sqliteQuery.count).toBe(0);
  });

  test('rejects non-power-of-2 capacity and clears counters on reset()', () => {
    expect(() => installDiagnosticsTelemetry({ capacity: 1 })).toThrow(RangeError);
    expect(() => installDiagnosticsTelemetry({ capacity: 3 })).toThrow(RangeError);
    telemetry = installDiagnosticsTelemetry({ capacity: 4 });
    dc.channel('sqlite.db.query').publish({ duration: 2_500_000 });
    expect(telemetry.snapshot().sqliteQuery.count).toBe(1);
    telemetry.reset();
    const after = telemetry.snapshot();
    expect(after.sqliteQuery.count).toBe(0);
    expect(after.sqliteQuery.maxUs).toBe(0);
  });
});
