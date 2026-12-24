import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildBetlogMetaReport } from './betlog-meta.ts';
import { buildClvReport } from './clv.ts';
import { buildDashboardHtml } from './html.ts';
import type { LoadedInput } from './load.ts';
import { buildMarketRegistry } from './market-registry.ts';
import { buildMarketContext, normalizeTickets } from './normalize.ts';
import { buildPpmReport, parsePpmBundlePayload, type PpmLeg } from './ppm.ts';
import { runPatternPredictions, runSnapshotPredictions } from './predictor.ts';
import { runReplay } from './replay.ts';
import { writeAuditOutputs } from './report.ts';
import { runSettlementOracle } from './settlement-oracle.ts';
import {
  canAccessSystemPlayers,
  evaluateLocalBotSignals,
  evaluateLocalBotSignalsForPlayer,
  extractSystemPlayerMetrics,
  type LocalBotDetectorBetRow,
  normalizeSystemPlayerRow,
  parseUpstreamBetState,
  scoreSystemPlayerReasons,
  SYSTEM_PLAYER_AUTOMATION_SIGNS,
  SYSTEM_PLAYER_REASON_CODES,
  SYSTEM_PLAYER_REASONS,
  SYSTEM_PLAYER_TIMING_LABELS,
  SYSTEM_PLAYER_TIMING_SIGNALS,
  UPSTREAM_BET_STATE_CODES,
} from './system-players.ts';
import type { RawBet } from './types.ts';

describe('systemPlayers official upstream model and P0 betState enum', () => {
  test('encodes all 14 official xu reason codes and 6 staff-only FE timing labels', () => {
    expect(SYSTEM_PLAYER_REASON_CODES).toHaveLength(14);
    expect(Object.keys(SYSTEM_PLAYER_TIMING_LABELS)).toHaveLength(6);
    expect(SYSTEM_PLAYER_TIMING_LABELS.SUSPECTED_BOTS.filterOnly).toBe(true);
    expect(SYSTEM_PLAYER_REASONS.RING_STRONG.points).toBe(60);
    expect(SYSTEM_PLAYER_REASONS.PRE_SCORE_STRONG.points).toBe(55);
    expect(SYSTEM_PLAYER_REASONS.BURST.points).toBe(30);
    expect(SYSTEM_PLAYER_REASONS.TIMING_MULTI.active).toBe(false);
    expect(SYSTEM_PLAYER_REASONS.PRE_MOVE.points).toBe(0);
    expect(SYSTEM_PLAYER_REASONS.POST_SCORE.points).toBe(0);
  });

  test('scores interaction rules without double-counting RING or activating TIMING_MULTI', () => {
    // RING is skipped when RING_STRONG is present; SHARED_IP + SHARED_DEVICE count with RING_STRONG.
    const ringStrong = scoreSystemPlayerReasons([
      'RING_STRONG',
      'RING',
      'SHARED_IP',
      'SHARED_DEVICE',
      'TIMING_MULTI',
      'PRE_MOVE',
      'POST_SCORE_STRONG',
    ]);
    expect(ringStrong.points).toBe(60 + 15 + 25);
    expect(ringStrong.unknownReasons).toEqual([]);

    // SHARED_IP and SHARED_DEVICE alone (without RING or RING_STRONG) add 0 points.
    const orphanShared = scoreSystemPlayerReasons(['SHARED_IP', 'SHARED_DEVICE', 'FUTURE_CODE']);
    expect(orphanShared.points).toBe(0);
    expect(orphanShared.unknownReasons).toEqual(['FUTURE_CODE']);

    // RING + RING_MULTI + BURST + PRE_SCORE_STRONG
    expect(
      scoreSystemPlayerReasons(['RING', 'RING_MULTI', 'BURST', 'PRE_SCORE_STRONG']).points,
    ).toBe(35 + 15 + 30 + 55);
  });

  test('enforces !agentName && flavor !== "prematch" access gate', () => {
    expect(canAccessSystemPlayers({ agentName: null, flavor: 'live' })).toBe(true);
    expect(canAccessSystemPlayers({ agentName: '', flavor: 'plive' })).toBe(true);
    expect(canAccessSystemPlayers({ agentName: 'agent_x', flavor: 'live' })).toBe(false);
    expect(canAccessSystemPlayers({ agentName: null, flavor: 'prematch' })).toBe(false);
    expect(canAccessSystemPlayers({ agentName: null, flavor: 'PREMATCH' })).toBe(false);
  });

  test('parses official P0 betState codes (-1..3) distinctly from liveEvents state', () => {
    expect(UPSTREAM_BET_STATE_CODES).toEqual({
      rejected: -1,
      processing: 0,
      pending: 1,
      settled: 2,
      cashout: 3,
    });
    expect(parseUpstreamBetState(-1)).toEqual({ code: -1, label: 'rejected' });
    expect(parseUpstreamBetState('0')).toEqual({ code: 0, label: 'processing' });
    expect(parseUpstreamBetState(1)).toEqual({ code: 1, label: 'pending' });
    expect(parseUpstreamBetState('2')).toEqual({ code: 2, label: 'settled' });
    expect(parseUpstreamBetState(3)).toEqual({ code: 3, label: 'cashout' });
    expect(parseUpstreamBetState(4)).toEqual({ code: null, label: 'unknown' });
    expect(parseUpstreamBetState('1.5')).toEqual({ code: null, label: 'unknown' });
  });

  test('normalizeSystemPlayerRow preserves unknown reasons and rejects missing userId', () => {
    expect(normalizeSystemPlayerRow(null)).toBeNull();
    expect(normalizeSystemPlayerRow({ playerName: 'ghost' })).toBeNull();

    const row = normalizeSystemPlayerRow({
      userId: 4201,
      playerName: 'SHARP1',
      partnerId: '118',
      status: 'flagged',
      timingLabel: 'BOT+SYSTEM_PLAYER',
      reasons: ['RING_STRONG', 'SHARED_DEVICE', 'NEW_RULE'],
    });
    expect(row).toEqual({
      userId: '4201',
      playerName: 'SHARP1',
      partnerId: 118,
      status: 'flagged',
      timingLabel: 'BOT+SYSTEM_PLAYER',
      reasons: ['RING_STRONG', 'SHARED_DEVICE'],
      unknownReasons: ['NEW_RULE'],
      computedPoints: 85,
    });
  });

  test('encodes official JZ automation signs, RV timing signals, and HP/zP telemetry metrics', () => {
    expect(Object.keys(SYSTEM_PLAYER_AUTOMATION_SIGNS)).toEqual([
      'SUB_SECOND',
      'LONG_DAYS',
      'FAST_RETRY',
      'REACTION_CONSISTENT',
      'BURST',
    ]);
    expect(Object.keys(SYSTEM_PLAYER_TIMING_SIGNALS)).toEqual([
      'PRE_SCORE_ACC',
      'PRE_SCORE_ATT',
      'POST_SCORE',
      'PRE_MOVE',
    ]);
    expect(
      extractSystemPlayerMetrics({
        wagers: 120,
        shareGapUnder1s: '0.12',
        longDays: 6,
        fastRetryShare: 0.25,
        medGapSec: 4.5,
        events500: 18,
        weighted500: 14.2,
        overlap: 0.34,
        lift: 6.1,
        bursts: 'bad',
      }),
    ).toEqual({
      wagers: 120,
      shareGapUnder1s: 0.12,
      longDays: 6,
      fastRetryShare: 0.25,
      medGapSec: 4.5,
      events500: 18,
      weighted500: 14.2,
      overlap: 0.34,
      lift: 6.1,
      bursts: null,
    });
  });

  test('evaluates all 5 local JZ automation signs with exact thresholds and parlay deduplication', () => {
    const baseSec = Math.floor(Date.UTC(2026, 11, 1, 0, 0, 0) / 1000);

    // 1. SUB_SECOND: >= 5% of consecutive gaps < 1s (with min 10 gaps).
    const subSecRows: LocalBotDetectorBetRow[] = [];
    for (let i = 0; i < 21; i += 1) {
      subSecRows.push({
        playerId: 'BOT_SUB',
        ticketId: `T${i}`,
        betTimeSec: i === 1 ? baseSec + 0.5 : baseSec + i * 10,
        selectionKey: 'E1|6|m|1|-3.5',
        isRejected: false,
        isAccepted: true,
      });
    }
    const subHit = evaluateLocalBotSignalsForPlayer('bot_sub', subSecRows);
    expect(subHit.signs).toContain('SUB_SECOND');
    expect(subHit.isLocalBotCandidate).toBe(true);
    expect(subHit.metrics.consecutiveGaps).toBe(20);
    expect(subHit.metrics.shareGapUnder1s).toBeCloseTo(0.05, 6);

    // Just below threshold (1 / 21 < 0.05) -> does not fire.
    const subMissRows: LocalBotDetectorBetRow[] = [
      ...subSecRows,
      {
        playerId: 'BOT_SUB',
        ticketId: 'T21',
        betTimeSec: baseSec + 300,
        selectionKey: 'E1|6|m|1|-3.5',
        isRejected: false,
        isAccepted: true,
      },
    ];
    expect(evaluateLocalBotSignalsForPlayer('BOT_SUB', subMissRows).signs).not.toContain(
      'SUB_SECOND',
    );

    // Multi-leg parlays sharing a logTime per ticket must NOT create synthetic 0s gaps or BURST.
    const parlayRows: LocalBotDetectorBetRow[] = [];
    for (let t = 0; t < 15; t += 1) {
      parlayRows.push(
        {
          playerId: 'PARLAY_OK',
          ticketId: `P${t}`,
          betTimeSec: baseSec + t * 600,
          selectionKey: 'E1|6|m|1|-3.5',
          isRejected: false,
          isAccepted: true,
        },
        {
          playerId: 'PARLAY_OK',
          ticketId: `P${t}`,
          betTimeSec: baseSec + t * 600,
          selectionKey: 'E2|5|m|1|210.5',
          isRejected: false,
          isAccepted: true,
        },
      );
    }
    // Also a single 5-leg ticket on the same selection.
    for (let l = 0; l < 5; l += 1) {
      parlayRows.push({
        playerId: 'PARLAY_OK',
        ticketId: 'SAME_TICKET',
        betTimeSec: baseSec + 50_000,
        selectionKey: 'E9|6|m|1|-1.5',
        isRejected: false,
        isAccepted: true,
      });
    }
    const parlayRes = evaluateLocalBotSignalsForPlayer('PARLAY_OK', parlayRows);
    expect(parlayRes.signs).toEqual([]);
    expect(parlayRes.metrics.shareGapUnder1s).toBe(0);
    expect(parlayRes.metrics.burstOccasions).toBe(0);

    // 2. LONG_DAYS: >= 16 distinct UTC hours on >= 5 days.
    const buildLongDays = (days: number, hoursPerDay: number): LocalBotDetectorBetRow[] => {
      const out: LocalBotDetectorBetRow[] = [];
      for (let d = 0; d < days; d += 1) {
        for (let h = 0; h < hoursPerDay; h += 1) {
          out.push({
            playerId: 'BOT_LONG',
            ticketId: `LD_${d}_${h}`,
            betTimeSec: baseSec + d * 86_400 + h * 3600,
            selectionKey: 'E1|6|m|1|0',
            isRejected: false,
            isAccepted: true,
          });
        }
      }
      return out;
    };
    expect(evaluateLocalBotSignalsForPlayer('BOT_LONG', buildLongDays(5, 16)).signs).toContain(
      'LONG_DAYS',
    );
    expect(evaluateLocalBotSignalsForPlayer('BOT_LONG', buildLongDays(4, 16)).signs).not.toContain(
      'LONG_DAYS',
    );
    expect(evaluateLocalBotSignalsForPlayer('BOT_LONG', buildLongDays(5, 15)).signs).not.toContain(
      'LONG_DAYS',
    );

    // 3. FAST_RETRY: >= 20% within 2s of rejection (min 20 rejections).
    const buildFastRetry = (totalRej: number, retried: number): LocalBotDetectorBetRow[] => {
      const out: LocalBotDetectorBetRow[] = [];
      for (let i = 0; i < totalRej; i += 1) {
        const ts = baseSec + i * 100;
        const sel = `E${i}|6|m|1|0`;
        out.push({
          playerId: 'BOT_RETRY',
          ticketId: `R_${i}`,
          betTimeSec: ts,
          selectionKey: sel,
          isRejected: true,
          isAccepted: false,
        });
        if (i < retried) {
          out.push({
            playerId: 'BOT_RETRY',
            ticketId: `A_${i}`,
            betTimeSec: ts + 1,
            selectionKey: sel,
            isRejected: false,
            isAccepted: true,
          });
        }
      }
      return out;
    };
    expect(evaluateLocalBotSignalsForPlayer('BOT_RETRY', buildFastRetry(20, 4)).signs).toContain(
      'FAST_RETRY',
    );
    expect(
      evaluateLocalBotSignalsForPlayer('BOT_RETRY', buildFastRetry(20, 3)).signs,
    ).not.toContain('FAST_RETRY');
    expect(
      evaluateLocalBotSignalsForPlayer('BOT_RETRY', buildFastRetry(19, 10)).signs,
    ).not.toContain('FAST_RETRY');

    // 4. REACTION_CONSISTENT: pre-goal offset IQR <= 3s over >= 8 hits in [0, 60].
    const buildReaction = (offsets: number[]): LocalBotDetectorBetRow[] =>
      offsets.map((tus, i) => ({
        playerId: 'BOT_REACT',
        ticketId: `RC_${i}`,
        betTimeSec: baseSec + i * 60,
        selectionKey: 'E1|6|m|1|0',
        isRejected: false,
        isAccepted: true,
        timeUntilScoreSec: tus,
      }));
    const reactHit = evaluateLocalBotSignalsForPlayer(
      'BOT_REACT',
      buildReaction([10, 11, 11, 12, 12, 13, 13, 14]),
    );
    expect(reactHit.signs).toContain('REACTION_CONSISTENT');
    expect(reactHit.metrics.reactionIqrSec).toBeLessThanOrEqual(3);
    expect(
      evaluateLocalBotSignalsForPlayer('BOT_REACT', buildReaction([10, 11, 11, 12, 12, 13, 13]))
        .signs,
    ).not.toContain('REACTION_CONSISTENT');
    expect(
      evaluateLocalBotSignalsForPlayer('BOT_REACT', buildReaction([2, 5, 10, 15, 25, 35, 45, 55]))
        .signs,
    ).not.toContain('REACTION_CONSISTENT');

    // 5. BURST: >= 3 accepted bets on one selection within 2s on >= 5 occasions in 90 days.
    const buildBurst = (occasions: number, ageGapDays = 0): LocalBotDetectorBetRow[] => {
      const out: LocalBotDetectorBetRow[] = [];
      for (let o = 0; o < occasions; o += 1) {
        const ts = baseSec + (o === 0 && ageGapDays > 0 ? 0 : ageGapDays * 86_400 + o * 100);
        for (let k = 0; k < 3; k += 1) {
          out.push({
            playerId: 'BOT_BURST',
            ticketId: `B_${o}_${k}`,
            betTimeSec: ts + k,
            selectionKey: 'E1|6|m|1|-3.5',
            isRejected: false,
            isAccepted: true,
          });
        }
      }
      return out;
    };
    const burstHit = evaluateLocalBotSignalsForPlayer('BOT_BURST', buildBurst(5));
    expect(burstHit.signs).toContain('BURST');
    expect(burstHit.reasonCodes).toEqual(['BURST']);
    expect(burstHit.computedPoints).toBe(30);
    expect(evaluateLocalBotSignalsForPlayer('BOT_BURST', buildBurst(4)).signs).not.toContain(
      'BURST',
    );
    // Old 1st occasion outside 90d lookback drops count to 4 -> does not fire.
    expect(evaluateLocalBotSignalsForPlayer('BOT_BURST', buildBurst(5, 120)).signs).not.toContain(
      'BURST',
    );

    const mapResult = evaluateLocalBotSignals([...(burstHit.signs.length ? buildBurst(5) : [])]);
    expect(mapResult.get('BOT_BURST')?.computedPoints).toBe(30);
  });

  test('wires local bot parity into buildPpmReport without touching qualificationChannels', () => {
    const baseSec = Math.floor(Date.UTC(2026, 11, 14, 20, 0, 0) / 1000);
    const legs: PpmLeg[] = [];
    for (let o = 0; o < 5; o += 1) {
      for (let k = 0; k < 3; k += 1) {
        legs.push({
          id: `L_${o}_${k}`,
          betGroup: `G_${o}_${k}`,
          ticket: `T_${o}_${k}`,
          partner: 'BK2',
          playerId: 'PPM_BOT',
          agent: 'AG1',
          profile: 'DEFAULT',
          eventId: 'E100',
          sport: 'BASKETBALL',
          league: 'NBA',
          eventDetails: 'Heat vs Bulls',
          type: 'straight',
          market: 'SPREAD',
          marketId: '6',
          period: 'Game',
          side: '1',
          figure: '-3.5',
          risk: 100,
          toWin: 100,
          result: 100,
          ev: 0,
          decimalOdds: 2,
          betTime: baseSec + o * 100 + k,
          gradeTime: baseSec + 3600,
          state: 'win',
          acceptType: 'Accept if increase',
        });
      }
    }
    const report = buildPpmReport(legs, 1, []);
    expect(report.summary.localBotCandidates).toBe(1);
    expect(report.localBotSignals).toHaveLength(1);
    expect(report.localBotSignals?.[0]?.signs).toContain('BURST');
    const row = report.players.find((p) => p.playerId === 'PPM_BOT');
    expect(row?.localBotSigns).toContain('BURST');
    expect(row?.localBotPoints).toBe(30);
    expect(row?.flags.split(';')).toContain('local_bot_signal');
    expect(row?.qualificationChannels).not.toContain('local_bot');
  });

  test('wires local bot parity as fallback in buildBetlogMetaReport and preserves upstream systemPlayers', () => {
    const baseSec = Math.floor(Date.UTC(2026, 11, 14, 20, 0, 0) / 1000);
    const makeBets = (playerId: string): RawBet[] => {
      const out: RawBet[] = [];
      for (let o = 0; o < 5; o += 1) {
        for (let k = 0; k < 3; k += 1) {
          out.push({
            id: `${playerId}_${o}_${k}`,
            betGroupId: `G_${playerId}_${o}_${k}`,
            partnerUserID: playerId,
            agent: 'AG1',
            profile: 'AGENT_DEFAULT',
            eID: 'E1',
            sID: '1',
            lID: '1',
            period: 'm',
            bet: '100',
            betGroupToWin: '100',
            betGroupFinalOdds: '2',
            betGroupResult: '100',
            result: '100',
            fVal: '2',
            fVal_new: '2',
            isWin: '1',
            state: '2',
            type: '0',
            logTime: String(baseSec + o * 100 + k),
            eventStartTime: String(baseSec - 600),
            calcTime: String(baseSec + 3600),
            betDetails: JSON.stringify({ m: 6, k: -3.5, sk: '1' }),
          });
        }
      }
      return out;
    };

    const rawBets = [...makeBets('BOT_LOCAL'), ...makeBets('BOT_UPSTREAM')];
    const tickets = normalizeTickets(rawBets, buildMarketContext({}, new Map()));
    const loaded: LoadedInput = {
      rawBets,
      duplicateLegsSkipped: 0,
      droppedBetRows: 0,
      eventMap: new Map(),
      metadata: {},
      usersReport: [],
      summaryReport: [],
      priceSnapshots: [],
      betLogs: {},
      eventLogs: {},
      activityLog: [],
      systemPlayers: [
        {
          playerName: 'BOT_UPSTREAM',
          status: 'flagged',
          score: 85,
          reasons: ['RING_STRONG'],
        },
      ],
      openBets: [],
      bettorReport: [],
      usersEvReport: [],
      eventsEvReport: [],
      summaryEvReport: [],
      reportErrors: {},
      source: null,
      files: {
        bets: [],
        events: '',
        metadata: '',
        bundles: [],
        users: '',
        summary: '',
        priceSnapshots: '',
        betLogs: '',
        eventLogs: '',
        activityLog: '',
        systemPlayers: '',
      },
      betFileStats: [],
    };

    const report = buildBetlogMetaReport(tickets, [], loaded);
    const localRow = report.players.find((p) => p.playerId === 'BOT_LOCAL');
    const upstreamRow = report.players.find((p) => p.playerId === 'BOT_UPSTREAM');
    expect(localRow?.systemPlayerStatus).toBe('local_bot:30[BURST]');
    expect(upstreamRow?.systemPlayerStatus).toBe('flagged:85[RING_STRONG]');
    expect(
      report.deepEvents.some(
        (e) => e.eventKind === 'LOCAL_BOT_AUTOMATION_SIGNAL' && e.playerId === 'BOT_LOCAL',
      ),
    ).toBe(true);
    expect(
      report.deepEvents.some(
        (e) => e.eventKind === 'LOCAL_BOT_AUTOMATION_SIGNAL' && e.playerId === 'BOT_UPSTREAM',
      ),
    ).toBe(false);
  });

  test('produces identical localBotSigns across gsLive and gsBuilder JSON paths and excludes canceled legs', () => {
    const baseSec = Math.floor(Date.UTC(2026, 11, 1, 0, 0, 0) / 1000);
    const makeRow = (
      overrides: Partial<RawBet> & Pick<RawBet, 'id' | 'betGroupId' | 'partnerUserID' | 'logTime'>,
    ): RawBet => ({
      agent: 'AG1',
      profile: 'AGENT_DEFAULT',
      eID: '100',
      sID: '1',
      lID: '1',
      period: 'm',
      bet: '100',
      betGroupToWin: '100',
      betGroupFinalOdds: '2',
      betGroupResult: '100',
      result: '100',
      fVal: '2',
      fVal_new: '2',
      isWin: '1',
      state: '2',
      type: '0',
      eventStartTime: String(baseSec - 600),
      calcTime: String(baseSec + 3600),
      betDetails: JSON.stringify({ m: 6, k: -3.5, sk: '1' }),
      ...overrides,
    });

    const rawBets: RawBet[] = [];
    let seq = 0;
    const nextId = (prefix: string) => `${prefix}_${(seq += 1)}`;

    // DUAL_BOT: triggers all 5 JZ signs identically on both feeds:
    // 1) BURST (5 occasions x 3 accepted bets on same selection within 2s) + SUB_SECOND (0.5s gaps)
    for (let o = 0; o < 5; o += 1) {
      const ts = baseSec + o * 120;
      for (let k = 0; k < 3; k += 1) {
        const id = nextId('BURST');
        rawBets.push(
          makeRow({
            id,
            betGroupId: `G_${id}`,
            partnerUserID: 'DUAL_BOT',
            // Use 0.25s spacing so after toUnixSeconds() Math.floor truncation all 3 bets
            // per occasion remain <1s apart (10 / 134 = 7.5% >= 5% SUB_SECOND threshold).
            logTime: String(ts + k * 0.25),
            timeUntilScore: String(10 + ((o + k) % 3)),
          }),
        );
      }
    }
    // 2) LONG_DAYS (5 days x 16 distinct UTC hours)
    for (let d = 0; d < 5; d += 1) {
      for (let h = 0; h < 16; h += 1) {
        const id = nextId('LONG');
        rawBets.push(
          makeRow({
            id,
            betGroupId: `G_${id}`,
            partnerUserID: 'DUAL_BOT',
            logTime: String(baseSec + (d + 2) * 86_400 + h * 3600),
            eID: '200',
            betDetails: JSON.stringify({ m: 5, k: 220.5, sk: '1' }),
          }),
        );
      }
    }
    // 3) FAST_RETRY (20 rejections, each retried on same selection 1s later)
    for (let r = 0; r < 20; r += 1) {
      const ts = baseSec + 10 * 86_400 + r * 120;
      const sel = { m: 6, k: -1.5, sk: '1' };
      const rejId = nextId('REJ');
      const accId = nextId('ACC');
      rawBets.push(
        makeRow({
          id: rejId,
          betGroupId: `G_${rejId}`,
          partnerUserID: 'DUAL_BOT',
          eID: String(300 + r),
          logTime: String(ts),
          state: '-1',
          isWin: '0',
          result: '0',
          betGroupResult: '0',
          betDetails: JSON.stringify(sel),
        }),
        makeRow({
          id: accId,
          betGroupId: `G_${accId}`,
          partnerUserID: 'DUAL_BOT',
          eID: String(300 + r),
          logTime: String(ts + 1),
          state: '2',
          isWin: '1',
          betDetails: JSON.stringify(sel),
        }),
      );
    }

    // CANCEL_ONLY: 5 occasions x 3 canceled bets (state='2', isWin='-2') — must NOT trigger BURST on either feed.
    for (let o = 0; o < 5; o += 1) {
      const ts = baseSec + o * 120;
      for (let k = 0; k < 3; k += 1) {
        const id = nextId('CANCEL');
        rawBets.push(
          makeRow({
            id,
            betGroupId: `G_${id}`,
            partnerUserID: 'CANCEL_ONLY',
            logTime: String(ts + k),
            state: '2',
            isWin: '-2',
            result: '0',
            betGroupResult: '0',
          }),
        );
      }
    }

    // Path A: gsLive (normalizeTickets -> buildBetlogMetaReport)
    const gsMetadata = {
      marketTemplatesById: {
        '5': { id: 5, description: 'Total', isTotal: true },
        '6': { id: 6, description: 'Spread', isSpread: true },
      },
      sportPeriods: { periodNames: { m: 'Game' } },
    };
    const gsTickets = normalizeTickets(rawBets, buildMarketContext(gsMetadata, new Map()));
    const emptyLoaded: LoadedInput = {
      rawBets,
      duplicateLegsSkipped: 0,
      droppedBetRows: 0,
      eventMap: new Map(),
      metadata: gsMetadata,
      usersReport: [],
      summaryReport: [],
      priceSnapshots: [],
      betLogs: {},
      eventLogs: {},
      activityLog: [],
      systemPlayers: [],
      openBets: [],
      bettorReport: [],
      usersEvReport: [],
      eventsEvReport: [],
      summaryEvReport: [],
      reportErrors: {},
      source: null,
      files: {
        bets: [],
        events: '',
        metadata: '',
        bundles: [],
        users: '',
        summary: '',
        priceSnapshots: '',
        betLogs: '',
        eventLogs: '',
        activityLog: '',
        systemPlayers: '',
      },
      betFileStats: [],
    };
    const gsMeta = buildBetlogMetaReport(gsTickets, [], emptyLoaded);

    // Path B: gsBuilder JSON (parsePpmBundlePayload -> buildPpmReport)
    const ppmParsed = parsePpmBundlePayload({
      domain: 'gsbuilder',
      metadata: gsMetadata,
      events: [],
      bets: rawBets,
    });
    const ppmReport = buildPpmReport(ppmParsed.legs, 1, [], gsMetadata.marketTemplatesById);

    const expectedSigns = ['BURST', 'FAST_RETRY', 'LONG_DAYS', 'REACTION_CONSISTENT', 'SUB_SECOND'];
    const gsDual = gsMeta.players.find((p) => p.playerId === 'DUAL_BOT');
    const ppmDual = ppmReport.players.find((p) => p.playerId === 'DUAL_BOT');
    expect(gsDual?.systemPlayerStatus).toBe(`local_bot:30[${expectedSigns.join(',')}]`);
    expect(ppmDual?.localBotSigns).toBe(expectedSigns.join(';'));
    expect(ppmDual?.localBotPoints).toBe(30);

    // Extract signs from both outputs and assert exact cross-feed parity.
    const gsSigns = (gsDual?.systemPlayerStatus.match(/\[([^\]]*)\]/)?.[1] ?? '')
      .split(',')
      .filter(Boolean);
    const ppmSigns = (ppmDual?.localBotSigns ?? '').split(';').filter(Boolean);
    expect(gsSigns).toEqual(ppmSigns);

    // Confirm LOCAL_BOT_AUTOMATION_SIGNAL carries a non-empty timestamp even when delay === 0.
    const localEv = gsMeta.deepEvents.find(
      (e) => e.eventKind === 'LOCAL_BOT_AUTOMATION_SIGNAL' && e.playerId === 'DUAL_BOT',
    );
    expect(localEv?.timestampIso).not.toBe('');

    // Canceled settled legs (state='2', isWin='-2') must NOT trigger BURST on either feed.
    const gsCancel = gsMeta.players.find((p) => p.playerId === 'CANCEL_ONLY');
    expect(gsCancel?.systemPlayerStatus).toBe('');
    expect(ppmReport.localBotSignals?.some((r) => r.playerId === 'CANCEL_ONLY')).toBe(false);
  });

  test('renders LOCAL_BOT_AUTOMATION_SIGNAL and local_bot: pill tooltip into dashboard HTML and CSV outputs', async () => {
    const baseSec = Math.floor(Date.UTC(2026, 11, 14, 20, 0, 0) / 1000);
    const rawBets: RawBet[] = [];
    for (let o = 0; o < 5; o += 1) {
      for (let k = 0; k < 3; k += 1) {
        rawBets.push({
          id: `R_${o}_${k}`,
          betGroupId: `RG_${o}_${k}`,
          partnerUserID: 'RENDER_BOT',
          agent: 'AG1',
          profile: 'AGENT_DEFAULT',
          eID: 'E1',
          sID: '1',
          lID: '1',
          period: 'm',
          bet: '100',
          betGroupToWin: '100',
          betGroupFinalOdds: '2',
          betGroupResult: '100',
          result: '100',
          fVal: '2',
          fVal_new: '2',
          isWin: '1',
          state: '2',
          type: '0',
          logTime: String(baseSec + o * 100 + k),
          eventStartTime: String(baseSec - 600),
          calcTime: String(baseSec + 3600),
          betDetails: JSON.stringify({ m: 6, k: -3.5, sk: '1' }),
        });
      }
    }
    const tickets = normalizeTickets(rawBets, buildMarketContext({}, new Map()));
    const loaded: LoadedInput = {
      rawBets,
      duplicateLegsSkipped: 0,
      droppedBetRows: 0,
      eventMap: new Map(),
      metadata: {},
      usersReport: [],
      summaryReport: [],
      priceSnapshots: [],
      betLogs: {},
      eventLogs: {},
      activityLog: [],
      systemPlayers: [],
      openBets: [],
      bettorReport: [],
      usersEvReport: [],
      eventsEvReport: [],
      summaryEvReport: [],
      reportErrors: {},
      source: null,
      files: {
        bets: [],
        events: '',
        metadata: '',
        bundles: [],
        users: '',
        summary: '',
        priceSnapshots: '',
        betLogs: '',
        eventLogs: '',
        activityLog: '',
        systemPlayers: '',
      },
      betFileStats: [],
    };
    const betlogMetaReport = buildBetlogMetaReport(tickets, [], loaded);
    const replay = runReplay([]);
    const patternPred = runPatternPredictions([], replay.alerts);
    const snapshotPred = runSnapshotPredictions(replay.snapshots, [], []);

    const outDir = await mkdtemp(join(tmpdir(), 'local-bot-render-'));
    try {
      const outputs = {
        summary: {
          generatedAt: '2026-12-24T00:00:00.000Z',
          dataDir: outDir,
          outDir,
          inputFiles: {
            bets: [],
            events: 'none',
            metadata: 'none',
            bundles: [],
            users: 'none',
            summary: 'none',
          },
          rawLegs: rawBets.length,
          duplicateLegsSkipped: 0,
          tickets: tickets.length,
          freeTickets: 0,
          settledTickets: tickets.length,
          scoredTickets: tickets.length,
          scoredPlayers: 0,
          playerEvidenceRows: 0,
          forensicRows: 0,
          oddsBucketRows: 0,
          accountLinkageRows: 0,
          reconciliationDiagnosticRows: 0,
          statisticsRows: 0,
          summaryReconciliationSegments: 0,
          summaryReconciliationMismatches: 0,
          summaryReconciliationProfitDiff: 0,
          summaryReconciliationLegDiff: 0,
          patternRows: 0,
          patternCatalogRows: 0,
          replayCutoffs: 0,
          replayAlertInstances: 0,
          replayObservableAlertInstances: 0,
          replaySnapshotRows: 0,
          predictionRows: 0,
          predictionBacktestInstances: 0,
          predictionBacktestAuc: 0,
          snapshotPredictionRows: 0,
          snapshotPredictionBacktestInstances: 0,
          snapshotPredictionBacktestAuc: 0,
          dossierCount: 0,
          agentCount: 1,
          deterministicIssues: 0,
          playerAlerts: 0,
          pricingExceptions: 0,
          analysisFrom: '2026-12-14T00:00:00.000Z',
          analysisTo: '2026-12-15T00:00:00.000Z',
          reportReconciliation: null,
          reconciliationGatePassed: true,
          settlementLegs: 0,
          settlementCovered: 0,
          settlementMismatches: 0,
          settlementCoverageRate: 0,
          clvSnapshots: 0,
          clvMatchedLegs: 0,
          clvCoverageRate: 0,
          clvAverage: 0,
          priceMovementRows: 0,
          registryTemplates: 0,
          registryObservedMarkets: 0,
          registrySupportedObservedMarkets: 0,
          registryUnsupportedObservedMarkets: 0,
          issueCounts: {},
        },
        issues: [],
        playerScores: [],
        marketScores: [],
        playerEvidence: [],
        agentSummary: [],
        reconciliation: null,
        reconciliationDiagnostics: [],
        playerForensics: [],
        oddsBuckets: [],
        accountLinkage: [],
        playerStatistics: [],
        summaryReconciliation: null,
        playerPatterns: [],
        patternCatalog: [],
        replayEvents: replay.events,
        replayAlerts: replay.alerts,
        replaySnapshots: replay.snapshots,
        replaySummary: replay.summary,
        predictionModel: patternPred.model,
        predictionBacktest: patternPred.backtest,
        predictionBacktestSummary: patternPred.backtestSummary,
        playerPredictions: patternPred.predictions,
        snapshotPredictionModel: snapshotPred.model,
        snapshotPredictionBacktest: snapshotPred.backtest,
        snapshotPredictionBacktestSummary: snapshotPred.backtestSummary,
        snapshotPlayerPredictions: snapshotPred.predictions,
        settlementOracle: runSettlementOracle([]),
        marketRegistry: buildMarketRegistry({}, {}),
        clvReport: buildClvReport([], []),
        priceMovement: [],
        betlogMetaReport,
      };

      const dashHtml = buildDashboardHtml(outputs);
      expect(dashHtml).toContain('LOCAL_BOT_AUTOMATION_SIGNAL');
      expect(dashHtml).toContain('local_bot:30[BURST]');
      expect(dashHtml).toContain('title="Local JZ automation-sign bot detector"');

      await writeAuditOutputs(outputs);
      const deepEventsCsv = await Bun.file(join(outDir, 'betlog_deep_events.csv')).text();
      const betlogPlayersCsv = await Bun.file(join(outDir, 'player_betlog_meta.csv')).text();
      expect(deepEventsCsv).toContain('LOCAL_BOT_AUTOMATION_SIGNAL');
      expect(deepEventsCsv).toContain('RENDER_BOT');
      expect(betlogPlayersCsv).toContain('local_bot:30[BURST]');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
