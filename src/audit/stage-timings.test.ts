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

    await runAudit(createAuditOptions({ dataDir, outDir }));
    const summary = JSON.parse(await readFile(join(outDir, 'run_summary.json'), 'utf8')) as {
      stageTimingsMs?: Record<string, number>;
      totalDurationMs?: number;
    };

    expect(summary.stageTimingsMs).toBeDefined();
    expect(Object.keys(summary.stageTimingsMs!).sort()).toEqual([...EXPECTED_STAGES].sort());
    for (const stage of EXPECTED_STAGES) {
      const value = summary.stageTimingsMs![stage];
      expect(typeof value).toBe('number');
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
    expect(typeof summary.totalDurationMs).toBe('number');
    expect(Number.isFinite(summary.totalDurationMs)).toBe(true);
    expect(summary.totalDurationMs).toBeGreaterThanOrEqual(0);
  });
});
