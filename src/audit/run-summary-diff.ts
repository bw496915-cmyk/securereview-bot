import { copyFile, mkdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import { diff } from 'bun';

import { isPlainRecord } from '../core/coerce.ts';

/**
 * Run-over-run audit summary regression diffs using native Bun.diff.
 * Compares run_summary.json snapshots with deterministic key ordering (key-order changes never create
 * false diffs), extracts flattened numeric metric deltas (depth <= 2), and produces a unified patch
 * via Bun.diff.createPatch (verified patchable by Bun.diff.applyPatch).
 */

export interface MetricDelta {
  metric: string;
  prev: number;
  next: number;
  delta: number;
  pct: number | null;
}

export interface RunSummaryDiffResult {
  deltas: MetricDelta[];
  changedMetricCount: number;
  hunkCount: number;
  patch: string;
  patchTruncated: boolean;
}

function sortReplacer(_key: string, value: unknown): unknown {
  if (isPlainRecord(value)) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  }
  return value;
}

export function stableSummaryJson(value: unknown): string {
  return JSON.stringify(value, sortReplacer, 2) + '\n';
}

export function previousRunSummaryDir(outDir: string): string {
  const abs = resolve(outDir);
  const base = basename(abs);
  const name = base.toLowerCase() === 'latest' ? 'previous' : base + '-previous';
  return join(dirname(abs), name);
}

/** Copies existing run_summary.json in outDir to the sibling snapshot dir before a new audit overwrites it. */
export async function snapshotPreviousRunSummary(outDir: string): Promise<boolean> {
  const src = join(resolve(outDir), 'run_summary.json');
  if (!(await Bun.file(src).exists())) return false; // first run in this directory: nothing prior to snapshot
  const dir = previousRunSummaryDir(outDir);
  await mkdir(dir, { recursive: true });
  await copyFile(src, join(dir, 'run_summary.json'));
  return true;
}

export async function loadRunSummaryJson(path: string): Promise<Record<string, unknown>> {
  if (!(await Bun.file(path).exists())) {
    throw new Error(
      `run_summary.json not found at ${path} — run an audit first (or specify --latest / --previous).`,
    );
  }
  const raw = (await Bun.file(path).json()) as unknown;
  if (!isPlainRecord(raw)) throw new Error(`Expected JSON object summary at ${path}`);
  return raw;
}

function collectNumericLeaves(
  obj: Record<string, unknown>,
  prefix: string,
  depth: number,
  into: Map<string, number>,
): void {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'number' && Number.isFinite(v)) into.set(key, v);
    else if (depth > 0 && isPlainRecord(v)) collectNumericLeaves(v, key, depth - 1, into);
  }
}

export function diffRunSummaries(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
  options: { maxPatchChars?: number } = {},
): RunSummaryDiffResult {
  const prevMap = new Map<string, number>();
  const nextMap = new Map<string, number>();
  collectNumericLeaves(prev, '', 2, prevMap);
  collectNumericLeaves(next, '', 2, nextMap);

  const keys = new Set([...prevMap.keys(), ...nextMap.keys()]);
  const deltas: MetricDelta[] = [];
  for (const metric of [...keys].sort()) {
    const p = prevMap.get(metric) ?? 0;
    const n = nextMap.get(metric) ?? 0;
    if (p === n && prevMap.has(metric) && nextMap.has(metric)) continue;
    if (p === n && (!prevMap.has(metric) || !nextMap.has(metric)) && p === 0) continue;
    const delta = n - p;
    const pct = p !== 0 ? (delta / Math.abs(p)) * 100 : null;
    deltas.push({ metric, prev: p, next: n, delta, pct });
  }
  deltas.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.metric.localeCompare(b.metric));

  const fullPatch = diff.createPatch(stableSummaryJson(prev), stableSummaryJson(next), {
    oldFileName: 'previous/run_summary.json',
    newFileName: 'latest/run_summary.json',
  });
  const patchText = typeof fullPatch === 'string' ? fullPatch : '';
  const hunkCount = patchText
    ? diff.parsePatch(patchText).reduce((sum, file) => sum + file.hunks.length, 0)
    : 0;
  const maxPatchChars = options.maxPatchChars ?? 6_000;
  let patch = patchText;
  let patchTruncated = false;
  if (patchText.length > maxPatchChars) {
    const cut = patchText.lastIndexOf('\n', maxPatchChars);
    patch =
      patchText.slice(0, cut > 0 ? cut : maxPatchChars) +
      '\n... (patch truncated at ' +
      maxPatchChars +
      ' chars) ...\n';
    patchTruncated = true;
  }

  return { deltas, changedMetricCount: deltas.length, hunkCount, patch, patchTruncated };
}

/**
 * Applies a unified patch (including CRLF/moved lines or Markdown-fenced diffs) via Bun.diff.applyPatch.
 * Surfaces Bun 1.5's explicit ERR_PATCH_DOES_NOT_APPLY error when a hunk cannot apply.
 */
export function applyRunSummaryPatch(baseJson: string, patch: string): string {
  return diff.applyPatch(baseJson, patch);
}

const fmtSigned = (n: number) => (n > 0 ? '+' : '') + n.toLocaleString('en-US');

export function formatRunSummaryDiffText(
  res: RunSummaryDiffResult,
  options: { maxMetrics?: number } = {},
): string {
  const maxMetrics = options.maxMetrics ?? 20;
  if (res.changedMetricCount === 0 && res.deltas.length === 0) {
    return 'Run summary unchanged: 0 numeric metric changes vs previous run.';
  }
  const lines = [
    `Audit run diff: ${res.changedMetricCount} numeric metrics changed vs previous run`,
    ...res.deltas
      .slice(0, maxMetrics)
      .map(
        (d) =>
          `  ${d.metric}: ${d.prev.toLocaleString('en-US')} -> ${d.next.toLocaleString('en-US')} (${fmtSigned(d.delta)}${d.pct !== null ? ', ' + fmtSigned((Math.round(d.pct * 100) / 100 || 0) === 0 ? 0 : Math.round(d.pct * 100) / 100) + '%' : ''})`,
      ),
  ];
  if (res.deltas.length > maxMetrics) {
    lines.push(`  ... and ${res.deltas.length - maxMetrics} more changed metrics`);
  }
  return lines.join('\n');
}
