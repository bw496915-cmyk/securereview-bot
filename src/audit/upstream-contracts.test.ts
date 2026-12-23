import { describe, expect, test } from 'bun:test';

import {
  canAccessSystemPlayers,
  normalizeFixedOddsParlay,
  normalizeLiveEventRow,
  normalizeManagerToolsSupplement,
  parseSupplementalConfirmation,
  summarizeUpstreamContractCoverage,
  UPSTREAM_CONTRACT_REGISTRY,
} from './upstream-contracts.ts';

describe('upstream-contracts unified barrel and coverage registry', () => {
  test('re-exports every pure upstream normalizer cleanly without cycles', () => {
    expect(canAccessSystemPlayers({ agentName: null, flavor: 'live' })).toBe(true);
    expect(normalizeFixedOddsParlay({ type: 'teaser', leagues: [] })?.type).toBe('teaser');
    expect(normalizeLiveEventRow({ id: 1, sId: 2, state: 0 })?.state.label).toBe('bettable');
    expect(parseSupplementalConfirmation('{"state":"REJECTED"}').state).toBe('REJECTED');
    expect(normalizeManagerToolsSupplement(null).summary.blockedEndpoints).toBe(0);
  });

  test('tracks exact contract confidence and normalizer coverage totals', () => {
    const summary = summarizeUpstreamContractCoverage();
    expect(summary.total).toBe(UPSTREAM_CONTRACT_REGISTRY.length);
    expect(summary.total).toBe(14);
    expect(summary.withNormalizer).toBe(14);
    expect(summary.byConfidence).toEqual({
      'sample-confirmed': 3,
      'bundle-confirmed': 2,
      '403-agent-blocked': 8,
      'devtools-reported': 1,
    });
  });
});
