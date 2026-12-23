import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AuditBotStore, loadAuditBotStore } from '../bot/store.ts';
import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import {
  callAuditTool,
  queryAuditPolicy,
  queryCustomerBase,
  querySliceAnalytics,
  queryWagerIssues,
} from './audit-tools.ts';
import { renderAppIconImage } from './domain-art.ts';
import { AUDIT_POLICIES, resolveAuditPolicy, tierForScore } from './policy.ts';

const tempDirs: string[] = [];
const filtersOf = (r: Record<string, unknown>) => r.filters as Record<string, unknown>;

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function policyStore(): Promise<AuditBotStore> {
  const dir = await mkdtemp(join(tmpdir(), 'audit-policy-test-'));
  tempDirs.push(dir);
  const store = await loadAuditBotStore(dir);
  store.customerAuditRows = [
    {
      customerId: 'C40',
      auditScore: '42',
      tier: 'medium',
      rules: 'cross_domain_flagged',
      agent: 'AG1',
    },
    { customerId: 'C22', auditScore: '22', tier: 'watch', rules: '', agent: 'AG1' },
    { customerId: 'C12', auditScore: '12', tier: 'watch', rules: '', agent: 'AG2' },
    { customerId: 'C65', auditScore: '65', tier: 'high', rules: '', agent: 'AG2' },
  ];
  return store;
}

describe('audit policy presets, precedence, and simulation', () => {
  test('balanced preset matches baseline thresholds and custom overrides are validated', () => {
    const b = AUDIT_POLICIES.balanced;
    expect(tierForScore(50, b.tierCutoffs)).toBe('high');
    expect(tierForScore(25, b.tierCutoffs)).toBe('medium');
    expect(tierForScore(10, b.tierCutoffs)).toBe('watch');
    expect(tierForScore(9, b.tierCutoffs)).toBe('none');
    expect(b.wagerMinSeverity).toBe('low');
    expect(b.sliceMinCount).toBe(5);
    expect(b.winnerMinCount).toBe(0);

    const custom = resolveAuditPolicy('balanced', { tierHigh: 75 });
    expect(custom.id).toBe('custom');
    expect(custom.tierCutoffs.high).toBe(75);
    expect(() => resolveAuditPolicy('balanced', { tierHigh: 20 })).toThrow('high > medium > watch');
    expect(() => resolveAuditPolicy('bogus-profile')).toThrow('Unknown audit policy');
    expect(() => resolveAuditPolicy('balanced', { tierHigh: '80' as unknown as number })).toThrow(
      'tierHigh',
    );
  });

  test('customer_base applies policy cutoffs to tier filters/counts with explicit overrides taking precedence', async () => {
    const store = await policyStore();
    const baseline = queryCustomerBase(store, {});
    expect(baseline.reclassifiedCount).toBe(0);
    expect((baseline.policy as { tierCutoffs: { high: number } }).tierCutoffs.high).toBe(50);

    const aggressive = queryCustomerBase(store, {
      policyProfile: 'aggressive',
      tier: 'high',
      limit: 10,
    });
    // C40 (42) and C65 (65) are >= 40 aggressive high
    expect(aggressive.totalMatched).toBe(2);
    expect(aggressive.reclassifiedCount).toBe(1);
    const policyTiers = (aggressive.customers as Array<{ policyTier: string }>).map(
      (r) => r.policyTier,
    );
    expect(policyTiers.every((t) => t === 'high')).toBe(true);

    // Explicit caller policyOverrides take precedence over preset profile
    const overridden = queryCustomerBase(store, {
      policyProfile: 'aggressive',
      policyOverrides: { tierHigh: 90 },
      tier: 'high',
    });
    expect(overridden.totalMatched).toBe(0);

    // Wager issues and slice minCount policy defaults apply only when omitted
    const wCons = queryWagerIssues(store, { policyProfile: 'conservative' });
    expect(filtersOf(wCons).minSeverity).toBe('medium');
    expect(filtersOf(wCons).minConfidence).toBe(50);
    const wExplicit = queryWagerIssues(store, {
      policyProfile: 'conservative',
      minSeverity: 'low',
      minConfidence: 0,
    });
    expect(filtersOf(wExplicit).minSeverity).toBe('low');
    expect(filtersOf(wExplicit).minConfidence).toBe(0);

    expect(querySliceAnalytics(store, { policyProfile: 'conservative' }).minCount).toBe(10);
    expect(
      querySliceAnalytics(store, { policyProfile: 'conservative', minCount: 1 }).minCount,
    ).toBe(1);
  });

  test('audit_policy tool and /api/policy simulate tier transitions and validate bad profiles', async () => {
    const store = await policyStore();
    const sim = queryAuditPolicy(store, { profile: 'aggressive' }) as {
      simulation: { changedTiers: number; transitions: Record<string, number> };
    };
    expect(sim.simulation.changedTiers).toBe(2); // C40 medium->high, C22 watch->medium
    expect(sim.simulation.transitions['medium->high']).toBe(1);
    expect(sim.simulation.transitions['watch->medium']).toBe(1);
    expect(
      queryAuditPolicy(store, { profile: 'aggressive', simulate: false }).simulation,
    ).toBeNull();

    const dispatched = await callAuditTool('audit_policy', { profile: 'conservative' }, { store });
    expect(dispatched).toBeDefined();
    expect(() => queryAuditPolicy(store, { profile: 'nope' })).toThrow('Unknown audit policy');

    const handler = createMiniAppFetchHandler({
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });
    const okRes = await handler(new Request('http://localhost/api/policy?profile=aggressive'));
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { policy: { tierCutoffs: { high: number } } };
    expect(body.policy.tierCutoffs.high).toBe(40);
    expect((await handler(new Request('http://localhost/api/policy?profile=bogus'))).status).toBe(
      400,
    );
  });

  test('master app icon renders natively and serves public favicon endpoints and HTML links', async () => {
    const icon = await renderAppIconImage({ format: 'png', size: 128 });
    expect((await new Bun.Image(icon.bytes).metadata()).width).toBe(128);
    const store = await policyStore();
    const handler = createMiniAppFetchHandler({
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });
    const res = await handler(new Request('http://localhost/brand/icon.png?size=64'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    const etag = res.headers.get('etag')!;
    expect(
      (
        await handler(
          new Request('http://localhost/brand/icon.png?size=64', {
            headers: { 'if-none-match': etag },
          }),
        )
      ).status,
    ).toBe(304);
    const html = await (await handler(new Request('http://localhost/'))).text();
    expect(html).toContain('rel="icon" type="image/png"');
    expect(html).toContain('/brand/icon.png');
  });
});
