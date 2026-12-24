import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface AuditMetricDelta {
  key: string;
  previous: number | null;
  current: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface AuditRunDiff {
  previousFile: string;
  currentFile: string;
  previousGeneratedAt: string | null;
  currentGeneratedAt: string | null;
  changed: boolean;
  hunkCount: number;
  changedMetrics: AuditMetricDelta[];
  patch: string;
}

export const AUDIT_DIFF_METRICS = [
  'tickets',
  'freeTickets',
  'settledTickets',
  'scoredTickets',
  'scoredPlayers',
  'playerAlerts',
  'deterministicIssues',
  'pricingExceptions',
  'linkageClusters',
  'linkageEdges',
  'linkageShadowPeers',
  'summaryReconciliationMismatches',
  'replayAlertInstances',
  'replayObservableAlertInstances',
  'predictionBacktestInstances',
  'snapshotPredictionBacktestInstances',
  'dossierCount',
  'agentCount',
] as const;

function parseSummaryObject(raw: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('Invalid ' + label + ' summary JSON', { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(label + ' summary JSON must be an object');
  }
  return parsed as Record<string, unknown>;
}

function numericOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Native Bun.diff patch + numeric regression summary between two run_summary JSON documents. */
export function diffAuditRunSummaries(
  previousJson: string,
  currentJson: string,
  options: { oldFileName?: string; newFileName?: string; context?: number } = {},
): AuditRunDiff {
  const previousFile = options.oldFileName ?? 'previous/run_summary.json';
  const currentFile = options.newFileName ?? 'latest/run_summary.json';
  const previous = parseSummaryObject(previousJson, 'previous');
  const current = parseSummaryObject(currentJson, 'current');
  const patch = Bun.diff.createPatch(
    JSON.stringify(previous, null, 2) + '\n',
    JSON.stringify(current, null, 2) + '\n',
    { oldFileName: previousFile, newFileName: currentFile, context: options.context ?? 3 },
  );
  const hunkCount = patch
    ? Bun.diff.parsePatch(patch).reduce((sum, file) => sum + file.hunks.length, 0)
    : 0;
  const changedMetrics: AuditMetricDelta[] = [];
  for (const key of AUDIT_DIFF_METRICS) {
    const before = numericOrNull(previous[key]);
    const after = numericOrNull(current[key]);
    if (before === after) continue;
    const delta = before !== null && after !== null ? after - before : null;
    const deltaPct =
      delta !== null && before !== null && before !== 0
        ? Math.round((delta / Math.abs(before)) * 10000) / 100
        : null;
    changedMetrics.push({ key, previous: before, current: after, delta, deltaPct });
  }
  return {
    previousFile,
    currentFile,
    previousGeneratedAt: stringOrNull(previous.generatedAt),
    currentGeneratedAt: stringOrNull(current.generatedAt),
    changed: patch.length > 0 || changedMetrics.length > 0,
    hunkCount,
    changedMetrics,
    patch,
  };
}

export async function writeAuditRunDiff(
  previousSummaryPath: string,
  currentSummaryPath: string,
  outDir: string,
  options: { oldFileName?: string; newFileName?: string; context?: number } = {},
): Promise<AuditRunDiff> {
  const { previousJson, currentJson } = await Promise.allKeyed({
    previousJson: readFile(previousSummaryPath, 'utf8'),
    currentJson: readFile(currentSummaryPath, 'utf8'),
  });
  const diff = diffAuditRunSummaries(previousJson, currentJson, {
    oldFileName: options.oldFileName ?? 'previous/run_summary.json',
    newFileName: options.newFileName ?? 'latest/run_summary.json',
    context: options.context,
  });
  await mkdir(outDir, { recursive: true });
  await Promise.all([
    writeFile(join(outDir, 'audit_diff.patch'), diff.patch, 'utf8'),
    writeFile(join(outDir, 'audit_diff.json'), JSON.stringify(diff, null, 2) + '\n', 'utf8'),
  ]);
  return diff;
}
