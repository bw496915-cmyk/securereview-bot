import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAuditOptions } from './config.ts';
import {
  analyzeCustomerPatternsQuality,
  buildCustomerAuditReport,
  type CustomerAuditBuildInput,
  type CustomerPatternsCache,
  fetchCustomerAuditCachesFromMcp,
  loadCustomerAuditCaches,
  saveCustomerAuditCaches,
  writeCustomerAuditOutputs,
} from './customer-audit.ts';
import { buildFantasy402Report, emptyFantasy402PeerContext } from './fantasy402.ts';
import { scorePlayers } from './scoring.ts';
import type { NormalizedTicket } from './types.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const d of tempDirs.splice(0)) {
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

function f402SliceFromWagers(
  rows: Array<Record<string, unknown>>,
  flags: Array<Record<string, unknown>> = [],
) {
  const report = buildFantasy402Report(
    {
      version: 1,
      fetchedAt: '2026-12-22T20:00:00Z',
      sourceUrl: 'https://dashboard.bookdeskops.com/api/test',
      liveWagers: { wagers: rows, flags },
      liveBets: {},
      kpis: {},
    },
    emptyFantasy402PeerContext(),
  );
  return {
    summary: { asOf: '2026-12-22T20:00:00.000Z' },
    players: report.players,
    flags: report.flags,
  };
}

function baseInput(overrides: Partial<CustomerAuditBuildInput> = {}): CustomerAuditBuildInput {
  return {
    customerPatterns: {
      generatedAt: new Date().toISOString(),
      uploadedAt: new Date().toISOString(),
      windowDays: 30,
      rowCount: 0,
      rows: [],
    },
    wagersByState: null,
    fantasy402Report: f402SliceFromWagers([]),
    gsLivePlayers: new Map(),
    gsBetlog: new Map(),
    gsPatterns: new Map(),
    gsBuilderPlayers: new Map(),
    ...overrides,
  };
}

describe('customer-audit rule engine', () => {
  test('book_alert_clean_elsewhere requires presence on another book; F402-only ALERT is separated', () => {
    const f402 = f402SliceFromWagers([
      {
        wagerNumber: '1',
        customerId: 'ALONE1',
        agentId: 'AG1',
        amountWagered: 50000,
        writer: 'alert',
      },
      {
        wagerNumber: '2',
        customerId: 'ALONE1',
        agentId: 'AG1',
        amountWagered: 40000,
        writer: 'ALERT',
      },
      {
        wagerNumber: '3',
        customerId: 'BOTHFLG',
        agentId: 'AG2',
        amountWagered: 30000,
        writer: 'alert',
      },
      {
        wagerNumber: '4',
        customerId: 'CLEAN1',
        agentId: 'AG3',
        amountWagered: 10000,
        writer: 'internet',
      },
      {
        wagerNumber: '5',
        customerId: 'VOLONLY',
        agentId: 'AG4',
        amountWagered: 100000,
        volumeAmount: 32000,
        writer: 'internet',
      },
      {
        wagerNumber: '6',
        customerId: 'F402ONLY',
        agentId: 'AG5',
        amountWagered: 25000,
        writer: 'alert',
      },
    ]);
    const input = baseInput({
      fantasy402Report: f402,
      gsLivePlayers: new Map([
        ['ALONE1', { playerId: 'ALONE1', severity: 'none', tickets: 12, profit: -100 }],
        [
          'BOTHFLG',
          {
            playerId: 'BOTHFLG',
            severity: 'high',
            winZ: 3.5,
            profitZ: 3.1,
            tickets: 30,
            profit: 5000,
          },
        ],
        // 'watch' on gsBuilder must NOT disqualify cross-book clean (watch != flagged) and presence counts
        ['BOTHFLG_W', { playerId: 'BOTHFLG_W', severity: 'watch' }],
      ]),
      gsBuilderPlayers: new Map([
        ['ALONE1P', { playerId: 'ALONE1P', severity: 'watch', qualificationChannels: '' }],
      ]),
    });
    const report = buildCustomerAuditReport(input);
    const byId = new Map(report.rows.map((r) => [r.customerId, r]));

    const alone = byId.get('ALONE1')!;
    expect(alone.rules.split(';')).toContain('book_alert_clean_elsewhere');
    expect(alone.rules.split(';')).not.toContain('f402_alert_only_unlinked');
    expect(alone.f402AlertWagers).toBe(2);
    expect(alone.f402BlockedWagers).toBe(0);
    expect(alone.tier).toBe('watch');

    // F402-only ALERT account (absent from gsLive & gsBuilder) is NOT "clean elsewhere"
    const only = byId.get('F402ONLY')!;
    expect(only.rules.split(';')).not.toContain('book_alert_clean_elsewhere');
    expect(only.rules.split(';')).toContain('f402_alert_only_unlinked');
    expect(only.auditScore).toBe(8);
    expect(only.tier).toBe('none');
    expect(report.summary.f402AlertOnlyUnlinkedCount).toBe(1);
    expect(report.summary.bookAlertCleanElsewhereCount).toBe(1);

    // Flagged on gsLive (high) -> NOT "clean elsewhere"
    const both = byId.get('BOTHFLG')!;
    expect(both.rules.split(';')).not.toContain('book_alert_clean_elsewhere');
    expect(both.rules.split(';')).toContain('statistical_edge_gslive');

    // Clean internet-only player -> score 0, tier none
    const clean = byId.get('CLEAN1')!;
    expect(clean.auditScore).toBe(0);
    expect(clean.tier).toBe('none');
    expect(clean.rules).toBe('');

    // volumeDiffers (risk-weighted volume != stake) is normal math and must NEVER trigger an audit rule
    const volOnly = byId.get('VOLONLY')!;
    expect(volOnly.auditScore).toBe(0);
    expect(volOnly.tier).toBe('none');
  });

  test('blocked writer counts score 30 when active & clean elsewhere, 8 when F402-only', () => {
    const f402 = f402SliceFromWagers([
      { wagerNumber: '10', customerId: 'BLK1', amountWagered: 20000, writer: 'blocked' },
      { wagerNumber: '11', customerId: 'BLK_F402', amountWagered: 20000, writer: 'blocked' },
    ]);
    const report = buildCustomerAuditReport(
      baseInput({
        fantasy402Report: f402,
        gsLivePlayers: new Map([['BLK1', { playerId: 'BLK1', severity: 'none' }]]),
      }),
    );
    const row = report.rows.find((r) => r.customerId === 'BLK1')!;
    expect(row.f402BlockedWagers).toBe(1);
    expect(row.rules).toContain('book_alert_clean_elsewhere');
    expect(row.auditScore).toBe(30);

    const fOnly = report.rows.find((r) => r.customerId === 'BLK_F402')!;
    expect(fOnly.rules).toContain('f402_alert_only_unlinked');
    expect(fOnly.auditScore).toBe(8);
  });

  test('sharp CLV, ring cluster, unthrottled flow, opposite-side, clone/replay and profile rules work together', () => {
    const freshGen = new Date().toISOString();
    const cp: CustomerPatternsCache = {
      generatedAt: freshGen,
      uploadedAt: freshGen,
      windowDays: 30,
      rowCount: 3,
      rows: [
        {
          customerId: 'SHARP1',
          agentId: 'MA1',
          masterAgentId: 'MM1',
          styles: ['closing_line_sharp'],
          sharpAxisScore: 88,
          clvBps: 450,
          ringClusterId: 'ring-MM1',
          betCount: 20,
          handleUsd: 10000,
        },
        {
          customerId: 'CLV_ONLY',
          agentId: 'MA2',
          styles: ['recreational'],
          sharpAxisScore: 65,
          clvBps: 350,
        },
        {
          customerId: 'CLV_NOISY_LOWAXIS',
          agentId: 'MA2',
          styles: ['recreational'],
          sharpAxisScore: 40,
          clvBps: 3500,
        },
      ],
    };
    const f402 = f402SliceFromWagers(
      [
        { wagerNumber: '101', customerId: 'SHARP1', amountWagered: 10000, writer: 'gslive' },
        { wagerNumber: '102', customerId: 'SHARP1', amountWagered: 10000, writer: 'gsbuilder' },
        { wagerNumber: '103', customerId: 'OPP_A', amountWagered: 5000, writer: 'internet' },
        { wagerNumber: '104', customerId: 'CLONE1', amountWagered: 8000, writer: 'internet' },
      ],
      [
        {
          rule: 'opposite_sides_across_customers',
          severity: 'high',
          wagerNumbers: ['101', '103'],
        },
        {
          rule: 'clone_bet',
          severity: 'medium',
          wagerNumbers: ['104'],
        },
      ],
    );
    const report = buildCustomerAuditReport(
      baseInput({
        customerPatterns: cp,
        fantasy402Report: f402,
        gsBetlog: new Map([
          [
            'SHARP1',
            {
              throttleStatus: 'unthrottled_sharp',
              profileSwitched: true,
              suppRejectedLegs: 1,
              regradeClawbackLegs: 0,
            },
          ],
          [
            'OPP_A',
            {
              throttleStatus: 'standard_5s',
              profileSwitched: false,
              suppRejectedLegs: 9,
              regradeClawbackLegs: 1,
            },
          ],
        ]),
      }),
    );
    const byId = new Map(report.rows.map((r) => [r.customerId, r]));

    const sharp = byId.get('SHARP1')!;
    for (const code of [
      'closing_line_sharp',
      'ring_cluster_member',
      'cross_domain_unthrottled',
      'f402_opposite_side_flags',
      'settlement_or_profile_anomaly',
    ]) {
      expect(sharp.rules.split(';')).toContain(code);
    }
    expect(sharp.tier).toBe('high');
    expect(sharp.masterAgent).toBe('MM1');
    expect(sharp.cpClvBps).toBe(450);

    const clvOnly = byId.get('CLV_ONLY')!;
    expect(clvOnly.rules.split(';')).toContain('closing_line_sharp');
    // High CLV without corroborating sharpAxis (likely tiny CLV sample) does not fire sharp rule alone
    const noisy = byId.get('CLV_NOISY_LOWAXIS')!;
    expect(noisy.rules.split(';')).not.toContain('closing_line_sharp');

    const clone = byId.get('CLONE1')!;
    expect(clone.rules.split(';')).toContain('f402_clone_or_replay');

    // Fresh customer-patterns source is scored and not flagged as stale.
    expect(report.summary.customerPatternsStale).toBe(false);
    expect(report.summary.customerPatternsGeneratedAt).toBe(freshGen);
    expect(report.summary.sourceWarnings.join(' ')).not.toContain('NOT live today');
  });

  test('stale customer-patterns fail closed: context is kept but sharp/CLV/ring points are suppressed', () => {
    const oldGen = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
    const cp: CustomerPatternsCache = {
      generatedAt: oldGen,
      uploadedAt: oldGen,
      windowDays: 30,
      rowCount: 1,
      rows: [
        {
          customerId: 'STALE1',
          agentId: 'MA1',
          styles: ['closing_line_sharp'],
          sharpAxisScore: 88,
          clvBps: 450,
          ringClusterId: 'ring-stale',
        },
      ],
    };
    const report = buildCustomerAuditReport(
      baseInput({
        customerPatterns: cp,
        gsBetlog: new Map([['STALE1', { throttleStatus: 'unthrottled_sharp' }]]),
      }),
    );
    const row = report.rows.find((r) => r.customerId === 'STALE1')!;
    const rules = row.rules.split(';');
    expect(rules).not.toContain('closing_line_sharp');
    expect(rules).not.toContain('ring_cluster_member');
    expect(rules).not.toContain('cross_domain_unthrottled');
    // The historical values remain visible on the row as context.
    expect(row.cpStyles).toBe('closing_line_sharp');
    expect(row.cpSharpAxis).toBe(88);
    expect(row.cpClvBps).toBe(450);
    expect(report.summary.customerPatternsStale).toBe(true);
    expect(report.summary.customerPatternsGeneratedAt).toBe(oldGen);
    const warnings = report.summary.sourceWarnings.join(' ');
    expect(warnings).toContain('NOT live today');
    expect(warnings).toContain('scoring are suppressed until a fresh snapshot is loaded');
  });

  test('coverageGate suppresses feed-derived scoring even when the snapshot itself is fresh', () => {
    const freshGen = new Date().toISOString();
    const cp: CustomerPatternsCache = {
      generatedAt: freshGen,
      uploadedAt: freshGen,
      windowDays: 30,
      rowCount: 1,
      rows: [
        {
          customerId: 'GATED1',
          agentId: 'MA1',
          styles: ['closing_line_sharp'],
          sharpAxisScore: 88,
          clvBps: 450,
          ringClusterId: 'ring-gated',
        },
      ],
    };
    const report = buildCustomerAuditReport(
      baseInput({
        customerPatterns: cp,
        gsBetlog: new Map([
          [
            'GATED1',
            {
              throttleStatus: 'unthrottled_sharp',
              profileSwitched: true,
              suppRejectedLegs: 0,
              regradeClawbackLegs: 0,
              ringClusterId: 'gs-ring-gated',
            },
          ],
        ]),
        coverageGate: { gsLive: false, gsBuilder: false, f402: false, customerPatterns: false },
      }),
    );
    const row = report.rows.find((r) => r.customerId === 'GATED1')!;
    const rules = row.rules.split(';');
    expect(rules).not.toContain('closing_line_sharp');
    expect(rules).not.toContain('ring_cluster_member');
    expect(rules).not.toContain('cross_domain_unthrottled');
    expect(rules).not.toContain('settlement_or_profile_anomaly');
    expect(report.summary.customerPatternsStale).toBe(false);
  });

  test('wagers-by-state quality notes are surfaced as review context, not proven misgrades', () => {
    const report = buildCustomerAuditReport(
      baseInput({
        wagersByState: {
          capturedAt: '2026-12-22T12:00:00Z',
          window: { observedStart: '2026-12-15T10:00:00Z', observedEnd: '2026-12-22T10:00:00Z' },
          totals: { wagers: 21164, wagerRisk: 5000000, legRisk: 6000000, legResult: -120000 },
          quality: {
            coherenceViolations: { winResultNonPositive: 55, loseResultNonNegative: 1278 },
            gradeLagMinutes: { p50: -63, p90: 48 },
          },
        },
      }),
    );
    expect(report.summary.wagersByState?.wagers).toBe(21164);
    expect(report.summary.wagersByState?.winResultNonPositive).toBe(55);
    expect(report.summary.sourceWarnings.join(' ')).toContain('basis before treating as misgrades');
  });

  test('writeCustomerAuditOutputs and cache roundtrip write only to the target temp directories', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'cust-audit-out-'));
    const cacheDir = await mkdtemp(join(tmpdir(), 'cust-audit-cache-'));
    tempDirs.push(outDir, cacheDir);

    const report = buildCustomerAuditReport(
      baseInput({
        customerPatterns: {
          generatedAt: new Date().toISOString(),
          uploadedAt: new Date().toISOString(),
          windowDays: 30,
          rowCount: 1,
          rows: [{ customerId: 'CACHE1', styles: ['recreational'] }],
        },
      }),
    );
    await writeCustomerAuditOutputs(outDir, report);
    expect(existsSync(join(outDir, 'customer-audit-summary.json'))).toBe(true);
    expect(existsSync(join(outDir, 'customer_audit.csv'))).toBe(true);
    expect(existsSync(join(outDir, 'customer_audit', 'index.html'))).toBe(true);
    expect(existsSync(join(outDir, 'customer_brand_ratings.csv'))).toBe(true);
    expect(report.summary.byDomain?.gslive?.brand.accent).toMatch(/^#/);
    expect(report.summary.byDomain?.gsbuilder).toBeDefined();
    expect(report.summary.byDomain?.fantasy402).toBeDefined();

    const csv = await readFile(join(outDir, 'customer_audit.csv'), 'utf8');
    expect(csv.split('\n')[0]).toContain('f402BlockedWagers');
    const html = await readFile(join(outDir, 'customer_audit', 'index.html'), 'utf8');
    expect(html).toContain('Cross-Domain Customer Audit');
    expect(html).toContain('f402_clone_or_replay');
    expect(html).toContain('Coverage by brand / domain');
    const brandCsv = await readFile(join(outDir, 'customer_brand_ratings.csv'), 'utf8');
    expect(brandCsv.split(/\r?\n/)[0]).toContain('brandLabel');
    expect(brandCsv).toContain('CACHE1');

    await saveCustomerAuditCaches(
      cacheDir,
      {
        generatedAt: '2026-12-22T00:00:00Z',
        uploadedAt: '2026-12-22T00:01:00Z',
        windowDays: 30,
        rowCount: 1,
        rows: [{ customerId: 'CACHED99', styles: ['closing_line_sharp'] }],
      },
      { totals: { wagers: 42 } },
    );
    const loaded = await loadCustomerAuditCaches(cacheDir);
    expect(loaded.customerPatterns?.rows[0]?.customerId).toBe('CACHED99');
    expect(loaded.wagersByState?.totals).toEqual({ wagers: 42 });

    // Primary r2 dir overrides legacy fallback per file while still reading missing file from fallback.
    const r2Dir = join(cacheDir, 'r2');
    await saveCustomerAuditCaches(
      r2Dir,
      {
        generatedAt: '2026-12-23T00:00:00Z',
        uploadedAt: '2026-12-23T00:01:00Z',
        windowDays: 30,
        rowCount: 1,
        rows: [{ customerId: 'FROM_R2', styles: [] }],
      },
      null,
    );
    const merged = await loadCustomerAuditCaches(r2Dir, cacheDir);
    expect(merged.customerPatterns?.rows[0]?.customerId).toBe('FROM_R2');
    expect(merged.wagersByState?.totals).toEqual({ wagers: 42 });
  });

  test('analyzeCustomerPatternsQuality flags betCount cap and non-reconciling P&L fields', () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({
      customerId: 'CAP' + i,
      betCount: i < 6 ? 16 : 9,
      handleUsd: 500,
      netUsd: i === 6 ? 50 : 15000, // CAP0..5 wildly off; CAP6 net=50 (+10% or -10% vs holdPct 10)
      holdPct: i === 6 ? 10 : 25,
    }));
    const cp: CustomerPatternsCache = {
      generatedAt: new Date().toISOString(),
      uploadedAt: new Date().toISOString(),
      windowDays: 30,
      rowCount: rows.length,
      rows,
    };
    const { quality, byId } = analyzeCustomerPatternsQuality(cp);
    expect(quality.betCountCap).toBe(16);
    expect(quality.cappedBetCountRows).toBe(6);
    expect(quality.pnlCheckedRows).toBe(7);
    expect(quality.pnlInconsistentRows).toBe(6);
    expect(quality.warnings.join(' ')).toContain('hard ceiling at 16');
    expect(quality.warnings.join(' ')).toContain('do not reconcile');
    expect(byId.get('CAP0')).toEqual({ pnlConsistent: 'false', betCountCapped: 'true' });
    expect(byId.get('CAP6')).toEqual({ pnlConsistent: 'true', betCountCapped: 'false' });

    const report = buildCustomerAuditReport(baseInput({ customerPatterns: cp }));
    expect(report.summary.sourceWarnings.some((w) => w.includes('hard ceiling'))).toBe(true);
    const r0 = report.rows.find((r) => r.customerId === 'CAP0')!;
    expect(r0.cpBetCountCapped).toBe('true');
    expect(r0.cpPnlConsistent).toBe('false');
  });

  test('fetchCustomerAuditCachesFromMcp parses r2_get_json_report payloads via mocked fetch', async () => {
    const mockFetch = ((_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: { key?: string } };
      };
      if (body.method === 'notifications/initialized') {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      const key = body.params?.arguments?.key ?? '';
      let result: unknown = {};
      if (body.method === 'initialize') {
        result = { protocolVersion: '2025-03-26', capabilities: { tools: {} } };
        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, result }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      } else if (key === 'customer-patterns/latest.json') {
        result = {
          found: true,
          uploaded: '2026-12-15T22:16:00Z',
          data: {
            generatedAt: '2026-12-15T22:15:00Z',
            windowDays: 30,
            rowCount: 1,
            rows: [{ customerId: 'MCP1', styles: ['closing_line_sharp'] }],
          },
        };
      } else if (key === 'wagers-by-state/latest.json') {
        result = {
          found: true,
          uploaded: '2026-12-22T20:00:00Z',
          data: { totals: { wagers: 100 } },
        };
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id ?? 1,
            result: { content: [{ type: 'text', text: JSON.stringify(result) }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }) as typeof fetch;

    const env = {
      MCP_BOOKDESKOPS_URL: 'https://mock-mcp.local/mcp',
      MCP_BOOKDESKOPS_TOKEN: 'tok',
      AUDIT_TOOLS_LIVE_NETWORK: '1',
    };
    const res = await fetchCustomerAuditCachesFromMcp({ env, fetch: mockFetch, timeoutMs: 5000 });
    expect(res.customerPatterns?.rows).toHaveLength(1);
    expect(res.customerPatterns?.uploadedAt).toBe('2026-12-15T22:16:00Z');
    expect(res.wagersByState).toEqual({ totals: { wagers: 100 } });
  });

  test('1a stem consolidation collapses sibling handles in scorePlayers and customer-audit', () => {
    const makeTicket = (
      playerId: string,
      idx: number,
      settlement: 'win' | 'loss',
    ): NormalizedTicket =>
      ({
        ticketId: `${playerId}-T${idx}`,
        playerId,
        userId: playerId,
        agent: 'AG_SIB',
        state: '2',
        isFree: false,
        bet: 100,
        finalOdds: 2.0,
        groupResult: settlement === 'win' ? 100 : -100,
        settlement,
        legCount: 1,
        type: '0',
        hasIfBet: false,
        hasTeaser: false,
        hasOpenParlay: false,
        eventStartTime: 1_700_000_000 + idx * 60,
        calcTime: 1_700_000_000 + idx * 60,
        logTime: 1_700_000_000 + idx * 60,
        legs: [
          {
            betId: `${playerId}-B${idx}`,
            eventId: `E-${idx}`,
            sportName: 'NBA',
            leagueName: 'NBA',
            marketId: '1',
            marketName: 'Spread',
          },
        ],
      }) as unknown as NormalizedTicket;

    const opts = createAuditOptions({ dataDir: '.', outDir: '.', minTicketsForPlayer: 10 });
    const splitTickets: NormalizedTicket[] = [
      ...Array.from({ length: 10 }, (_, i) => makeTicket('FOO_0', i, i < 9 ? 'win' : 'loss')),
      ...Array.from({ length: 10 }, (_, i) => makeTicket('FOO_1', 10 + i, i < 9 ? 'win' : 'loss')),
    ];
    const unifiedTickets: NormalizedTicket[] = splitTickets.map((t) => ({
      ...t,
      playerId: 'FOO',
    }));

    const splitScores = scorePlayers(splitTickets, opts);
    const unifiedScores = scorePlayers(unifiedTickets, opts);
    expect(splitScores).toHaveLength(1);
    expect(splitScores[0]!.playerId).toBe('FOO');
    expect(splitScores[0]!.baseStem).toBe('FOO');
    expect(splitScores[0]!.handles).toEqual(['FOO_0', 'FOO_1']);
    expect(splitScores[0]!.tickets).toBe(20);
    expect(splitScores[0]!.winZ).toBeCloseTo(unifiedScores[0]!.winZ, 10);
    expect(splitScores[0]!.profitZ).toBeCloseTo(unifiedScores[0]!.profitZ, 10);
    expect(splitScores[0]!.severity).toBe(unifiedScores[0]!.severity);

    // Cross-domain overlap fires on the canonical stem: BAR_0 on gsLive + BAR_1 on F402 ALERT
    const f402 = f402SliceFromWagers([
      {
        wagerNumber: '901',
        customerId: 'BAR_1',
        agentId: 'AG_BAR',
        amountWagered: 30000,
        writer: 'alert',
      },
      {
        wagerNumber: '902',
        customerId: 'BAR_1',
        agentId: 'AG_BAR',
        amountWagered: 20000,
        writer: 'blocked',
      },
    ]);
    const report = buildCustomerAuditReport(
      baseInput({
        fantasy402Report: f402,
        gsLivePlayers: new Map([
          ['BAR_0', { playerId: 'BAR_0', severity: 'none', tickets: 15, profit: -200 }],
          // Two split handles passed separately into customer-audit also consolidate with exact variance math
          [
            'BAZ_0',
            {
              playerId: 'BAZ_0',
              severity: 'none',
              tickets: 10,
              wins: 9,
              expectedWins: 5,
              winVariance: 2.5,
              profit: 800,
              profitVariance: 100_000,
              winZ: 2.53,
              profitZ: 2.53,
            },
          ],
          [
            'BAZ_1',
            {
              playerId: 'BAZ_1',
              severity: 'none',
              tickets: 10,
              wins: 9,
              expectedWins: 5,
              winVariance: 2.5,
              profit: 800,
              profitVariance: 100_000,
              winZ: 2.53,
              profitZ: 2.53,
            },
          ],
        ]),
      }),
    );

    const byId = new Map(report.rows.map((r) => [r.customerId, r]));
    expect(byId.has('BAR_0')).toBe(false);
    expect(byId.has('BAR_1')).toBe(false);
    const bar = byId.get('BAR')!;
    expect(bar.baseStem).toBe('BAR');
    expect(bar.handles).toBe('BAR_0;BAR_1');
    expect(bar.inGsLive).toBe('true');
    expect(bar.inF402Live).toBe('true');
    expect(bar.rules.split(';')).toContain('book_alert_clean_elsewhere');
    expect(bar.auditScore).toBe(30);

    const baz = byId.get('BAZ')!;
    expect(baz.handles).toBe('BAZ_0;BAZ_1');
    expect(baz.gsTickets).toBe(20);
    expect(baz.gsProfit).toBe(1600);
    // Combined exact Z = (18 - 10) / sqrt(5) = 3.5777... -> elevates to high & fires statistical_edge_gslive
    expect(baz.gsWinZ).toBeCloseTo(8 / Math.sqrt(5), 2);
    expect(baz.gsSeverity).toBe('high');
    expect(baz.rules.split(';')).toContain('statistical_edge_gslive');
    expect(baz.auditScore).toBe(24);
  });

  test('1b PPM / gsBuilder parity awards symmetric statistical_edge_gsbuilder scores', () => {
    const report = buildCustomerAuditReport(
      baseInput({
        gsBuilderPlayers: new Map([
          [
            'PPM_HIGH_ONLY',
            {
              playerId: 'PPM_HIGH_ONLY',
              severity: 'high',
              legs: 40,
              profit: 4200,
              positiveEvLegs: 0,
              qualificationChannels: 'stat_edge',
            },
          ],
          [
            'PPM_HIGH_EV',
            {
              playerId: 'PPM_HIGH_EV',
              severity: 'high',
              legs: 55,
              profit: 6100,
              positiveEvLegs: 14,
              qualificationChannels: 'stat_edge;ev_hunter',
            },
          ],
          [
            'PPM_MED',
            {
              playerId: 'PPM_MED',
              severity: 'medium',
              legs: 25,
              profit: 1400,
              positiveEvLegs: 0,
              qualificationChannels: 'stat_edge',
            },
          ],
          [
            'PPM_LOW_EV',
            {
              playerId: 'PPM_LOW_EV',
              severity: 'low',
              legs: 18,
              profit: 300,
              positiveEvLegs: 6,
              qualificationChannels: 'ev_hunter',
            },
          ],
        ]),
      }),
    );
    const byId = new Map(report.rows.map((r) => [r.customerId, r]));

    const highOnly = byId.get('PPM_HIGH_ONLY')!;
    expect(highOnly.rules.split(';')).toContain('statistical_edge_gsbuilder');
    expect(highOnly.auditScore).toBe(24);
    expect(highOnly.tier).toBe('watch');

    const highEv = byId.get('PPM_HIGH_EV')!;
    expect(highEv.rules.split(';')).toEqual(['statistical_edge_gsbuilder', 'ev_hunter_ppm']);
    expect(highEv.auditScore).toBe(34);
    expect(highEv.tier).toBe('medium');

    const med = byId.get('PPM_MED')!;
    expect(med.auditScore).toBe(16);
    expect(med.tier).toBe('watch');

    const lowEv = byId.get('PPM_LOW_EV')!;
    expect(lowEv.auditScore).toBe(20);
    expect(lowEv.tier).toBe('watch');

    // Gating gsBuilder off suppresses both rules cleanly.
    const gated = buildCustomerAuditReport(
      baseInput({
        gsBuilderPlayers: new Map([
          [
            'PPM_HIGH_EV',
            {
              playerId: 'PPM_HIGH_EV',
              severity: 'high',
              legs: 55,
              profit: 6100,
              positiveEvLegs: 14,
              qualificationChannels: 'stat_edge;ev_hunter',
            },
          ],
        ]),
        coverageGate: { gsBuilder: false },
      }),
    );
    expect(gated.rows[0]!.auditScore).toBe(0);
    expect(gated.rows[0]!.rules).toBe('');
  });
});
