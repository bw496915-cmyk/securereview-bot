import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { fingerprintInputFiles } from '../audit/load.ts';
import type { AuditOutputs } from '../audit/report.ts';
import type { AuditIssue } from '../audit/types.ts';
import { escapeHtml } from './branding.ts';

export interface AutomationIssueEntry {
  key: string;
  severity: string;
  code: string;
  playerId: string;
  ticketId: string;
  marketId: string;
  message: string;
}

export interface AutomationPpmIssueEntry {
  key: string;
  severity: string;
  code: string;
  playerId: string;
  eventId: string;
  marketId: string;
}

export interface AutomationPlayerAlertEntry {
  key: string;
  playerId: string;
  agent: string;
  severity: string;
  tickets: number;
  profit: number;
}

export interface AutomationSnapshot {
  generatedAt: string;
  issues: AutomationIssueEntry[];
  ppmIssues: AutomationPpmIssueEntry[];
  playerAlerts: AutomationPlayerAlertEntry[];
  settlementMismatches: string[];
  reconciliationMismatches: string[];
  summaryReconciliationMismatches: string[];
  pricingExceptions: string[];
  gatePassed: boolean;
  issueCountsBySeverity: Record<string, number>;
  issueCountsByCode: Record<string, number>;
  settlementMismatchCount: number;
  reconciliationMismatchCount: number;
  summaryReconciliationMismatchCount: number;
  ppmIssueCount: number;
}

export interface AutomationState {
  version: 1;
  inputFingerprint: string;
  lastRunAt: string;
  snapshot: AutomationSnapshot;
}

export interface AutomationDiff {
  addedIssues: string[];
  addedPpmIssues: string[];
  addedPlayerAlerts: string[];
  addedSettlementMismatches: string[];
  addedReconciliationMismatches: string[];
  addedSummaryMismatches: string[];
  addedPricingExceptions: string[];
  gateBecameBlocked: boolean;
  settlementMismatchIncrease: number;
  totalIssueDelta: number;
  hasChanges: boolean;
}

export interface AutomationStatus {
  enabled: boolean;
  intervalMs: number;
  lastRunAt: string | null;
  lastFingerprint: string | null;
  lastSnapshotAt: string | null;
  alertChatCount: number;
  miniappConfigured: boolean;
}

function issueKey(issue: AuditIssue): string {
  return [
    issue.code,
    issue.severity,
    issue.ticketId,
    issue.betId,
    issue.playerId,
    issue.eventId,
    issue.marketId,
  ].join('|');
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export function buildAutomationSnapshot(outputs: AuditOutputs): AutomationSnapshot {
  const issues: AutomationIssueEntry[] = outputs.issues.map((issue) => ({
    key: issueKey(issue),
    severity: issue.severity,
    code: issue.code,
    playerId: issue.playerId,
    ticketId: issue.ticketId,
    marketId: issue.marketId,
    message: issue.message,
  }));
  const issueCountsBySeverity: Record<string, number> = {};
  const issueCountsByCode: Record<string, number> = {};
  for (const issue of outputs.issues) {
    issueCountsBySeverity[issue.severity] = (issueCountsBySeverity[issue.severity] ?? 0) + 1;
    issueCountsByCode[issue.code] = (issueCountsByCode[issue.code] ?? 0) + 1;
  }

  const settlementMismatches = uniqueSorted(
    outputs.settlementOracle.rows
      .filter((row) => row.status === 'mismatch')
      .map((row) => [row.ticketId, row.betId, row.marketId, row.period].join('|')),
  );
  const reconciliationMismatches = uniqueSorted(
    (outputs.reconciliation?.rows ?? []).filter((row) => !row.match).map((row) => row.playerId),
  );
  const summaryReconciliationMismatches = uniqueSorted(
    (outputs.summaryReconciliation?.rows ?? [])
      .filter((row) => !row.match)
      .map((row) => [row.sport, row.marketTypeCategory, row.market].join('|')),
  );
  const pricingExceptions = uniqueSorted(
    outputs.marketScores
      .filter((row) => row.severity !== 'none')
      .map((row) => [row.sport, row.marketTypeCategory, row.market, row.periodGroup].join('|')),
  );
  const playerAlerts: AutomationPlayerAlertEntry[] = outputs.playerScores
    .filter((row) => row.severity === 'high' || row.severity === 'medium')
    .map((row) => ({
      key: row.playerId,
      playerId: row.playerId,
      agent: row.agent,
      severity: row.severity,
      tickets: row.tickets,
      profit: row.profit,
    }));
  const ppmIssues: AutomationPpmIssueEntry[] = (outputs.ppmReport?.issues ?? []).map((issue) => ({
    key: [issue.code, issue.severity, issue.legId, issue.betGroup, issue.playerId].join('|'),
    severity: issue.severity,
    code: issue.code,
    playerId: issue.playerId,
    eventId: issue.eventId,
    marketId: issue.marketId,
  }));

  return {
    generatedAt: outputs.summary.generatedAt,
    issues: issues.map((issue) => ({ ...issue, key: issue.key })),
    ppmIssues,
    playerAlerts,
    settlementMismatches,
    reconciliationMismatches,
    summaryReconciliationMismatches,
    pricingExceptions,
    gatePassed: outputs.summary.reconciliationGatePassed,
    issueCountsBySeverity,
    issueCountsByCode,
    settlementMismatchCount: settlementMismatches.length,
    reconciliationMismatchCount: reconciliationMismatches.length,
    summaryReconciliationMismatchCount: summaryReconciliationMismatches.length,
    ppmIssueCount: ppmIssues.length,
  };
}

function addedKeys(previous: readonly string[], current: readonly string[]): string[] {
  const before = new Set(previous);
  return current.filter((key) => !before.has(key));
}

export function diffAutomationSnapshots(
  previous: AutomationSnapshot,
  current: AutomationSnapshot,
): AutomationDiff {
  const addedIssues = addedKeys(
    previous.issues.map((issue) => issue.key),
    current.issues.map((issue) => issue.key),
  );
  const addedPpmIssues = addedKeys(
    previous.ppmIssues.map((issue) => issue.key),
    current.ppmIssues.map((issue) => issue.key),
  );
  const addedPlayerAlerts = addedKeys(
    previous.playerAlerts.map((issue) => issue.key),
    current.playerAlerts.map((issue) => issue.key),
  );
  const addedSettlementMismatches = addedKeys(
    previous.settlementMismatches,
    current.settlementMismatches,
  );
  const addedReconciliationMismatches = addedKeys(
    previous.reconciliationMismatches,
    current.reconciliationMismatches,
  );
  const addedSummaryMismatches = addedKeys(
    previous.summaryReconciliationMismatches,
    current.summaryReconciliationMismatches,
  );
  const addedPricingExceptions = addedKeys(previous.pricingExceptions, current.pricingExceptions);
  const gateBecameBlocked = previous.gatePassed && !current.gatePassed;
  const settlementMismatchIncrease =
    current.settlementMismatchCount - previous.settlementMismatchCount;
  const totalIssueDelta = current.issues.length - previous.issues.length;
  const hasChanges =
    addedIssues.length > 0 ||
    addedPpmIssues.length > 0 ||
    addedPlayerAlerts.length > 0 ||
    addedSettlementMismatches.length > 0 ||
    addedReconciliationMismatches.length > 0 ||
    addedSummaryMismatches.length > 0 ||
    addedPricingExceptions.length > 0 ||
    gateBecameBlocked ||
    settlementMismatchIncrease > 0;
  return {
    addedIssues,
    addedPpmIssues,
    addedPlayerAlerts,
    addedSettlementMismatches,
    addedReconciliationMismatches,
    addedSummaryMismatches,
    addedPricingExceptions,
    gateBecameBlocked,
    settlementMismatchIncrease,
    totalIssueDelta,
    hasChanges,
  };
}

function countBy<T>(items: readonly T[], keyOf: (item: T) => string): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = keyOf(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function formatAutomationAlert(
  diff: AutomationDiff,
  snapshot: AutomationSnapshot,
  outputs?: AuditOutputs,
): string {
  const issueMap = new Map(snapshot.issues.map((issue) => [issue.key, issue]));
  const newIssues = diff.addedIssues
    .map((key) => issueMap.get(key))
    .filter((issue): issue is AutomationIssueEntry => Boolean(issue));
  const ppmMap = new Map(snapshot.ppmIssues.map((issue) => [issue.key, issue]));
  const newPpmIssues = diff.addedPpmIssues
    .map((key) => ppmMap.get(key))
    .filter((issue): issue is AutomationPpmIssueEntry => Boolean(issue));
  const alertMap = new Map(snapshot.playerAlerts.map((issue) => [issue.key, issue]));
  const newAlerts = diff.addedPlayerAlerts
    .map((key) => alertMap.get(key))
    .filter((issue): issue is AutomationPlayerAlertEntry => Boolean(issue));

  const lines = [
    '🚨 <b>Audit automation: new issues detected</b>',
    'Run: <code>' + escapeHtml(snapshot.generatedAt) + '</code>',
    '',
  ];

  if (newIssues.length > 0) {
    lines.push('<b>New gsLive deterministic issues:</b> ' + newIssues.length);
    for (const [label, count] of countBy(
      newIssues,
      (issue) => issue.severity + ' · ' + issue.code,
    ).slice(0, 8)) {
      lines.push('• ' + escapeHtml(label) + ' ×' + count);
    }
    const samples = newIssues.slice(0, 5);
    for (const issue of samples) {
      lines.push(
        '  – ' +
          escapeHtml(issue.code) +
          ' · ' +
          escapeHtml(issue.playerId || '-') +
          ' · ticket ' +
          escapeHtml(issue.ticketId || '-') +
          ' — ' +
          escapeHtml(issue.message.slice(0, 140)),
      );
    }
    if (newIssues.length > samples.length) {
      lines.push('  … and ' + (newIssues.length - samples.length) + ' more');
    }
    lines.push('');
  }

  if (newAlerts.length > 0) {
    lines.push('<b>New high/medium player alerts:</b> ' + newAlerts.length);
    for (const alert of newAlerts.slice(0, 10)) {
      lines.push(
        '• ' +
          escapeHtml(alert.playerId) +
          ' [' +
          escapeHtml(alert.severity) +
          '] agent ' +
          escapeHtml(alert.agent || '-') +
          ' · ' +
          alert.tickets +
          ' tickets · $' +
          Math.round(alert.profit).toLocaleString('en-US'),
      );
    }
    lines.push('');
  }

  if (diff.addedSettlementMismatches.length > 0 || diff.settlementMismatchIncrease > 0) {
    lines.push(
      '<b>Settlement oracle:</b> ' +
        snapshot.settlementMismatchCount +
        ' mismatches (' +
        (diff.addedSettlementMismatches.length > 0
          ? '+' + diff.addedSettlementMismatches.length + ' new'
          : '+' + diff.settlementMismatchIncrease) +
        ')',
    );
    for (const key of diff.addedSettlementMismatches.slice(0, 5)) {
      lines.push('• ' + escapeHtml(key));
    }
    lines.push('');
  }

  if (
    diff.addedReconciliationMismatches.length > 0 ||
    diff.addedSummaryMismatches.length > 0 ||
    diff.gateBecameBlocked
  ) {
    lines.push(
      '<b>Reconciliation:</b> ' +
        snapshot.reconciliationMismatchCount +
        ' player mismatches, ' +
        snapshot.summaryReconciliationMismatchCount +
        ' summary mismatches · gate ' +
        (snapshot.gatePassed ? 'passed' : 'blocked'),
    );
    if (diff.addedReconciliationMismatches.length > 0) {
      lines.push(
        '• new player mismatches: ' +
          escapeHtml(diff.addedReconciliationMismatches.slice(0, 10).join(', ')),
      );
    }
    if (diff.addedSummaryMismatches.length > 0) {
      lines.push(
        '• new summary segments: ' +
          escapeHtml(diff.addedSummaryMismatches.slice(0, 10).join(', ')),
      );
    }
    lines.push('');
  }

  if (diff.addedPricingExceptions.length > 0) {
    lines.push('<b>New pricing exceptions:</b> ' + diff.addedPricingExceptions.length);
    for (const key of diff.addedPricingExceptions.slice(0, 8)) {
      lines.push('• ' + escapeHtml(key));
    }
    lines.push('');
  }

  if (newPpmIssues.length > 0) {
    lines.push('<b>New gsBuilder (PPM) issues:</b> ' + newPpmIssues.length);
    for (const [label, count] of countBy(
      newPpmIssues,
      (issue) => issue.severity + ' · ' + issue.code,
    ).slice(0, 8)) {
      lines.push('• ' + escapeHtml(label) + ' ×' + count);
    }
    lines.push('');
  }

  if (outputs?.summary) {
    lines.push(
      '<i>Tickets: ' +
        outputs.summary.tickets.toLocaleString('en-US') +
        ' · settled ' +
        outputs.summary.settledTickets.toLocaleString('en-US') +
        ' · alerts ' +
        outputs.summary.playerAlerts +
        ' · settlement coverage ' +
        (outputs.summary.settlementCoverageRate * 100).toFixed(1) +
        '%</i>',
    );
  }
  return lines.join('\n');
}

export function automationStatePath(outDir: string): string {
  return join(outDir, 'automation_state.json');
}

export async function loadAutomationState(outDir: string): Promise<AutomationState | null> {
  const path = automationStatePath(outDir);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<AutomationState>;
    if (!parsed || parsed.version !== 1 || !parsed.snapshot || !parsed.inputFingerprint)
      return null;
    return parsed as AutomationState;
  } catch {
    return null;
  }
}

export async function saveAutomationState(outDir: string, state: AutomationState): Promise<void> {
  await mkdir(outDir, { recursive: true });
  await writeFile(automationStatePath(outDir), JSON.stringify(state, null, 2) + '\n');
}

export async function fingerprintWorkspaceInputs(
  dataDir: string,
  ppmDir?: string,
): Promise<string> {
  const parts: string[] = [];
  try {
    parts.push('data:' + (await fingerprintInputFiles(dataDir)));
  } catch {
    parts.push('data:unreadable');
  }
  if (ppmDir) {
    try {
      const entries = await readdir(ppmDir, { withFileTypes: true });
      const files = entries
        .filter((entry) => entry.isFile() && /\.(csv|json)$/i.test(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b));
      const fileParts = await Promise.all(
        files.map(async (file) => {
          const info = await stat(join(ppmDir, file));
          return file + ':' + info.size + ':' + info.mtimeMs;
        }),
      );
      parts.push('ppm:' + fileParts.join('|'));
    } catch {
      parts.push('ppm:unreadable');
    }
  }
  return parts.join('||');
}

export function describeAutomationStatus(
  config: {
    autoRefreshMs: number;
    miniappUrl: string | null;
    alertChatIds: readonly string[];
  },
  state: AutomationState | null,
  lastFingerprint: string | null,
): AutomationStatus {
  return {
    enabled: config.autoRefreshMs > 0,
    intervalMs: config.autoRefreshMs,
    lastRunAt: state?.lastRunAt ?? null,
    lastFingerprint: lastFingerprint ?? state?.inputFingerprint ?? null,
    lastSnapshotAt: state?.snapshot.generatedAt ?? null,
    alertChatCount: config.alertChatIds.length,
    miniappConfigured: Boolean(config.miniappUrl),
  };
}
