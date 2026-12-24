import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  queryPlayerProfile,
  querySliceAnalytics,
  runTelegramCommand,
} from '../audit/audit-tools.ts';
import type { ProfileLeg } from '../audit/profiling-data.ts';
import { routeBotCallback, routeBotMessage } from './audit-handlers.ts';
import { type AuditBotStore, loadAuditBotStore } from './store.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

function makeLeg(
  overrides: Partial<ProfileLeg> & Pick<ProfileLeg, 'legId' | 'playerId'>,
): ProfileLeg {
  return {
    domain: 'gslive',
    agent: 'AG1',
    profile: 'PLAYER_TEST',
    betType: 'straight',
    ticketId: 'T-' + overrides.legId,
    eventId: 'E-' + overrides.legId,
    sport: 'BASKETBALL',
    subSport: 'NBA',
    marketId: '5',
    marketKind: 'spread',
    marketLabel: 'Spread',
    canonicalMarket: 'SPREAD',
    period: 'm',
    canonicalPeriod: 'FULL_GAME',
    periodGroup: 'FULL',
    odds: 1.91,
    openingOdds: 1.95,
    outcome: 'win',
    riskUsd: 100,
    netUsd: 91,
    riskBasis: 'leg',
    evUsd: 2,
    uncorrelatedOdds: 1.85,
    acceptLatencySec: 5,
    configuredDelaySec: 3,
    acceptCode: 'OK',
    acceptAnyMove: false,
    supplementalState: '',
    feedSource: 'test',
    gradeAfterResultSec: 100,
    betToGradeSec: 500,
    live: true,
    ipAddress: '1.2.3.4',
    timestamp: 1_700_000_000,
    ...overrides,
  };
}

async function seedStore(): Promise<AuditBotStore> {
  const dir = await mkdtemp(join(tmpdir(), 'profile-power-'));
  tempDirs.push(dir);
  const store = await loadAuditBotStore(dir);
  store.profileLegs = [
    makeLeg({ legId: 'L1', playerId: 'AAA_0', canonicalPeriod: 'Q1', netUsd: 100 }),
    makeLeg({ legId: 'L2', playerId: 'AAA_0', canonicalPeriod: 'Q1', netUsd: 50 }),
    makeLeg({
      legId: 'L3',
      playerId: 'AAA_1',
      canonicalPeriod: 'Q2',
      netUsd: -30,
      outcome: 'loss',
    }),
    makeLeg({
      legId: 'L4',
      playerId: 'BBB',
      canonicalPeriod: 'Q2',
      domain: 'gsbuilder',
      netUsd: -40,
      outcome: 'loss',
    }),
    makeLeg({
      legId: 'L5',
      playerId: 'BBB',
      canonicalPeriod: 'FULL_GAME',
      domain: 'gsbuilder',
      netUsd: -20,
      outcome: 'loss',
    }),
  ];
  store.playerProfiles = [
    {
      playerId: 'AAA',
      canonicalKey: 'AAA',
      playerIds: 'AAA_0;AAA_1',
      agents: 'AG1',
      domains: 'gslive',
      domainCount: '1',
      playerNetUsd: '120',
      gsLegs: '3',
      customerPatternsClvBps: '140',
    },
    {
      playerId: 'BBB',
      canonicalKey: 'BBB',
      playerIds: 'BBB',
      agents: 'AG1',
      domains: 'gsbuilder',
      domainCount: '1',
      playerNetUsd: '-60',
      gsLegs: '0',
      ppmLegs: '2',
      ppmEvEdgeBps: '80',
      ppmEvSumUsd: '12',
    },
    {
      playerId: 'CCC',
      canonicalKey: 'CCC',
      playerIds: 'CCC',
      agents: 'AG2',
      domains: 'gslive;gsbuilder',
      domainCount: '2',
      playerNetUsd: '300',
      gsLegs: '10',
      gsLatencyP90Sec: '12.5',
      ppmLegs: '6',
      ppmEvEdgeBps: '50',
    },
  ];
  return store;
}

describe('profile & slice power features', () => {
  test('slice_analytics supports offset, higher limits, and returned counts', () => {
    return (async () => {
      const store = await seedStore();
      const p1 = querySliceAnalytics(store, {
        dimension: 'period',
        minCount: 1,
        limit: 1,
        offset: 0,
      });
      const p2 = querySliceAnalytics(store, {
        dimension: 'period',
        minCount: 1,
        limit: 1,
        offset: 1,
      });
      expect(p1.offset).toBe(0);
      expect(p1.returned).toBe(1);
      expect(p2.returned).toBe(1);
      const r1 = (p1.rows as Array<{ sliceKey: string }>)[0];
      const r2 = (p2.rows as Array<{ sliceKey: string }>)[0];
      expect(r1?.sliceKey).not.toBe(r2?.sliceKey);

      // Above the old 200 cap — must not throw
      const wide = querySliceAnalytics(store, { dimension: 'period', minCount: 1, limit: 1000 });
      expect(wide.totalSlices).toBeGreaterThanOrEqual(3);
    })();
  });

  test('player_profile handles single, batch, and leaderboard modes', async () => {
    const store = await seedStore();
    const single = queryPlayerProfile(store, { playerId: 'AAA' });
    expect(single.mode).toBeUndefined();
    expect(single.found).toBe(true);

    const batch = queryPlayerProfile(store, { playerIds: ['AAA_0', 'BBB', 'MISSING_XYZ'] });
    expect(batch.mode).toBe('batch');
    expect(batch.totalRequested).toBe(3);
    const batchProfiles = batch.profiles as Array<{ found: boolean }>;
    expect(batchProfiles[0]?.found).toBe(true);
    expect(batchProfiles[1]?.found).toBe(true);
    expect(batchProfiles[2]?.found).toBe(false);
    expect(() => queryPlayerProfile(store, { playerIds: [] })).toThrow('non-empty');
    expect(() =>
      queryPlayerProfile(store, { playerIds: Array.from({ length: 51 }, (_, i) => 'P' + i) }),
    ).toThrow('at most 50');

    const board = queryPlayerProfile(store, { limit: 1, offset: 0 });
    expect(board.mode).toBe('leaderboard');
    expect(board.totalMatched).toBe(3);
    expect((board.rows as Array<{ playerId: string }>)[0]?.playerId).toBe('CCC');

    const page2 = queryPlayerProfile(store, { mode: 'top', limit: 1, offset: 1 });
    expect((page2.rows as Array<{ playerId: string }>)[0]?.playerId).toBe('AAA');

    const multi = queryPlayerProfile(store, { mode: 'multi' });
    expect(multi.totalMatched).toBe(1);

    const searched = queryPlayerProfile(store, { q: 'AG2' });
    expect(searched.totalMatched).toBe(1);
  });

  test('bot renders /profile compare, paged leaderboards, and /slices Prev/Next buttons', async () => {
    const store = await seedStore();

    const cmp = routeBotMessage('/profile compare AAA BBB', store);
    expect(cmp.text).toContain('Cross-Domain Profile Comparison');
    expect(cmp.text).toContain('<pre>');
    expect(cmp.text).toContain('AAA');
    expect(cmp.text).toContain('BBB');

    const exactToggle = (cmp.replyMarkup?.inline_keyboard ?? [])
      .flat()
      .find(
        (b) => b.callback_data?.startsWith('profile:compare') && b.callback_data.includes('exact'),
      );
    expect(exactToggle).toBeDefined();
    const exactRes = routeBotCallback(exactToggle!.callback_data!, store);
    expect(exactRes.text).toContain('EXACT handles');

    const paged = routeBotMessage('/profile top limit=1 offset=1', store);
    expect(paged.text).toContain('2. <code>AAA</code>');
    const pNav = (paged.replyMarkup?.inline_keyboard ?? [])
      .flat()
      .filter((b) => b.text?.includes('Next') || b.text?.includes('Prev'));
    expect(pNav.length).toBe(2);
    for (const b of pNav) expect(b.callback_data!.length).toBeLessThanOrEqual(64);
    const prevRes = routeBotCallback(
      pNav.find((b) => b.text?.includes('Prev'))!.callback_data!,
      store,
    );
    expect(prevRes.text).toContain('1. <code>CCC</code>');

    const slices = routeBotMessage('/slices period min=1 limit=1 offset=0', store);
    const nextBtn = (slices.replyMarkup?.inline_keyboard ?? [])
      .flat()
      .find((b) => b.text?.includes('Next'));
    expect(nextBtn).toBeDefined();
    expect(nextBtn!.callback_data!.length).toBeLessThanOrEqual(64);
    const nextPage = routeBotCallback(nextBtn!.callback_data!, store);
    expect(nextPage.text).toContain('Showing rows <b>2–2</b>');
    expect(nextPage.text).toContain('2. <b>');
  });

  test('MCP telegram_command allows read-only /export and HTTP profiling APIs expose new params', async () => {
    const store = await seedStore();
    await writeFileExport(store);
    const exported = await runTelegramCommand(
      store,
      { command: '/export slice-breakdowns' },
      routeBotMessage,
    );
    expect(exported.command).toBe('/export slice-breakdowns');
    await expect(
      runTelegramCommand(store, { command: '/runaudit' }, routeBotMessage),
    ).rejects.toThrow('allowlist');

    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });

    const sRes = await handler(
      new Request('http://localhost/api/slices?dimension=period&minCount=1&limit=1&offset=1'),
    );
    expect(sRes.status).toBe(200);
    const sJson = (await sRes.json()) as { offset: number; limit: number; rows: unknown[] };
    expect(sJson.offset).toBe(1);
    expect(sJson.limit).toBe(1);
    expect(sJson.rows).toHaveLength(1);

    const bRes = await handler(new Request('http://localhost/api/profiling?ids=AAA,BBB'));
    expect(bRes.status).toBe(200);
    const bJson = (await bRes.json()) as { mode: string; totalRequested: number };
    expect(bJson.mode).toBe('batch');
    expect(bJson.totalRequested).toBe(2);

    const lRes = await handler(new Request('http://localhost/api/profiling?limit=1&offset=1'));
    const lJson = (await lRes.json()) as { offset: number; rows: unknown[] };
    expect(lJson.offset).toBe(1);
    expect(lJson.rows).toHaveLength(1);
  });
});

async function writeFileExport(store: AuditBotStore): Promise<void> {
  await Bun.write(join(store.outDir, 'slice_breakdowns.csv'), 'a,b\n1,2\n');
}
