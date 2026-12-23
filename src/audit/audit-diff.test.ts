import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { diffAuditRunSummaries, writeAuditRunDiff } from './audit-diff.ts';

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('Bun.diff audit run-over-run regression diffs', () => {
  test('produces a native patch and numeric delta metrics', () => {
    const previous = JSON.stringify({
      generatedAt: '2026-12-23T01:00:00Z',
      tickets: 100,
      scoredPlayers: 10,
      summaryReconciliationMismatches: 2,
      replayAlertInstances: 1,
    });
    const current = JSON.stringify({
      generatedAt: '2026-12-23T02:00:00Z',
      tickets: 105,
      scoredPlayers: 12,
      summaryReconciliationMismatches: 0,
      replayAlertInstances: 3,
    });
    const diff = diffAuditRunSummaries(previous, current);
    expect(diff.changed).toBe(true);
    expect(diff.hunkCount).toBe(1);
    expect(diff.patch).toContain('--- previous/run_summary.json');
    expect(diff.patch).toContain('+++ latest/run_summary.json');
    expect(diff.patch).toContain('-  "tickets": 100,');
    expect(diff.patch).toContain('+  "tickets": 105,');
    expect(diff.changedMetrics).toEqual([
      { key: 'tickets', previous: 100, current: 105, delta: 5, deltaPct: 5 },
      { key: 'scoredPlayers', previous: 10, current: 12, delta: 2, deltaPct: 20 },
      {
        key: 'summaryReconciliationMismatches',
        previous: 2,
        current: 0,
        delta: -2,
        deltaPct: -100,
      },
      { key: 'replayAlertInstances', previous: 1, current: 3, delta: 2, deltaPct: 200 },
    ]);
  });

  test('identical summaries are unchanged and writeAuditRunDiff writes patch + JSON artifacts', async () => {
    const same = JSON.stringify({ generatedAt: '2026-12-23T01:00:00Z', tickets: 100 });
    expect(diffAuditRunSummaries(same, same)).toMatchObject({
      changed: false,
      hunkCount: 0,
      patch: '',
    });
    const dir = await mkdtemp(join(tmpdir(), 'audit-diff-'));
    dirs.push(dir);
    const prevPath = join(dir, 'prev.json');
    const curPath = join(dir, 'cur.json');
    await writeFile(prevPath, same);
    await writeFile(curPath, JSON.stringify({ generatedAt: '2026-12-23T02:00:00Z', tickets: 120 }));
    const out = join(dir, 'out');
    const result = await writeAuditRunDiff(prevPath, curPath, out, {
      oldFileName: 'previous/summary.json',
      newFileName: 'latest/summary.json',
    });
    expect(result.changed).toBe(true);
    expect(await readFile(join(out, 'audit_diff.patch'), 'utf8')).toContain('"tickets": 120');
    const json = JSON.parse(await readFile(join(out, 'audit_diff.json'), 'utf8')) as {
      changedMetrics: { key: string; delta: number }[];
    };
    expect(json.changedMetrics.find((m) => m.key === 'tickets')?.delta).toBe(20);
  });
});
