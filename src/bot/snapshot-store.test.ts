import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AuditReportStore } from './snapshot-store.ts';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('AuditReportStore memoization and reload', () => {
  test('caches snapshots, reloads on force/invalidate, and picks up file changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-report-store-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'run_summary.json'),
      JSON.stringify({ generatedAt: '2026-12-22T12:00:00.000Z', tickets: 10 }),
    );
    await writeFile(join(dir, 'player_scores.csv'), 'playerId,label\r\nP1,"alpha, beta"\r\n');

    const store = new AuditReportStore(dir);
    expect(store.getReportDir()).toBe(dir);

    const first = await store.getSnapshot();
    const cached = await store.getSnapshot();
    expect(cached).toBe(first);

    await writeFile(
      join(dir, 'run_summary.json'),
      JSON.stringify({ generatedAt: '2026-12-22T13:00:00.000Z', tickets: 25 }),
    );
    expect(await store.getSnapshot()).toBe(first);

    store.invalidate();
    const afterInvalidate = await store.getSnapshot();
    expect(afterInvalidate).not.toBe(first);
    expect(JSON.stringify(afterInvalidate)).not.toBe(JSON.stringify(first));

    const forced = await store.getSnapshot(true);
    expect(forced).not.toBe(afterInvalidate);
  });

  test('coalesces concurrent cold getSnapshot calls into a single shared snapshot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-report-coalesce-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'run_summary.json'),
      JSON.stringify({ generatedAt: '2026-12-26T00:00:00.000Z', tickets: 7 }),
    );
    const store = new AuditReportStore(dir);
    const [s1, s2, s3] = await Promise.all([
      store.getSnapshot(),
      store.getSnapshot(),
      store.getSnapshot(),
    ]);
    expect(s1).toBe(s2);
    expect(s2).toBe(s3);

    const forced = await store.getSnapshot(true);
    expect(forced).not.toBe(s1);
  });
});
