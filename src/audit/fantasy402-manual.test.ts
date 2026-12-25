import { describe, expect, test } from 'bun:test';

import {
  buildFantasy402ManualSummary,
  FANTASY402_MANUAL_METADATA,
  FANTASY402_PRODUCT_SURFACES,
  FANTASY402_RISK_PITFALLS,
  FANTASY402_RULE_REMEDIATION_MAP,
  getFantasy402PitfallsForRemediations,
  getFantasy402RemediationForRules,
} from './fantasy402-manual.ts';

describe('Fantasy402 Agent Manual v43.0.27 reference contract', () => {
  test('pins canonical manual metadata and product limit isolation', () => {
    expect(FANTASY402_MANUAL_METADATA).toEqual({
      softwareVersion: '43.0.27',
      copyrightYear: 2026,
      pageCount: 40,
      sectionCount: 27,
      manualUrl: 'https://fantasy402.com/doc/manual-agent.pdf',
      faqUrl: 'https://fantasy402.com/doc/FAQ.pdf',
      managerUrl: 'https://fantasy402.com/manager.html',
    });

    const sportsbookCovered = FANTASY402_PRODUCT_SURFACES.filter(
      (s) => s.coveredBySportsbookLimits,
    ).map((s) => s.id);
    expect(sportsbookCovered).toEqual(['sportsbook']);

    const dynamicLive = FANTASY402_PRODUCT_SURFACES.find((s) => s.id === 'dynamic_live');
    const betBuilder = FANTASY402_PRODUCT_SURFACES.find((s) => s.id === 'betbuilder_extprops');
    expect(dynamicLive?.auditDomain).toBe('gslive');
    expect(dynamicLive?.coveredBySportsbookLimits).toBe(false);
    expect(betBuilder?.auditDomain).toBe('gsbuilder');
    expect(betBuilder?.coveredBySportsbookLimits).toBe(false);
  });

  test('every remediation pitfallId resolves to a documented risk pitfall', () => {
    const knownPitfalls = new Set(FANTASY402_RISK_PITFALLS.map((p) => p.id));
    for (const remediation of FANTASY402_RULE_REMEDIATION_MAP) {
      expect(remediation.pitfallIds.length).toBeGreaterThan(0);
      for (const pitfallId of remediation.pitfallIds) {
        expect(knownPitfalls.has(pitfallId)).toBe(true);
      }
    }
  });

  test('resolves and deduplicates remediation playbooks and ignores unknown rules', () => {
    const deduped = getFantasy402RemediationForRules([
      'clone_bet',
      'f402_clone_or_replay',
      'BATCH_REPLAY',
      '',
      'not_a_real_rule',
    ]);
    expect(deduped.map((r) => r.id)).toEqual(['bot_steam_and_replay_controls']);

    const multi = getFantasy402RemediationForRules(['closing_line_sharp', 'ring_cluster_member']);
    expect(multi.map((r) => r.id)).toEqual(['sharp_clv_shading_and_circles', 'ring_and_ip_audit']);
    expect(getFantasy402RemediationForRules(['unknown_rule', '   '])).toEqual([]);

    const oppositeAliases = getFantasy402RemediationForRules([
      'opposite_sides_across_customers',
      'opposite_sides_same_customer',
      'opposite_sides',
    ]);
    expect(oppositeAliases.map((r) => r.id)).toEqual(['exposure_and_wheeling_caps']);

    const pitfalls = getFantasy402PitfallsForRemediations(
      getFantasy402RemediationForRules(['cross_domain_unthrottled', 'clone_bet']),
    );
    expect(pitfalls.map((p) => p.id)).toEqual([
      'sportsbook_limits_skip_third_party',
      'dynamic_live_volume_and_ungraded_defaults',
      'hide_lines_graphical_only',
    ]);
  });

  test('buildFantasy402ManualSummary reports exact uningested report gaps', () => {
    const summary = buildFantasy402ManualSummary();
    expect(summary.softwareVersion).toBe('43.0.27');
    expect(summary.manualUrl).toBe('https://fantasy402.com/doc/manual-agent.pdf');
    expect(summary.uningestedReports).toEqual([
      'agent_performance',
      'closing_line_analysis',
      'deleted_wagers',
      'account_system_flags',
    ]);
    expect(summary.partialReports).toEqual(['ip_tracker']);
    expect(summary.separateLimitProducts).toContain('dynamic_live');
    expect(summary.separateLimitProducts).toContain('betbuilder_extprops');
    expect(summary.separateLimitProducts).toContain('prop_plus');
    expect(summary.separateLimitProducts).not.toContain('sportsbook');
  });
});
