import { describe, expect, test } from 'bun:test';

import type { AuditOutputs } from '../audit/report.ts';
import type { AuditIssue } from '../audit/types.ts';
import {
  buildAutomationSnapshot,
  describeAutomationStatus,
  diffAutomationSnapshots,
  formatAutomationAlert,
} from './automation.ts';
import { miniappKeyboard, startKeyboard } from './bot-ui.ts';

function issue(overrides: Partial<AuditIssue> = {}): AuditIssue {
  return {
    ticketId: 'T1',
    betId: 'B1',
    playerId: 'P1',
    eventId: 'E1',
    sport: 'SOCCER',
    marketId: '5',
    marketKind: 'TOTAL',
    market: 'TOTAL',
    severity: 'high',
    code: 'INVALID_PRICE_OR_PAYOUT',
    message: 'Bad price',
    evidence: '{}',
    ...overrides,
  };
}

function fakeOutputs(
  options: {
    issues?: AuditIssue[];
    settlementMismatches?: number;
    reconciliationMismatchPlayers?: string[];
    gatePassed?: boolean;
    highPlayers?: string[];
  } = {},
): AuditOutputs {
  return {
    summary: {
      generatedAt: '2026-12-22T12:00:00.000Z',
      tickets: 100,
      settledTickets: 90,
      playerAlerts: options.highPlayers?.length ?? 0,
      settlementCoverageRate: 0.95,
      reconciliationGatePassed: options.gatePassed ?? true,
    },
    issues: options.issues ?? [],
    playerScores: (options.highPlayers ?? []).map((playerId) => ({
      playerId,
      agent: 'AGENT',
      severity: 'high',
      tickets: 20,
      profit: 500,
    })),
    marketScores: [],
    settlementOracle: {
      rows: Array.from({ length: options.settlementMismatches ?? 0 }, (_, index) => ({
        ticketId: 'ST' + index,
        betId: 'SB' + index,
        marketId: '5',
        period: 'm',
        status: 'mismatch',
      })),
      summary: {},
    },
    reconciliation: {
      rows: (options.reconciliationMismatchPlayers ?? []).map((playerId) => ({
        playerId,
        match: false,
      })),
      summary: {},
    },
    summaryReconciliation: { rows: [], summary: {} },
    ppmReport: null,
  } as unknown as AuditOutputs;
}

describe('audit automation monitor', () => {
  test('detects new issues, alerts, settlement mismatches and gate regressions', () => {
    const before = buildAutomationSnapshot(
      fakeOutputs({ issues: [issue()], settlementMismatches: 0, gatePassed: true }),
    );
    const after = buildAutomationSnapshot(
      fakeOutputs({
        issues: [issue(), issue({ ticketId: 'T2', code: 'ODDS_PRODUCT_MISMATCH', playerId: 'P2' })],
        settlementMismatches: 1,
        reconciliationMismatchPlayers: ['P2'],
        gatePassed: false,
        highPlayers: ['P2'],
      }),
    );
    const diff = diffAutomationSnapshots(before, after);
    expect(diff.hasChanges).toBe(true);
    expect(diff.addedIssues).toHaveLength(1);
    expect(diff.addedSettlementMismatches).toHaveLength(1);
    expect(diff.addedReconciliationMismatches).toEqual(['P2']);
    expect(diff.addedPlayerAlerts).toEqual(['P2']);
    expect(diff.gateBecameBlocked).toBe(true);

    const text = formatAutomationAlert(diff, after);
    expect(text).toContain('new issues detected');
    expect(text).toContain('ODDS_PRODUCT_MISMATCH');
    expect(text).toContain('P2');
    expect(text).toContain('Settlement oracle');
    expect(text).toContain('gate blocked');
  });

  test('reports no changes for an identical snapshot', () => {
    const outputs = fakeOutputs({ issues: [issue()] });
    const before = buildAutomationSnapshot(outputs);
    const after = buildAutomationSnapshot(outputs);
    const diff = diffAutomationSnapshots(before, after);
    expect(diff.hasChanges).toBe(false);
    expect(diff.addedIssues).toHaveLength(0);
  });

  test('includes the Mini App URL button when configured', () => {
    const keyboard = startKeyboard('https://audit.example.com/miniapp/');
    const urlButton = keyboard.inline_keyboard
      .flat()
      .find((button) => button.url === 'https://audit.example.com/miniapp/');
    expect(urlButton?.text).toContain('Mini App');
    expect(miniappKeyboard('https://audit.example.com/miniapp').inline_keyboard[0]?.[0]?.url).toBe(
      'https://audit.example.com/miniapp',
    );
    const without = startKeyboard(null);
    expect(without.inline_keyboard.flat().some((button) => Boolean(button.url))).toBe(false);
  });

  test('describes automation status for /automation', () => {
    const status = describeAutomationStatus(
      { autoRefreshMs: 60_000, miniappUrl: 'https://audit.example.com', alertChatIds: ['1', '2'] },
      {
        version: 1,
        inputFingerprint: 'abc',
        lastRunAt: '2026-12-22T12:00:00.000Z',
        snapshot: { generatedAt: '2026-12-22T12:00:00.000Z' } as never,
      },
      'def',
    );
    expect(status.enabled).toBe(true);
    expect(status.lastFingerprint).toBe('def');
    expect(status.alertChatCount).toBe(2);
    expect(status.miniappConfigured).toBe(true);
  });
});
