import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AuditBotStore, loadAuditBotStore } from '../bot/store.ts';
import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import { callAuditTool, queryPlayerProfile } from './audit-tools.ts';
import { asExactPValue, asTopWinShareBps, asUserGroupId, shareToTopWinBps } from './branded.ts';
import { buildLookalikeExplanation, queryLookalikesTool } from './lookalikes-tool.ts';
import { classifyPatternVariants, jaccardBps, type PatternMetrics } from './pattern-variants.ts';
import { compatibleTopLeague, isLeagueSportCompatible } from './sport-league.ts';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

const baseMetrics = (over: Partial<PatternMetrics> = {}): PatternMetrics => ({
  topWinShareBps: 1000,
  exactP: 0.001,
  nextPosProbBps: 5500,
  issuesCount: 0,
  exTopWinUsd: 1000,
  groupPeers: 0,
  sampleSize: 40,
  ...over,
});

async function seededStore(): Promise<AuditBotStore> {
  const dir = await mkdtemp(join(tmpdir(), 'look-mcp-'));
  tempDirs.push(dir);
  const store = await loadAuditBotStore(dir);
  const ps = [
    {
      playerId: 'G440',
      severity: 'low',
      profit: '150000',
      tickets: '60',
      winZ: '4',
      profitZ: '4',
      cusumWinRatio: '3.2',
      flags: 'flat_staker',
    },
    {
      playerId: 'CH2817',
      severity: 'none',
      profit: '9000',
      tickets: '45',
      winZ: '3',
      profitZ: '3',
      cusumWinRatio: '2.8',
      flags: 'single_win_dependent',
    },
    {
      playerId: 'RMD100',
      severity: 'medium',
      profit: '5000',
      tickets: '50',
      winZ: '3',
      profitZ: '2.5',
      cusumWinRatio: '2.5',
      flags: '',
    },
    {
      playerId: 'ED57619',
      severity: 'none',
      profit: '58',
      tickets: '4',
      winZ: '2.5',
      profitZ: '2.5',
      cusumWinRatio: '2.5',
      flags: '',
    },
  ];
  store.playerScores = ps;
  store.gsPlayerById = new Map(ps.map((r) => [r.playerId, r as unknown as Record<string, string>]));
  store.gsForensicById = new Map([
    [
      'G440',
      {
        playerId: 'G440',
        profitExcludingTopWin: '43980',
        topWinShare: '0.048',
        userGroupIds: '999',
      },
    ],
    [
      'CH2817',
      {
        playerId: 'CH2817',
        profitExcludingTopWin: '1300',
        topWinShare: '0.854',
        userGroupIds: '428916',
      },
    ],
    [
      'RMD100',
      {
        playerId: 'RMD100',
        profitExcludingTopWin: '3000',
        topWinShare: '0.2',
        userGroupIds: '428916',
      },
    ],
    [
      'ED57619',
      { playerId: 'ED57619', profitExcludingTopWin: '40', topWinShare: '0.3', userGroupIds: '' },
    ],
  ] as Array<[string, Record<string, string>]>);
  store.gsStatById = new Map([
    ['G440', { playerId: 'G440', exactWinP: '0.001', roiCiLow: '0.1', roiCiHigh: '0.3' }],
    ['CH2817', { playerId: 'CH2817', exactWinP: '0.002', roiCiLow: '0.05', roiCiHigh: '0.4' }],
    ['ED57619', { playerId: 'ED57619', exactWinP: '0.4', roiCiLow: '0', roiCiHigh: '0' }],
  ] as Array<[string, Record<string, string>]>);
  store.gsPatternById = new Map([
    [
      'G440',
      { playerId: 'G440', patterns: 'flat_staker;profit_above_break_even;hot_streak;flat_staker' },
    ],
    ['CH2817', { playerId: 'CH2817', patterns: 'single_win_dependent;single_win_dependent' }],
    ['ED57619', { playerId: 'ED57619', patterns: 'low_sample_hot_start' }],
  ] as Array<[string, Record<string, string>]>);
  store.issues = [
    {
      playerId: 'RMD100',
      code: 'PRICE_MOVEMENT_CHECK',
    },
  ];
  store.playerPredictions = [
    { playerId: 'G440', predictedPositiveProb: 0.5 },
  ] as unknown as typeof store.playerPredictions;
  store.ppmSharps = [
    { playerId: 'PPM_SHARP1', severity: 'high', tickets: 30, profit: 400, agent: 'AG9' },
    { playerId: 'PPM_SHARP2', severity: 'medium', tickets: 25, profit: 300, agent: 'AG8' },
  ] as unknown as typeof store.ppmSharps;
  return store;
}

describe('pattern variants, jaccard bps, and branded types', () => {
  test('classifyPatternVariants dedupes Set flags, guards reconDirty and low sample, and jaccardBps math', () => {
    const v = classifyPatternVariants(
      ['single_win_dependent', 'single_win_dependent'],
      baseMetrics({ topWinShareBps: 8500 }),
    );
    expect(v.filter((x) => x === 'single_win_spike')).toHaveLength(1);

    const durableFlags = ['flat_staker', 'profit_above_break_even', 'hot_streak'];
    const clean = classifyPatternVariants(durableFlags, baseMetrics());
    expect(clean).toContain('durable_grinder');

    // RMD100-style issues=1 -> recon_dirty_candidate, never durable_grinder
    const dirty = classifyPatternVariants(durableFlags, baseMetrics({ issuesCount: 1 }));
    expect(dirty).toContain('recon_dirty_candidate');
    expect(dirty).not.toContain('durable_grinder');

    // ED57619 low sample (4 tickets) blocked from durable_grinder
    expect(classifyPatternVariants(durableFlags, baseMetrics({ sampleSize: 4 }))).not.toContain(
      'durable_grinder',
    );

    expect(jaccardBps(new Set(['a', 'b', 'c']), new Set(['b', 'c', 'd']))).toBe(5000);
    expect(jaccardBps(new Set(['a']), new Set(['a']))).toBe(10_000);
    expect(jaccardBps(new Set(), new Set())).toBe(0);
  });

  test('new branded constructors clamp and normalize exact ranges', () => {
    expect(String(asUserGroupId(428916))).toBe('428916');
    expect(Number(asExactPValue(1.5))).toBe(1);
    expect(Number(asExactPValue(-0.3))).toBe(0);
    expect(Number(asTopWinShareBps(25_000))).toBe(10_000);
    expect(Number(shareToTopWinBps(0.45))).toBe(4500);
  });

  test('league compatibility rejects BASKETBALL / NFL mismatches', () => {
    expect(compatibleTopLeague('BASKETBALL', 'NFL')).toBe('');
    expect(compatibleTopLeague('FOOTBALL', 'NFL')).toBe('NFL');
    expect(compatibleTopLeague('BASKETBALL', 'NBA')).toBe('NBA');
    expect(isLeagueSportCompatible('NFL', 'BASKETBALL')).toBe(false);
  });
});

describe('lookalikes MCP tool, domain separation, attribution, and player_profile bridges', () => {
  test('requires domain and keeps gsLive and gsBuilder cohorts strictly separate', async () => {
    const store = await seededStore();
    expect(() => queryLookalikesTool(store)).toThrow('"domain" is required');

    const gs = queryLookalikesTool(store, {
      domain: 'gslive',
      unflaggedOnly: false,
      maxTopWinShare: 0.95,
    });
    expect(gs.domain).toBe('gslive');
    expect(gs.matches.every((m) => !m.playerId.startsWith('PPM_'))).toBe(true);

    const ppm = queryLookalikesTool(store, { domain: 'gsbuilder', unflaggedOnly: false });
    expect(ppm.domain).toBe('gsbuilder');
    expect(ppm.returned).toBeGreaterThan(0);
    expect(ppm.matches.every((m) => m.playerId.startsWith('PPM_'))).toBe(true);
    expect(ppm.matches.some((m) => m.playerId === 'G440')).toBe(false);

    // Via callAuditTool and missing domain -> AuditToolInputError
    const viaTool = (await callAuditTool(
      'lookalikes',
      { domain: 'gslive', limit: 2 },
      { store },
    )) as {
      returned: number;
    };
    expect(viaTool.returned).toBeLessThanOrEqual(2);
    await expect(callAuditTool('lookalikes', {}, { store })).rejects.toThrow('domain');
  });

  test('filters single-win, ring exclusion, and exTopWin sort work', async () => {
    const store = await seededStore();
    const exclSW = queryLookalikesTool(store, {
      domain: 'gslive',
      unflaggedOnly: false,
      excludeSingleWinDependent: true,
      maxTopWinShare: 0.95,
      minZOrCusum: 0,
    });
    expect(exclSW.matches.some((m) => m.playerId === 'CH2817')).toBe(false);

    // Anchor on RMD100 in group 428916 -> excludeSameGroup drops CH2817 (also group 428916)
    const ringEx = queryLookalikesTool(store, {
      domain: 'gslive',
      anchorPlayerId: 'RMD100',
      unflaggedOnly: false,
      excludeSameGroup: true,
      maxTopWinShare: 0.95,
      minZOrCusum: 0,
      minTickets: 1,
      minProfit: 1,
    });
    expect(ringEx.matches.some((m) => m.playerId === 'CH2817')).toBe(false);
    expect(ringEx.filters.excludeSameGroup).toBe(true);

    const byExTop = queryLookalikesTool(store, {
      domain: 'gslive',
      unflaggedOnly: false,
      sortBy: 'exTopWin',
      maxTopWinShare: 0.95,
      minZOrCusum: 0,
      minTickets: 1,
      minProfit: 1,
    });
    expect(byExTop.matches[0]?.playerId).toBe('G440');
  });

  test('explanation has 7-factor attributions, deduped flags, and insufficient_sample CI on ED57619', async () => {
    const store = await seededStore();
    const exp = buildLookalikeExplanation(store, 'gslive', 'ED57619');
    expect(exp.attributions).toHaveLength(7);
    expect(exp.ci.ciStatus).toBe('insufficient_sample');
    expect(exp.ci.low).toBeNull();
    expect(exp.ci.high).toBeNull();
    expect(new Set(exp.patternFlags).size).toBe(exp.patternFlags.length);

    const chExp = buildLookalikeExplanation(store, 'gslive', 'CH2817');
    expect(chExp.patternFlags.filter((f) => f === 'single_win_dependent')).toHaveLength(1);
  });

  test('player_profile exposes integrity (issuesCount) and bounded includeLookalikes only when requested', async () => {
    const store = await seededStore();
    // Ensure profile lookup finds via gsPlayerById/customerAudit — found flag optional, integrity always present
    const plain = queryPlayerProfile(store, { playerId: 'RMD100' });
    expect('lookalikes' in plain).toBe(false);
    expect((plain.integrity as { issuesCount: number }).issuesCount).toBe(1);

    const withLook = queryPlayerProfile(store, {
      playerId: 'G440',
      includeLookalikes: { limit: 2, excludeSingleWinDependent: true },
    });
    expect(Array.isArray(withLook.lookalikes)).toBe(true);
    expect((withLook.lookalikes as unknown[]).length).toBeLessThanOrEqual(2);

    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });
    const res = await handler(
      new Request('http://localhost/api/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'lookalikes', arguments: { domain: 'gsbuilder', limit: 1 } }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(
      Array.isArray(body.matches) || body.result !== undefined || body.content !== undefined,
    ).toBe(true);
  });
});
