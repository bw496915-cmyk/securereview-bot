import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { diff } from 'bun';

import { runRunDiffCli } from '../../audit-cli.ts';
import {
  applyRunSummaryPatch,
  diffRunSummaries,
  formatRunSummaryDiffText,
  loadRunSummaryJson,
  previousRunSummaryDir,
  snapshotPreviousRunSummary,
  stableSummaryJson,
} from './run-summary-diff.ts';

const root = mkdtempSync(join(tmpdir(), 'run-diff-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('run-summary-diff (native Bun.diff run-over-run regression diffs)', () => {
  test('stableSummaryJson ignores object key order and prev/next patch round-trips via Bun.diff.applyPatch', () => {
    const a = { b: 2, a: { y: 1, x: 0 } };
    const b = { a: { x: 0, y: 1 }, b: 2 };
    expect(stableSummaryJson(a)).toBe(stableSummaryJson(b));

    const next = { b: 5, a: { x: 0, y: 4 }, extra: 3 };
    const res = diffRunSummaries(a, next);
    expect(res.patchTruncated).toBe(false);
    expect(res.hunkCount).toBe(1);
    expect(res.patch).toContain('previous/run_summary.json');
    expect(diff.applyPatch(stableSummaryJson(a), res.patch)).toBe(stableSummaryJson(next));
    // Markdown-fenced patch tolerance & explicit ERR_PATCH_DOES_NOT_APPLY error
    const fenced = '```diff\n' + res.patch + '```';
    expect(applyRunSummaryPatch(stableSummaryJson(a), fenced)).toBe(stableSummaryJson(next));
    expect(() =>
      applyRunSummaryPatch(stableSummaryJson({ b: 999, a: { x: 0, y: 1 } }), res.patch),
    ).toThrow(/Hunk 1 does not apply/);
    expect(diffRunSummaries(a, a).hunkCount).toBe(0);
  });

  test('metric deltas report changed numeric leaves and percentages, sorted by magnitude, ignoring unchanged', () => {
    const res = diffRunSummaries(
      { tickets: 1000, unchanged: 5, link: { clusters: 3 } },
      { tickets: 1100, unchanged: 5, link: { clusters: 4 } },
    );
    expect(res.changedMetricCount).toBe(2);
    expect(res.deltas[0]).toEqual({
      metric: 'tickets',
      prev: 1000,
      next: 1100,
      delta: 100,
      pct: 10,
    });
    expect(res.deltas[1]?.metric).toBe('link.clusters');
    expect(res.deltas[1]?.delta).toBe(1);
    expect(res.deltas[1]?.pct).toBeCloseTo(100 / 3);
    const text = formatRunSummaryDiffText(res);
    expect(text).toContain('tickets: 1,000 -> 1,100 (+100, +10%)');
    expect(formatRunSummaryDiffText(diffRunSummaries({ x: 1 }, { x: 1 }))).toContain('unchanged');
  });

  test('long patches truncate cleanly on line boundary with marker and flag', () => {
    const prev: Record<string, unknown> = {};
    const next: Record<string, unknown> = {};
    for (let i = 0; i < 300; i++) {
      prev['metric_' + String(i).padStart(4, '0')] = i;
      next['metric_' + String(i).padStart(4, '0')] = i * 2;
    }
    const res = diffRunSummaries(prev, next, { maxPatchChars: 800 });
    expect(res.patchTruncated).toBe(true);
    expect(res.hunkCount).toBeGreaterThanOrEqual(1);
    expect(res.patch).toContain('patch truncated');
    expect(res.patch.length).toBeLessThanOrEqual(800 + 80);
  });

  test('snapshotPreviousRunSummary stores prior summary outside outDir and loadRunSummaryJson validates', async () => {
    const outDir = join(root, 'latest');
    await Bun.write(join(outDir, 'run_summary.json'), JSON.stringify({ tickets: 42 }));
    expect(await snapshotPreviousRunSummary(outDir)).toBe(true);
    const prevDir = previousRunSummaryDir(outDir);
    expect(prevDir).not.toStartWith(outDir);
    expect(prevDir).toBe(resolve(outDir, '..', 'previous'));

    // Next run overwrites latest — previous snapshot preserved
    await Bun.write(join(outDir, 'run_summary.json'), JSON.stringify({ tickets: 50 }));
    const prev = await loadRunSummaryJson(join(prevDir, 'run_summary.json'));
    const next = await loadRunSummaryJson(join(outDir, 'run_summary.json'));
    expect(diffRunSummaries(prev, next).deltas[0]?.delta).toBe(8);

    // First-run directory without summary returns false without throwing
    const emptyDir = join(root, 'empty-new');
    expect(await snapshotPreviousRunSummary(emptyDir)).toBe(false);
    await expect(loadRunSummaryJson(join(emptyDir, 'run_summary.json'))).rejects.toThrow(
      'not found',
    );
  });
});

describe('audit-cli rundiff subcommand', () => {
  test('runRunDiffCli exits 0 on prior-snapshot pair and 1 on missing summaries', async () => {
    const outDir = join(root, 'cli-latest');
    await Bun.write(join(outDir, 'run_summary.json'), JSON.stringify({ tickets: 100 }));
    await snapshotPreviousRunSummary(outDir);
    await Bun.write(join(outDir, 'run_summary.json'), JSON.stringify({ tickets: 125 }));
    expect(await runRunDiffCli(['--out-dir', outDir])).toBe(0);
    expect(await runRunDiffCli(['--out-dir', outDir, '--patch'])).toBe(0);
    const patchPath = join(root, 'roundtrip.patch');
    const diffRes = diffRunSummaries({ tickets: 100 }, { tickets: 125 });
    await Bun.write(patchPath, diffRes.patch);
    expect(await runRunDiffCli(['--out-dir', outDir, '--apply-patch', patchPath])).toBe(0);
    // Mismatched patch exits 1 via ERR_PATCH_DOES_NOT_APPLY
    const badPatchPath = join(root, 'bad.patch');
    const badPatch = diffRunSummaries({ tickets: 999 }, { tickets: 125 }).patch;
    await Bun.write(badPatchPath, badPatch);
    expect(await runRunDiffCli(['--out-dir', outDir, '--apply-patch=' + badPatchPath])).toBe(1);
    expect(await runRunDiffCli(['--out-dir', outDir, '--apply-patch'])).toBe(1);
    expect(await runRunDiffCli(['--out-dir', join(root, 'nonexistent-dir')])).toBe(1);
  });

  test('rundiff --json emits stableSummaryJson that round-trips cleanly through --apply-patch', async () => {
    const outDir = join(root, 'json-roundtrip-latest');
    await Bun.write(join(outDir, 'run_summary.json'), JSON.stringify({ tickets: 100, extra: 1 }));
    await snapshotPreviousRunSummary(outDir);
    await Bun.write(join(outDir, 'run_summary.json'), JSON.stringify({ extra: 2, tickets: 125 }));

    const captured: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      captured.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
    let exitCode: number;
    try {
      exitCode = await runRunDiffCli(['--out-dir', outDir, '--json']);
    } finally {
      console.log = origLog;
    }
    expect(exitCode).toBe(0);
    const payload = JSON.parse(captured.join('\n')) as {
      hunkCount: number;
      patch: string;
      stableSummaryJson: string;
      nextStableSummaryJson: string;
    };
    expect(payload.hunkCount).toBe(1);
    expect(applyRunSummaryPatch(payload.stableSummaryJson, payload.patch)).toBe(
      payload.nextStableSummaryJson,
    );

    // Full CLI round-trip: --json patch fed into --apply-patch
    const jsonPatchPath = join(root, 'from-json.patch');
    await Bun.write(jsonPatchPath, payload.patch);
    const applyOut: string[] = [];
    console.log = (...args: unknown[]) => {
      applyOut.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
    let applyExit: number;
    try {
      applyExit = await runRunDiffCli(['--out-dir', outDir, '--apply-patch', jsonPatchPath]);
    } finally {
      console.log = origLog;
    }
    expect(applyExit).toBe(0);
    expect(applyOut.join('\n').trim()).toBe(payload.nextStableSummaryJson.trim());

    // Negative: tampered base summary rejects with ERR_PATCH_DOES_NOT_APPLY
    expect(() =>
      applyRunSummaryPatch(payload.stableSummaryJson.replace('100', '999'), payload.patch),
    ).toThrow(/Hunk 1 does not apply/);
  });
});

describe('formatRunSummaryDiffText negative-zero guard', () => {
  test('tiny percentage rounding never prints -0%', () => {
    const text = formatRunSummaryDiffText(diffRunSummaries({ x: 100000 }, { x: 99996 }));
    expect(text).not.toContain('-0%');
  });
});
