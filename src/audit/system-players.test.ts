import { describe, expect, test } from 'bun:test';

import {
  canAccessSystemPlayers,
  extractSystemPlayerMetrics,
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
});
