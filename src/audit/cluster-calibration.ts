import { baseStemOf, round2, safeDivide } from './math.ts';
import { isScorableTicket, scorePlayers } from './scoring.ts';
import type { AuditOptions, NormalizedTicket, PlayerScore, PlayerSeverity } from './types.ts';

export type CalibrationSeverityBucket = Exclude<PlayerSeverity, 'critical'>;

export interface StemCalibrationTriplet {
  readonly baseStem: string;
  readonly handles: string[];
  readonly tickets: number;
  readonly eventClusters: number;
  /** Pre-1c (post-1a) ticket-level independence baseline. */
  readonly baseline: {
    readonly winZ: number;
    readonly profitZ: number;
    readonly winQ: number;
    readonly profitQ: number;
    readonly severity: CalibrationSeverityBucket;
  };
  /** Post-1c event-clustered variance score. */
  readonly clustered: {
    readonly winZ: number;
    readonly profitZ: number;
    readonly winQ: number;
    readonly profitQ: number;
    readonly severity: CalibrationSeverityBucket;
  };
  /** Realized out-of-sample next-window P&L and handle per stem (when split is configured). */
  readonly nextWindow: {
    readonly tickets: number;
    readonly handleUsd: number;
    readonly profitUsd: number;
    readonly roi: number;
  } | null;
}

export interface HoldoutCohortSummary {
  readonly stems: number;
  readonly activeInNextWindow: number;
  readonly nextWindowTickets: number;
  readonly nextWindowHandleUsd: number;
  readonly nextWindowProfitUsd: number;
  readonly nextWindowRoi: number;
}

export interface ClusterCalibrationSummary {
  readonly totalStems: number;
  readonly multiHandleStems: number;
  readonly meanTicketsPerCluster: number;
  readonly maxTicketsPerCluster: number;
  readonly beforeBySeverity: Record<CalibrationSeverityBucket, number>;
  readonly afterBySeverity: Record<CalibrationSeverityBucket, number>;
  readonly transitions: Record<string, number>;
  readonly highBefore: number;
  readonly highAfter: number;
  readonly highDropped: number;
  readonly splitUnixSec: number | null;
  readonly holdout: {
    readonly beforeHigh: HoldoutCohortSummary;
    readonly afterHigh: HoldoutCohortSummary;
    readonly droppedFromHigh: HoldoutCohortSummary;
    readonly beforeAnyAlert: HoldoutCohortSummary;
    readonly afterAnyAlert: HoldoutCohortSummary;
    readonly droppedToNone: HoldoutCohortSummary;
    readonly byBeforeSeverity: Record<CalibrationSeverityBucket, HoldoutCohortSummary>;
    readonly byAfterSeverity: Record<CalibrationSeverityBucket, HoldoutCohortSummary>;
    readonly byTransition: Record<string, HoldoutCohortSummary>;
  } | null;
}

export interface ClusterCalibrationReport {
  readonly summary: ClusterCalibrationSummary;
  readonly stems: StemCalibrationTriplet[];
}

function toBucket(sev: PlayerScore['severity']): CalibrationSeverityBucket {
  if (sev === 'high' || sev === 'critical') return 'high';
  if (sev === 'medium' || sev === 'low' || sev === 'watch') return sev;
  return 'none';
}

function emptyCounts(): Record<CalibrationSeverityBucket, number> {
  return { high: 0, medium: 0, low: 0, watch: 0, none: 0 };
}

function ticketTimeSec(ticket: NormalizedTicket): number {
  return ticket.eventStartTime ?? ticket.calcTime ?? ticket.logTime ?? 0;
}

function summarizeCohort(rows: readonly StemCalibrationTriplet[]): HoldoutCohortSummary {
  let active = 0;
  let tickets = 0;
  let handle = 0;
  let profit = 0;
  for (const r of rows) {
    const nw = r.nextWindow;
    if (!nw || nw.tickets === 0) continue;
    active += 1;
    tickets += nw.tickets;
    handle += nw.handleUsd;
    profit += nw.profitUsd;
  }
  return {
    stems: rows.length,
    activeInNextWindow: active,
    nextWindowTickets: tickets,
    nextWindowHandleUsd: round2(handle),
    nextWindowProfitUsd: round2(profit),
    nextWindowRoi: round2(safeDivide(profit, handle) * 10_000) / 10_000,
  };
}

/**
 * Compares post-1a/pre-1c independent variance against 1c event-clustered variance on the same
 * stem-consolidated ticket population, optionally splitting chronologically at `splitUnixSec`
 * to emit the 3-part calibration triplet (baseline labels, clustered labels, next-window P&L/handle)
 * needed for #3 weight calibration and #2 value modeling.
 */
export function buildClusterCalibrationReport(
  tickets: readonly NormalizedTicket[],
  options: AuditOptions,
  params: { splitUnixSec?: number | null } = {},
): ClusterCalibrationReport {
  const splitUnixSec =
    typeof params.splitUnixSec === 'number' && Number.isFinite(params.splitUnixSec)
      ? params.splitUnixSec
      : null;

  const trainTickets =
    splitUnixSec === null ? tickets : tickets.filter((t) => ticketTimeSec(t) <= splitUnixSec);
  const nextTickets =
    splitUnixSec === null
      ? []
      : tickets.filter((t) => ticketTimeSec(t) > splitUnixSec && isScorableTicket(t));

  const baselineScores = scorePlayers(trainTickets, options, { varianceMode: 'independent' });
  const clusteredScores = scorePlayers(trainTickets, options, { varianceMode: 'clustered' });

  const baseByStem = new Map<string, PlayerScore>();
  for (const s of baselineScores) baseByStem.set(s.baseStem ?? baseStemOf(s.playerId), s);

  const nextByStem = new Map<string, { tickets: number; handleUsd: number; profitUsd: number }>();
  for (const t of nextTickets) {
    const stem = baseStemOf(t.playerId) || t.playerId.trim().toUpperCase();
    const cur = nextByStem.get(stem) ?? { tickets: 0, handleUsd: 0, profitUsd: 0 };
    cur.tickets += 1;
    cur.handleUsd += t.bet;
    cur.profitUsd += t.groupResult;
    nextByStem.set(stem, cur);
  }

  const beforeBySeverity = emptyCounts();
  const afterBySeverity = emptyCounts();
  const transitions: Record<string, number> = {};
  let multiHandleStems = 0;
  let totalTickets = 0;
  let totalClusters = 0;
  let maxTicketsPerCluster = 0;

  const stems: StemCalibrationTriplet[] = [];
  for (const c of clusteredScores) {
    const stem = c.baseStem ?? baseStemOf(c.playerId);
    const b = baseByStem.get(stem) ?? c;
    const beforeSev = toBucket(b.severity);
    const afterSev = toBucket(c.severity);
    beforeBySeverity[beforeSev] += 1;
    afterBySeverity[afterSev] += 1;
    if (beforeSev !== afterSev) {
      const k = `${beforeSev}->${afterSev}`;
      transitions[k] = (transitions[k] ?? 0) + 1;
    }
    const handles = c.handles ?? [c.playerId];
    if (handles.length > 1) multiHandleStems += 1;
    const clusters = c.eventClusters ?? c.tickets;
    totalTickets += c.tickets;
    totalClusters += clusters;
    if (clusters > 0) {
      const ratio = c.tickets / clusters;
      if (ratio > maxTicketsPerCluster) maxTicketsPerCluster = ratio;
    }

    const nw = nextByStem.get(stem);
    stems.push({
      baseStem: stem,
      handles,
      tickets: c.tickets,
      eventClusters: clusters,
      baseline: {
        winZ: round2(b.winZ),
        profitZ: round2(b.profitZ),
        winQ: b.winQ,
        profitQ: b.profitQ,
        severity: beforeSev,
      },
      clustered: {
        winZ: round2(c.winZ),
        profitZ: round2(c.profitZ),
        winQ: c.winQ,
        profitQ: c.profitQ,
        severity: afterSev,
      },
      nextWindow:
        splitUnixSec === null
          ? null
          : {
              tickets: nw?.tickets ?? 0,
              handleUsd: round2(nw?.handleUsd ?? 0),
              profitUsd: round2(nw?.profitUsd ?? 0),
              roi: nw ? round2(safeDivide(nw.profitUsd, nw.handleUsd) * 10_000) / 10_000 : 0,
            },
    });
  }

  const beforeHighRows = stems.filter((r) => r.baseline.severity === 'high');
  const afterHighRows = stems.filter((r) => r.clustered.severity === 'high');
  const droppedFromHighRows = stems.filter(
    (r) => r.baseline.severity === 'high' && r.clustered.severity !== 'high',
  );
  const beforeAnyAlertRows = stems.filter((r) => r.baseline.severity !== 'none');
  const afterAnyAlertRows = stems.filter((r) => r.clustered.severity !== 'none');
  const droppedToNoneRows = stems.filter(
    (r) => r.baseline.severity !== 'none' && r.clustered.severity === 'none',
  );
  const buckets: readonly CalibrationSeverityBucket[] = ['high', 'medium', 'low', 'watch', 'none'];
  const buildByTransition = (): Record<string, HoldoutCohortSummary> => {
    const grouped = new Map<string, StemCalibrationTriplet[]>();
    for (const r of stems) {
      if (r.baseline.severity === 'none' && r.clustered.severity === 'none') continue;
      const key = `${r.baseline.severity}->${r.clustered.severity}`;
      const list = grouped.get(key);
      if (list) list.push(r);
      else grouped.set(key, [r]);
    }
    const out: Record<string, HoldoutCohortSummary> = {};
    for (const key of [...grouped.keys()].sort()) {
      out[key] = summarizeCohort(grouped.get(key)!);
    }
    return out;
  };
  const buildBySeverity = (
    pick: (r: StemCalibrationTriplet) => CalibrationSeverityBucket,
  ): Record<CalibrationSeverityBucket, HoldoutCohortSummary> => {
    const out = {} as Record<CalibrationSeverityBucket, HoldoutCohortSummary>;
    for (const b of buckets) {
      out[b] = summarizeCohort(stems.filter((r) => pick(r) === b));
    }
    return out;
  };

  return {
    summary: {
      totalStems: stems.length,
      multiHandleStems,
      meanTicketsPerCluster: round2(safeDivide(totalTickets, totalClusters)),
      maxTicketsPerCluster: round2(maxTicketsPerCluster),
      beforeBySeverity,
      afterBySeverity,
      transitions,
      highBefore: beforeBySeverity.high,
      highAfter: afterBySeverity.high,
      highDropped: droppedFromHighRows.length,
      splitUnixSec,
      holdout:
        splitUnixSec === null
          ? null
          : {
              beforeHigh: summarizeCohort(beforeHighRows),
              afterHigh: summarizeCohort(afterHighRows),
              droppedFromHigh: summarizeCohort(droppedFromHighRows),
              beforeAnyAlert: summarizeCohort(beforeAnyAlertRows),
              afterAnyAlert: summarizeCohort(afterAnyAlertRows),
              droppedToNone: summarizeCohort(droppedToNoneRows),
              byBeforeSeverity: buildBySeverity((r) => r.baseline.severity),
              byAfterSeverity: buildBySeverity((r) => r.clustered.severity),
              byTransition: buildByTransition(),
            },
    },
    stems,
  };
}
