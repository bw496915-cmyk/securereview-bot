import { describe, expect, test } from 'bun:test';

import { computeBinaryAuc, runSnapshotPredictions, type SnapshotFeatureRow } from './predictor.ts';

function naiveAuc(
  rows: readonly { actualFuturePositive: number; predictedPositiveProb: number }[],
): number {
  let concordant = 0;
  let pairs = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const a = rows[i]!;
    for (let j = i + 1; j < rows.length; j += 1) {
      const b = rows[j]!;
      if (a.actualFuturePositive === b.actualFuturePositive) continue;
      pairs += 1;
      if (a.actualFuturePositive > b.actualFuturePositive) {
        if (a.predictedPositiveProb > b.predictedPositiveProb) concordant += 1;
        else if (a.predictedPositiveProb === b.predictedPositiveProb) concordant += 0.5;
      } else if (b.predictedPositiveProb > a.predictedPositiveProb) {
        concordant += 1;
      } else if (b.predictedPositiveProb === a.predictedPositiveProb) {
        concordant += 0.5;
      }
    }
  }
  return pairs > 0 ? concordant / pairs : 0.5;
}

describe('predictor optimizations', () => {
  test('computeBinaryAuc matches O(N^2) reference exactly across ties and edge cases', () => {
    const cases = [
      [],
      [{ actualFuturePositive: 1, predictedPositiveProb: 0.7 }],
      [
        { actualFuturePositive: 1, predictedPositiveProb: 0.8 },
        { actualFuturePositive: 1, predictedPositiveProb: 0.3 },
      ],
      [
        { actualFuturePositive: 0, predictedPositiveProb: 0.2 },
        { actualFuturePositive: 0, predictedPositiveProb: 0.9 },
      ],
      [
        { actualFuturePositive: 1, predictedPositiveProb: 0.9 },
        { actualFuturePositive: 0, predictedPositiveProb: 0.1 },
      ],
      [
        { actualFuturePositive: 0, predictedPositiveProb: 0.9 },
        { actualFuturePositive: 1, predictedPositiveProb: 0.1 },
      ],
      // Heavy ties
      [
        { actualFuturePositive: 1, predictedPositiveProb: 0.5 },
        { actualFuturePositive: 0, predictedPositiveProb: 0.5 },
        { actualFuturePositive: 1, predictedPositiveProb: 0.5 },
        { actualFuturePositive: 0, predictedPositiveProb: 0.2 },
        { actualFuturePositive: 1, predictedPositiveProb: 0.8 },
        { actualFuturePositive: 0, predictedPositiveProb: 0.8 },
      ],
      // Larger deterministic pseudo-random sample with repeated rounded scores
      Array.from({ length: 240 }, (_, i) => ({
        actualFuturePositive: (i * 37 + 13) % 5 === 0 ? 1 : 0,
        predictedPositiveProb: ((i * 73 + 19) % 17) / 16,
      })),
    ];

    for (const rows of cases) {
      expect(Math.abs(computeBinaryAuc(rows) - naiveAuc(rows))).toBeLessThan(1e-12);
    }
  });

  test('runSnapshotPredictions stays accurate and fast on 1,200 snapshots across 6 cutoffs', () => {
    const snapshots: SnapshotFeatureRow[] = [];
    for (let c = 0; c < 6; c += 1) {
      const cutoffIso = `2026-12-${String(10 + c).padStart(2, '0')}T00:00:00.000Z`;
      for (let p = 0; p < 200; p += 1) {
        const signal = (p % 10) / 10;
        const positive = signal + (c % 2) * 0.1 >= 0.6 ? 1 : 0;
        snapshots.push({
          cutoffIso,
          playerId: `P${p}`,
          userId: String(p),
          agent: 'AG1',
          severity: positive ? 'medium' : 'none',
          tickets: 10 + (p % 25),
          risk: 1000 + p * 10,
          profit: positive ? 250 : -180,
          roi: signal - 0.3,
          winZ: signal * 2.5 - 0.5,
          profitZ: signal * 2.2 - 0.4,
          cusumWinRatio: 0.5 + signal,
          cusumProfitRatio: 0.4 + signal,
          avgOdds: 1.9,
          liveShare: 0.6,
          parlayShare: 0.1,
          topMarketShare: 0.5,
          stakeHhi: 0.25,
          longestWinStreak: 2 + (p % 5),
          patterns: positive ? 'steam;sharp_timing' : 'recreational',
          futureTickets: 8,
          futureRisk: 800,
          futureProfit: positive ? 120 : -90,
          futureRoi: positive ? 0.15 : -0.11,
          futurePositive: positive,
          observable: true,
        });
      }
    }

    const t0 = performance.now();
    const res = runSnapshotPredictions(snapshots, [], []);
    const elapsedMs = performance.now() - t0;

    expect(res.backtest.length).toBeGreaterThan(0);
    expect(res.backtestSummary.auc).toBeGreaterThan(0.8);
    expect(Number.isFinite(res.backtestSummary.brier)).toBe(true);
    expect(res.model.features.length).toBeGreaterThan(10);
    expect(elapsedMs).toBeLessThan(500);
    for (const f of res.model.features) {
      expect(Number.isFinite(f.weight)).toBe(true);
    }

    // Degenerate all-zero / all-one labels must remain finite without NaNs.
    for (const label of [0, 1]) {
      const deg = runSnapshotPredictions(
        snapshots.slice(0, 60).map((s) => ({ ...s, futurePositive: label })),
        [],
        [],
      );
      expect(Number.isFinite(deg.model.intercept)).toBe(true);
      for (const f of deg.model.features) {
        expect(Number.isFinite(f.weight)).toBe(true);
      }
    }
  });
});
