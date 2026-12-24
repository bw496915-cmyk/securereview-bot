import { describe, expect, test } from 'bun:test';

import { callAuditTool } from './audit-tools.ts';
import { LP_DATA_SERVICE_CONTRACT } from './lp-data-service.ts';
import { MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS } from './manager-tools-component-logic.ts';
import {
  buildManagerToolsContractReport,
  classifyManagerToolsTickerWagerSize,
  classifyManagerToolsUnremittableRetryState,
  classifyManagerToolsWagerIdLookup,
  classifyManagerToolsWagerIds,
  CONTRACT_VERSION,
  countManagerToolsPermissions,
  decodeManagerToolsBinaryFigure,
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
  MANAGER_TOOLS_LIVE_EVENTS_CONTRACT,
  MANAGER_TOOLS_MARKET_CATEGORIES,
  MANAGER_TOOLS_PERMISSION_KEYS,
  MANAGER_TOOLS_PLAYER_SIGNAL_CONTRACT,
  MANAGER_TOOLS_PROFILE_KINDS,
  MANAGER_TOOLS_ROUTES,
  MANAGER_TOOLS_SESSION_FIELDS,
  MANAGER_TOOLS_SGP_CLASSIFICATION_CONTRACT,
  MANAGER_TOOLS_UNGRADED_EXOTICS_CONTRACT,
  MANAGER_TOOLS_UNREMITTABLE_CONTRACT,
  MANAGER_TOOLS_UNREMITTABLE_PAUSED_SENTINEL,
  MANAGER_TOOLS_WAGER_STATE_LIFECYCLE,
  MANAGER_TOOLS_WAGER_TICKER_CONTRACT,
  normalizeManagerToolsUnremittableRow,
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
    const tickerSessionField = MANAGER_TOOLS_SESSION_FIELDS.find((f) => f.field === 'tickerUrl');
    expect(tickerSessionField).toMatchObject({ inFrontendBundle: true });
    expect(tickerSessionField?.clientUse).toContain('/subscribe');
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
    expect(
      (componentsReport.components as { logicContracts: unknown[] }).logicContracts,
    ).toHaveLength(MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS.length);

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
    expect(signals).toContain('acceptTime / logTime / delay');
    expect(signals).toContain('supplementalConfirmation.windowEndTime');
    expect(signals).toContain('logDetails / eventResult game clock');
    expect(signals).toContain('tickerConnector / tickerController / rotation');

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
    expect(MANAGER_TOOLS_WAGER_TICKER_CONTRACT.transport).toMatchObject({
      module: 'ticker-connector',
      protocol: 'EventSource',
      urlField: 'signin.tickerUrl',
      withCredentials: true,
    });
    expect(MANAGER_TOOLS_WAGER_TICKER_CONTRACT.storageKey).toBe('manager-tools-ticker');
    expect(MANAGER_TOOLS_WAGER_TICKER_CONTRACT.staleBatchCutoffHours).toBe(4.32);
    expect(MANAGER_TOOLS_WAGER_TICKER_CONTRACT.largeWagerThresholds).toMatchObject({
      largeHouseRisk: 200,
      veryLargeHouseRisk: 500,
    });
    expect(MANAGER_TOOLS_WAGER_TICKER_CONTRACT.burstCounter).toMatchObject({
      module: 'wager-counter',
      classifier: '[rotation, misc.offer_id, side].join(":")',
      maxConcurrentNotifications: 10,
    });

    expect(
      classifyManagerToolsTickerWagerSize({ results: [-250, 100], misc: { xRate: 1 } }),
    ).toEqual({
      houseRisk: 250,
      tier: 'large',
      isLarge: true,
      isVeryLarge: false,
    });
    expect(classifyManagerToolsTickerWagerSize({ results: [-1000], misc: { xRate: 2 } })).toEqual({
      houseRisk: 500,
      tier: 'very_large',
      isLarge: true,
      isVeryLarge: true,
    });
    expect(classifyManagerToolsTickerWagerSize({ results: [-50], misc: { xRate: 1 } })).toEqual({
      houseRisk: 50,
      tier: 'normal',
      isLarge: false,
      isVeryLarge: false,
    });
    expect(classifyManagerToolsTickerWagerSize({ results: [] })).toEqual({
      houseRisk: null,
      tier: 'unknown',
      isLarge: false,
      isVeryLarge: false,
    });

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

  test('maps ungradedExotics endpoints, modal dispatch, and binary figure decoding', () => {
    expect(MANAGER_TOOLS_UNGRADED_EXOTICS_CONTRACT.readOnlyEndpoints).toHaveLength(4);
    expect(MANAGER_TOOLS_UNGRADED_EXOTICS_CONTRACT.readOnlyEndpoints.map((e) => e.path)).toContain(
      '/manager-tools/outcomes/',
    );
    expect(MANAGER_TOOLS_UNGRADED_EXOTICS_CONTRACT.mutatingEndpoints).toHaveLength(7);
    expect(MANAGER_TOOLS_UNGRADED_EXOTICS_CONTRACT.modalDispatchOrder).toHaveLength(5);

    expect(decodeManagerToolsBinaryFigure(0)).toMatchObject({ high: 0, low: 0, sign: 0 });
    expect(decodeManagerToolsBinaryFigure((3 << 16) | 1)).toMatchObject({
      high: 3,
      low: 1,
      sign: 1,
      scaledPlayerPropLine: null,
      contestantId: null,
    });
    expect(decodeManagerToolsBinaryFigure(-((7 << 16) | 10))).toMatchObject({
      high: -7,
      low: -10,
      sign: -1,
    });
    expect(
      decodeManagerToolsBinaryFigure((255 << 16) | 42, { isPlayerProp: true, marketId: 87 }),
    ).toMatchObject({
      scaledPlayerPropLine: 25.5,
      contestantId: 42,
    });
    expect(
      decodeManagerToolsBinaryFigure((255 << 16) | 42, { isPlayerProp: true, marketId: 900 }),
    ).toMatchObject({
      scaledPlayerPropLine: 2.55,
      contestantId: 42,
    });

    const cmReport = buildManagerToolsContractReport({ topic: 'customer_management' }) as {
      customerManagement?: {
        ungradedExotics?: {
          readOnlyEndpoints: readonly unknown[];
          mutatingEndpoints: readonly unknown[];
          modalDispatchOrder: readonly unknown[];
        };
      };
    };
    expect(cmReport.customerManagement?.ungradedExotics?.readOnlyEndpoints).toHaveLength(4);
    expect(cmReport.customerManagement?.ungradedExotics?.mutatingEndpoints).toHaveLength(7);
    expect(cmReport.customerManagement?.ungradedExotics?.modalDispatchOrder).toHaveLength(5);
  });

  test('maps unremittable remittance queue contract, retry states, and row normalizer', () => {
    expect(MANAGER_TOOLS_UNREMITTABLE_CONTRACT.columns).toHaveLength(10);
    expect(MANAGER_TOOLS_UNREMITTABLE_CONTRACT.mutatingEndpoint.actions).toEqual([
      'retry',
      'delete',
      'pause',
    ]);
    const comp = MANAGER_TOOLS_COMPONENTS.find((c) => c.name === 'unremittable');
    expect(comp?.actions).toEqual(['retry', 'delete', 'pause']);

    expect(classifyManagerToolsUnremittableRetryState(1000, 1000)).toBe('queued');
    expect(
      classifyManagerToolsUnremittableRetryState(MANAGER_TOOLS_UNREMITTABLE_PAUSED_SENTINEL, 1000),
    ).toBe('paused');
    expect(classifyManagerToolsUnremittableRetryState(2000, 1000)).toBe('scheduled');
    expect(classifyManagerToolsUnremittableRetryState('invalid', 1000)).toBe('unknown');

    const normalized = normalizeManagerToolsUnremittableRow(
      {
        betId: '987654',
        partnerID: 118,
        retryAfter: MANAGER_TOOLS_UNREMITTABLE_PAUSED_SENTINEL,
        requestsToPartner: 4,
        betDetails: JSON.stringify({
          ticketNumber: 'T-100',
          partnerUserId: 'P1',
          betAmount: 50,
          resultAmount: 95,
          gameStartTime: 1700000000,
        }),
      },
      1000,
    );
    expect(normalized).toMatchObject({
      betId: '987654',
      ticketNumber: 'T-100',
      partnerUserId: 'P1',
      partnerId: '118',
      betAmount: 50,
      resultAmount: 95,
      gameStartTimeSec: 1700000000,
      retryState: 'paused',
      requestsToPartner: 4,
    });

    const malformed = normalizeManagerToolsUnremittableRow(
      {
        betId: '123',
        retryAfter: 500,
        betDetails: '{not-valid-json',
      },
      1000,
    );
    expect(malformed).toMatchObject({
      betId: '123',
      ticketNumber: null,
      retryState: 'queued',
    });

    const cmReport = buildManagerToolsContractReport({ topic: 'customer_management' }) as {
      customerManagement?: { unremittable?: { columns: readonly string[] } };
    };
    expect(cmReport.customerManagement?.unremittable?.columns).toHaveLength(10);
  });

  test('maps liveEvents contract, read-only vs mutating actions, and permissions', () => {
    expect(MANAGER_TOOLS_LIVE_EVENTS_CONTRACT.columns).toHaveLength(18);
    expect(MANAGER_TOOLS_LIVE_EVENTS_CONTRACT.readOnlyActions).toHaveLength(6);
    expect(MANAGER_TOOLS_LIVE_EVENTS_CONTRACT.mutatingActions).toHaveLength(12);
    expect(MANAGER_TOOLS_LIVE_EVENTS_CONTRACT.autoRefreshMs).toBe(30_000);
    expect(MANAGER_TOOLS_LIVE_EVENTS_CONTRACT.permissionKeys).toEqual([
      'events/live-events',
      'events/finished-events',
      'events/finished-events-no-result',
    ]);

    const cmReport = buildManagerToolsContractReport({ topic: 'customer_management' }) as {
      customerManagement?: {
        liveEvents?: {
          readOnlyActions: readonly unknown[];
          mutatingActions: readonly unknown[];
          columns: readonly unknown[];
        };
      };
    };
    expect(cmReport.customerManagement?.liveEvents?.readOnlyActions).toHaveLength(6);
    expect(cmReport.customerManagement?.liveEvents?.mutatingActions).toHaveLength(12);
    expect(cmReport.customerManagement?.liveEvents?.columns).toHaveLength(18);
  });

  test('exposes the typed LP data-service wire contract in customer_management', () => {
    expect(LP_DATA_SERVICE_CONTRACT.endpoints.production).toBe('wss://pandora.ganchrow.com');
    expect(LP_DATA_SERVICE_CONTRACT.roomContracts).toHaveProperty('eventCoefficients');
    expect(LP_DATA_SERVICE_CONTRACT.topicCache.ttlMs).toBe(43_200_000);

    const report = buildManagerToolsContractReport({ topic: 'customer_management' }) as {
      customerManagement?: {
        lpDataService?: typeof LP_DATA_SERVICE_CONTRACT;
        gsLiveCfgPrematch?: { environment: { FLAVOR: string; PARTNER_ID: string } };
      };
    };
    expect(report.customerManagement?.lpDataService?.endpoints).toEqual(
      LP_DATA_SERVICE_CONTRACT.endpoints,
    );
    expect(report.customerManagement?.lpDataService?.roomContracts).toBe(
      LP_DATA_SERVICE_CONTRACT.roomContracts,
    );
    expect(report.customerManagement?.gsLiveCfgPrematch?.environment).toMatchObject({
      FLAVOR: 'prematch',
      PARTNER_ID: '118',
    });
    const lpSignal = MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT.find(
      (entry) => entry.signal === 'lp-data-service EVENT_COEFFICIENTS / lineset / flavor',
    );
    expect(lpSignal?.detail).toContain('socket.onAny');
    expect(lpSignal?.detail).toContain('LpTopicEnvelope');
    expect(lpSignal?.detail).toContain('getCache([room])');
    expect(lpSignal?.detail).toContain('mutates in place');
    expect(lpSignal?.detail).toContain('lastFullHash');
  });

  test('exposes the dedicated lp_data_service topic via report and MCP tool', async () => {
    expect(MANAGER_TOOLS_CONTRACT_TOPICS).toContain('lp_data_service');
    const report = buildManagerToolsContractReport({ topic: 'lp_data_service' }) as {
      lpDataService?: typeof LP_DATA_SERVICE_CONTRACT;
      customerManagement?: unknown;
    };
    expect(report.lpDataService?.gsLiveCfg.source.constantCount).toBe(53);
    expect(report.lpDataService?.gsLiveCfg.partnerPreferences.keyCount).toBe(86);
    expect(report.lpDataService?.socketIgnoredEvents).toContain('connect_error');
    expect(report.customerManagement).toBeUndefined();

    const result = (await callAuditTool(
      'manager_tools_contract',
      { topic: 'lp_data_service' },
      { store: {} as never, mcpEnv: {} },
    )) as { lpDataService?: typeof LP_DATA_SERVICE_CONTRACT };
    expect(result.lpDataService?.roomContracts.eventCoefficients.template).toContain(
      'eventCoefficients.{eventId}',
    );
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
