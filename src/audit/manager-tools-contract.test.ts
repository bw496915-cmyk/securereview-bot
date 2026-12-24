import { describe, expect, test } from 'bun:test';

import { callAuditTool } from './audit-tools.ts';
import {
  buildManagerToolsContractReport,
  classifyManagerToolsWagerIdLookup,
  CONTRACT_VERSION,
  countManagerToolsPermissions,
  evaluateManagerToolsPermission,
  extractManagerToolsSessionFields,
  getManagerToolsChannelContract,
  MANAGER_TOOLS_BUNDLE_PROVENANCE,
  MANAGER_TOOLS_PERMISSION_KEYS,
  MANAGER_TOOLS_SESSION_FIELDS,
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
