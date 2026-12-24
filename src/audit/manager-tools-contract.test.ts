import { describe, expect, test } from 'bun:test';

import { callAuditTool } from './audit-tools.ts';
import {
  buildManagerToolsContractReport,
  classifyManagerToolsWagerIdLookup,
  classifyManagerToolsWagerIds,
  CONTRACT_VERSION,
  countManagerToolsPermissions,
  evaluateManagerToolsFeatureAccess,
  evaluateManagerToolsPermission,
  extractManagerToolsSessionFields,
  getManagerToolsBetTypeName,
  getManagerToolsChannelContract,
  getManagerToolsWagerStateLabel,
  isManagerToolsManualLineWager,
  MANAGER_TOOLS_AJAX_ACTIONS,
  MANAGER_TOOLS_API_ENDPOINTS,
  MANAGER_TOOLS_BUNDLE_PROVENANCE,
  MANAGER_TOOLS_COMPONENTS,
  MANAGER_TOOLS_CONTRACT_TOPICS,
  MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT,
  MANAGER_TOOLS_FEATURE_GATES,
  MANAGER_TOOLS_GROUP_SLE_FIELDS,
  MANAGER_TOOLS_MARKET_CATEGORIES,
  MANAGER_TOOLS_PERMISSION_KEYS,
  MANAGER_TOOLS_PLAYER_SIGNAL_CONTRACT,
  MANAGER_TOOLS_PROFILE_KINDS,
  MANAGER_TOOLS_ROUTES,
  MANAGER_TOOLS_SESSION_FIELDS,
  MANAGER_TOOLS_SGP_CLASSIFICATION_CONTRACT,
  MANAGER_TOOLS_WAGER_STATE_LIFECYCLE,
  MANAGER_TOOLS_WAGER_TICKER_CONTRACT,
  parseManagerToolsBulkGradingId,
  resolveManagerToolsDomain,
  resolveManagerToolsDomainScope,
} from './manager-tools-contract.ts';

describe('manager-tools channel contract', () => {
  test('maps canonical LinePros channel labels, hosts, flavors and aliases', () => {
    expect(getManagerToolsChannelContract('gslive')).toMatchObject({
      channel: 'LinePros Live',
      host: 'plive.sportswidgets.pro',
      flavor: 'live',
      signinPath: '/api/v3/manager-tools/signin/',
    });
    expect(getManagerToolsChannelContract('gsbuilder')).toMatchObject({
      channel: 'LinePros Props & SGP',
      host: 'ppm.sportswidgets.pro',
      flavor: 'prematch',
      signinPath: '/api/v3/manager-tools/signin/',
    });
    expect(resolveManagerToolsDomain('plive')).toBe('gslive');
    expect(resolveManagerToolsDomain('live')).toBe('gslive');
    expect(resolveManagerToolsDomain('LinePros Live')).toBe('gslive');
    expect(resolveManagerToolsDomain('ppm')).toBe('gsbuilder');
    expect(resolveManagerToolsDomain('prematch')).toBe('gsbuilder');
    expect(resolveManagerToolsDomain('LinePros Props & SGP')).toBe('gsbuilder');
    expect(resolveManagerToolsDomain('https://ppm.sportswidgets.pro/manager-tools/')).toBe(
      'gsbuilder',
    );
    expect(resolveManagerToolsDomain('fantasy402')).toBeNull();
    expect(resolveManagerToolsDomainScope(undefined)).toBe('all');
    expect(resolveManagerToolsDomainScope('plive')).toBe('gslive');
    expect(resolveManagerToolsDomainScope('bad')).toBeNull();
  });
});

describe('manager-tools permission evaluation', () => {
  const permissions = {
    users: { 'find-user': true, 'user-groups': 1, 'fixed-odds-parlays': '1' },
    events: { 'last-bets': true },
    reports: { 'summary-report': {} },
  };

  test('walks nested kebab-case permission objects by splitting on "/"', () => {
    expect(evaluateManagerToolsPermission(permissions, 'users/find-user')).toMatchObject({
      allowed: true,
      reason: 'leaf-granted',
      traversed: ['users', 'find-user'],
    });
    expect(evaluateManagerToolsPermission(permissions, 'users/user-groups').allowed).toBe(true);
    expect(evaluateManagerToolsPermission(permissions, 'users/fixed-odds-parlays').allowed).toBe(
      true,
    );
    expect(evaluateManagerToolsPermission(permissions, 'events/last-bets').allowed).toBe(true);
    expect(evaluateManagerToolsPermission(permissions, 'reports/summary-report').allowed).toBe(
      true,
    );
    expect(evaluateManagerToolsPermission(permissions, 'users/missing')).toMatchObject({
      allowed: false,
      reason: 'missing-or-falsy-segment',
    });
    expect(evaluateManagerToolsPermission(permissions, 'reports/users-report').allowed).toBe(false);
  });

  test('treats null/undefined/empty permissions and empty key as full-access sentinels', () => {
    expect(evaluateManagerToolsPermission(null, 'users/find-user')).toMatchObject({
      allowed: true,
      reason: 'null-permissions-sentinel',
    });
    expect(evaluateManagerToolsPermission(undefined, 'users/find-user').allowed).toBe(true);
    expect(evaluateManagerToolsPermission({}, 'users/find-user')).toMatchObject({
      allowed: true,
      reason: 'empty-permissions-sentinel',
    });
    expect(evaluateManagerToolsPermission(permissions, '')).toMatchObject({
      allowed: true,
      reason: 'empty-key',
    });
    expect(evaluateManagerToolsPermission({ users: false }, 'users/find-user').allowed).toBe(false);
  });

  test('a truthy primitive ancestor grants descendant paths (matches bundle traversal)', () => {
    expect(evaluateManagerToolsPermission({ users: true }, 'users/find-user')).toMatchObject({
      allowed: true,
      reason: 'truthy-ancestor-grants-subpath',
    });
  });

  test('counts nested permission leaves and lists 41 known keys', () => {
    expect(countManagerToolsPermissions(permissions)).toBe(5);
    expect(countManagerToolsPermissions(null)).toBeNull();
    expect(MANAGER_TOOLS_PERMISSION_KEYS).toHaveLength(41);
    expect(MANAGER_TOOLS_PERMISSION_KEYS).toContain('users/find-user');
    expect(MANAGER_TOOLS_PERMISSION_KEYS).toContain('events/last-bets');
  });
});

describe('manager-tools wager/bet ID rules', () => {
  test('Find Player (beta) lookup requires 4-15 digits and splits at INT32_MAX', () => {
    expect(classifyManagerToolsWagerIdLookup('1234')).toMatchObject({
      isLookupCandidate: true,
      exceedsInt32: false,
      queryKeys: ['betGroupId', 'betId'],
    });
    expect(classifyManagerToolsWagerIdLookup(' 2147483647 ')).toMatchObject({
      isLookupCandidate: true,
      exceedsInt32: false,
      queryKeys: ['betGroupId', 'betId'],
    });
    expect(classifyManagerToolsWagerIdLookup('2147483648')).toMatchObject({
      isLookupCandidate: true,
      exceedsInt32: true,
      queryKeys: ['betGroupId'],
    });
    expect(classifyManagerToolsWagerIdLookup('123').isLookupCandidate).toBe(false);
    expect(classifyManagerToolsWagerIdLookup('1234567890123456').isLookupCandidate).toBe(false);
    expect(classifyManagerToolsWagerIdLookup('b1234').isLookupCandidate).toBe(false);
  });

  test('bulk grading parser strips b/g prefix and leading zeros but rejects zero', () => {
    expect(parseManagerToolsBulkGradingId('b00123')).toMatchObject({
      ok: true,
      id: '123',
      prefix: 'b',
      kind: 'betId',
    });
    expect(parseManagerToolsBulkGradingId('G00042')).toMatchObject({
      ok: true,
      id: '42',
      prefix: 'g',
      kind: 'betGroupId',
    });
    expect(parseManagerToolsBulkGradingId('12345678901234567890')).toMatchObject({
      ok: true,
      id: '12345678901234567890',
      prefix: null,
      kind: 'unspecified',
    });
    expect(parseManagerToolsBulkGradingId('0').ok).toBe(false);
    expect(parseManagerToolsBulkGradingId('G000').ok).toBe(false);
    expect(parseManagerToolsBulkGradingId('bet123').ok).toBe(false);
  });
});

describe('manager-tools contract report & session parsing', () => {
  test('extracts session contract fields and summarizes permissions', () => {
    const fields = extractManagerToolsSessionFields({
      partner: 118,
      permissions: { users: { 'find-user': true } },
      lineSetObfuscated: 'abc123',
      marketsFilterBySport: { '1': ['5', '6', 7], bad: 'nope' },
    });
    expect(fields).toEqual({
      partner: '118',
      permissions: { users: { 'find-user': true } },
      lineSetObfuscated: 'abc123',
      marketsFilterBySport: { '1': ['5', '6', '7'] },
    });
    expect(extractManagerToolsSessionFields({ partner: '   ', permissions: [] })).toEqual({});
  });

  test('filters topics/domain and evaluates permissionKey against stored sessions', () => {
    const sessionReport = buildManagerToolsContractReport({
      topic: 'session',
      domain: 'gslive',
    });
    expect(sessionReport.channelsInScope).toEqual(['LinePros Live']);
    expect(sessionReport.session).toBeTruthy();
    expect(sessionReport.headers).toBeUndefined();
    expect((sessionReport.session as { fields: unknown[] }).fields).toHaveLength(
      MANAGER_TOOLS_SESSION_FIELDS.length,
    );

    const permissionReport = buildManagerToolsContractReport({
      topic: 'permissions',
      permissionKey: 'users/find-user',
      storedSessions: {
        gslive: { permissions: { users: { 'find-user': true } } },
        gsbuilder: null,
      },
    });
    const permissions = permissionReport.permissions as {
      keys: string[];
      evaluation: Array<{ domain: string; allowed: boolean | null; reason: string }>;
    };
    expect(permissions.keys).toHaveLength(41);
    expect(permissions.evaluation[0]).toMatchObject({ domain: 'gslive', allowed: true });
    expect(permissions.evaluation[1]).toMatchObject({
      domain: 'gsbuilder',
      allowed: null,
      reason: 'no-stored-session',
    });
  });

  test('includes API versioning corrections, wagerId classification and provenance', () => {
    const report = buildManagerToolsContractReport({
      topic: 'all',
      wagerId: '2147483648',
    });
    expect(report.version).toBe(CONTRACT_VERSION);
    const idLookup = report.idLookup as {
      wagerId: { isLookupCandidate: boolean; queryKeys: string[] };
    };
    expect(idLookup.wagerId).toMatchObject({
      isLookupCandidate: true,
      queryKeys: ['betGroupId'],
    });
    const versioning = report.versioning as { corrections: string[] };
    expect(versioning.corrections.join(' ')).toContain('not long-polling');
    const provenance = report.provenance as typeof MANAGER_TOOLS_BUNDLE_PROVENANCE;
    expect(provenance.latestRevision.entry).toBe('index-Cq04sl2S.js');
    expect(provenance.latestRevision.sameBuildOnBothHosts).toBe(true);
  });

  test('is callable through callAuditTool as manager_tools_contract', async () => {
    const result = (await callAuditTool(
      'manager_tools_contract',
      { topic: 'id_lookup', domain: 'ppm', wagerId: '1234' },
      { store: {} as never, mcpEnv: {} },
    )) as Record<string, unknown>;
    expect(result.domain).toBe('gsbuilder');
    expect(result.channelsInScope).toEqual(['LinePros Props & SGP']);
    expect(result.idLookup).toBeTruthy();
    expect(result.headers).toBeUndefined();
  });
});

describe('manager-tools feature gates, inventory & batch helpers', () => {
  test('maps admin capability presets to nested permissions', () => {
    expect(MANAGER_TOOLS_FEATURE_GATES.length).toBeGreaterThanOrEqual(30);
    const access = evaluateManagerToolsFeatureAccess({
      users: { 'find-user': true },
      events: { 'last-bets': 1 },
      reports: { 'summary-report': '1' },
    });
    expect(access.find_player).toBe(true);
    expect(access.last_bets).toBe(true);
    expect(access.summary_report).toBe(true);
    expect(access.live_events).toBe(false);
    expect(access.ticket_writer).toBe(false);
    expect(evaluateManagerToolsFeatureAccess({}).find_player).toBe(true);
  });

  test('classifies batches of wager IDs with digit-length and INT32 distribution', () => {
    const batch = classifyManagerToolsWagerIds([
      '1234',
      '2147483648',
      '123',
      '1234567890123456',
      'b00123',
    ]);
    expect(batch.summary).toMatchObject({
      total: 5,
      lookupCandidates: 2,
      nonCandidates: 3,
      groupOnly: 1,
      betOrGroup: 1,
      candidateDigitLengthCounts: { '4': 1, '10': 1 },
    });
    expect(batch.items[1]).toMatchObject({ exceedsInt32: true, queryKeys: ['betGroupId'] });
  });

  test('exposes route matrix, component inventory and static API inventory', () => {
    expect(MANAGER_TOOLS_ROUTES).toHaveLength(39);
    expect(MANAGER_TOOLS_COMPONENTS).toHaveLength(21);
    expect(MANAGER_TOOLS_COMPONENTS.reduce((n, c) => n + c.modules.length, 0)).toBe(57);
    const beta = MANAGER_TOOLS_ROUTES.find((r) => r.route === 'users/find-beta');
    expect(beta).toMatchObject({
      permissionKeys: ['users/find-user'],
      conditionalFlags: ['i'],
    });
    const activity = MANAGER_TOOLS_ROUTES.find((r) => r.route === 'logs/activity');
    expect(activity?.conditionalFlags).toEqual(['n']);
    const liveEvents = MANAGER_TOOLS_COMPONENTS.find((c) => c.name === 'liveEvents');
    expect(liveEvents?.actions).toHaveLength(16);
    expect(MANAGER_TOOLS_API_ENDPOINTS).toContain('/manager-tools/ajax.php');
    expect(MANAGER_TOOLS_AJAX_ACTIONS).toContain('getBetReport');
    expect(MANAGER_TOOLS_CONTRACT_TOPICS).toContain('routes');
    expect(MANAGER_TOOLS_CONTRACT_TOPICS).toContain('inventory');
  });

  test('reports routes/components/inventory topics, batch permissions and featureAccess', async () => {
    const routesReport = buildManagerToolsContractReport({ topic: 'routes' });
    expect((routesReport.routes as { count: number }).count).toBe(39);
    expect(routesReport.components).toBeUndefined();

    const componentsReport = buildManagerToolsContractReport({ topic: 'components' });
    expect(componentsReport.components).toMatchObject({ count: 21, moduleCount: 57 });

    const inventoryReport = buildManagerToolsContractReport({ topic: 'inventory' });
    const inventory = inventoryReport.inventory as {
      apiEndpoints: string[];
      ajaxActions: string[];
      featureGateCount: number;
    };
    expect(inventory.apiEndpoints).toContain('/manager-tools/ajax.php');
    expect(inventory.ajaxActions).toContain('changeBetResult');
    expect(inventory.featureGateCount).toBe(MANAGER_TOOLS_FEATURE_GATES.length);

    const permsReport = buildManagerToolsContractReport({
      topic: 'permissions',
      permissionKeys: ['users/find-user', 'events/last-bets'],
      storedSessions: {
        gslive: {
          permissions: { users: { 'find-user': true }, events: { 'last-bets': '1' } },
        },
        gsbuilder: null,
      },
    });
    const permissions = permsReport.permissions as {
      permissionKeysEvaluation: Array<{ domain: string; key: string; allowed: boolean | null }>;
      featureAccess: Array<{
        domain: string;
        available: boolean;
        features: Record<string, boolean> | null;
      }>;
    };
    const keyEvals = permissions.permissionKeysEvaluation;
    expect(keyEvals).toHaveLength(4);
    expect(
      keyEvals.find((e) => e.domain === 'gslive' && e.key === 'users/find-user'),
    ).toMatchObject({ allowed: true });
    expect(
      keyEvals.find((e) => e.domain === 'gslive' && e.key === 'events/last-bets'),
    ).toMatchObject({ allowed: true });
    expect(
      keyEvals.find((e) => e.domain === 'gsbuilder' && e.key === 'users/find-user'),
    ).toMatchObject({ allowed: null });
    expect(permissions.featureAccess[0]).toMatchObject({ domain: 'gslive', available: true });
    expect(permissions.featureAccess[0]?.features?.find_player).toBe(true);
    expect(permissions.featureAccess[0]?.features?.live_events).toBe(false);
    expect(permissions.featureAccess[1]).toMatchObject({
      domain: 'gsbuilder',
      available: false,
      features: null,
    });

    const result = (await callAuditTool(
      'manager_tools_contract',
      { topic: 'id_lookup', wagerIds: ['1234', '2147483648', 'bad'] },
      { store: {} as never, mcpEnv: {} },
    )) as { idLookup: { wagerIds: { summary: { total: number; groupOnly: number } } } };
    expect(result.idLookup.wagerIds.summary).toMatchObject({ total: 3, groupOnly: 1 });
  });
});

describe('manager-tools player signal contract', () => {
  test('exposes player signal semantics topic and corrections', async () => {
    expect(MANAGER_TOOLS_CONTRACT_TOPICS).toContain('player_signals');
    expect(MANAGER_TOOLS_PLAYER_SIGNAL_CONTRACT.length).toBeGreaterThanOrEqual(10);
    const signals = MANAGER_TOOLS_PLAYER_SIGNAL_CONTRACT.map((s) => s.signal);
    expect(signals).toContain('fVal / fVal_new');
    expect(signals).toContain('ev / evRisk');
    expect(signals).toContain('marketStyleId');
    expect(signals).toContain('behavior');
    expect(signals).toContain('platform-rollup.ts');

    const report = buildManagerToolsContractReport({ topic: 'player_signals' });
    const playerSignals = report.playerSignals as {
      signals: unknown[];
      corrections: string[];
    };
    expect(playerSignals.signals).toHaveLength(MANAGER_TOOLS_PLAYER_SIGNAL_CONTRACT.length);
    expect(playerSignals.corrections.join(' ')).toContain('wager-server');
    expect(playerSignals.corrections.join(' ')).toContain('marketStyleId');

    const result = (await callAuditTool(
      'manager_tools_contract',
      { topic: 'player_signals' },
      { store: {} as never, mcpEnv: {} },
    )) as { playerSignals?: { signals: unknown[] } };
    expect(result.playerSignals?.signals).toHaveLength(MANAGER_TOOLS_PLAYER_SIGNAL_CONTRACT.length);
  });
});

describe('manager-tools wager type, Group SLE and SGP contract', () => {
  test('maps bet types, wager states, SLE limits and SGP evidence fields', () => {
    expect(getManagerToolsBetTypeName('0')).toBe('straight');
    expect(getManagerToolsBetTypeName('1')).toBe('parlay');
    expect(getManagerToolsBetTypeName(2)).toBe('teaser');
    expect(getManagerToolsBetTypeName('weird')).toBe('straight');

    expect(MANAGER_TOOLS_WAGER_STATE_LIFECYCLE).toHaveLength(5);
    expect(getManagerToolsWagerStateLabel(-1)).toBe('reject');
    expect(getManagerToolsWagerStateLabel(3)).toBe('cashout');
    expect(getManagerToolsWagerStateLabel(99)).toBe('unknown');

    const sleFields = MANAGER_TOOLS_GROUP_SLE_FIELDS.map((row) => row.field);
    expect(new Set(sleFields).size).toBe(sleFields.length);
    expect(sleFields).toContain('enableParlays');
    expect(sleFields).toContain('blockBetBuilder');
    expect(sleFields).toContain('sgpLiveBetMaxParlay');
    expect(sleFields).toContain('maxSpreadTotalParlayRatio');
    expect(sleFields).toContain('liveBetMaxStraight');

    expect(MANAGER_TOOLS_PROFILE_KINDS.map((p) => p.kind)).toEqual([
      'agent',
      'custom',
      'line-type',
      'player',
    ]);
    expect(MANAGER_TOOLS_PROFILE_KINDS.map((p) => p.label)).toEqual([
      'Agent',
      'Custom',
      'Line Type',
      'Player',
    ]);
    expect(MANAGER_TOOLS_MARKET_CATEGORIES).toContain('Main Lines');
    expect(MANAGER_TOOLS_MARKET_CATEGORIES).toContain('Same Game Parlay');
    expect(MANAGER_TOOLS_SGP_CLASSIFICATION_CONTRACT.sameProduct).toBe(true);
    expect(MANAGER_TOOLS_SGP_CLASSIFICATION_CONTRACT.caution).toContain(
      'no literal marketTemplateId field',
    );

    const customerSignals = MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT.map((row) => row.signal);
    expect(customerSignals).toContain('Group SLE explicit limit fields');
    expect(customerSignals).toContain('SGP / BetBuilder classification');

    const cmReport = buildManagerToolsContractReport({ topic: 'customer_management' }) as {
      customerManagement?: {
        profileKinds?: unknown[];
        marketCategories?: readonly string[];
        betTypeNames?: Record<number, string>;
        wagerStateLifecycle?: unknown[];
        groupSleFields?: unknown[];
        sgpClassification?: { sameProduct: boolean };
        wagerTicker?: { manualLineWagerType: number; columns: readonly string[] };
      };
    };
    expect(cmReport.customerManagement?.profileKinds).toHaveLength(4);
    expect(cmReport.customerManagement?.marketCategories).toHaveLength(8);
    expect(cmReport.customerManagement?.betTypeNames).toEqual({
      0: 'straight',
      1: 'parlay',
      2: 'teaser',
    });
    expect(cmReport.customerManagement?.wagerStateLifecycle).toHaveLength(5);
    expect(cmReport.customerManagement?.groupSleFields).toHaveLength(
      MANAGER_TOOLS_GROUP_SLE_FIELDS.length,
    );
    expect(cmReport.customerManagement?.sgpClassification?.sameProduct).toBe(true);
    expect(cmReport.customerManagement?.wagerTicker?.manualLineWagerType).toBe(1155);
    expect(cmReport.customerManagement?.wagerTicker?.columns).toHaveLength(19);
  });

  test('encodes verified wager ticker contract and checkForManualLine helper', () => {
    expect(MANAGER_TOOLS_WAGER_TICKER_CONTRACT.columns).toHaveLength(19);
    expect(MANAGER_TOOLS_WAGER_TICKER_CONTRACT.manualLineWagerType).toBe(1155);
    const caveats = MANAGER_TOOLS_WAGER_TICKER_CONTRACT.consoleCaveats.join(' ');
    expect(caveats).toContain('tickerController');
    expect(caveats).toContain('misc.startTime');

    expect(isManagerToolsManualLineWager({ hasManualLine: true })).toBe(true);
    expect(isManagerToolsManualLineWager({ hasManualLine: 1 })).toBe(true);
    expect(isManagerToolsManualLineWager({ hasManualLine: '1' })).toBe(true);
    expect(isManagerToolsManualLineWager({ wagertype: 1155 })).toBe(true);
    expect(isManagerToolsManualLineWager({ wagertype: '1155' })).toBe(true);
    expect(isManagerToolsManualLineWager({ wagerType: 1155 })).toBe(true);
    expect(
      isManagerToolsManualLineWager(
        { hasManualLine: true, isSynthetic: true },
        { excludeSynthetic: true },
      ),
    ).toBe(false);
    expect(isManagerToolsManualLineWager({ hasManualLine: false, wagertype: 100 })).toBe(false);
    expect(isManagerToolsManualLineWager(null)).toBe(false);
  });
});

describe('manager-tools customer management & SLE contract', () => {
  test('exposes customer_management topic, profile kinds and SLE corrections', async () => {
    expect(MANAGER_TOOLS_CONTRACT_TOPICS).toContain('customer_management');
    expect(MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT.length).toBeGreaterThanOrEqual(10);
    const signals = MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT.map((s) => s.signal);
    expect(signals).toContain('Profile kinds');
    expect(signals).toContain('group-sle-controller / groupSle');
    expect(signals).toContain('eventCoefficients / rfc6902 SGP updates');
    expect(signals).toContain('lp-data-service EVENT_COEFFICIENTS / lineset / flavor');
    expect(signals).toContain('vigViewer & SGP overround');
    expect(signals).toContain('usersList partnerUserId');
    expect(signals).toContain('shared snippet code reference');

    const report = buildManagerToolsContractReport({ topic: 'customer_management' });
    const customer = report.customerManagement as {
      entries: unknown[];
      corrections: string[];
    };
    expect(customer.entries).toHaveLength(MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT.length);
    const corrections = customer.corrections.join(' ');
    expect(corrections).toContain('agent | custom | line-type | player');
    expect(corrections).toContain('Special Limit Entries');
    expect(corrections).toContain('blockEventBeforeStartTime');
    expect(corrections).toContain('EVENT_COEFFICIENTS');
    expect(corrections).toContain('vigViewer');

    const result = (await callAuditTool(
      'manager_tools_contract',
      { topic: 'customer_management' },
      { store: {} as never, mcpEnv: {} },
    )) as { customerManagement?: { entries: unknown[] } };
    expect(result.customerManagement?.entries).toHaveLength(
      MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT.length,
    );
  });
});
