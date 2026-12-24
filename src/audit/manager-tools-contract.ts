/**
 * Verified static + local contract for the Ganchrow/LinePros Manager Tools admin SPA.
 *
 * Scope:
 *   - `gslive`    = LinePros Live        (`plive.sportswidgets.pro`, `FLAVOR: "live"`)
 *   - `gsbuilder` = LinePros Props & SGP (`ppm.sportswidgets.pro`,   `FLAVOR: "prematch"`)
 *
 * Both channels currently serve the identical manager-tools build. This module is the
 * machine-readable seam between the static bundle audit (`scratch/audits/`) and the MCP
 * tools (`manager_tools_contract`, `manager_tools_session`). Keep it pure (no I/O) so it
 * can be imported by collectors, session storage, bots and MCP handlers alike.
 *
 * Boundary: this file owns the Manager Tools admin SPA session/permission/header/API contract.
 * Core `price-display` fallback market labels live separately in `manager-tools-contracts.ts` (plural).
 */

import type { GanchrowDomainId, GanchrowFlavor } from './ganchrow-flavors.ts';
import { GANCHROW_DOMAINS } from './ganchrow-flavors.ts';

export const CONTRACT_VERSION = 1 as const;

export type ManagerToolsChannelLabel = 'LinePros Live' | 'LinePros Props & SGP';

export interface ManagerToolsChannelContract {
  readonly domain: GanchrowDomainId;
  readonly channel: ManagerToolsChannelLabel;
  readonly product: string;
  readonly host: string;
  readonly origin: string;
  readonly managerToolsUrl: string;
  readonly flavor: GanchrowFlavor;
  readonly signinPath: string;
  readonly aliases: readonly string[];
  readonly brandThemeRule: string;
  readonly supportsSystemPlayers: boolean;
}

export const MANAGER_TOOLS_CHANNEL_ALIASES: Readonly<Record<GanchrowDomainId, readonly string[]>> =
  {
    gslive: [
      'gslive',
      'live',
      'plive',
      'linepros-live',
      'linepros live',
      'plive.sportswidgets.pro',
    ],
    gsbuilder: [
      'gsbuilder',
      'prematch',
      'ppm',
      'props',
      'sgp',
      'props-sgp',
      'linepros-props',
      'linepros props & sgp',
      'ppm.sportswidgets.pro',
    ],
  };

const CHANNEL_LABELS: Readonly<Record<GanchrowDomainId, ManagerToolsChannelLabel>> = {
  gslive: 'LinePros Live',
  gsbuilder: 'LinePros Props & SGP',
};

const CHANNEL_PRODUCTS: Readonly<Record<GanchrowDomainId, string>> = {
  gslive: 'Live betting',
  gsbuilder: 'Props + single-game parlays (SGP)',
};

/** Format a channel label from its domain id. Pairs with `ManagerToolsChannelLabel`. */
export function formatManagerToolsChannelLabel(domain: GanchrowDomainId): ManagerToolsChannelLabel {
  return CHANNEL_LABELS[domain];
}

export function getManagerToolsChannelContract(
  domain: GanchrowDomainId,
): ManagerToolsChannelContract {
  const spec = GANCHROW_DOMAINS[domain];
  return {
    domain,
    channel: formatManagerToolsChannelLabel(domain),
    product: CHANNEL_PRODUCTS[domain],
    host: spec.host,
    origin: spec.origin,
    managerToolsUrl: spec.managerToolsUrl,
    flavor: spec.flavor,
    signinPath: spec.signinPath,
    aliases: MANAGER_TOOLS_CHANNEL_ALIASES[domain],
    brandThemeRule: 'partner <= 120 -> gs theme, else linepros theme (branding switch only)',
    supportsSystemPlayers: spec.supportsSystemPlayers,
  };
}

export const MANAGER_TOOLS_CHANNEL_CONTRACTS: readonly ManagerToolsChannelContract[] = (
  ['gslive', 'gsbuilder'] as const
).map(getManagerToolsChannelContract);

export function resolveManagerToolsDomain(
  input: string | null | undefined,
): GanchrowDomainId | null {
  if (typeof input !== 'string') return null;
  const normalized = input.trim().toLowerCase();
  if (!normalized) return null;
  for (const domain of ['gslive', 'gsbuilder'] as const) {
    if (MANAGER_TOOLS_CHANNEL_ALIASES[domain].includes(normalized)) return domain;
  }
  if (normalized.includes('plive.sportswidgets.pro')) return 'gslive';
  if (normalized.includes('ppm.sportswidgets.pro')) return 'gsbuilder';
  return null;
}

export function resolveManagerToolsDomainScope(
  input: string | null | undefined,
): GanchrowDomainId | 'all' | null {
  if (input === undefined || input === null || !input.trim()) return 'all';
  const normalized = input.trim().toLowerCase();
  if (normalized === 'all' || normalized === '*') return 'all';
  return resolveManagerToolsDomain(normalized);
}

/* ------------------------------------------------------------------------- */
/* Session / signin response contract                                        */
/* ------------------------------------------------------------------------- */

export interface ManagerToolsSessionFieldContract {
  readonly field: string;
  readonly type: string;
  readonly clientUse: string;
  readonly mcpUse: string;
  readonly inFrontendBundle: boolean;
}

export const MANAGER_TOOLS_SESSION_FIELDS: readonly ManagerToolsSessionFieldContract[] = [
  {
    field: 'ganchrowSessionId',
    type: 'string',
    clientUse: 'primary session token; host requestor sends x-gs-session from it',
    mcpUse: 'captured from JSON (or x-gsid response header) and rotated as x-gs-session',
    inFrontendBundle: true,
  },
  {
    field: 'permissions',
    type: 'nested object (kebab-case leaf keys)',
    clientUse: 'isPermittedResource splits a path on "/" and walks the nested object',
    mcpUse:
      'persisted in local session file; evaluated by manager_tools_session action=permissions',
    inFrontendBundle: true,
  },
  {
    field: 'partner',
    type: 'number | string partner id',
    clientUse: 'partner <= 120 selects gs brand theme, else linepros theme',
    mcpUse: 'persisted for partner/branding checks',
    inFrontendBundle: true,
  },
  {
    field: 'FLAVOR / flavor',
    type: '"live" | "prematch"',
    clientUse: 'gates routes/features and LpDataService context flavor',
    mcpUse: 'expects live for gslive/plive and prematch for gsbuilder/ppm',
    inFrontendBundle: true,
  },
  {
    field: 'lineSetObfuscated',
    type: 'string (token)',
    clientUse:
      'lines component reads managerTools.lineSetObfuscated for /live/lines?before=..&store=..',
    mcpUse:
      'persisted locally in session file; never echoed in reports/tool output (boolean presence only)',
    inFrontendBundle: true,
  },
  {
    field: 'marketsFilterBySport',
    type: 'map<sportId, marketId[]>',
    clientUse: 'host manager-tools filterMarketsBySport + main markets metadata split',
    mcpUse: 'persisted locally as normalized string arrays',
    inFrontendBundle: true,
  },
  {
    field: 'tickerUrl',
    type: 'string',
    clientUse: 'not referenced by current bundle assets (ticker component hardcodes links)',
    mcpUse: 'captured by local session sign-in/check parser',
    inFrontendBundle: false,
  },
  {
    field: 'agentName',
    type: 'string',
    clientUse: 'presence gates agent-only features (bot-delay/system-players)',
    mcpUse: 'non-empty value sets accountRole="agent"; otherwise "staff"',
    inFrontendBundle: true,
  },
];

export interface ManagerToolsSessionPayloadFields {
  readonly partner?: string;
  readonly permissions?: Record<string, unknown>;
  readonly lineSetObfuscated?: string;
  readonly marketsFilterBySport?: Record<string, string[]>;
}

/** Extracts the non-secret session-contract fields we persist from a signin/checkSession payload. */
export function extractManagerToolsSessionFields(
  data: Record<string, unknown>,
): ManagerToolsSessionPayloadFields {
  const partner = parseManagerToolsPartner(data.partner ?? data.partnerId);
  const permissions = parseManagerToolsPermissions(data.permissions);
  const lineSetObfuscated = parseManagerToolsNonEmptyString(data.lineSetObfuscated);
  const marketsFilterBySport = parseManagerToolsMarketsFilterBySport(data.marketsFilterBySport);
  return {
    ...(partner ? { partner } : {}),
    ...(permissions ? { permissions } : {}),
    ...(lineSetObfuscated ? { lineSetObfuscated } : {}),
    ...(marketsFilterBySport ? { marketsFilterBySport } : {}),
  };
}

function parseManagerToolsNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function parseManagerToolsPartner(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function parseManagerToolsPermissions(value: unknown): Record<string, unknown> | undefined {
  if (!isPlainObjectRecord(value)) return undefined;
  return { ...value };
}

function parseManagerToolsMarketsFilterBySport(
  value: unknown,
): Record<string, string[]> | undefined {
  if (!isPlainObjectRecord(value)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [sportId, rawMarkets] of Object.entries(value)) {
    if (!Array.isArray(rawMarkets)) continue;
    const markets = rawMarkets
      .map((market) =>
        typeof market === 'string' || typeof market === 'number' ? String(market).trim() : '',
      )
      .filter((market) => market.length > 0);
    if (markets.length > 0) out[sportId] = markets;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface ManagerToolsStoredSessionLike {
  readonly partner?: string;
  readonly permissions?: Record<string, unknown>;
  readonly lineSetObfuscated?: string;
  readonly marketsFilterBySport?: Record<string, string[]>;
  readonly flavor?: string;
  readonly tickerUrl?: string;
  readonly accountRole?: 'agent' | 'staff';
}

export interface ManagerToolsSessionSummary {
  readonly channel: ManagerToolsChannelLabel;
  readonly partner: string | null;
  readonly hasPermissions: boolean;
  readonly permissionCount: number | null;
  readonly hasLineSetObfuscated: boolean;
  readonly marketsFilterBySportSports: number | null;
}

export function summarizeManagerToolsSession(
  domain: GanchrowDomainId,
  session: ManagerToolsStoredSessionLike | null,
): ManagerToolsSessionSummary {
  const permissions = session?.permissions ?? null;
  return {
    channel: formatManagerToolsChannelLabel(domain),
    partner: session?.partner ?? null,
    hasPermissions: permissions !== null,
    permissionCount: countManagerToolsPermissions(permissions),
    hasLineSetObfuscated: Boolean(session?.lineSetObfuscated),
    marketsFilterBySportSports: session?.marketsFilterBySport
      ? Object.keys(session.marketsFilterBySport).length
      : null,
  };
}

/* ------------------------------------------------------------------------- */
/* Headers / auth seams                                                      */
/* ------------------------------------------------------------------------- */

export const MANAGER_TOOLS_HEADER_SEAMS = {
  frontendSpa: {
    transport: 'axios same-origin requests with cookies',
    requestHeaders: ['Accept: application/json, gzip, deflate, br'],
    withCredentials: 'only when request URL starts with http (absolute URLs)',
    xGsidOccurrences: 0,
    xGsSession: null,
  },
  hostRequestor: {
    module: 'JsModules host chunk requestor',
    requestHeaders: ['x-gs-session: window.managerTools.ganchrowSessionId'],
    xGsidOccurrences: 0,
  },
  mcpAndServer: {
    responseHeadersCaptured: ['x-gsid', 'x-gs-session', 'x-pfeed'],
    rotatedHeaders: ['x-gs-session', 'x-pfeed'],
    cookieName: 'GSID',
    rules: [
      'Cookie mode: send Cookie: GSID=... plus rotating x-gs-session and x-pfeed.',
      'Never send x-gsid together with a GSID cookie: live plive.sportswidgets.pro rejects echoed x-gsid with HTTP 401 when the cookie is present.',
      'Header/token mode without cookie: x-gsid may be sent as the session token.',
      'Fallback x-gs-session to ganchrowSessionId (matching JsModules requestor) when no x-gs-session header was observed.',
      'PHP endpoints may return JSON labeled text/html; parse by leading {/[ rather than content-type and treat HTML as expired/login.',
    ],
  },
} as const;

/* ------------------------------------------------------------------------- */
/* Permissions                                                               */
/* ------------------------------------------------------------------------- */

/** Permission path keys observed in the manager-tools bundle (both channels, identical). */
export const MANAGER_TOOLS_PERMISSION_KEYS: readonly string[] = [
  'events',
  'events/circle-templates/apply',
  'events/finished-events',
  'events/finished-events-no-result',
  'events/last-bets',
  'events/lines-history',
  'events/live-events',
  'events/ungraded-exotics',
  'events/unremittable',
  'global/profile-settings/create',
  'line-sets',
  'partner',
  'partner/preference-config',
  'partner/preference-config/create-edit',
  'partner/preference-config/view',
  'partner/protected',
  'partner/protected/view',
  'reports',
  'reports/events-ev-report',
  'reports/events-report',
  'reports/open-bet-report',
  'reports/summary-ev-report',
  'reports/summary-report',
  'reports/users-ev-report',
  'reports/users-report',
  'reports/weekly-players',
  'ticket-writer',
  'tools',
  'tools/lines',
  'tools/ticker',
  'translations',
  'users',
  'users/circle-templates/view',
  'users/featured-bets',
  'users/find-user',
  'users/fixed-odds-parlays',
  'users/fixed-odds-teasers',
  'users/free-bets',
  'users/partner-rating-tranches',
  'users/user-groups',
  'users/users-list',
];

export interface ManagerToolsPermissionEvaluation {
  readonly key: string;
  readonly allowed: boolean;
  readonly reason: string;
  readonly segments: readonly string[];
  readonly traversed: readonly string[];
  readonly leafValueType: string | null;
}

/**
 * Faithful port of the bundle's `isPermittedResource` (`Ja()`):
 *   n(s) { let o = Object.keys(t ?? {}).length ? t : null; if (i(o, s)) return true;
 *          for (let l of s.split("/")) if (typeof o == "object") { if (!r(o,l)) return false; o = o && o[l]; }
 *          else return !!o; return o || typeof o == "object"; }
 *   r(s,o) { return s[o] ? s[o] || typeof s[o] == "object" : false }
 *   i(s,o) { return !o || s === null }
 *
 * Practical semantics:
 *   - empty/absent/null permissions object -> full access sentinel (true)
 *   - empty key -> true
 *   - path expressions split on "/" and walk nested kebab-case permission objects
 *   - any falsy node along the path -> false; a truthy primitive ancestor grants descendants
 */
export function evaluateManagerToolsPermission(
  permissions: unknown,
  key: string,
): ManagerToolsPermissionEvaluation {
  const trimmedKey = key.trim();
  const segments = key ? key.split('/') : [];
  const base = { key, segments, traversed: [] as string[] };

  if (!trimmedKey) {
    return { ...base, allowed: true, reason: 'empty-key', leafValueType: null };
  }
  if (permissions === null || permissions === undefined) {
    return { ...base, allowed: true, reason: 'null-permissions-sentinel', leafValueType: null };
  }
  const rootKeys =
    typeof permissions === 'object' || typeof permissions === 'function'
      ? Object.keys(permissions).length
      : 0;
  if (rootKeys === 0) {
    return { ...base, allowed: true, reason: 'empty-permissions-sentinel', leafValueType: null };
  }
  if (!isPlainObjectRecord(permissions)) {
    return {
      ...base,
      allowed: false,
      reason: 'unsupported-permissions-shape',
      leafValueType: null,
    };
  }

  let current: unknown = permissions;
  const traversed: string[] = [];
  for (const segment of segments) {
    if (typeof current === 'object' && current !== null) {
      const next = (current as Record<string, unknown>)[segment];
      if (!next) {
        return {
          ...base,
          traversed,
          allowed: false,
          reason: 'missing-or-falsy-segment',
          leafValueType: next === null ? 'null' : typeof next,
        };
      }
      current = next;
      traversed.push(segment);
    } else {
      return {
        ...base,
        traversed,
        allowed: Boolean(current),
        reason: current ? 'truthy-ancestor-grants-subpath' : 'falsy-ancestor',
        leafValueType: typeof current,
      };
    }
  }

  const allowed = Boolean(current) || typeof current === 'object';
  return {
    ...base,
    traversed,
    allowed,
    reason: allowed ? 'leaf-granted' : 'leaf-denied',
    leafValueType: current === null ? 'null' : Array.isArray(current) ? 'array' : typeof current,
  };
}

export function countManagerToolsPermissions(permissions: unknown): number | null {
  if (permissions === null || permissions === undefined) return null;
  if (!isPlainObjectRecord(permissions)) return null;
  let count = 0;
  const walk = (node: Record<string, unknown>): void => {
    for (const value of Object.values(node)) {
      if (isPlainObjectRecord(value) && Object.keys(value).length > 0) {
        walk(value);
      } else {
        count += 1;
      }
    }
  };
  walk(permissions);
  return count;
}

/* ------------------------------------------------------------------------- */
/* Wager / bet ID rules                                                      */
/* ------------------------------------------------------------------------- */

export const MANAGER_TOOLS_ID_LOOKUP_REGEX = /^\d{4,15}$/;
export const MANAGER_TOOLS_INT32_MAX = 2_147_483_647;

export interface ManagerToolsWagerIdLookup {
  readonly raw: string;
  readonly trimmed: string;
  readonly isLookupCandidate: boolean;
  readonly exceedsInt32: boolean;
  readonly queryKeys: readonly ('betGroupId' | 'betId')[];
  readonly note: string;
}

/**
 * Find Player (beta) numeric lookup contract:
 *   - only trimmed input matching /^\d{4,15}$/ triggers the wager/bet ID path
 *   - Number(id) > 2147483647 queries only ["betGroupId"]; otherwise ["betGroupId","betId"]
 *   - ajax getBetReport filter: { state: "", dateFilterBy: "logTime", <key>: id }
 */
export function classifyManagerToolsWagerIdLookup(raw: unknown): ManagerToolsWagerIdLookup {
  const text =
    typeof raw === 'string'
      ? raw
      : typeof raw === 'number' && Number.isFinite(raw)
        ? String(raw)
        : '';
  const trimmed = text.trim();
  const isLookupCandidate = MANAGER_TOOLS_ID_LOOKUP_REGEX.test(trimmed);
  if (!isLookupCandidate) {
    return {
      raw: text,
      trimmed,
      isLookupCandidate: false,
      exceedsInt32: false,
      queryKeys: [],
      note: 'Not a Find Player (beta) wager/bet ID lookup candidate: requires 4-15 digits with no prefix.',
    };
  }
  const exceedsInt32 = Number(trimmed) > MANAGER_TOOLS_INT32_MAX;
  const queryKeys: readonly ('betGroupId' | 'betId')[] = exceedsInt32
    ? ['betGroupId']
    : ['betGroupId', 'betId'];
  return {
    raw: text,
    trimmed,
    isLookupCandidate: true,
    exceedsInt32,
    queryKeys,
    note: exceedsInt32
      ? 'ID exceeds 2,147,483,647: client queries betGroupId only.'
      : 'ID fits signed 32-bit range: client queries betGroupId and betId together.',
  };
}

export interface ManagerToolsBulkGradingId {
  readonly ok: boolean;
  readonly input: string;
  readonly id: string | null;
  readonly prefix: 'b' | 'g' | null;
  readonly kind: 'betId' | 'betGroupId' | 'unspecified';
  readonly error: string | null;
}

/**
 * Bulk grading file ID parser:
 *   - optional b/g prefix (case-insensitive) stripped
 *   - remaining value must be digits, leading zeros stripped, "0" rejected
 *   - no 4-15 digit length restriction
 */
export function parseManagerToolsBulkGradingId(raw: unknown): ManagerToolsBulkGradingId {
  const input =
    typeof raw === 'string'
      ? raw
      : typeof raw === 'number' && Number.isFinite(raw)
        ? String(raw)
        : '';
  let value = input.trim();
  let prefix: 'b' | 'g' | null = null;
  if (/^b/i.test(value)) {
    prefix = 'b';
    value = value.slice(1);
  } else if (/^g/i.test(value)) {
    prefix = 'g';
    value = value.slice(1);
  }
  const invalid = (): ManagerToolsBulkGradingId => ({
    ok: false,
    input,
    id: null,
    prefix,
    kind: prefix === 'b' ? 'betId' : prefix === 'g' ? 'betGroupId' : 'unspecified',
    error: `"${value || input}" is not a valid ID`,
  });
  value = value.trim();
  if (!/^\d+$/.test(value)) return invalid();
  value = value.replace(/^0+(?=\d)/, '');
  if (value === '0') return invalid();
  return {
    ok: true,
    input,
    id: value,
    prefix,
    kind: prefix === 'b' ? 'betId' : prefix === 'g' ? 'betGroupId' : 'unspecified',
    error: null,
  };
}

/* ------------------------------------------------------------------------- */
/* API versioning & transport layers                                         */
/* ------------------------------------------------------------------------- */

export interface ManagerToolsApiLayerContract {
  readonly layer: string;
  readonly paths: readonly string[];
  readonly notes: string;
}

export const MANAGER_TOOLS_API_VERSIONING: readonly ManagerToolsApiLayerContract[] = [
  {
    layer: 'Modern v3 (auth/bootstrap only)',
    paths: ['/api/v3/manager-tools/signin/', '/api/v3/manager-tools/common/'],
    notes:
      'Only these two v3 endpoints exist in the client; POST signin handles login and {checkSession:true}; common returns partner/FLAVOR bootstrap.',
  },
  {
    layer: 'Module-versioned',
    paths: ['/manager-tools/translations/v2/*', '/betLobbyV2/logic/?_a=sportPeriods'],
    notes:
      'Translations v2 under manager-tools; betLobbyV2 POST {a:"sportPeriods"} is called from host manager-tools module.',
  },
  {
    layer: 'Unversioned PHP/REST (majority)',
    paths: ['/manager-tools/users/', '/manager-tools/groups/', '/manager-tools/reports/'],
    notes:
      'Most admin CRUD, partnerPreferences, eventsWarehouse and component endpoints are unversioned paths, not v3.',
  },
  {
    layer: 'Catch-all JSON multiplexer',
    paths: ['/manager-tools/ajax.php'],
    notes:
      'POST {action,...} -> {r,e,d}; normal JSON XHR (not long-polling); offline shard checks poll every 5 s via setTimeout.',
  },
];

/* ------------------------------------------------------------------------- */
/* Bundle provenance                                                         */
/* ------------------------------------------------------------------------- */

export const MANAGER_TOOLS_BUNDLE_PROVENANCE = {
  asOf: '2026-12-23',
  latestRevision: {
    entry: 'index-Cq04sl2S.js',
    bytes: 5_583_819,
    sha256: '0cf4c20b3d38bc42336cc635ca366e5b18e5b71e0525de94e5d7cf6f90c3ed3b',
    chunks: [
      { name: 'JsModules-Despxt7p.js', bytes: 170_854, role: 'host gsDefine modules (53)' },
      { name: 'exceljs.min-uJTNCHe6.js', bytes: 939_276, role: 'lazy spreadsheet chunk' },
      { name: 'browser-ponyfill-CxzksBaZ.js', bytes: 10_290, role: 'browser ponyfill' },
    ],
    sameBuildOnBothHosts: true,
    hosts: {
      plive: 'https://plive.sportswidgets.pro/manager-tools/',
      ppm: 'https://ppm.sportswidgets.pro/manager-tools/',
    },
  },
  staticCounts: {
    endpointStrings: 132,
    apiEndpoints: 12,
    routePaths: 57,
    redirects: 39,
    menuEntries: 39,
    permissionKeys: 41,
    ajaxActions: 25,
    hostModules: 53,
    components: 21,
  },
  previousRevisions: [
    { channel: 'LinePros Live', entry: 'index-DGBPlqq-.js', bytes: 5_582_196 },
    { channel: 'LinePros Props & SGP', entry: 'index-CTavfPHb.js', bytes: 5_582_763 },
  ],
  workspaceArtifacts: {
    root: 'scratch/audits',
    hub: 'scratch/audits/index.html',
    diff: 'scratch/audits/channel-diff-plive-ppm.md',
    contracts: 'scratch/audits/plive/plive-contracts.md',
    liveAnalysis: 'scratch/audits/plive/plive-web-bundle-analysis.md',
    propsAnalysis: 'scratch/audits/ppm/ppm-web-bundle-analysis.md',
    reconLive: 'scratch/audits/plive/recon',
    reconProps: 'scratch/audits/ppm/recon',
  },
  refresh: {
    script: '~/.config/opencode/skills/web-bundle-recon/scripts/bundle-recon.ts',
    note: 'Re-run with --shell --chunks out <channel-dir>, then compare channels with channel-diff.ts.',
  },
} as const;

/* ------------------------------------------------------------------------- */
/* Contract report builder (for MCP tool output)                             */
/* ------------------------------------------------------------------------- */

export const MANAGER_TOOLS_CONTRACT_TOPICS = [
  'all',
  'channels',
  'session',
  'headers',
  'permissions',
  'id_lookup',
  'versioning',
  'provenance',
] as const;

export type ManagerToolsContractTopic = (typeof MANAGER_TOOLS_CONTRACT_TOPICS)[number];

export interface ManagerToolsContractStoredSession {
  readonly permissions?: Record<string, unknown>;
}

export interface ManagerToolsContractReportOptions {
  readonly topic?: ManagerToolsContractTopic;
  readonly domain?: GanchrowDomainId | 'all';
  readonly permissionKey?: string;
  readonly wagerId?: string;
  readonly storedSessions?: Partial<
    Record<GanchrowDomainId, ManagerToolsContractStoredSession | null>
  >;
}

export function buildManagerToolsContractReport(
  options: ManagerToolsContractReportOptions = {},
): Record<string, unknown> {
  const topic = options.topic ?? 'all';
  const domainScope = options.domain ?? 'all';
  const domains: readonly GanchrowDomainId[] =
    domainScope === 'all' ? ['gslive', 'gsbuilder'] : [domainScope];
  const include = (section: Exclude<ManagerToolsContractTopic, 'all'>): boolean =>
    topic === 'all' || topic === section;

  const report: Record<string, unknown> = {
    version: CONTRACT_VERSION,
    tool: 'manager_tools_contract',
    topic,
    domain: domainScope,
    channelsInScope: domains.map((domain) => formatManagerToolsChannelLabel(domain)),
    asOf: MANAGER_TOOLS_BUNDLE_PROVENANCE.asOf,
  };

  if (include('channels')) {
    report.channels = MANAGER_TOOLS_CHANNEL_CONTRACTS.filter((c) => domains.includes(c.domain)).map(
      (c) => ({
        ...c,
        internalDomainId: c.domain,
        resolvedBy:
          'manager_tools_session / manager_tools_contract accept alias, live/props labels and host URL',
      }),
    );
  }

  if (include('session')) {
    report.session = {
      signinPath: '/api/v3/manager-tools/signin/',
      checkSessionBody: { checkSession: true },
      responseEnvelope: 'flat object or { e, r: { ... } } (local parser accepts both)',
      storage: {
        file: 'MANAGER_TOOLS_SESSION_FILE (default data/mt-sessions.json, gitignored)',
        persists: [
          'cookie (GSID=...)',
          'sessionId / gsSession / pfeed',
          'flavor / tickerUrl / accountRole',
          'partner / permissions / marketsFilterBySport',
          'lineSetObfuscated (presence only in tool output)',
        ],
        neverPersists: ['password', 'bearer token in reports'],
      },
      fields: MANAGER_TOOLS_SESSION_FIELDS,
    };
  }

  if (include('headers')) {
    report.headers = MANAGER_TOOLS_HEADER_SEAMS;
  }

  if (include('permissions')) {
    const storedStatus = domains.map((domain) => {
      const session = options.storedSessions?.[domain] ?? null;
      return {
        domain,
        channel: formatManagerToolsChannelLabel(domain),
        hasStoredSession: Boolean(session),
        hasPermissions: Boolean(session?.permissions),
        permissionCount: countManagerToolsPermissions(session?.permissions ?? null),
      };
    });
    const permissionKey = options.permissionKey;
    const evals = permissionKey
      ? domains.map((domain) => {
          const session = options.storedSessions?.[domain] ?? null;
          if (!session) {
            return {
              domain,
              channel: formatManagerToolsChannelLabel(domain),
              key: permissionKey,
              allowed: null,
              reason: 'no-stored-session',
              note: 'Run manager_tools_session action=probe (with credentials) or action=check to persist session permissions.',
            };
          }
          return {
            domain,
            channel: formatManagerToolsChannelLabel(domain),
            ...evaluateManagerToolsPermission(session.permissions ?? null, permissionKey),
          };
        })
      : null;
    report.permissions = {
      shape:
        'nested object with kebab-case leaf keys, e.g. { users: { "find-user": true, "user-groups": true }, reports: { "summary-report": true } }',
      keySeparator: '/',
      truthyRule:
        'any truthy leaf (observed true, 1, "1", non-null object); falsy or missing segment denies',
      sentinels: [
        'null/undefined/empty permissions object => full access in isPermittedResource',
        'empty permission key => true',
      ],
      ancestorRule:
        'truthy primitive at an ancestor grants descendant paths (bundle returns !!o when traversal leaves object)',
      sessionLogins:
        'permissions === null or "" is used as staff/full-access sentinel by several SPA gates',
      keys: MANAGER_TOOLS_PERMISSION_KEYS,
      storedSessionStatus: storedStatus,
      ...(permissionKey ? { permissionKey, evaluation: evals } : {}),
    };
  }

  if (include('id_lookup')) {
    report.idLookup = {
      findPlayerBeta: {
        regex: String(MANAGER_TOOLS_ID_LOOKUP_REGEX),
        int32Threshold: MANAGER_TOOLS_INT32_MAX,
        request:
          'ajax getBetReport filter { state: "", dateFilterBy: "logTime", <betGroupId|betId>: id }',
        candidates: 'trimmed input matching /^\\d{4,15}$/',
        largeIdRule:
          'Number(id) > 2147483647 -> query ["betGroupId"] only; otherwise ["betGroupId","betId"]',
        debounceMs: 350,
        dedupe: 'results merged and deduplicated by wager id',
      },
      bulkGradingParser: {
        prefix: 'optional b (betId) or g (betGroupId), case-insensitive',
        digits: 'must match /^\\d+$/ after prefix; leading zeros stripped; "0" rejected',
        lengthRule: 'no 4-15 digit restriction (any digit length)',
      },
      otherConsumers: [
        'ticketWriter passes bet-group-rejected.wagerId through without format validation',
        'ticker displays wager_number as "Bet id" and builds wager-<source>-<number> DOM ids',
        'bet-history / line-history / unremittable links display raw ids without length checks',
      ],
      ...(options.wagerId !== undefined
        ? { wagerId: classifyManagerToolsWagerIdLookup(options.wagerId) }
        : {}),
    };
  }

  if (include('versioning')) {
    report.versioning = {
      layers: MANAGER_TOOLS_API_VERSIONING,
      corrections: [
        'Only signin/ and common/ use /api/v3/manager-tools/; most admin CRUD endpoints are unversioned.',
        'translations/v2 sits under /manager-tools/; betLobbyV2/logic is used only for _a=sportPeriods.',
        'ajax.php is a normal JSON POST multiplexer with {r,e,d}, not long-polling.',
        'WebSocket host is fixed by environment (prod wss://pandora.ganchrow.com), not selected by FLAVOR.',
      ],
    };
  }

  if (include('provenance')) {
    report.provenance = MANAGER_TOOLS_BUNDLE_PROVENANCE;
  }

  return report;
}

function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
