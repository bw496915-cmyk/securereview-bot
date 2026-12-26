import { describe, expect, test } from 'bun:test';

import {
  auditFantasy402AccountPosture,
  buildFantasy402ManualSummary,
  FANTASY402_ACCESS_PORTALS,
  FANTASY402_MANUAL_METADATA,
  FANTASY402_PRODUCT_SURFACES,
  FANTASY402_RISK_PITFALLS,
  FANTASY402_RULE_REMEDIATION_MAP,
  getFantasy402PitfallsForRemediations,
  getFantasy402RemediationForRules,
  resolveFantasy402AccessPortal,
  resolveFantasy402AccessPortalWithScheme,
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
      loginUrl: 'https://fantasy402.com',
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

  test('classifies Fantasy402 login hosts and flags the unverified alternate', () => {
    expect(FANTASY402_ACCESS_PORTALS.map((p) => [p.id, p.classification])).toEqual([
      ['fantasy402-com', 'canonical'],
      ['fantasy402-net', 'unverified_alternate'],
    ]);
    expect(resolveFantasy402AccessPortal('fantasy402.com')?.id).toBe('fantasy402-com');
    expect(resolveFantasy402AccessPortal('https://WWW.Fantasy402.com/login?x=1')?.id).toBe(
      'fantasy402-com',
    );
    expect(resolveFantasy402AccessPortal('fantasy402.net:443')?.id).toBe('fantasy402-net');
    expect(
      resolveFantasy402AccessPortal(' https://www.fantasy402.net./login ')?.classification,
    ).toBe('unverified_alternate');
    expect(resolveFantasy402AccessPortal('https://fantasy402.com.evil.example/login')).toBeNull();
    expect(resolveFantasy402AccessPortal('https://fantasy402.com@evil.example')).toBeNull();
    expect(resolveFantasy402AccessPortal('')).toBeNull();
    expect(resolveFantasy402AccessPortal('not a host')).toBeNull();
  });

  test('classifies host identity separately from scheme and always emits https login URLs', () => {
    expect(FANTASY402_ACCESS_PORTALS.every((p) => p.loginUrl.startsWith('https://'))).toBe(true);
    expect(
      FANTASY402_ACCESS_PORTALS.every((p) =>
        p.loginUrls.every((url) => url.startsWith('https://')),
      ),
    ).toBe(true);

    const httpCanonical = resolveFantasy402AccessPortalWithScheme('http://fantasy402.com');
    expect(httpCanonical).toMatchObject({
      inputScheme: 'http',
      isCleartext: true,
      loginUrl: 'https://fantasy402.com',
    });
    expect(httpCanonical?.portal.id).toBe('fantasy402-com');

    const httpWww = resolveFantasy402AccessPortalWithScheme('http://www.fantasy402.com');
    expect(httpWww?.portal.id).toBe('fantasy402-com');
    expect(httpWww?.loginUrl).toBe('https://fantasy402.com');

    const httpAlternate = resolveFantasy402AccessPortalWithScheme('http://fantasy402.net');
    expect(httpAlternate?.portal.classification).toBe('unverified_alternate');
    expect(httpAlternate?.inputScheme).toBe('http');
    expect(httpAlternate?.isCleartext).toBe(true);
    expect(httpAlternate?.loginUrl).toBe('https://fantasy402.net');

    const bare = resolveFantasy402AccessPortalWithScheme('fantasy402.com');
    expect(bare).toMatchObject({
      inputScheme: 'implicit',
      isCleartext: false,
      loginUrl: 'https://fantasy402.com',
    });

    const protocolRelative = resolveFantasy402AccessPortalWithScheme('//fantasy402.com');
    expect(protocolRelative).toMatchObject({
      inputScheme: 'protocol-relative',
      isCleartext: false,
      loginUrl: 'https://fantasy402.com',
    });

    const upperScheme = resolveFantasy402AccessPortalWithScheme('HTTP://FANTASY402.COM');
    expect(upperScheme?.portal.id).toBe('fantasy402-com');
    expect(upperScheme?.inputScheme).toBe('http');
    expect(upperScheme?.isCleartext).toBe(true);
    expect(upperScheme?.loginUrl).toBe('https://fantasy402.com');

    const port80 = resolveFantasy402AccessPortalWithScheme('http://fantasy402.com:80');
    expect(port80?.portal.id).toBe('fantasy402-com');
    expect(port80?.inputScheme).toBe('http');
    expect(port80?.loginUrl).toBe('https://fantasy402.com');

    const port443 = resolveFantasy402AccessPortalWithScheme('https://fantasy402.com:443');
    expect(port443?.inputScheme).toBe('https');
    expect(port443?.isCleartext).toBe(false);
    expect(port443?.loginUrl).toBe('https://fantasy402.com');

    for (const rejected of [
      'ftp://fantasy402.com',
      'javascript:alert(1)',
      'javascript://fantasy402.com',
      'data:text/html,fantasy402.com',
      'blob:https://fantasy402.com/abc',
      'blob://fantasy402.com/x',
      'file:///etc/passwd',
      'file://fantasy402.com/x',
      'hxxp://fantasy402.com',
      '12://fantasy402.com',
      'ht~tp://fantasy402.com',
      'java\tscript://fantasy402.com',
      'http://fantasy402.com@evil.example',
      'mailto:foo@fantasy402.com',
      'not a host',
    ]) {
      expect(resolveFantasy402AccessPortalWithScheme(rejected)).toBeNull();
      expect(resolveFantasy402AccessPortal(rejected)).toBeNull();
    }
  });

  test('classifies only the post-@ host and rejects malformed authorities without throwing', () => {
    for (const rejected of [
      'https://fantasy402.com@evil.example',
      'https://evil.example\\@fantasy402.com',
      'https://fantasy402.com:pass@evil.example',
      'https://evil.example#@fantasy402.com',
      'https://fantasy402.com@',
      'https://@',
      'https://',
      'https://?x',
      'https://#x',
      'https://:443',
      'https://fantasy402.com:@evil.example',
    ]) {
      expect(resolveFantasy402AccessPortalWithScheme(rejected)).toBeNull();
      expect(resolveFantasy402AccessPortal(rejected)).toBeNull();
    }
    const withUserinfo = resolveFantasy402AccessPortalWithScheme(
      'https://user:pass@fantasy402.com:443/path?x=1#h',
    );
    expect(withUserinfo?.portal.id).toBe('fantasy402-com');
    expect(withUserinfo?.loginUrl).toBe('https://fantasy402.com');
    expect(resolveFantasy402AccessPortal('https://@fantasy402.com')?.id).toBe('fantasy402-com');
  });

  test('normalizes exact ASCII hosts only and rejects malformed or lookalike forms', () => {
    expect(resolveFantasy402AccessPortal('fantasy402.com.')?.id).toBe('fantasy402-com');
    expect(resolveFantasy402AccessPortal('FANTASY402.COM:443')?.id).toBe('fantasy402-com');

    for (const rejected of [
      'fantasy402.com..',
      'https://fantasy402.com.../path',
      'fantasy402.com:99999',
      'http://fantasy402.com:99999',
      'https://fantasy402.com:99999',
      'fantasy402 .com',
      '\thttps://fantasy402.com',
      'https://fantasy402.com\r\n',
      'fantasy402.com\u00a0',
      'fantasy402\u00a0.com',
      'fantasy402.com\u200b',
      'fantasy\t402.com',
      'fantasy402.com\t',
      'fantasy4O2.com',
      'f\u0430ntasy402.com',
      '\uff46antasy402.com',
      'fantasy402\uff0ecom',
      'fantasy%34%30%32.com',
      'https://fantasy%34%30%32.com/',
      'https://fantasy402%2ecom/',
      'https://xn--fntasy402-8we.com/',
      'fantasy402.com.evil.example',
      'evil-fantasy402.com',
      'fantasy402.co',
      'fantasy402.com.evil',
      'www.fantasy402.com.evil.example',
    ]) {
      expect(resolveFantasy402AccessPortalWithScheme(rejected)).toBeNull();
      expect(resolveFantasy402AccessPortal(rejected)).toBeNull();
    }
  });

  test('keeps unverified_alternate un-upgradeable and never emits http login URLs', () => {
    const netPortal = FANTASY402_ACCESS_PORTALS.find((p) => p.id === 'fantasy402-net');
    expect(netPortal?.classification).toBe('unverified_alternate');
    expect(netPortal?.loginUrl).toBe('https://fantasy402.net');
    expect(netPortal?.evidence).toContain('2026-12-26');
    expect(netPortal?.evidence).toContain('search-result');

    for (const input of [
      'fantasy402.net',
      'http://fantasy402.net',
      'HTTP://FANTASY402.NET:80',
      '//fantasy402.net',
      'https://fantasy402.net.',
      'https://fantasy402.com@fantasy402.net',
      'https://fantasy402.net:443/path?x=1',
    ]) {
      const resolved = resolveFantasy402AccessPortalWithScheme(input);
      expect(resolved?.portal.id).toBe('fantasy402-net');
      expect(resolved?.portal.classification).toBe('unverified_alternate');
      expect(resolved?.loginUrl).toBe('https://fantasy402.net');
      expect(resolved?.loginUrl.startsWith('https://')).toBe(true);
    }
    expect(resolveFantasy402AccessPortalWithScheme('http://fantasy402.net')).toMatchObject({
      inputScheme: 'http',
      isCleartext: true,
      loginUrl: 'https://fantasy402.net',
    });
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
    expect(summary.loginUrl).toBe('https://fantasy402.com');
    expect(summary.accessPortals).toEqual(FANTASY402_ACCESS_PORTALS);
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

  test('maps manual_* export signals cleanly through getFantasy402RemediationForRules', () => {
    const matched = getFantasy402RemediationForRules([
      'manual_live_winner',
      'manual_blocked_steam_probe',
      'manual_clv_sharp',
      'manual_shared_ip_ring',
      'manual_post_start_deletion',
    ]);
    expect(matched.map((r) => r.id)).toEqual([
      'cross_product_limit_isolation',
      'bot_steam_and_replay_controls',
      'sharp_clv_shading_and_circles',
      'ring_and_ip_audit',
    ]);
  });

  test('auditFantasy402AccountPosture flags all v43.0.27 pitfalls and passes clean setups', () => {
    const clean = auditFantasy402AccountPosture({
      sportsbookLimitSet: true,
      dynamicLiveEnabled: true,
      dynamicLiveLimitSet: true,
      betBuilderLimitSet: true,
      hideLinesHours: 12,
      earlyLimitsSet: true,
      dynamicLiveUsesVolume: false,
      dynamicLiveIncludeGraded: true,
      dynamicLiveBlockPreStart: true,
      dynamicLiveBlockHalftime: true,
      reversesEnabled: true,
      reverseLimitRule: 'true',
      globalTeamLimitSet: true,
      applyToWholeGame: true,
      includeAllPeriods: true,
      deleteBetsPermission: 'before_off_time',
      placeLateWagers: false,
      respectCircleLimits: true,
      fullWagerLimitOnAllWagers: false,
    });
    expect(clean).toEqual({ riskLevel: 'ok', findingCount: 0, findings: [] });

    const risky = auditFantasy402AccountPosture({
      sportsbookLimitSet: true,
      dynamicLiveEnabled: true,
      dynamicLiveLimitSet: false,
      betBuilderLimitSet: false,
      hideLinesHours: 24,
      earlyLimitsSet: false,
      dynamicLiveUsesVolume: true,
      dynamicLiveIncludeGraded: false,
      dynamicLiveBlockPreStart: false,
      dynamicLiveBlockHalftime: false,
      reversesEnabled: true,
      reverseLimitRule: 'standard',
      globalTeamLimitSet: true,
      applyToWholeGame: false,
      includeAllPeriods: false,
      deleteBetsPermission: 'anytime',
      placeLateWagers: true,
      respectCircleLimits: false,
      fullWagerLimitOnAllWagers: true,
    });
    expect(risky.riskLevel).toBe('high');
    expect(risky.findingCount).toBe(6);
    expect(risky.findings.map((f) => f.severity)).toEqual([
      'high',
      'high',
      'high',
      'high',
      'medium',
      'medium',
    ]);
    expect(new Set(risky.findings.map((f) => f.pitfallId))).toEqual(
      new Set([
        'sportsbook_limits_skip_third_party',
        'hide_lines_graphical_only',
        'dynamic_live_volume_and_ungraded_defaults',
        'global_team_limit_and_reverse_wheeling',
        'post_off_deletions_and_late_wagers',
      ]),
    );
  });
});
