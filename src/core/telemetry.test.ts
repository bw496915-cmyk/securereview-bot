import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { DatabaseSync } from 'node:sqlite';

import { startTelemetry } from './telemetry.ts';

describe('startTelemetry', () => {
  test('records fetch TTFB and fetch errors via undici:* channels', async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const handle = startTelemetry();
    try {
      await fetch(`http://127.0.0.1:${server.port}/ok`);
      await fetch('http://127.0.0.1:1/refused').catch(() => undefined);
      await Bun.sleep(50);

      const { fetch: f } = handle.snapshot();
      expect(f.count).toBe(1);
      expect(f.errors).toBe(1);
      expect(f.totalMs).toBeGreaterThan(0);
      expect(f.meanMs).toBe(f.totalMs / f.count);
      expect(f.buckets.reduce((a, b) => a + b, 0)).toBe(1);
    } finally {
      handle.dispose();
      await server.stop();
    }
  });

  test('records sqlite.db.query (node:sqlite) and measureSqlite (bun:sqlite) without double-counting', () => {
    const handle = startTelemetry();
    try {
      const bare = new Database(':memory:');
      bare.query('CREATE TABLE t (id INTEGER)').run();
      bare.query('SELECT * FROM t').all();
      expect(handle.snapshot().sqlite.count).toBe(0); // bun:sqlite emits no native channel

      const v = handle.measureSqlite(() => bare.query('SELECT 1 AS x').get());
      expect(v).toEqual({ x: 1 });
      expect(handle.snapshot().sqlite.count).toBe(1);

      const nodeSql = new DatabaseSync(':memory:');
      nodeSql.exec('SELECT 1');
      nodeSql.close();
      const s = handle.snapshot().sqlite;
      expect(s.count).toBeGreaterThanOrEqual(2);
      expect(s.totalMs).toBeGreaterThan(0);
    } finally {
      handle.dispose();
    }
  });

  test('dispose stops recording', async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const handle = startTelemetry();
    handle.dispose();
    try {
      await fetch(`http://127.0.0.1:${server.port}/after-dispose`);
      expect(handle.snapshot().fetch.count).toBe(0);
    } finally {
      await server.stop();
    }
  });
});
