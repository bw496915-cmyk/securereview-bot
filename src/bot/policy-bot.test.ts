import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runTelegramCommand } from '../audit/audit-tools.ts';
import { BOT_COMMANDS, routeBotCallback, routeBotMessage } from './audit-handlers.ts';
import { type AuditBotStore, loadAuditBotStore } from './store.ts';
import { createMiniAppFetchHandler } from './webapp.ts';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function seedStore(): Promise<AuditBotStore> {
  const dir = await mkdtemp(join(tmpdir(), 'policy-bot-test-'));
  tempDirs.push(dir);
  const store = await loadAuditBotStore(dir);
  store.customerAuditRows = [
    { customerId: 'C65', auditScore: '65', tier: 'high', agent: 'AG1', priorityRank: '1' },
    { customerId: 'C42', auditScore: '42', tier: 'medium', agent: 'AG1', priorityRank: '2' },
    { customerId: 'C22', auditScore: '22', tier: 'watch', agent: 'AG2', priorityRank: '3' },
    { customerId: 'C12', auditScore: '12', tier: 'watch', agent: 'AG2', priorityRank: '4' },
    { customerId: 'C05', auditScore: '5', tier: 'none', agent: 'AG3', priorityRank: '5' },
  ];
  return store;
}

describe('/policy bot command and policy-aware /customers & API', () => {
  test('/policy renders presets, comparisons, custom overrides, and safe error cards', async () => {
    const store = await seedStore();
    expect(BOT_COMMANDS.some((c) => c.command === 'policy')).toBe(true);

    const overview = routeBotMessage('/policy', store);
    expect(overview.text).toContain('Audit Policy');
    expect(overview.text.toLowerCase()).toContain('balanced');

    const cons = routeBotMessage('/policy conservative', store);
    expect(cons.text).toContain('60');
    expect(cons.text).toContain('change triage tier');

    const cmp = routeBotMessage('/policy compare', store);
    expect(cmp.text).toContain('<pre>');
    expect(cmp.text).toContain('Preset');

    // Inline buttons route cleanly through callbacks
    const buttons = (overview.replyMarkup?.inline_keyboard ?? []).flat();
    for (const b of buttons) {
      const cb = routeBotCallback(b.callback_data!, store);
      expect(cb.text).toBeTruthy();
      expect(cb.text).not.toContain('Policy input error');
    }

    expect(routeBotMessage('/policy bogusname', store).text).toContain('Policy input error');
    expect(routeBotMessage('/policy high=20', store).text).toContain('high &gt; medium &gt; watch');
  });

  test('/customers policy= filters by recomputed policy tiers', async () => {
    const store = await seedStore();
    const consHigh = routeBotMessage('/customers high policy=conservative', store);
    expect(consHigh.text).toContain('Policy conservative');
    expect(consHigh.text).toContain('C65');
    expect(consHigh.text).not.toContain('C42');

    const agHigh = routeBotMessage('/customers high policy=aggressive', store);
    expect(agHigh.text).toContain('C42');
    expect(agHigh.text).toContain('C65');

    const justPolicy = routeBotMessage('/customers policy=aggressive', store);
    expect(justPolicy.text).toContain('customers shift tier');
    expect(routeBotMessage('/customers policy=nope', store).text).toContain(
      'Unknown policy preset',
    );
  });

  test('MCP telegram_command allows /policy and HTTP exposes policy customers & manifest', async () => {
    const store = await seedStore();
    const viaMcp = await runTelegramCommand(
      store,
      { command: '/policy aggressive' },
      routeBotMessage,
    );
    expect(viaMcp.plainText).toContain('Audit Policy');

    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });

    const res = await handler(
      new Request('http://localhost/api/customers?policyProfile=aggressive&tier=high'),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      totalMatched: number;
      policy: { tierCutoffs: { high: number } };
      rows: Array<{ customerId: string; baselineTier: string; policyTier: string }>;
    };
    expect(body.totalMatched).toBe(2);
    expect(body.policy.tierCutoffs.high).toBe(40);
    expect(body.rows.every((r) => r.policyTier === 'high')).toBe(true);
    expect(body.rows.some((r) => r.customerId === 'C42' && r.baselineTier === 'medium')).toBe(true);

    expect(
      (await handler(new Request('http://localhost/api/customers?policyProfile=bogus'))).status,
    ).toBe(400);

    const page = (await (
      await handler(new Request('http://localhost/api/customers?limit=2&offset=1'))
    ).json()) as { rows: unknown[]; offset: number };
    expect(page.offset).toBe(1);
    expect(page.rows).toHaveLength(2);

    const manifestRes = await handler(new Request('http://localhost/manifest.webmanifest'));
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as { icons: Array<{ src: string }> };
    expect(manifest.icons).toHaveLength(2);
    const html = await (await handler(new Request('http://localhost/'))).text();
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest">');
  });
});
