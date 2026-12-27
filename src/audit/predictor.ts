import { clamp } from './math.ts';
import type { PlayerPatternRow } from './patterns.ts';
import type { ReplayAlertRow } from './replay.ts';
import type { PlayerScore } from './types.ts';

export interface PatternWeight {
  pattern: string;
  support: number;
  positives: number;
  positiveRate: number;
  weight: number;
  avgFutureRoi: number;
}

export interface PatternModel {
  algorithm: string;
  basePositiveRate: number;
  trainingInstances: number;
  patterns: PatternWeight[];
}

export interface PredictionBacktestRow {
  cutoffIso: string;
  playerId: string;
  severity: string;
  actualFuturePositive: number;
  actualFutureRoi: number;
  predictedPositiveProb: number;
  patterns: string;
}

export interface PredictionBacktestSummary {
  trainCutoffs: number;
  testCutoffs: number;
  trainInstances: number;
  testInstances: number;
  auc: number;
  precisionAtHalf: number;
  recallAtHalf: number;
  brier: number;
  avgPredicted: number;
  avgActual: number;
}

export interface PlayerPredictionRow {
  playerId: string;
  userId: string;
  agent: string;
  severity: string;
  patterns: string;
  predictedPositiveProb: number;
  expectedLift: number;
  topDrivers: string;
  tickets: number;
  profit: number;
  roi: number;
}

export interface PredictionResult {
  model: PatternModel;
  backtest: PredictionBacktestRow[];
  backtestSummary: PredictionBacktestSummary;
  predictions: PlayerPredictionRow[];
}

function sigmoid(value: number): number {
  if (value >= 0) {
    const exp = Math.exp(-value);
    return 1 / (1 + exp);
  }
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function logit(probability: number): number {
  const p = clamp(probability, 0.0001, 0.9999);
  return Math.log(p / (1 - p));
}

function splitPatterns(value: string): string[] {
  return [
    ...new Set(
      value
        .split(';')
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

export function fitPatternModel(alerts: readonly ReplayAlertRow[]): PatternModel {
  const observable = alerts.filter((alert) => alert.observable);
  const n = observable.length;
  const positives = observable.reduce((sum, alert) => sum + alert.futurePositive, 0);
  const basePositiveRate = n > 0 ? (positives + 1) / (n + 2) : 0.5;
  const baseLogit = logit(basePositiveRate);

  const counts = new Map<string, { support: number; positives: number; roiSum: number }>();
  for (const alert of observable) {
    for (const pattern of splitPatterns(alert.patterns)) {
      const entry = counts.get(pattern) ?? { support: 0, positives: 0, roiSum: 0 };
      counts.set(pattern, entry);
      entry.support += 1;
      entry.positives += alert.futurePositive;
      entry.roiSum += alert.futureRoi;
    }
  }

  const patterns: PatternWeight[] = [...counts.entries()]
    .map(([pattern, entry]) => {
      const priorStrength = 4;
      const positiveRate =
        (entry.positives + priorStrength * basePositiveRate) / (entry.support + priorStrength);
      const shrinkage = entry.support / (entry.support + 8);
      const weight = shrinkage * (logit(positiveRate) - baseLogit);
      return {
        pattern,
        support: entry.support,
        positives: entry.positives,
        positiveRate,
        weight,
        avgFutureRoi: entry.support > 0 ? entry.roiSum / entry.support : 0,
      };
    })
    .sort((a, b) => b.weight - a.weight || b.support - a.support);

  return {
    algorithm: 'smoothed-pattern-logit',
    basePositiveRate,
    trainingInstances: n,
    patterns,
  };
}

export function predictFromModel(
  patternString: string,
  model: PatternModel,
): { probability: number; expectedLift: number; topDrivers: string } {
  const set = new Set(splitPatterns(patternString));
  let rawDelta = 0;
  const drivers: PatternWeight[] = [];
  for (const weight of model.patterns) {
    if (!set.has(weight.pattern)) continue;
    rawDelta += weight.weight;
    drivers.push(weight);
  }
  const damping = 1 / Math.sqrt(Math.max(1, drivers.length));
  const score = logit(model.basePositiveRate) + rawDelta * damping;
  const probability = sigmoid(score);
  const topDrivers = drivers
    .filter((driver) => driver.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4)
    .map((driver) => driver.pattern)
    .join(';');
  return {
    probability,
    expectedLift: probability - model.basePositiveRate,
    topDrivers,
  };
}

export function computeBinaryAuc(
  rows: readonly {
    readonly actualFuturePositive: number;
    readonly predictedPositiveProb: number;
  }[],
): number {
  const n = rows.length;
  if (n < 2) return 0.5;
  const order = new Int32Array(n);
  let nPos = 0;
  for (let i = 0; i < n; i += 1) {
    order[i] = i;
    if (rows[i]!.actualFuturePositive > 0) nPos += 1;
  }
  const nNeg = n - nPos;
  if (nPos === 0 || nNeg === 0) return 0.5;

  order.sort((ia, ib) => rows[ia]!.predictedPositiveProb - rows[ib]!.predictedPositiveProb);

  let posRankSum = 0;
  let i = 0;
  while (i < n) {
    const score = rows[order[i]!]!.predictedPositiveProb;
    let j = i + 1;
    let posInGroup = rows[order[i]!]!.actualFuturePositive > 0 ? 1 : 0;
    while (j < n && rows[order[j]!]!.predictedPositiveProb === score) {
      if (rows[order[j]!]!.actualFuturePositive > 0) posInGroup += 1;
      j += 1;
    }
    // 1-based average rank for ties across [i, j - 1]: (i + 1 + j) / 2
    const avgRank = (i + j + 1) * 0.5;
    posRankSum += posInGroup * avgRank;
    i = j;
  }
  return (posRankSum - nPos * (nPos + 1) * 0.5) / (nPos * nNeg);
}

function computeAuc(rows: readonly PredictionBacktestRow[]): number {
  return computeBinaryAuc(rows);
}

function summarizeBacktest(
  rows: readonly PredictionBacktestRow[],
  trainCutoffs: number,
  testCutoffs: number,
  trainInstances: number,
): PredictionBacktestSummary {
  if (rows.length === 0) {
    return {
      trainCutoffs,
      testCutoffs,
      trainInstances,
      testInstances: 0,
      auc: 0.5,
      precisionAtHalf: 0,
      recallAtHalf: 0,
      brier: 0,
      avgPredicted: 0,
      avgActual: 0,
    };
  }
  let truePositive = 0;
  let predictedPositive = 0;
  let actualPositive = 0;
  let brier = 0;
  let predictedSum = 0;
  for (const row of rows) {
    if (row.predictedPositiveProb >= 0.5) predictedPositive += 1;
    if (row.actualFuturePositive === 1) actualPositive += 1;
    if (row.predictedPositiveProb >= 0.5 && row.actualFuturePositive === 1) truePositive += 1;
    brier += (row.predictedPositiveProb - row.actualFuturePositive) ** 2;
    predictedSum += row.predictedPositiveProb;
  }
  return {
    trainCutoffs,
    testCutoffs,
    trainInstances,
    testInstances: rows.length,
    auc: computeAuc(rows),
    precisionAtHalf: predictedPositive > 0 ? truePositive / predictedPositive : 0,
    recallAtHalf: actualPositive > 0 ? truePositive / actualPositive : 0,
    brier: brier / rows.length,
    avgPredicted: predictedSum / rows.length,
    avgActual: actualPositive / rows.length,
  };
}

export function runPatternPredictions(
  patternRows: readonly PlayerPatternRow[],
  replayAlerts: readonly ReplayAlertRow[],
): PredictionResult {
  const observable = replayAlerts.filter((alert) => alert.observable);
  const cutoffList = [...new Set(observable.map((alert) => alert.cutoffIso))].sort();
  let trainCutoffs = new Set<string>();
  let testCutoffs = new Set<string>();
  let trainModel = fitPatternModel([]);
  if (cutoffList.length >= 2) {
    const splitIndex = Math.max(1, Math.floor(cutoffList.length * 0.7));
    trainCutoffs = new Set(cutoffList.slice(0, splitIndex));
    testCutoffs = new Set(cutoffList.slice(splitIndex));
    const trainRows = observable.filter((alert) => trainCutoffs.has(alert.cutoffIso));
    trainModel = fitPatternModel(trainRows);
  }

  const backtest: PredictionBacktestRow[] = [];
  for (const alert of observable) {
    if (!testCutoffs.has(alert.cutoffIso)) continue;
    const prediction = predictFromModel(alert.patterns, trainModel);
    backtest.push({
      cutoffIso: alert.cutoffIso,
      playerId: alert.playerId,
      severity: alert.severity,
      actualFuturePositive: alert.futurePositive,
      actualFutureRoi: alert.futureRoi,
      predictedPositiveProb: prediction.probability,
      patterns: alert.patterns,
    });
  }
  backtest.sort(
    (a, b) => a.cutoffIso.localeCompare(b.cutoffIso) || a.playerId.localeCompare(b.playerId),
  );

  const backtestSummary = summarizeBacktest(
    backtest,
    trainCutoffs.size,
    testCutoffs.size,
    observable.filter((alert) => trainCutoffs.has(alert.cutoffIso)).length,
  );
  const model = fitPatternModel(observable);
  const predictions: PlayerPredictionRow[] = patternRows.map((row) => {
    const prediction = predictFromModel(row.patterns, model);
    return {
      playerId: row.playerId,
      userId: row.userId,
      agent: row.agent,
      severity: row.severity,
      patterns: row.patterns,
      predictedPositiveProb: prediction.probability,
      expectedLift: prediction.expectedLift,
      topDrivers: prediction.topDrivers,
      tickets: row.tickets,
      profit: row.profit,
      roi: row.roi,
    };
  });
  predictions.sort(
    (a, b) =>
      b.predictedPositiveProb - a.predictedPositiveProb ||
      b.tickets - a.tickets ||
      a.playerId.localeCompare(b.playerId),
  );

  return { model, backtest, backtestSummary, predictions };
}

export type SnapshotFeatureRow = import('./replay.ts').ReplaySnapshotRow;

export interface LogisticFeatureWeight {
  feature: string;
  mean: number;
  std: number;
  weight: number;
}

export interface LogisticModel {
  algorithm: string;
  basePositiveRate: number;
  trainingInstances: number;
  intercept: number;
  features: LogisticFeatureWeight[];
}

export interface SnapshotPredictionBacktestRow {
  cutoffIso: string;
  playerId: string;
  severity: string;
  actualFuturePositive: number;
  actualFutureRoi: number;
  predictedPositiveProb: number;
  patterns: string;
}

export interface SnapshotPredictionBacktestSummary {
  trainCutoffs: number;
  testCutoffs: number;
  trainInstances: number;
  testInstances: number;
  auc: number;
  precisionAtHalf: number;
  recallAtHalf: number;
  brier: number;
  avgPredicted: number;
  avgActual: number;
}

export interface SnapshotPlayerPredictionRow {
  playerId: string;
  userId: string;
  agent: string;
  severity: string;
  patterns: string;
  predictedPositiveProb: number;
  expectedLift: number;
  topDrivers: string;
  tickets: number;
  profit: number;
  roi: number;
}

export interface SnapshotPredictionsResult {
  model: LogisticModel;
  backtest: SnapshotPredictionBacktestRow[];
  backtestSummary: SnapshotPredictionBacktestSummary;
  predictions: SnapshotPlayerPredictionRow[];
}

interface InternalFeatureRow {
  cutoffIso: string;
  playerId: string;
  userId: string;
  agent: string;
  severity: string;
  tickets: number;
  roi: number;
  winZ: number;
  profitZ: number;
  cusumWinRatio: number;
  cusumProfitRatio: number;
  avgOdds: number;
  liveShare: number;
  parlayShare: number;
  topMarketShare: number;
  stakeHhi: number;
  longestWinStreak: number;
  maxLimitShare: number;
  toWinSizingShare: number;
  altLineShare: number;
  positiveOddsMoveShare: number;
  maxEventStack: number;
  patterns: string;
  actual: number;
  futureRoi: number;
  observable: boolean;
}

const NUMERIC_FEATURES = [
  'log_tickets',
  'roi',
  'win_z',
  'profit_z',
  'cusum_win_ratio',
  'cusum_profit_ratio',
  'avg_odds',
  'live_share',
  'parlay_share',
  'top_market_share',
  'stake_hhi',
  'longest_win_streak',
  'max_limit_share',
  'to_win_sizing_share',
  'alt_line_share',
  'positive_move_share',
  'max_event_stack',
] as const;

function numericFeatureValue(row: InternalFeatureRow, name: string): number {
  switch (name) {
    case 'log_tickets':
      return Math.log1p(Math.max(0, row.tickets));
    case 'roi':
      return row.roi;
    case 'win_z':
      return row.winZ;
    case 'profit_z':
      return row.profitZ;
    case 'cusum_win_ratio':
      return row.cusumWinRatio;
    case 'cusum_profit_ratio':
      return row.cusumProfitRatio;
    case 'avg_odds':
      return row.avgOdds;
    case 'live_share':
      return row.liveShare;
    case 'parlay_share':
      return row.parlayShare;
    case 'top_market_share':
      return row.topMarketShare;
    case 'stake_hhi':
      return row.stakeHhi;
    case 'longest_win_streak':
      return row.longestWinStreak;
    case 'max_limit_share':
      return row.maxLimitShare;
    case 'to_win_sizing_share':
      return row.toWinSizingShare;
    case 'alt_line_share':
      return row.altLineShare;
    case 'positive_move_share':
      return row.positiveOddsMoveShare;
    case 'max_event_stack':
      return Math.log1p(Math.max(0, row.maxEventStack));
    default:
      return 0;
  }
}

function snapshotToInternal(row: SnapshotFeatureRow): InternalFeatureRow {
  return {
    cutoffIso: row.cutoffIso,
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    tickets: row.tickets,
    roi: row.roi,
    winZ: row.winZ,
    profitZ: row.profitZ,
    cusumWinRatio: row.cusumWinRatio,
    cusumProfitRatio: row.cusumProfitRatio,
    avgOdds: row.avgOdds,
    liveShare: row.liveShare,
    parlayShare: row.parlayShare,
    topMarketShare: row.topMarketShare,
    stakeHhi: row.stakeHhi,
    longestWinStreak: row.longestWinStreak,
    maxLimitShare: row.maxLimitShare ?? 0,
    toWinSizingShare: row.toWinSizingShare ?? 0,
    altLineShare: row.altLineShare ?? 0,
    positiveOddsMoveShare: row.positiveOddsMoveShare ?? 0,
    maxEventStack: row.maxEventStack ?? 0,
    patterns: row.patterns,
    actual: row.futurePositive,
    futureRoi: row.futureRoi,
    observable: row.observable,
  };
}

function currentToInternal(row: PlayerPatternRow, score: PlayerScore): InternalFeatureRow {
  return {
    cutoffIso: '',
    playerId: row.playerId,
    userId: row.userId,
    agent: row.agent,
    severity: row.severity,
    tickets: row.tickets,
    roi: row.roi,
    winZ: score.winZ,
    profitZ: score.profitZ,
    cusumWinRatio: score.cusumWinRatio,
    cusumProfitRatio: score.cusumProfitRatio,
    avgOdds: row.avgOdds,
    liveShare: row.liveShare,
    parlayShare: row.parlayShare,
    topMarketShare: row.topMarketShare,
    stakeHhi: row.stakeHhi,
    longestWinStreak: row.longestWinStreak,
    maxLimitShare: row.maxLimitShare,
    toWinSizingShare: row.toWinSizingShare,
    altLineShare: row.altLineShare,
    positiveOddsMoveShare: row.positiveOddsMoveShare,
    maxEventStack: row.maxEventStack,
    patterns: row.patterns,
    actual: 0,
    futureRoi: 0,
    observable: false,
  };
}

function fitLogisticModel(
  rows: readonly InternalFeatureRow[],
  featureNames: readonly string[],
): LogisticModel {
  const n = rows.length;
  const m = featureNames.length;
  if (n === 0) {
    return {
      algorithm: 'l2-logistic-regression',
      basePositiveRate: 0.5,
      trainingInstances: 0,
      intercept: logit(0.5),
      features: featureNames.map((feature) => ({
        feature,
        mean: 0,
        std: 1,
        weight: 0,
      })),
    };
  }

  let positives = 0;
  const y = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    const actual = rows[i]!.actual;
    y[i] = actual;
    positives += actual;
  }
  const basePositiveRate = (positives + 1) / (n + 2);

  // Pre-parse feature names once and materialize a flat standardized Float64Array(n * m).
  const patternFeatureKeys: Array<string | null> = featureNames.map((feature) =>
    feature.startsWith('pattern:') ? feature.slice(8) : null,
  );
  const X = new Float64Array(n * m);
  for (let i = 0; i < n; i += 1) {
    const row = rows[i]!;
    const patternSet = new Set(splitPatterns(row.patterns));
    const base = i * m;
    for (let j = 0; j < m; j += 1) {
      const patternKey = patternFeatureKeys[j] ?? null;
      X[base + j] =
        patternKey !== null
          ? patternSet.has(patternKey)
            ? 1
            : 0
          : numericFeatureValue(row, featureNames[j]!);
    }
  }

  const means = new Float64Array(m);
  const stds = new Float64Array(m);
  for (let j = 0; j < m; j += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += X[i * m + j]!;
    const mean = sum / n;
    let variance = 0;
    for (let i = 0; i < n; i += 1) {
      const diff = X[i * m + j]! - mean;
      variance += diff * diff;
    }
    const std = Math.sqrt(variance / n) || 1;
    means[j] = mean;
    stds[j] = std;
    const invStd = 1 / std;
    for (let i = 0; i < n; i += 1) {
      const idx = i * m + j;
      X[idx] = clamp((X[idx]! - mean) * invStd, -6, 6);
    }
  }

  let intercept = logit(basePositiveRate);
  const weights = new Float64Array(m);
  const p = m + 1;
  const grad = new Float64Array(p);
  const hess = new Float64Array(p * p);
  const step = new Float64Array(p);
  const candWeights = new Float64Array(m);
  const l2 = 0.05;
  const maxIterations = 25;
  const invN = 1 / n;

  const evalLoss = (b: number, w: Float64Array): number => {
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      const base = i * m;
      let z = b;
      for (let j = 0; j < m; j += 1) {
        z += w[j]! * X[base + j]!;
      }
      const absZ = Math.abs(z);
      sum += (z > 0 ? z : 0) + Math.log1p(Math.exp(-absZ)) - y[i]! * z;
    }
    let reg = 0;
    for (let j = 0; j < m; j += 1) reg += w[j]! * w[j]!;
    return sum * invN + 0.5 * l2 * reg;
  };

  let curLoss = evalLoss(intercept, weights);

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    grad.fill(0);
    hess.fill(0);
    for (let i = 0; i < n; i += 1) {
      const base = i * m;
      let z = intercept;
      for (let j = 0; j < m; j += 1) {
        z += weights[j]! * X[base + j]!;
      }
      const prob = sigmoid(z);
      const err = prob - y[i]!;
      const wt = prob * (1 - prob);

      grad[0] = grad[0]! + err;
      hess[0] = hess[0]! + wt;
      for (let j = 0; j < m; j += 1) {
        const xj = X[base + j]!;
        const r = j + 1;
        grad[r] = grad[r]! + err * xj;
        const wtxj = wt * xj;
        const rowOff = r * p;
        hess[rowOff] = hess[rowOff]! + wtxj;
        for (let k = 0; k <= j; k += 1) {
          hess[rowOff + k + 1] = hess[rowOff + k + 1]! + wtxj * X[base + k]!;
        }
      }
    }

    for (let r = 0; r < p; r += 1) {
      grad[r] = grad[r]! * invN;
      const rowOff = r * p;
      for (let c = 0; c <= r; c += 1) {
        hess[rowOff + c] = hess[rowOff + c]! * invN;
      }
    }
    hess[0] = hess[0]! + 1e-9;
    for (let j = 0; j < m; j += 1) {
      const r = j + 1;
      grad[r] = grad[r]! + l2 * weights[j]!;
      hess[r * p + r] = hess[r * p + r]! + l2;
    }

    // In-place lower-triangular Cholesky factorization: H = L * L^T
    let choleskyOk = true;
    for (let r = 0; r < p; r += 1) {
      const rowOff = r * p;
      for (let c = 0; c <= r; c += 1) {
        const cOff = c * p;
        let s = hess[rowOff + c]!;
        for (let k = 0; k < c; k += 1) {
          s -= hess[rowOff + k]! * hess[cOff + k]!;
        }
        if (r === c) {
          if (!(s > 1e-12) || !Number.isFinite(s)) {
            choleskyOk = false;
            break;
          }
          hess[rowOff + c] = Math.sqrt(s);
        } else {
          hess[rowOff + c] = s / hess[cOff + c]!;
        }
      }
      if (!choleskyOk) break;
    }
    if (!choleskyOk) break;

    // Forward solve: L * y = g
    for (let r = 0; r < p; r += 1) {
      const rowOff = r * p;
      let s = grad[r]!;
      for (let k = 0; k < r; k += 1) s -= hess[rowOff + k]! * step[k]!;
      step[r] = s / hess[rowOff + r]!;
    }
    // Back solve: L^T * step = y
    for (let r = p - 1; r >= 0; r -= 1) {
      let s = step[r]!;
      for (let k = r + 1; k < p; k += 1) s -= hess[k * p + r]! * step[k]!;
      step[r] = s / hess[r * p + r]!;
    }

    // Backtracking line search
    let alpha = 1;
    let accepted = false;
    let candLoss = curLoss;
    let candIntercept = intercept;
    for (let ls = 0; ls < 8; ls += 1) {
      candIntercept = intercept - alpha * step[0]!;
      for (let j = 0; j < m; j += 1) {
        candWeights[j] = weights[j]! - alpha * step[j + 1]!;
      }
      candLoss = evalLoss(candIntercept, candWeights);
      if (Number.isFinite(candLoss) && candLoss <= curLoss + 1e-12) {
        accepted = true;
        break;
      }
      alpha *= 0.5;
    }
    if (!accepted) break;

    let maxDelta = Math.abs(alpha * step[0]!);
    intercept = candIntercept;
    for (let j = 0; j < m; j += 1) {
      weights[j] = candWeights[j]!;
      const ad = Math.abs(alpha * step[j + 1]!);
      if (ad > maxDelta) maxDelta = ad;
    }
    curLoss = candLoss;
    if (maxDelta < 1e-8) break;
  }

  return {
    algorithm: 'l2-logistic-regression',
    basePositiveRate,
    trainingInstances: n,
    intercept,
    features: featureNames.map((feature, index) => ({
      feature,
      mean: means[index] ?? 0,
      std: stds[index] ?? 1,
      weight: weights[index] ?? 0,
    })),
  };
}

interface CompiledLogisticFeature {
  readonly feature: string;
  readonly isPattern: boolean;
  readonly patternKey: string;
  readonly driverName: string;
  readonly mean: number;
  readonly invStd: number;
  readonly weight: number;
}

interface CompiledLogisticModel {
  readonly intercept: number;
  readonly basePositiveRate: number;
  readonly features: readonly CompiledLogisticFeature[];
}

function compileLogisticModel(model: LogisticModel): CompiledLogisticModel {
  return {
    intercept: model.intercept,
    basePositiveRate: model.basePositiveRate,
    features: model.features.map((f) => {
      const isPattern = f.feature.startsWith('pattern:');
      return {
        feature: f.feature,
        isPattern,
        patternKey: isPattern ? f.feature.slice(8) : '',
        driverName: isPattern ? f.feature.slice(8) : f.feature,
        mean: f.mean,
        invStd: 1 / (f.std || 1),
        weight: f.weight,
      };
    }),
  };
}

function predictLogistic(
  row: InternalFeatureRow,
  model: CompiledLogisticModel,
): { probability: number; expectedLift: number; topDrivers: string } {
  const patternSet = new Set(splitPatterns(row.patterns));
  let z = model.intercept;
  const contributions: Array<{ driverName: string; value: number }> = [];
  for (const feature of model.features) {
    const raw = feature.isPattern
      ? patternSet.has(feature.patternKey)
        ? 1
        : 0
      : numericFeatureValue(row, feature.feature);
    const standardized = clamp((raw - feature.mean) * feature.invStd, -6, 6);
    const contribution = standardized * feature.weight;
    z += contribution;
    if (contribution > 0 && (!feature.isPattern || patternSet.has(feature.patternKey))) {
      contributions.push({ driverName: feature.driverName, value: contribution });
    }
  }
  const probability = sigmoid(z);
  const topDrivers = contributions
    .sort((a, b) => b.value - a.value)
    .slice(0, 5)
    .map((item) => item.driverName)
    .join(';');
  return {
    probability,
    expectedLift: probability - model.basePositiveRate,
    topDrivers,
  };
}

function summarizeSnapshotBacktest(
  rows: readonly SnapshotPredictionBacktestRow[],
  trainCutoffs: number,
  testCutoffs: number,
  trainInstances: number,
): SnapshotPredictionBacktestSummary {
  if (rows.length === 0) {
    return {
      trainCutoffs,
      testCutoffs,
      trainInstances,
      testInstances: 0,
      auc: 0.5,
      precisionAtHalf: 0,
      recallAtHalf: 0,
      brier: 0,
      avgPredicted: 0,
      avgActual: 0,
    };
  }
  let truePositive = 0;
  let predictedPositive = 0;
  let actualPositive = 0;
  let brier = 0;
  let predictedSum = 0;
  for (const row of rows) {
    if (row.predictedPositiveProb >= 0.5) predictedPositive += 1;
    if (row.actualFuturePositive === 1) actualPositive += 1;
    if (row.predictedPositiveProb >= 0.5 && row.actualFuturePositive === 1) truePositive += 1;
    brier += (row.predictedPositiveProb - row.actualFuturePositive) ** 2;
    predictedSum += row.predictedPositiveProb;
  }
  return {
    trainCutoffs,
    testCutoffs,
    trainInstances,
    testInstances: rows.length,
    auc: computeAuc(rows),
    precisionAtHalf: predictedPositive > 0 ? truePositive / predictedPositive : 0,
    recallAtHalf: actualPositive > 0 ? truePositive / actualPositive : 0,
    brier: brier / rows.length,
    avgPredicted: predictedSum / rows.length,
    avgActual: actualPositive / rows.length,
  };
}

export function runSnapshotPredictions(
  snapshots: readonly SnapshotFeatureRow[],
  patternRows: readonly PlayerPatternRow[],
  playerScores: readonly PlayerScore[],
): SnapshotPredictionsResult {
  const rows = snapshots.filter((row) => row.observable).map(snapshotToInternal);
  const patternSet = new Set<string>();
  for (const row of rows) for (const flag of splitPatterns(row.patterns)) patternSet.add(flag);
  for (const row of patternRows)
    for (const flag of splitPatterns(row.patterns)) patternSet.add(flag);
  const featureNames = [
    ...NUMERIC_FEATURES,
    ...[...patternSet].sort().map((flag) => 'pattern:' + flag),
  ];

  const cutoffList = [...new Set(rows.map((row) => row.cutoffIso))].sort();
  let trainCutoffs = new Set<string>();
  let testCutoffs = new Set<string>();
  let trainModel = fitLogisticModel([], featureNames);
  if (cutoffList.length >= 2) {
    const splitIndex = Math.max(1, Math.floor(cutoffList.length * 0.7));
    trainCutoffs = new Set(cutoffList.slice(0, splitIndex));
    testCutoffs = new Set(cutoffList.slice(splitIndex));
    trainModel = fitLogisticModel(
      rows.filter((row) => trainCutoffs.has(row.cutoffIso)),
      featureNames,
    );
  }

  const compiledTrainModel = compileLogisticModel(trainModel);
  const backtest: SnapshotPredictionBacktestRow[] = [];
  for (const row of rows) {
    if (!testCutoffs.has(row.cutoffIso)) continue;
    const prediction = predictLogistic(row, compiledTrainModel);
    backtest.push({
      cutoffIso: row.cutoffIso,
      playerId: row.playerId,
      severity: row.severity,
      actualFuturePositive: row.actual,
      actualFutureRoi: row.futureRoi,
      predictedPositiveProb: prediction.probability,
      patterns: row.patterns,
    });
  }
  backtest.sort(
    (a, b) => a.cutoffIso.localeCompare(b.cutoffIso) || a.playerId.localeCompare(b.playerId),
  );
  const backtestSummary = summarizeSnapshotBacktest(
    backtest,
    trainCutoffs.size,
    testCutoffs.size,
    rows.filter((row) => trainCutoffs.has(row.cutoffIso)).length,
  );
  const model = fitLogisticModel(rows, featureNames);
  const compiledModel = compileLogisticModel(model);
  const scoreByPlayer = new Map(playerScores.map((score) => [score.playerId, score]));
  const predictions: SnapshotPlayerPredictionRow[] = [];
  for (const patternRow of patternRows) {
    const score = scoreByPlayer.get(patternRow.playerId);
    if (!score) continue;
    const prediction = predictLogistic(currentToInternal(patternRow, score), compiledModel);
    predictions.push({
      playerId: patternRow.playerId,
      userId: patternRow.userId,
      agent: patternRow.agent,
      severity: patternRow.severity,
      patterns: patternRow.patterns,
      predictedPositiveProb: prediction.probability,
      expectedLift: prediction.expectedLift,
      topDrivers: prediction.topDrivers,
      tickets: patternRow.tickets,
      profit: patternRow.profit,
      roi: patternRow.roi,
    });
  }
  predictions.sort(
    (a, b) =>
      b.predictedPositiveProb - a.predictedPositiveProb ||
      b.tickets - a.tickets ||
      a.playerId.localeCompare(b.playerId),
  );
  return { model, backtest, backtestSummary, predictions };
}
