import { describe, expect, test } from 'bun:test';

import {
  correlateFantasy402ManualExports,
  normalizeFantasy402ClosingLineAnalysis,
  normalizeFantasy402CustomerPerformance,
  normalizeFantasy402DeletedWagers,
  normalizeFantasy402IpTracker,
} from './fantasy402-exports.ts';

describe('Fantasy402 v43.0.27 export normalizers', () => {
  test('normalizes §13 Closing Line Analysis from CSV text and JSON records', () => {
    const csv = [
      'Customer,Points,Price,Beat Line,Total Bets,Percentage,Win/Loss',
      'p101,0.45,-4.2,13,20,65.0%,"$1,250.50"',
      'p202,-0.1,1.0,4,10,40%,"($300.00)"',
      'TOTAL,,,17,30,56.7%,"$950.50"',
    ].join('\n');
    const fromCsv = normalizeFantasy402ClosingLineAnalysis(csv);
    expect(fromCsv.rows).toHaveLength(2);
    expect(fromCsv.rows[0]).toEqual({
      customerId: 'P101',
      points: 0.45,
      price: -4.2,
      beatLine: 13,
      totalBets: 20,
      beatLinePct: 65,
      winLossUsd: 1250.5,
      sharpClv: true,
    });
    expect(fromCsv.rows[1]?.winLossUsd).toBe(-300);
    expect(fromCsv.rows[1]?.sharpClv).toBe(false);
    expect(fromCsv.summary).toEqual({
      players: 2,
      totalBets: 30,
      sharpClvPlayers: 1,
      avgBeatLinePct: 52.5,
      totalWinLossUsd: 950.5,
    });

    const fromJson = normalizeFantasy402ClosingLineAnalysis([
      { customerId: 'p303', beatLine: 7, totalBets: 10, percentage: 0.7, winLoss: 400 },
      { customerId: 'p404', beatLine: 3, totalBets: 5, percentage: 60, winLoss: -50 },
    ]);
    expect(fromJson.rows[0]?.beatLinePct).toBe(70);
    expect(fromJson.rows[0]?.sharpClv).toBe(true);
    expect(fromJson.rows[1]?.beatLinePct).toBe(60);
    expect(fromJson.rows[1]?.sharpClv).toBe(false);
  });

  test('normalizes §17 Deleted Wagers with explicit and timestamp-inferred post-start flags', () => {
    const report = normalizeFantasy402DeletedWagers([
      {
        'Customer ID': 'u1',
        'Date/Time deleted': '2026-12-24T20:05:00Z',
        Scheduled: '2026-12-24T20:00:00Z',
        'Wager Description': 'NFL -3',
        Risk: '$500.00',
        Win: '$454.55',
      },
      {
        'Customer ID': 'u1',
        'Date/Time deleted': '2026-12-24T18:00:00Z',
        Scheduled: '2026-12-24T20:00:00Z',
        'Wager Description': 'NBA ML',
        Risk: 200,
        Win: 180,
        redInfo: true,
      },
      {
        'Customer ID': 'u2',
        'Date/Time deleted': '2026-12-24T17:00:00Z',
        Scheduled: '2026-12-24T20:00:00Z',
        'Wager Description': 'Parlay buyout #12',
        Risk: 100,
        Win: 350,
      },
    ]);
    expect(report.summary.totalDeleted).toBe(3);
    expect(report.summary.buyoutDeleted).toBe(1);
    expect(report.summary.nonBuyoutDeleted).toBe(2);
    expect(report.summary.postStartDeleted).toBe(2);
    expect(report.summary.postStartRiskUsd).toBe(700);
    expect(report.summary.totalRiskUsd).toBe(800);
    expect(report.summary.topPostStartPlayers).toEqual([
      { customerId: 'U1', count: 2, riskUsd: 700 },
    ]);
  });

  test('normalizes §12 Customer Performance with derived netUsd, hold %, and Live Betting Only count', () => {
    const csv = [
      'Customer\tAgent\tWon\tLost\tVolume\tActivity',
      'a1\tag1\t1500\t1000\t5000\tLive Betting Only',
      'a2\tag1\t400\t900\t2000\tSports Only',
      'TOTAL\t\t1900\t1900\t7000\t',
    ].join('\n');
    const report = normalizeFantasy402CustomerPerformance(csv);
    expect(report.rows).toHaveLength(2);
    expect(report.rows[0]?.netUsd).toBe(500);
    expect(report.rows[0]?.holdPct).toBe(-10);
    expect(report.rows[1]?.netUsd).toBe(-500);
    expect(report.rows[1]?.holdPct).toBe(25);
    expect(report.summary).toEqual({
      players: 2,
      totalWonUsd: 1900,
      totalLostUsd: 1900,
      totalNetUsd: 0,
      totalVolumeUsd: 7000,
      overallHoldPct: 0,
      liveBettingOnlyPlayers: 1,
    });
  });

  test('normalizes §14 IP Tracker shared IPs and blocked wager attempt reasons', () => {
    const report = normalizeFantasy402IpTracker([
      { IP: '198.51.100.1', 'User ID': 'p1', Action: 'attempt', Reason: 'changed line' },
      { IP: '198.51.100.1', 'User ID': 'p2', Action: 'attempt', Reason: 'over limit' },
      { IP: '198.51.100.1', 'User ID': 'p1', Action: 'attempt', Reason: 'over limit' },
      { IP: '203.0.113.5', 'User ID': 'p3', Action: 'login', Reason: '' },
      { IP: '203.0.113.5', 'User ID': 'p3', Action: 'attempt', Reason: 'account disabled' },
    ]);
    expect(report.summary).toEqual({
      totalEvents: 5,
      uniqueIps: 2,
      uniqueCustomers: 3,
      sharedIpCount: 1,
      totalBlockedAttempts: 4,
      changedLineAttempts: 1,
      overLimitAttempts: 2,
    });
    expect(report.sharedIps).toEqual([
      { ip: '198.51.100.1', accountCount: 2, customerIds: ['P1', 'P2'] },
    ]);
    expect(report.blockedAttemptsByPlayer).toEqual([
      { customerId: 'P1', changedLine: 1, overLimit: 1, other: 0, total: 2 },
      { customerId: 'P2', changedLine: 0, overLimit: 1, other: 0, total: 1 },
      { customerId: 'P3', changedLine: 0, overLimit: 0, other: 1, total: 1 },
    ]);
  });

  test('handles §13 Excel title banner, semicolon delimiter, and duplicate Customer columns', () => {
    const csv = [
      'Closing Line Analysis - Last 14 Days',
      'Customer;Customer;Points;Price;Beat Line;Total Bets;Percentage;Win/Loss',
      'acct1;Site Alpha;0.35;-2.5;14;20;70%;$900',
      'acct2;Site Beta;-0.10;1.0;4;10;40%;-$200',
    ].join('\n');
    const report = normalizeFantasy402ClosingLineAnalysis(csv);
    expect(report.rows).toHaveLength(2);
    expect(report.rows[0]?.customerId).toBe('ACCT1');
    expect(report.rows[0]?.customerName).toBe('Site Alpha');
    expect(report.rows[0]?.sharpClv).toBe(true);
    expect(report.rows[1]?.customerId).toBe('ACCT2');
    expect(report.rows[1]?.customerName).toBe('Site Beta');
    expect(report.rows[1]?.winLossUsd).toBe(-200);
  });

  test('correlates §12/§13/§14/§17 exports by player with tiered signals and remediations', () => {
    const closingLineAnalysis = normalizeFantasy402ClosingLineAnalysis([
      { customerId: 'sharp1', beatLine: 14, totalBets: 20, percentage: 70, winLoss: 1200 },
      { customerId: 'rec1', beatLine: 4, totalBets: 10, percentage: 40, winLoss: -300 },
    ]);
    const deletedWagers = normalizeFantasy402DeletedWagers([
      {
        'Customer ID': 'sharp1',
        'Date/Time deleted': '2026-12-24T20:10:00Z',
        Scheduled: '2026-12-24T20:00:00Z',
        Risk: 400,
      },
      {
        'Customer ID': 'sharp1',
        'Date/Time deleted': '2026-12-24T20:15:00Z',
        Scheduled: '2026-12-24T20:00:00Z',
        Risk: 250,
      },
    ]);
    const customerPerformance = normalizeFantasy402CustomerPerformance([
      {
        customerId: 'sharp1',
        agent: 'AG1',
        won: 2000,
        lost: 1000,
        volume: 5000,
        activity: 'Live Betting Only',
      },
      { customerId: 'rec1', agent: 'AG1', won: 200, lost: 500, volume: 1000, activity: 'Sports' },
    ]);
    const ipTracker = normalizeFantasy402IpTracker([
      { IP: '198.51.100.9', 'User ID': 'sharp1', Action: 'attempt', Reason: 'changed line' },
      { IP: '198.51.100.9', 'User ID': 'sharp1', Action: 'attempt', Reason: 'changed line' },
      { IP: '198.51.100.9', 'User ID': 'sharp1', Action: 'attempt', Reason: 'changed line' },
      { IP: '198.51.100.9', 'User ID': 'peer2', Action: 'login', Reason: '' },
    ]);

    const correlated = correlateFantasy402ManualExports({
      closingLineAnalysis,
      deletedWagers,
      customerPerformance,
      ipTracker,
    });
    expect(correlated.summary).toEqual({
      totalCustomers: 3,
      highTier: 1,
      mediumTier: 0,
      watchTier: 1,
      signalCounts: {
        manual_clv_sharp: 1,
        manual_post_start_deletion: 1,
        manual_blocked_steam_probe: 1,
        manual_shared_ip_ring: 2,
        manual_live_winner: 1,
      },
    });
    expect(correlated.customers[0]?.customerId).toBe('SHARP1');
    expect(correlated.customers[0]?.tier).toBe('high');
    expect(correlated.customers[0]?.score).toBe(100);
    expect(correlated.customers[0]?.postStartDeleted).toBe(2);
    expect(correlated.customers[0]?.sharedIpPeers).toBe(1);
    expect(correlated.customers[0]?.liveOnlyNetUsd).toBe(1000);
    expect(correlated.customers[0]?.remediations.map((r) => r.id)).toEqual([
      'sharp_clv_shading_and_circles',
      'ring_and_ip_audit',
      'bot_steam_and_replay_controls',
      'cross_product_limit_isolation',
    ]);
    expect(correlated.customers[1]?.customerId).toBe('PEER2');
    expect(correlated.customers[1]?.tier).toBe('watch');
    expect(correlated.customers[2]?.customerId).toBe('REC1');
    expect(correlated.customers[2]?.tier).toBe('none');
  });
});
