import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAuditOptions } from './config.ts';
import { runAudit } from './run.ts';

const EXPECTED_STAGES = [
  'loadInput',
  'normalize',
  'oracleAndAudits',
  'scoringAndForensics',
  'reconciliationAndPatterns',
  'replayAndPrediction',
  'clvAndPpm',
  'microstructureAndBetlogs',
  'fantasy402AndCustomerAudit',
  'winnersAndProfiling',
  'completeness',
] as const;

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('audit run stage timings', () => {
  test('records all 11 stageTimingsMs entries and totalDurationMs in run_summary.json', async () => {
    const dataDir = await makeTempDir('audit-timings-in-');
    const outDir = await makeTempDir('audit-timings-out-');
    await writeFile(
      join(dataDir, 'gslive-audit-bundle-test.json'),
      JSON.stringify({
        metadata: {
          currency: 'USD',
          marketTemplatesById: { '5': { description: 'Total', category: 'Main Lines' } },
        },
        events: [{ eventId: 'E1', sport: 'Soccer', league: 'L' }],
        bets: [
          {
            id: 'leg-1',
            betGroupId: 'tg-1',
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
          },
        ],
        source: { fromUnix: 1797137000, toUnix: 1797139000 },
      }),
      'utf8',
    );

    const t0Ns = Bun.nanoseconds();
    const outputs = await runAudit(createAuditOptions({ dataDir, outDir }));
    const outerWallMs = (Bun.nanoseconds() - t0Ns) / 1e6;
    const summary = JSON.parse(await readFile(join(outDir, 'run_summary.json'), 'utf8')) as {
      stageTimingsMs?: Record<string, number>;
      totalDurationMs?: number;
    };

    expect(summary.stageTimingsMs).toBeDefined();
    expect(Object.keys(summary.stageTimingsMs!)).toEqual([...EXPECTED_STAGES]);
    expect(outputs.summary.stageTimingsMs).toEqual(summary.stageTimingsMs);
    let stageSum = 0;
    for (const stage of EXPECTED_STAGES) {
      const value = summary.stageTimingsMs![stage];
      expect(typeof value).toBe('number');
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      stageSum += value!;
    }
    expect(typeof summary.totalDurationMs).toBe('number');
    expect(Number.isFinite(summary.totalDurationMs)).toBe(true);
    expect(summary.totalDurationMs).toBeGreaterThanOrEqual(0);
    expect(stageSum).toBeLessThanOrEqual(summary.totalDurationMs! + 1.5);
    expect(summary.totalDurationMs!).toBeLessThanOrEqual(outerWallMs + 5);
  });

  test('attributes replay and snapshot prediction work to replayAndPrediction', async () => {
    const dataDir = await makeTempDir('audit-timings-replay-in-');
    const outDir = await makeTempDir('audit-timings-replay-out-');
    const baseSec = Math.floor(Date.UTC(2026, 11, 13, 5, 0, 0) / 1000);
    const bets = Array.from({ length: 240 }, (_, i) => {
      const playerIdx = i % 12;
      const won = (i + playerIdx) % 3 !== 0;
      const logSec = baseSec + i * 2880;
      const calcSec = logSec + 120;
      const result = won ? '91' : '-100';
      return {
        id: `leg-${i}`,
        betGroupId: `tg-${i}`,
        sequenceNumber: '1',
        partnerUserID: `PLR${String(playerIdx).padStart(3, '0')}`,
        userID: String(1000 + playerIdx),
        agent: `AG${playerIdx % 4}`,
        sID: '1',
        lID: '10',
        eID: `E${i % 8}`,
        period: 'm',
        bet: '100',
        betDetails: JSON.stringify({ m: 5, k: 1 }),
        fVal: '1.91',
        fVal_new: '1.91',
        isWin: won ? '1' : '0',
        logTime: String(logSec),
        eventStartTime: String(logSec - 300),
        state: '2',
        calcTime: String(calcSec),
        resultTime: String(calcSec),
        currency: 'USD',
        ticketNumber: `tg-${i}`,
        result,
        betGroupFinalOdds: '1.91',
        betGroupToWin: '91',
        betGroupResult: result,
        type: '0',
        marketTypeCategory: 'Main Lines',
      };
    });
    await writeFile(
      join(dataDir, 'gslive-audit-bundle-replay.json'),
      JSON.stringify({
        metadata: {
          currency: 'USD',
          marketTemplatesById: { '5': { description: 'Total', category: 'Main Lines' } },
          eventsMetadata: { sports: { '1': { n: 'Soccer' } } },
        },
        events: Array.from({ length: 8 }, (_, idx) => ({
          eventId: `E${idx}`,
          sport: 'Soccer',
          league: 'L',
        })),
        bets,
        source: { fromUnix: baseSec - 600, toUnix: baseSec + 240 * 2880 + 600 },
      }),
      'utf8',
    );

    const t0Ns = Bun.nanoseconds();
    const outputs = await runAudit(createAuditOptions({ dataDir, outDir, minTicketsForPlayer: 5 }));
    const outerWallMs = (Bun.nanoseconds() - t0Ns) / 1e6;
    const timings = outputs.summary.stageTimingsMs ?? {};
    const stageSum = EXPECTED_STAGES.reduce((acc, stage) => acc + (timings[stage] ?? 0), 0);

    expect(Object.keys(timings)).toEqual([...EXPECTED_STAGES]);
    expect(outputs.replayEvents.length).toBeGreaterThanOrEqual(3);
    expect(outputs.replaySnapshots.length).toBeGreaterThan(0);
    expect(timings.replayAndPrediction).toBeGreaterThan(0);
    expect(stageSum).toBeLessThanOrEqual((outputs.summary.totalDurationMs ?? 0) + 1.5);
    expect(outputs.summary.totalDurationMs ?? 0).toBeLessThanOrEqual(outerWallMs + 5);
  });
});
