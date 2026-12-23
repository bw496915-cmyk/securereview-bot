import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { routeBotMessage } from './audit-handlers.ts';
import { loadAuditBotStore } from './store.ts';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function seedProfileCsvStore() {
  const dir = await mkdtemp(join(tmpdir(), 'profiling-bot-csv-'));
  tempDirs.push(dir);
  await writeFile(
    join(dir, 'player_profiles.csv'),
    [
      'playerId,canonicalKey,playerIds,agents,domains,netUsd,playerNetUsd,legs,riskUsd',
      'TOWN111,TOWN111,TOWN111,AGENT1,gslive;gsbuilder,1250,1250,42,5000',
      'ALPHA2,ALPHA2,ALPHA2,AGENT2,gslive,800,800,20,2000',
    ].join('\n') + '\n',
  );
  await writeFile(
    join(dir, 'slice_breakdowns.csv'),
    [
      'dimension,key,label,scopeDomain,legs,wins,losses,playerNetUsd,settledRiskUsd',
      'market_period,NFL|SPREAD|FULL_GAME,NFL · SPREAD · FULL_GAME,all,30,18,12,450,3000',
      'market_period,NBA|SPREAD|1H,NBA · SPREAD · 1H,all,20,11,9,210,1800',
    ].join('\n') + '\n',
  );
  await writeFile(join(dir, 'profiling_summary.json'), JSON.stringify({ legs: 0, csvOnly: true }));
  return loadAuditBotStore(dir);
}

describe('cross-domain profiling bot commands (CSV fallback, hermetic)', () => {
  test('renders /slices, /profile leaderboards, and CSV detail from fallback tables', async () => {
    const store = await seedProfileCsvStore();

    const slices = routeBotMessage('/slices market_period', store);
    expect(slices.parseMode).toBe('HTML');
    expect(slices.text).toContain('Cross-Domain Slice Analytics');
    expect(slices.text).toContain('NFL');
    expect(slices.replyMarkup?.inline_keyboard.length).toBeGreaterThan(0);

    const leaderboard = routeBotMessage('/profile top', store);
    expect(leaderboard.text).toContain('TOWN111');

    const csvOnly = routeBotMessage('/profile TOWN111', store);
    expect(csvOnly.text).toContain('TOWN111');

    const csvExport = routeBotMessage('/export slice-breakdowns', store);
    expect(csvExport.documents?.[0]?.path ?? '').toContain('slice_breakdowns.csv');
  });
});
