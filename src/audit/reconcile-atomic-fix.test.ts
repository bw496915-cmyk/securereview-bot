import { afterAll, describe, expect, test } from 'bun:test';
import { utimesSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeTextAtomic } from './atomic-write.ts';
import { createAuditOptions } from './config.ts';
import { computeSnapshotFreshness } from './freshness.ts';
import { loadInput, summarizeEventLogs } from './load.ts';
import { buildMarketContext, normalizeTickets } from './normalize.ts';
import { reconcilePlayerReport } from './reconcile.ts';
import { runAudit } from './run.ts';
import { reconcileSummaryReport } from './summary-reconciliation.ts';

const roots: string[] = [];
async function tempDir(label: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), label));
  roots.push(dir);
  return dir;
}
afterAll(async () => {
  await Promise.all(roots.map((d) => rm(d, { recursive: true, force: true })));
});

function validBet(id: string): Record<string, unknown> {
  return {
    id,
    betGroupId: 'tg-' + id,
    sequenceNumber: '1',
    partnerUserID: 'P1',
    userID: '42',
    sID: '1',
    lID: '10',
    eID: 'E1',
    period: 'm',
    bet: '100',
    fVal: '2',
    fVal_new: '2',
    isWin: '1',
    logTime: '1797138000',
    eventStartTime: '1797138000',
    state: '2',
    result: '100',
    betGroupResult: '100',
    type: '0',
    marketTypeCategory: 'Main Lines',
  };
}

const meta = {
  currency: 'USD',
  marketTemplatesById: { '5': { description: 'Total', category: 'Main Lines' } },
};

describe('reconciliation gate and dropped bet rows', () => {
  test('counts schema-drifted dropped bet rows and blocks gate when reconciliation never ran', async () => {
    const dir = await tempDir('audit-drop-');
    await writeFile(
      join(dir, 'gslive-audit-bundle-test.json'),
      JSON.stringify({
        metadata: meta,
        events: [{ eventId: 'E1', sport: 'Soccer', league: 'L' }],
        bets: [
          validBet('ok-1'),
          { ...validBet('bad-1'), partnerUserID: 12345 },
          { ...validBet('bad-2'), id: 99 },
        ],
      }),
    );
    const loaded = await loadInput(dir);
    expect(loaded.rawBets.length).toBe(1);
    expect(loaded.droppedBetRows).toBe(2);

    const outDir = join(dir, 'out');
    const outputs = await runAudit(createAuditOptions({ dataDir: dir, outDir }));
    expect(outputs.summary.droppedBetRows).toBe(2);
    expect(outputs.summary.reconciliationGatePassed).toBe(false);
    expect(outputs.summary.reconciliationGateReason).toContain('not run');
    expect(outputs.summary.domains?.gslive.legs).toBe(1);
    expect(outputs.summary.domains?.gsbuilder.gsliveFlaggedOverlap).toBe(0);
    expect(outputs.summary.domains?.fantasy402.legs).toBe(0);
    expect(outputs.summary.gsLiveAndGsBuilderFlaggedOverlap).toBe(0);
    expect(outputs.summary.crossDomainUniqueFlaggedPlayers).toBe(0);
    expect(outputs.dataCompleteness?.counts.total).toBe(9);
    expect(outputs.summary.dataCompletenessScorePct).toBe(outputs.dataCompleteness?.scorePct);
    const writtenCompleteness = JSON.parse(
      await readFile(join(outDir, 'data_completeness.json'), 'utf8'),
    ) as { scorePct: number; counts: { total: number } };
    expect(writtenCompleteness.counts.total).toBe(9);
    expect(writtenCompleteness.scorePct).toBe(outputs.dataCompleteness!.scorePct);
  });

  test('blocks gate when ALL bet rows failed schema even with report metadata present', async () => {
    const dir = await tempDir('audit-alldrop-');
    await writeFile(
      join(dir, 'gslive-audit-bundle-test.json'),
      JSON.stringify({
        metadata: meta,
        events: [{ eventId: 'E1', sport: 'Soccer', league: 'L' }],
        users: [
          {
            partnerUserId: 'P1',
            userId: '42',
            agent: 'A',
            risk: 200,
            bet: 200,
            toWin: 200,
            profit: 0,
            wagerCount: 2,
            legCount: 2,
          },
        ],
        summary: [
          {
            groupName: 'G',
            sport: 'SOCCER',
            wagerType: 'TOTAL',
            marketTypeCategory: 'MAIN LINES',
            periodType: 'GAME',
            bet: 200,
            risk: 200,
            toWin: 200,
            profit: 0,
            wagerCount: 2,
            legCount: 2,
          },
        ],
        bets: [
          { ...validBet('bad-1'), partnerUserID: 7 },
          { ...validBet('bad-2'), partnerUserID: 8 },
        ],
        source: { partnerId: 118, fromUnix: 1797138000, toUnix: 1797138200 },
      }),
    );
    const outDir = join(dir, 'out');
    const outputs = await runAudit(
      createAuditOptions({ dataDir: dir, outDir, reportFrom: 1797138000, reportTo: 1797138200 }),
    );
    expect(outputs.summary.droppedBetRows).toBe(2);
    expect(outputs.summary.reconciliationGatePassed).toBe(false);
  });

  test('keeps reconciliation gate passing when only optional RBAC reports are forbidden', async () => {
    const dir = await tempDir('audit-rbac-only-');
    await writeFile(
      join(dir, 'gslive-audit-bundle-test.json'),
      JSON.stringify({
        source: { domain: 'gslive', flavor: 'live', partnerId: 118, agentOnlyRbac: true },
        metadata: { partner: 118, FLAVOR: 'live', eventsMetadata: { sports: {}, leagues: {} } },
        events: [],
        bets: [],
        users: [],
        summary: [],
        reportErrors: {
          usersEv: 'Not permitted to access this report',
          eventsEv: 'Not permitted to access this report',
          summaryEv: 'Not permitted to access this report',
          bettorReport: 'Not permitted to access this report',
          vigsReport: 'Not permitted to access this report',
        },
      }),
      'utf8',
    );
    const outDir = join(dir, 'out');
    const outputs = await runAudit(createAuditOptions({ dataDir: dir, outDir }));
    expect(Object.keys(outputs.summary.reportErrors ?? {})).toEqual([]);
    expect(Object.keys(outputs.summary.rbacBlockedReports ?? {}).sort()).toEqual([
      'bettorReport',
      'eventsEv',
      'summaryEv',
      'usersEv',
      'vigsReport',
    ]);
  });
});

describe('atomic report writes and freshness skew', () => {
  test('writeTextAtomic never exposes partial JSON to concurrent readers and leaves no .tmp files', async () => {
    const dir = await tempDir('atomic-read-');
    const target = join(dir, 'data.json');
    const makeDoc = (n: number) => ({ n, blob: 'x'.repeat(50_000 + n * 137) });
    await writeTextAtomic(target, JSON.stringify(makeDoc(0)));
    let reading = true;
    let reads = 0;
    const mismatches: string[] = [];
    const reader = (async () => {
      while (reading) {
        const text = await readFile(target, 'utf8');
        const doc = JSON.parse(text) as { n: number; blob: string };
        reads += 1;
        const expectedLen = JSON.stringify(makeDoc(doc.n)).length;
        if (text.length !== expectedLen) {
          mismatches.push(`n=${doc.n} got=${text.length} expected=${expectedLen}`);
        }
      }
    })();
    for (let i = 1; i <= 25; i++) await writeTextAtomic(target, JSON.stringify(makeDoc(i)));
    reading = false;
    await reader;
    expect(reads).toBeGreaterThan(0);
    expect(mismatches).toEqual([]);
    expect(await readFile(target, 'utf8')).toBe(JSON.stringify(makeDoc(25)));
    const files = await readdir(dir);
    expect(files).toEqual(['data.json']);
  });

  test('computeSnapshotFreshness flags mixed-cadence artifacts and honors run_summary presence', async () => {
    const dir = await tempDir('freshness-');
    const t0 = new Date('2026-12-23T04:00:00Z');
    await writeFile(join(dir, 'run_summary.json'), '{}');
    await writeFile(join(dir, 'fantasy402_summary.json'), '{}');
    utimesSync(join(dir, 'run_summary.json'), t0, t0);
    utimesSync(join(dir, 'fantasy402_summary.json'), t0, t0);

    const aligned = computeSnapshotFreshness(dir, { nowMs: t0.getTime() + 30_000 });
    expect(aligned.coherent).toBe(true);
    expect(aligned.maxSkewSec).toBe(0);
    expect(aligned.batchAgeSec).toBe(30);

    const later = new Date(t0.getTime() + 2 * 3600_000);
    utimesSync(join(dir, 'fantasy402_summary.json'), later, later);
    const skewed = computeSnapshotFreshness(dir, { nowMs: later.getTime() });
    expect(skewed.coherent).toBe(false);
    expect(skewed.maxSkewSec).toBe(7200);

    await rm(join(dir, 'run_summary.json'));
    expect(computeSnapshotFreshness(dir).coherent).toBe(false);
  });

  test('reconciliation excludes pending tickets and aligns mid-hour windows to hourly rollups', () => {
    // Window starts 14s after 17:00:00Z -> Manager Tools hourly rollup begins at 18:00:00Z.
    const from = 1797872414; // 2026-12-21T17:00:14Z
    const to = 1797886814; // 2026-12-21T21:00:14Z
    const ctx = buildMarketContext(
      {
        marketTemplatesById: { '5': { description: 'TOTAL', category: 'Main Lines' } },
      },
      new Map([['E1', { eventId: 'E1', sport: 'SOCCER', league: 'L', isMajorLeague: false }]]),
    );
    const tickets = normalizeTickets(
      [
        // Settled in partial opening hour (17:30Z) -> excluded from hourly rollup
        {
          ...validBet('early'),
          betGroupId: 'tg-early',
          betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
          eventStartTime: '1797870000',
          logTime: '1797873000',
          resultTime: '1797874200',
          calcTime: '1797874210',
          betGroupToWin: '100',
          betGroupResult: '100',
        },
        // Settled after 18:00:00Z -> included in hourly rollup
        {
          ...validBet('main'),
          betGroupId: 'tg-main',
          betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
          eventStartTime: '1797872000',
          logTime: '1797876100',
          resultTime: '1797877200',
          calcTime: '1797877210',
          betGroupToWin: '100',
          betGroupResult: '100',
        },
        // Pending ticket (state='1') inside window -> must be excluded from settled reconciliation
        {
          ...validBet('pending'),
          betGroupId: 'tg-pending',
          betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
          state: '1',
          eventStartTime: '1797878000',
          logTime: '1797878000',
          resultTime: '',
          calcTime: '',
          betGroupToWin: '100',
          betGroupResult: '',
        },
      ] as unknown as Parameters<typeof normalizeTickets>[0],
      ctx,
    );

    const playerRec = reconcilePlayerReport(
      tickets,
      [
        {
          partnerUserId: 'P1',
          userId: '42',
          agent: '',
          risk: 100,
          bet: 100,
          toWin: 100,
          profit: -100,
          wagerCount: 1,
          legCount: 1,
        },
      ],
      from,
      to,
    );
    expect(playerRec.summary.mismatches).toBe(0);
    expect(playerRec.rows[0]?.note).toBe('timing_basis_matched:resultTime_hourly_rollup');

    const summaryRec = reconcileSummaryReport(
      tickets,
      [
        {
          sport: 'SOCCER',
          marketTypeCategory: 'MAIN LINES',
          wagerType: 'TOTAL',
          risk: 100,
          bet: 100,
          toWin: 100,
          profit: -100,
          wagerCount: 1,
          legCount: 1,
        },
      ],
      from,
      to,
    );
    expect(summaryRec.summary.mismatches).toBe(0);
    expect(summaryRec.rows[0]?.note).toBe('timing_basis_matched:resultTime_hourly_rollup');

    const telemetry = summarizeEventLogs({
      B1: [
        {
          eID: 'E1',
          eventResult: '1-0',
          isManuallyEntered: '1',
          isAdminBlocked: '0',
          isFinished: '1',
          isCalculated: '1',
        },
        {
          eID: 'E1',
          eventResult: '',
          isManuallyEntered: '0',
          isAdminBlocked: '1',
          isFinished: '0',
          isCalculated: '0',
        },
      ],
    });
    expect(telemetry).toEqual({
      tickets: 1,
      entries: 2,
      manualEntries: 1,
      adminBlockedEntries: 1,
      scoreUpdates: 1,
      finishedEntries: 1,
      calculatedEntries: 1,
      priceTickEntries: 0,
    });
  });
});
