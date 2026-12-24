import { describe, expect, test } from 'bun:test';

import { buildClusterCalibrationReport } from './cluster-calibration.ts';
import { createAuditOptions } from './config.ts';
import { scorePlayers, ticketClusterKey } from './scoring.ts';
import type { NormalizedTicket } from './types.ts';

function makeTicket(params: {
  ticketId: string;
  playerId: string;
  eventIds: string[];
  win: boolean;
  odds?: number;
  bet?: number;
  timeSec?: number;
}): NormalizedTicket {
  const odds = params.odds ?? 2.0;
  const bet = params.bet ?? 100;
  const groupResult = params.win ? bet * (odds - 1) : -bet;
  const t = params.timeSec ?? 1_700_000_000;
  return {
    ticketId: params.ticketId,
    playerId: params.playerId,
    userId: params.playerId,
    agent: 'AG_CAL',
    state: '2',
    isFree: false,
    bet,
    finalOdds: odds,
    groupResult,
    settlement: params.win ? 'win' : 'loss',
    legCount: params.eventIds.length,
    type: params.eventIds.length > 1 ? '2' : '0',
    hasIfBet: false,
    hasTeaser: false,
    hasOpenParlay: false,
    eventStartTime: t,
    calcTime: t + 30,
    logTime: t,
    legs: params.eventIds.map((eventId, idx) => ({
      betId: `${params.ticketId}-L${idx}`,
      eventId,
      sportName: 'BASKETBALL',
      leagueName: 'NBA',
      marketId: '5',
      marketName: 'Spread',
    })),
  } as unknown as NormalizedTicket;
}

describe('1c event-clustered variance and calibration baseline', () => {
  const opts = createAuditOptions({ dataDir: '.', outDir: '.', minTicketsForPlayer: 10 });

  test('5 identical winning tickets on one game collapse to exact single-trial Z = 1.0', () => {
    const stacked = Array.from({ length: 5 }, (_, i) =>
      makeTicket({
        ticketId: `STACK-${i}`,
        playerId: 'STACKER',
        eventIds: ['GAME_1'],
        win: true,
        odds: 2.0,
        bet: 100,
        timeSec: 1_700_000_000 + i * 5,
      }),
    );
    const single = [stacked[0]!];

    const clusteredStack = scorePlayers(stacked, opts, { varianceMode: 'clustered' })[0]!;
    const clusteredSingle = scorePlayers(single, opts, { varianceMode: 'clustered' })[0]!;
    const independentStack = scorePlayers(stacked, opts, { varianceMode: 'independent' })[0]!;

    expect(clusteredStack.tickets).toBe(5);
    expect(clusteredStack.eventClusters).toBe(1);
    expect(clusteredStack.winZ).toBeCloseTo(1.0, 10);
    expect(clusteredStack.profitZ).toBeCloseTo(1.0, 10);
    expect(clusteredStack.winZ).toBeCloseTo(clusteredSingle.winZ, 10);
    expect(clusteredStack.profitZ).toBeCloseTo(clusteredSingle.profitZ, 10);
    expect(clusteredStack.cusumWinRatio).toBeCloseTo(clusteredSingle.cusumWinRatio, 10);
    expect(clusteredStack.severity).toBe('none');

    // Old independent mode overstated Z by sqrt(5) (~2.236)
    expect(independentStack.winZ).toBeCloseTo(Math.sqrt(5), 6);
  });

  test('sibling handles betting the same game collapse into one stem AND one event cluster', () => {
    const splitStack = [
      ...Array.from({ length: 3 }, (_, i) =>
        makeTicket({ ticketId: `A-${i}`, playerId: 'SIB_0', eventIds: ['GAME_X'], win: true }),
      ),
      ...Array.from({ length: 2 }, (_, i) =>
        makeTicket({ ticketId: `B-${i}`, playerId: 'SIB_1', eventIds: ['GAME_X'], win: true }),
      ),
    ];
    const [row] = scorePlayers(splitStack, opts);
    expect(row?.playerId).toBe('SIB');
    expect(row?.baseStem).toBe('SIB');
    expect(row?.handles).toEqual(['SIB_0', 'SIB_1']);
    expect(row?.tickets).toBe(5);
    expect(row?.eventClusters).toBe(1);
    expect(row?.winZ).toBeCloseTo(1.0, 10);
    expect(row?.profitZ).toBeCloseTo(1.0, 10);
  });

  test('independent games keep identical Z-scores between clustered and independent modes', () => {
    const distinctGames = Array.from({ length: 24 }, (_, i) =>
      makeTicket({
        ticketId: `IND-${i}`,
        playerId: 'TRUE_SHARP',
        eventIds: [`EV-${i}`],
        win: i < 21,
        odds: 2.0,
        bet: 100,
        timeSec: 1_700_000_000 + i * 3600,
      }),
    );
    const clustered = scorePlayers(distinctGames, opts, { varianceMode: 'clustered' })[0]!;
    const independent = scorePlayers(distinctGames, opts, { varianceMode: 'independent' })[0]!;
    expect(clustered.eventClusters).toBe(24);
    expect(clustered.winZ).toBeCloseTo(independent.winZ, 10);
    expect(clustered.profitZ).toBeCloseTo(independent.profitZ, 10);
    expect(clustered.cusumWinRatio).toBeCloseTo(independent.cusumWinRatio, 10);
    expect(clustered.severity).toBe('high');
    expect(clustered.severity).toBe(independent.severity);
  });

  test('ticketClusterKey separates single events, identical parlays, and missing eventId fallbacks', () => {
    expect(
      ticketClusterKey(makeTicket({ ticketId: 'T1', playerId: 'P1', eventIds: ['E9'], win: true })),
    ).toBe('event:E9');
    expect(
      ticketClusterKey(
        makeTicket({ ticketId: 'T2', playerId: 'P1', eventIds: ['E9', 'E2'], win: true }),
      ),
    ).toBe('parlay:E2+E9');
    expect(
      ticketClusterKey(makeTicket({ ticketId: 'T3', playerId: 'P1', eventIds: [''], win: true })),
    ).toBe('ticket:T3');
  });

  test('buildClusterCalibrationReport captures before/after high drop and next-window holdout triplet', () => {
    const splitSec = 1_700_100_000;
    const tickets: NormalizedTicket[] = [
      // 1) Correlated stacker: 24 tickets stacked across only 4 games (6 bets/game, all won).
      // Independent mode flags high (Z=4.90); clustered mode drops to none (only 4 clusters, Z=2.0).
      // In next window, stacker loses back (-$400 on $1000 handle = false positive!).
      ...Array.from({ length: 24 }, (_, i) =>
        makeTicket({
          ticketId: `FP-TR-${i}`,
          playerId: i % 2 === 0 ? 'STACK_0' : 'STACK_1',
          eventIds: [`G-${i % 4}`],
          win: true,
          timeSec: 1_700_000_000 + i * 100,
        }),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        makeTicket({
          ticketId: `FP-NX-${i}`,
          playerId: 'STACK_0',
          eventIds: [`G-NEXT-${i}`],
          win: i < 3,
          timeSec: splitSec + 1000 + i * 100,
        }),
      ),
      // 2) True sharp: 24 distinct games (21W-3L) -> stays high under both modes, wins in next window.
      ...Array.from({ length: 24 }, (_, i) =>
        makeTicket({
          ticketId: `TS-TR-${i}`,
          playerId: 'SHARP_TRUE',
          eventIds: [`TS-G-${i}`],
          win: i < 21,
          timeSec: 1_700_000_000 + i * 100,
        }),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        makeTicket({
          ticketId: `TS-NX-${i}`,
          playerId: 'SHARP_TRUE',
          eventIds: [`TS-NEXT-${i}`],
          win: i < 8,
          timeSec: splitSec + 1000 + i * 100,
        }),
      ),
    ];

    const report = buildClusterCalibrationReport(tickets, opts, { splitUnixSec: splitSec });
    expect(report.summary.totalStems).toBe(2);
    expect(report.summary.multiHandleStems).toBe(1);
    expect(report.summary.highBefore).toBe(2);
    expect(report.summary.highAfter).toBe(1);
    expect(report.summary.highDropped).toBe(1);
    expect(report.summary.transitions['high->none']).toBe(1);

    const holdout = report.summary.holdout!;
    // Dropped false-positive stacker lost -$400 next window; surviving sharp won +$600 next window.
    expect(holdout.droppedFromHigh.stems).toBe(1);
    expect(holdout.droppedFromHigh.nextWindowProfitUsd).toBe(-400);
    expect(holdout.afterHigh.stems).toBe(1);
    expect(holdout.afterHigh.nextWindowProfitUsd).toBe(600);
    expect(holdout.beforeHigh.nextWindowProfitUsd).toBe(200);
    expect(holdout.beforeAnyAlert.stems).toBe(2);
    expect(holdout.afterAnyAlert.stems).toBe(1);
    expect(holdout.droppedToNone.stems).toBe(1);
    expect(holdout.byBeforeSeverity.high.nextWindowProfitUsd).toBe(200);
    expect(holdout.byAfterSeverity.high.nextWindowProfitUsd).toBe(600);
    expect(holdout.byTransition['high->none']?.nextWindowProfitUsd).toBe(-400);
    expect(holdout.byTransition['high->high']?.nextWindowProfitUsd).toBe(600);
  });
});
