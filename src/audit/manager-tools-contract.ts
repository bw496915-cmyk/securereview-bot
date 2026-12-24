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
import { GSLIVECFG_PREMATCH_PUBLIC_CONTRACT } from './gs-live-cfg.ts';
import { LP_DATA_SERVICE_CONTRACT } from './lp-data-service.ts';
import { MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS } from './manager-tools-component-logic.ts';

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
    clientUse:
      'lazy ticker module builds tickerSubscribeUrl = tickerUrl + /subscribe?player_rating=>=0&types=noop&types=wagers and tickerAuthUrl = tickerUrl + /login',
    mcpUse: 'captured by local session sign-in/check parser',
    inFrontendBundle: true,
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

export interface ManagerToolsFeatureGate {
  readonly feature: string;
  readonly permissionKey: string;
  readonly route?: string;
  readonly note?: string;
}

/**
 * Administrative capability presets mapped to the permission key that gates them.
 * `route` is the hash-router path when the feature is a menu screen. Flavor/beta
 * guards listed in the route matrix still apply on top of these permission checks.
 */
export const MANAGER_TOOLS_FEATURE_GATES: readonly ManagerToolsFeatureGate[] = [
  { feature: 'find_player', permissionKey: 'users/find-user', route: 'users/find' },
  {
    feature: 'find_player_beta',
    permissionKey: 'users/find-user',
    route: 'users/find-beta',
    note: 'also gated by partner preference useManagerToolsBeta',
  },
  { feature: 'players_list', permissionKey: 'users/users-list', route: 'users/list' },
  { feature: 'user_groups_profiles', permissionKey: 'users/user-groups', route: 'users/profiles' },
  { feature: 'free_bets', permissionKey: 'users/free-bets', route: 'users/free-bets' },
  { feature: 'circle_templates_view', permissionKey: 'users/circle-templates/view' },
  { feature: 'circle_templates_apply', permissionKey: 'events/circle-templates/apply' },
  { feature: 'featured_bets', permissionKey: 'users/featured-bets', route: 'users/featured-bets' },
  {
    feature: 'fixed_odds_parlays',
    permissionKey: 'users/fixed-odds-parlays',
    route: 'users/fixed-odds-parlays',
  },
  {
    feature: 'fixed_odds_teasers',
    permissionKey: 'users/fixed-odds-teasers',
    route: 'users/fixed-odds-teasers',
  },
  {
    feature: 'partner_rating_tranches',
    permissionKey: 'users/partner-rating-tranches',
    route: 'users/partner-rating-tranches',
  },
  { feature: 'last_bets', permissionKey: 'events/last-bets', route: 'events/bet-history' },
  { feature: 'live_events', permissionKey: 'events/live-events', route: 'events/live' },
  { feature: 'finished_events', permissionKey: 'events/finished-events', route: 'events/finished' },
  {
    feature: 'finished_events_no_result',
    permissionKey: 'events/finished-events-no-result',
    route: 'events/no-result',
  },
  {
    feature: 'unremittable_bets',
    permissionKey: 'events/unremittable',
    route: 'events/unremittable',
  },
  {
    feature: 'ungraded_exotics',
    permissionKey: 'events/ungraded-exotics',
    route: 'events/exotics',
  },
  { feature: 'line_history', permissionKey: 'events/lines-history', route: 'events/line-history' },
  { feature: 'summary_report', permissionKey: 'reports/summary-report', route: 'reports/summary' },
  { feature: 'events_report', permissionKey: 'reports/events-report', route: 'reports/events' },
  { feature: 'users_report', permissionKey: 'reports/users-report', route: 'reports/users' },
  {
    feature: 'open_bet_report',
    permissionKey: 'reports/open-bet-report',
    route: 'reports/open-bets',
  },
  {
    feature: 'weekly_players_report',
    permissionKey: 'reports/weekly-players',
    route: 'reports/weekly-players',
  },
  { feature: 'wager_ticker', permissionKey: 'tools/ticker', route: 'tools/ticker' },
  { feature: 'view_old_lines', permissionKey: 'tools/lines', route: 'tools/lines' },
  { feature: 'partner_preferences', permissionKey: 'partner', route: 'partner-preferences' },
  {
    feature: 'protected_partner_preferences',
    permissionKey: 'partner/protected',
    route: 'partner-preferences/protected',
  },
  {
    feature: 'partner_preference_config',
    permissionKey: 'partner/preference-config',
    route: 'partner-preferences/config',
  },
  { feature: 'global_profile_settings_create', permissionKey: 'global/profile-settings/create' },
  { feature: 'translations', permissionKey: 'translations', route: 'translations' },
  { feature: 'line_sets', permissionKey: 'line-sets', route: 'line-sets' },
  { feature: 'ticket_writer', permissionKey: 'ticket-writer', route: 'ticket-writer' },
];

export function evaluateManagerToolsFeatureAccess(permissions: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const gate of MANAGER_TOOLS_FEATURE_GATES) {
    out[gate.feature] = evaluateManagerToolsPermission(permissions, gate.permissionKey).allowed;
  }
  return out;
}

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

/* Admin route permission matrix (static recon of index-Cq04sl2S.js; identical on both channels). */

export interface ManagerToolsRouteContract {
  readonly route: string;
  readonly key: string;
  readonly title: string;
  readonly permissionKeys: readonly string[];
  readonly permissionExpression: string;
  readonly conditionalFlags: readonly string[];
}

/**
 * Menu route gates. `permissionKeys` are the literal arguments to `isPermittedResource`
 * (`e("...")` in the permission expression); `conditionalFlags` records the remaining
 * one-letter guards in the bundle expression (e.g. beta preference, prematch flavor)
 * without guessing their server-side values.
 */
export const MANAGER_TOOLS_ROUTES: readonly ManagerToolsRouteContract[] = [
  {
    route: 'users/find',
    key: 'find-user',
    title: 'Find Player',
    permissionKeys: ['users/find-user'],
    permissionExpression: 'e("users/find-user")',
    conditionalFlags: [],
  },
  {
    route: 'users/find-beta',
    key: 'find-user-beta',
    title: 'Find Player (beta)',
    permissionKeys: ['users/find-user'],
    permissionExpression: 'i&&e("users/find-user")',
    conditionalFlags: ['i'],
  },
  {
    route: 'users/list',
    key: 'users-list',
    title: 'List Players',
    permissionKeys: ['users/users-list'],
    permissionExpression: 'e("users/users-list")',
    conditionalFlags: [],
  },
  {
    route: 'users/profiles',
    key: 'profiles',
    title: 'Profiles',
    permissionKeys: ['users/user-groups'],
    permissionExpression: 'e("users/user-groups")',
    conditionalFlags: [],
  },
  {
    route: 'users/free-bets',
    key: 'free-bets',
    title: 'Free bets',
    permissionKeys: ['users/free-bets'],
    permissionExpression: 'e("users/free-bets")',
    conditionalFlags: [],
  },
  {
    route: 'users/manage-circles',
    key: 'manage-circles',
    title: 'Manage circles',
    permissionKeys: ['users/circle-templates/view', 'users/circle-templates/update'],
    permissionExpression: 'e("users/circle-templates/view")||e("users/circle-templates/update")',
    conditionalFlags: [],
  },
  {
    route: 'users/featured-bets',
    key: 'featured-bets',
    title: 'Featured bets',
    permissionKeys: ['users/featured-bets'],
    permissionExpression: 'e("users/featured-bets")',
    conditionalFlags: [],
  },
  {
    route: 'users/fixed-odds-parlays',
    key: 'fixed-odds-parlays',
    title: 'Fixed Odds Parlays',
    permissionKeys: ['users/fixed-odds-parlays'],
    permissionExpression: 'o&&e("users/fixed-odds-parlays")',
    conditionalFlags: ['o'],
  },
  {
    route: 'users/fixed-odds-teasers',
    key: 'fixed-odds-teasers',
    title: 'Fixed Odds Teasers',
    permissionKeys: ['users/fixed-odds-teasers'],
    permissionExpression: 'o&&e("users/fixed-odds-teasers")',
    conditionalFlags: ['o'],
  },
  {
    route: 'users/partner-rating-tranches',
    key: 'partner-rating-tranches',
    title: 'Partner rating tranches',
    permissionKeys: ['users/partner-rating-tranches'],
    permissionExpression: 'o&&e("users/partner-rating-tranches")',
    conditionalFlags: ['o'],
  },
  {
    route: 'users/external-limits',
    key: 'external-limits',
    title: 'External Limits',
    permissionKeys: ['users/user-groups', 'users/external-limits'],
    permissionExpression: 'e("users/user-groups")&&e("users/external-limits")',
    conditionalFlags: [],
  },
  {
    route: 'users/player-ratings',
    key: 'player-ratings',
    title: 'Player Ratings',
    permissionKeys: ['users/user-groups', 'users/player-ratings'],
    permissionExpression: 'o&&e("users/user-groups")&&e("users/player-ratings")',
    conditionalFlags: ['o'],
  },
  {
    route: 'events/bet-history',
    key: 'bet-history',
    title: 'Last bets',
    permissionKeys: ['events/last-bets'],
    permissionExpression: 'e("events/last-bets")',
    conditionalFlags: [],
  },
  {
    route: 'events/live',
    key: 'live',
    title: 'Live events',
    permissionKeys: ['events/live-events'],
    permissionExpression: 'e("events/live-events")',
    conditionalFlags: [],
  },
  {
    route: 'events/no-result',
    key: 'no-result',
    title: 'Finished events no result',
    permissionKeys: ['events/finished-events-no-result'],
    permissionExpression: 'e("events/finished-events-no-result")',
    conditionalFlags: [],
  },
  {
    route: 'events/finished',
    key: 'finished',
    title: 'All graded events',
    permissionKeys: ['events/finished-events'],
    permissionExpression: 'e("events/finished-events")',
    conditionalFlags: [],
  },
  {
    route: 'events/unremittable',
    key: 'unremittable',
    title: 'Unremittable bets',
    permissionKeys: ['events/unremittable'],
    permissionExpression: 'e("events/unremittable")',
    conditionalFlags: [],
  },
  {
    route: 'events/exotics',
    key: 'exotics',
    title: 'Exotics',
    permissionKeys: ['events/ungraded-exotics'],
    permissionExpression: 'e("events/ungraded-exotics")',
    conditionalFlags: [],
  },
  {
    route: 'events/line-history',
    key: 'lines-history',
    title: 'Line history',
    permissionKeys: ['events/lines-history'],
    permissionExpression: 'o&&e("events/lines-history")',
    conditionalFlags: ['o'],
  },
  {
    route: 'events/circle-events',
    key: 'circle-events',
    title: 'Circle events',
    permissionKeys: ['events/circle-templates/apply'],
    permissionExpression: 'e("events/circle-templates/apply")',
    conditionalFlags: [],
  },
  {
    route: 'reports/summary',
    key: 'summary',
    title: 'Summary',
    permissionKeys: ['reports/summary-report'],
    permissionExpression: 'e("reports/summary-report")',
    conditionalFlags: [],
  },
  {
    route: 'reports/events',
    key: 'events',
    title: 'Event',
    permissionKeys: ['reports/events-report'],
    permissionExpression: 'e("reports/events-report")',
    conditionalFlags: [],
  },
  {
    route: 'reports/users',
    key: 'users',
    title: 'Player',
    permissionKeys: ['reports/users-report'],
    permissionExpression: 'e("reports/users-report")',
    conditionalFlags: [],
  },
  {
    route: 'reports/open-bets',
    key: 'open-bets',
    title: 'Open bet',
    permissionKeys: ['reports/open-bet-report'],
    permissionExpression: 'e("reports/open-bet-report")',
    conditionalFlags: [],
  },
  {
    route: 'reports/summary-ev',
    key: 'summary-ev',
    title: 'Summary EV',
    permissionKeys: ['reports/summary-ev-report'],
    permissionExpression: 'o&&e("reports/summary-ev-report")',
    conditionalFlags: ['o'],
  },
  {
    route: 'reports/events-ev',
    key: 'events-ev',
    title: 'Event EV',
    permissionKeys: ['reports/events-ev-report'],
    permissionExpression: 'o&&e("reports/events-ev-report")',
    conditionalFlags: ['o'],
  },
  {
    route: 'reports/users-ev',
    key: 'users-ev',
    title: 'Player EV',
    permissionKeys: ['reports/users-ev-report'],
    permissionExpression: 'o&&e("reports/users-ev-report")',
    conditionalFlags: ['o'],
  },
  {
    route: 'reports/bettor',
    key: 'bettor',
    title: 'Bettor',
    permissionKeys: ['reports/summary-report', 'reports/bettor-report'],
    permissionExpression: 'e("reports/summary-report")||e("reports/bettor-report")',
    conditionalFlags: [],
  },
  {
    route: 'reports/weekly-players',
    key: 'weekly-players',
    title: 'Weekly players',
    permissionKeys: ['reports/weekly-players'],
    permissionExpression: 'e("reports/weekly-players")',
    conditionalFlags: [],
  },
  {
    route: 'tools/ticker',
    key: 'wager-ticker',
    title: 'Wager ticker',
    permissionKeys: ['tools/ticker'],
    permissionExpression: 'e("tools/ticker")',
    conditionalFlags: [],
  },
  {
    route: 'tools/lines',
    key: 'view-old-lines',
    title: 'View old lines',
    permissionKeys: ['tools/lines'],
    permissionExpression: 'e("tools/lines")',
    conditionalFlags: [],
  },
  {
    route: 'logs/activity',
    key: 'activity-log',
    title: 'Activity log',
    permissionKeys: [],
    permissionExpression: 'n',
    conditionalFlags: ['n'],
  },
  {
    route: 'ticket-writer',
    key: 'ticket-writer',
    title: 'Show ticket writer',
    permissionKeys: [],
    permissionExpression: '!0',
    conditionalFlags: [],
  },
  {
    route: 'line-sets',
    key: 'line-sets',
    title: 'Manage',
    permissionKeys: [],
    permissionExpression: '!0',
    conditionalFlags: [],
  },
  {
    route: 'translations',
    key: 'translations-service',
    title: 'Translations',
    permissionKeys: [],
    permissionExpression: '!0',
    conditionalFlags: [],
  },
  {
    route: 'partner-preferences',
    key: 'partner-preferences',
    title: 'Partner Preferences',
    permissionKeys: ['partner'],
    permissionExpression: 'e("partner")',
    conditionalFlags: [],
  },
  {
    route: 'partner-preferences/protected',
    key: 'partner-preferences/protected',
    title: 'Protected Partner Preferences',
    permissionKeys: ['partner/protected'],
    permissionExpression: 'e("partner/protected")',
    conditionalFlags: [],
  },
  {
    route: 'partner-preferences/list',
    key: 'partner-preferences/list',
    title: 'Preferences by Partner',
    permissionKeys: ['partner/protected'],
    permissionExpression: 'e("partner/protected")',
    conditionalFlags: [],
  },
  {
    route: 'partner-preferences/config',
    key: 'partner-preferences/config',
    title: 'Preference Configuration',
    permissionKeys: ['partner/preference-config'],
    permissionExpression: 'e("partner/preference-config")',
    conditionalFlags: [],
  },
];

/* Component micro-app inventory (21 html-importer components; identical on both channels). */

export interface ManagerToolsComponentContract {
  readonly name: string;
  readonly modules: readonly string[];
  readonly endpoints: readonly string[];
  readonly actions: readonly string[];
}

export const MANAGER_TOOLS_COMPONENTS: readonly ManagerToolsComponentContract[] = [
  {
    name: 'lines',
    modules: ['lines', 'lines-blob', 'line-row', 'lines-controller'],
    endpoints: ['/live/#!/event/'],
    actions: [],
  },
  {
    name: 'ticker',
    modules: [
      'ticker',
      'ticker-connector',
      'ticker-controller',
      'player-highlight-modal-content',
      'wager-counter',
      'html5-notifier',
    ],
    endpoints: [
      '/login',
      '/subscribe',
      'https://live-action-baalmface.ganchrow.com/#!/games/-1?subscribedEvents=',
    ],
    actions: [],
  },
  {
    name: 'blockManager',
    modules: [
      'agent-selector-controller',
      'block-manager',
      'block-manager-controller',
      'block-section',
      'block-section-with-group',
    ],
    endpoints: [
      '/manager-tools/agents/?name=',
      '/manager-tools/block/?group=',
      '/manager-tools/groups/',
    ],
    actions: [],
  },
  {
    name: 'usersList',
    modules: ['users-list', 'users-list-controller'],
    endpoints: ['/manager-tools/agents/index.php', '/manager-tools/usersList/'],
    actions: [],
  },
  {
    name: 'unremittable',
    modules: ['unremittable-controller', 'unremittable'],
    endpoints: ['/manager-tools/unremittable/'],
    actions: ['retry', 'delete', 'pause'],
  },
  {
    name: 'ungradedExotics',
    modules: [
      'ungraded-exotics-controller',
      'results-modal-content',
      'player-prop-results-modal-content',
      'matchup-list-modal-content',
      'contest-list-modal-content',
      'contest-modal-content',
      'overs-modal-content',
      'dead-heat-modal-content',
      'ungraded-exotics',
    ],
    endpoints: [
      '/manager-tools/ungradedExotics/',
      '/manager-tools/ungradedExotics/completeList/',
      '/manager-tools/ungradedExotics/contests/',
      '/manager-tools/ungradedExotics/deadHeat/',
      '/manager-tools/ungradedExotics/matchupListWinners/',
      '/manager-tools/ungradedExotics/overs/',
      '/manager-tools/ungradedExotics/playerPropResults/',
      '/manager-tools/ungradedExotics/results/',
    ],
    actions: [],
  },
  {
    name: 'liveEvents',
    modules: [
      'live-events-controller',
      'regrade-modal-content',
      'manage-market-modal-content',
      'event-log-modal-content',
      'live-events',
    ],
    endpoints: ['/manager-tools/liveEvents/'],
    actions: [
      'add-message',
      'block-event',
      'block-events',
      'blocked-markets',
      'cancel-event',
      'event-coefficients',
      'finish-event',
      'finished',
      'finished-no-results',
      'inactivate-event',
      'regrade-event',
      'save-scores',
      'show-log',
      'toggle-halftime',
      'unfinish-event',
      'ungrade-event',
    ],
  },
  {
    name: 'vigViewer',
    modules: ['vig-viewer', 'vig-viewer-controller'],
    endpoints: ['/manager-tools/vigs/'],
    actions: [],
  },
  {
    name: 'groupSle',
    modules: ['group-sle-manager', 'group-sle-controller'],
    endpoints: ['/manager-tools/groups/'],
    actions: [],
  },
  {
    name: 'lastBets',
    modules: ['last-bets-requestor', 'last-bets-controller'],
    endpoints: ['/manager-tools/ajax.php'],
    actions: ['getBetLogEntries'],
  },
  {
    name: 'ewLines',
    modules: ['ew-lines-controller', 'ew-lines'],
    endpoints: ['/manager-tools/eventsWarehouse/'],
    actions: [],
  },
  {
    name: 'ticketWriter',
    modules: ['ticker-writer-controller', 'ticket-writer-requestor'],
    endpoints: [
      '/live?logout=true&skin=ticket-writer&admin=true',
      '/manager-tools/ticketWriter/index.php',
      '/manager-tools/users/index.php',
    ],
    actions: ['getPartnerUserBalances'],
  },
  {
    name: 'freeBets',
    modules: ['free-bets-requestor', 'free-bets-controller'],
    endpoints: ['/manager-tools/freeBets/index.php'],
    actions: ['disable', 'edit', 'enable'],
  },
  { name: 'freeBetEditor', modules: ['free-bet-editor'], endpoints: [], actions: [] },
  {
    name: 'freeBetsUserList',
    modules: ['free-bets-user-list-requestor', 'free-bets-user-list'],
    endpoints: [
      '/manager-tools/agents/index.php',
      '/manager-tools/freeBets/users/index.php',
      '/manager-tools/usersList/index.php',
    ],
    actions: [],
  },
  {
    name: 'circleTemplateList',
    modules: ['circle-template-requestor', 'circle-template-list'],
    endpoints: ['/manager-tools/circleTemplates/index.php'],
    actions: ['apply', 'remove'],
  },
  { name: 'circleTemplateEditor', modules: ['circle-template-editor'], endpoints: [], actions: [] },
  {
    name: 'circleTemplateApplier',
    modules: ['circle-template-applier'],
    endpoints: [],
    actions: [],
  },
  {
    name: 'lineSets',
    modules: ['line-set-requestor', 'line-set-controller'],
    endpoints: ['/manager-tools/lineSets/index.php'],
    actions: ['getBaalmLineSets', 'addLineSet', 'saveLineSetBaalmStore'],
  },
  {
    name: 'featuredBets',
    modules: ['featured-bets-controller', 'featured-bets-requestor'],
    endpoints: ['/manager-tools/featuredBets/'],
    actions: ['disable'],
  },
  { name: 'featuredBetEditor', modules: ['featured-bet-editor'], endpoints: [], actions: [] },
];

/* Static API surface summary (ajax.php is a normal JSON POST multiplexer, not long-poll). */

export const MANAGER_TOOLS_API_ENDPOINTS: readonly string[] = [
  '/manager-tools/ajax.php',
  '/manager-tools/eventsWarehouse/getLines.php',
  '/manager-tools/fixedOddsParlays/index.php',
  '/manager-tools/groups/botDelay/index.php',
  '/manager-tools/groups/index.php',
  '/manager-tools/outcomes/',
  '/manager-tools/partnerPreferences/index.php',
  '/manager-tools/partnerPreferences/protected/index.php',
  '/manager-tools/playerRatings/index.php',
  '/manager-tools/reports/periods/index.php',
  '/manager-tools/translations/v2/getByKey/index.php',
  '/manager-tools/translations/v2/index.php',
];

export const MANAGER_TOOLS_AJAX_ACTIONS: readonly string[] = [
  'getBetReport',
  'getBetsByIds',
  'addBetLogEntries',
  'changeBetResult',
  'getBetLog',
  'getEventLog',
  'deleteBetNote',
  'modifyTicketNumber',
  'removeOpenSpots',
  'getEventsFinishedWithNoResult',
  'logout',
  'getLeagueDeclarations',
  'getStatIds',
  'getMarketTemplates',
  'getMarketIdsByCategory',
];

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

export interface ManagerToolsWagerIdBatchSummary {
  readonly total: number;
  readonly lookupCandidates: number;
  readonly nonCandidates: number;
  readonly groupOnly: number;
  readonly betOrGroup: number;
  readonly candidateDigitLengthCounts: Readonly<Record<string, number>>;
  readonly nonCandidateLengthCounts: Readonly<Record<string, number>>;
}

export interface ManagerToolsWagerIdBatch {
  readonly items: readonly ManagerToolsWagerIdLookup[];
  readonly summary: ManagerToolsWagerIdBatchSummary;
}

/** Batch Find Player (beta) lookup classification with digit-length distribution. */
export function classifyManagerToolsWagerIds(
  rawValues: readonly unknown[],
): ManagerToolsWagerIdBatch {
  const items = rawValues.map((raw) => classifyManagerToolsWagerIdLookup(raw));
  let lookupCandidates = 0;
  let groupOnly = 0;
  let betOrGroup = 0;
  const candidateDigitLengthCounts: Record<string, number> = {};
  const nonCandidateLengthCounts: Record<string, number> = {};
  for (const item of items) {
    const lenKey = String(item.trimmed.length);
    if (item.isLookupCandidate) {
      lookupCandidates += 1;
      candidateDigitLengthCounts[lenKey] = (candidateDigitLengthCounts[lenKey] ?? 0) + 1;
      if (item.exceedsInt32) groupOnly += 1;
      else betOrGroup += 1;
    } else {
      nonCandidateLengthCounts[lenKey] = (nonCandidateLengthCounts[lenKey] ?? 0) + 1;
    }
  }
  return {
    items,
    summary: {
      total: items.length,
      lookupCandidates,
      nonCandidates: items.length - lookupCandidates,
      groupOnly,
      betOrGroup,
      candidateDigitLengthCounts,
      nonCandidateLengthCounts,
    },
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
      plive: GANCHROW_DOMAINS.gslive.managerToolsUrl,
      ppm: GANCHROW_DOMAINS.gsbuilder.managerToolsUrl,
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
/* Player / risk signal semantics (verified against static bundle)           */
/* ------------------------------------------------------------------------- */

export interface ManagerToolsSignalContractEntry {
  readonly signal: string;
  readonly verdict: string;
  readonly detail: string;
  readonly evidence?: string;
}

/**
 * Corrections and verified semantics for Manager Tools bet/player risk fields.
 * These are the fields the SPA reads directly; any server-side scoring formula
 * (e.g. how `ev` is produced) is not implemented in the client bundle.
 */
export const MANAGER_TOOLS_PLAYER_SIGNAL_CONTRACT: readonly ManagerToolsSignalContractEntry[] = [
  {
    signal: 'fVal / fVal_new',
    verdict: 'Price fields, not an EV formula',
    detail:
      'fVal is the original/opening price and fVal_new is the final price. The host module computes toWinAmount = betAmount * (parseFloat(fVal_new) - 1) and labels them "original price" (fVal) vs "final price" (fVal_new). The local audit CLV view treats fVal -> fVal_new as a price-movement proxy, not true closing-line CLV for live bets.',
    evidence:
      'JsModules-Despxt7p.js: toWinAmount = b * (parseFloat(t.fVal_new) - 1); createBetGroupText original/final price',
  },
  {
    signal: 'ev / evRisk',
    verdict: 'Server-supplied bet-row fields; no client EV calculation from fVal/fVal_new',
    detail:
      'The client reads ev and evRisk from each bet row, rescales both by exchangeRate (evRisk = parseFloat(evRisk/exchangeRate); ev = parseFloat(ev/exchangeRate) when evRisk is present), and sums them in bet summaries/lastBets. There is no client rule that turns a negative ev into a "beat closing line" or automated-bot verdict.',
    evidence:
      'JsModules-Despxt7p.js normalizeBet; main Usn graded/pending summaries; lastBets gradedBets.ev/evRisk',
  },
  {
    signal: 'marketStyleId',
    verdict: 'Market template field; no marketStyleId=9 arbitrage alert',
    detail:
      'The host reads ms from betDetails (falling back to marketTemplatesById[marketId].marketStyleId). The only client special-case is [87, 633].includes(marketStyleId) ? 10 : 100 for player-prop line figure scaling; the string "arbitrage" does not occur in any manager-tools asset. Odd/Even is marketId 9 (label "Odd or Even") / local market-registry behavior 9, not marketStyleId 9.',
    evidence:
      'main Hsn = e => [87,633].includes(e.marketStyleId) ? 10 : 100; no "arbitrage" literal in assets',
  },
  {
    signal: 'behavior',
    verdict: 'Market-template metadata, not per-wager player behavior',
    detail:
      'behavior is read from marketTemplatesById[id].behavior and used for market naming/line formatting; local market-registry maps behavior codes (e.g. 9 = odd/even, 74/87 = player props) for settlement, not player behavioral fingerprinting.',
    evidence:
      'JsModules-Despxt7p.js getMarketName/isMarketWithFigure; src/audit/market-registry.ts behavior table',
  },
  {
    signal: 'isSuspectedBot / ipAddress',
    verdict: 'Confirmed player/bet-row fields',
    detail:
      'The SPA maps isSuspectedBot onto player/bet rows (UI treats e.isSuspectedBot === "1"; mark-not-suspected sends { userId, notSuspectedBot: true }) and displays ipAddress in the IP Address column/player card. These are server-provided flags/values.',
    evidence:
      'main player object {agent, ipAddress, partnerUserID, partnerName, profile, isSuspectedBot}; free-bets-user-list mark-not-suspected mutation',
  },
  {
    signal: 'delay',
    verdict: 'No wager-level delay field; throttling is group/profile liveDelay + Bot Delay policy',
    detail:
      'No bet-row delay field exists in the manager-tools bet mapping; delay-shaped fields in bundle/assets are React scheduler/UI delays. Throttling/config lives in group/profile liveDelay and the botDelay policy endpoints (groups/botDelay/index.php: policy, enforce, override, clearOverride, clearTag, exempt, clear); blockManager maps propName liveDelay to form label "delay".',
    evidence:
      'host/main bet mapping has no delay field; blockManager liveDelay form; plive-contracts Bot Delay section',
  },
  {
    signal: 'Ticker / wager-server',
    verdict: 'wager-server literal absent',
    detail:
      'No "wager-server" string occurs in main bundle, host chunk, vendor or 21 components. Ticker links point to https://live-action-baalmface.ganchrow.com/#!/games/-1?subscribedEvents= and /login; realtime transport is wss://pandora.ganchrow.com (staging spandora).',
    evidence: '0 matches across 24 JS/HTML recon assets; ticker component endpoints',
  },
  {
    signal: 'Brand theme switch',
    verdict: 'common.partner <= 120 selects gs vs linepros theme class',
    detail:
      'Bundle code: const bwt = e => Number(e) <= 120; className = `manager-tools--common partner-${common.partner} ${bwt(common.partner) ? "gs" : "linepros"}`. It uses common.partner (from /api/v3/manager-tools/common/), not partnerId, and is a branding theme switch only. Both analyzed channels are LinePros products.',
    evidence: 'main bundle bwt/Swt around <=120; /api/v3/manager-tools/common/ fetch',
  },
  {
    signal: 'Data service',
    verdict: 'LpDataService active provider is WebSocket only',
    detail:
      'lp-data-service vendor is identical across both hosts; main initializes the shared worker with environment production and context { flavor, partnerId, flow: "manager-tools" }. The worker initializes the WebSocket provider (prod wss://pandora.ganchrow.com); HTTP https://p<flavor>.ganchrow.com and diffusion templates exist in vendor but are not initialized by this app. Typed wire contract (Socket.IO events, binary LpTopicEnvelope, room templates, cache/RFC6902 policy) lives in src/audit/lp-data-service.ts.',
    evidence: 'lp-data-service.iife.js identical hash; main b7e buildContext; w7e service setup',
  },
  {
    signal: 'platform-rollup.ts',
    verdict: 'tickets/legs/wagers segmentation confirmed; issue-concentration explanation unproven',
    detail:
      'PlatformRollupRow segments gslive tickets only (legs/wagers null), gsbuilder tickets+legs (wagers null) and fantasy402 wagers only (tickets/legs null), with overlap/inclusion-exclusion grand total and issuesPer1k denominator wagers for fantasy402 vs tickets otherwise. The statement that issues concentrate in automated Fantasy402 wagers vs complex Ganchrow tickets is an inference not encoded or proven by platform-rollup.',
    evidence:
      'src/audit/platform-rollup.ts (commit 2b85598; 3 tests); no per-domain issue concentration field',
  },
  {
    signal: 'acceptTime / logTime / delay',
    verdict:
      'Two row schemas: export rows use acceptTime/logTime; live ticker rows use accepted_time milliseconds',
    detail:
      'Export bet rows carry acceptTime (local server acceptance time), logTime (Unix log/placement time), delay (configured seconds), eventStartTime, and timeUntilScore; the audit derives acceptLatencySec as acceptTime - logTime with hour-offset normalization. The lazy ticker component uses accepted_time (milliseconds, used with Date.now() windows) plus rotation, side, wager_number, limit_ratio, results and misc.{player,xRate,offer_id,betGroupId,eventId}. Neither schema contains misc.placedTime or misc.startTime.',
    evidence:
      'JsModules-Despxt7p.js normalizeBet + shared getBetValues; index-Cq04sl2S.js bet row fields; components/ticker/ticker-bbbf386a8f.min.js',
  },
  {
    signal: 'supplementalConfirmation.windowEndTime',
    verdict:
      'Verified staleness boundary; acceptance after windowEndTime is a stale-confirmation signal',
    detail:
      'supplementalConfirmation is JSON with state and windowEndTime (milliseconds). The audit computes supplementalMarginSeconds = (windowEndTime - acceptTime) / 1000. A negative margin means the wager was accepted after the confirmation/correlation window expired; this is a staleness/correlation risk signal, not proof of manipulation by itself.',
    evidence:
      'JsModules-Despxt7p.js getBetValues supplementalConfirmation {state, windowEndTime}; local normalize.ts',
  },
  {
    signal: 'logDetails / eventResult game clock',
    verdict: 'logDetails is an admin note; game clock/period come from eventResult JSON',
    detail:
      'logDetails is free-text attached to bet logs via addBetLogEntries and is not a placement snapshot. formatResults parses eventResult JSON: score m/s, final e, period gp, game clock t (seconds, formatted mm:ss), update time tu, and manual flag x. Past-posting checks therefore use logTime, acceptTime, eventStartTime, timeUntilScore and result/calc timestamps, not logDetails.',
    evidence:
      'JsModules-Despxt7p.js shared.formatResults + addBetLogEntries; index-Cq04sl2S.js bet-log table',
  },
  {
    signal: 'tickerConnector / tickerController / rotation',
    verdict:
      'Present in lazy ticker component, not global on window.managerTools and not in main/JsModules chunks',
    detail:
      'components/ticker/ticker-bbbf386a8f.min.js defines gsDefine("ticker-connector") with addOnDataCallback(observer) -> observer.addWagerData(wagers) over an EventSource, and TickerController with this.wagers. Ticker rows expose accepted_time (ms), wager_number, rotation, side, figure, limit_ratio, results, feed_source, hasManualLine, wagertype, and misc.{player,xRate,offer_id,betGroupId,eventId,team1,team2,scores,groupName,wagertypeDescription}. The connector/controller are injected into the component and are not exported as window.managerTools.tickerConnector/tickerController, so DevTools snippets using those globals fail. Ticker rows also have no misc.placedTime or misc.startTime; use accepted_time for ticker timing and export logTime/acceptTime/eventStartTime for audit.',
    evidence:
      'components/ticker/ticker-bbbf386a8f.min.js gsDefine("ticker-connector") + TickerController; main/JsModules do not contain lazy component symbols',
  },
];

/* ------------------------------------------------------------------------- */
/* Wager type, state, Group SLE and SGP/BetBuilder contracts                */
/* ------------------------------------------------------------------------- */

export const MANAGER_TOOLS_BET_TYPE_NAMES = {
  0: 'straight',
  1: 'parlay',
  2: 'teaser',
} as const;

export type ManagerToolsBetTypeCode = keyof typeof MANAGER_TOOLS_BET_TYPE_NAMES;
export type ManagerToolsBetTypeName =
  (typeof MANAGER_TOOLS_BET_TYPE_NAMES)[ManagerToolsBetTypeCode];

/** Maps Manager Tools `shared.getBetTypeName(Number(type))` to its exact label. */
export function getManagerToolsBetTypeName(type: unknown): ManagerToolsBetTypeName {
  const code: ManagerToolsBetTypeCode = Number(type) === 1 ? 1 : Number(type) === 2 ? 2 : 0;
  return MANAGER_TOOLS_BET_TYPE_NAMES[code];
}

export const MANAGER_TOOLS_WAGER_STATE_LIFECYCLE = [
  { constant: 'BET_STATE_REJECTED', value: -1, label: 'reject', terminal: true },
  { constant: 'BET_STATE_PROCESSING', value: 0, label: 'processing', terminal: false },
  { constant: 'BET_STATE_PENDING', value: 1, label: 'pending', terminal: false },
  { constant: 'BET_STATE_COMPLETE', value: 2, label: 'complete', terminal: true },
  {
    constant: 'BET_STATE_ECO',
    value: 3,
    label: 'cashout',
    terminal: true,
    note: 'ECO = Early Cash Out (rendered as "cashout" by getBetValues), not eco-betting.',
  },
] as const;

export type ManagerToolsWagerStateValue =
  (typeof MANAGER_TOOLS_WAGER_STATE_LIFECYCLE)[number]['value'];

export function getManagerToolsWagerStateLabel(state: unknown): string {
  const parsed = Number(state);
  return (
    MANAGER_TOOLS_WAGER_STATE_LIFECYCLE.find((entry) => entry.value === parsed)?.label ?? 'unknown'
  );
}

export interface ManagerToolsGroupSleFieldContract {
  readonly field: string;
  readonly label: string;
  readonly meaning: string;
}

/**
 * Live Group SLE setting labels verified from the current `JsModules-Despxt7p.js`
 * (generated from the Group SLE grid settings map). These are the fields managers edit
 * per group/profile; `enableParlays=0` disables parlays and `blockBetBuilder` blocks SGP.
 */
export const MANAGER_TOOLS_GROUP_SLE_FIELDS: readonly ManagerToolsGroupSleFieldContract[] = [
  { field: 'liveDelay', label: 'Delay (secs)', meaning: 'Per-group live bet delay in seconds.' },
  { field: 'liveEventLimit', label: 'Max Bet By Event', meaning: 'Maximum live stake by event.' },
  { field: 'liveBetMinStraight', label: 'Min Bet', meaning: 'Minimum straight wager.' },
  { field: 'liveBetMaxStraight', label: 'Max Bet', meaning: 'Maximum straight wager.' },
  {
    field: 'enableParlays',
    label: 'Enable parlays',
    meaning: 'Boolean/0-1 switch; 0 disables parlays for the group.',
  },
  {
    field: 'blockBetBuilder',
    label: 'Block Bet Builder',
    meaning: 'Boolean switch that blocks Bet Builder / SGP wagers.',
  },
  {
    field: 'parlayOnly',
    label: 'Parlay on blocked markets',
    meaning: 'Allow a blocked market only when part of a parlay.',
  },
  {
    field: 'sgpParlayOnly',
    label: 'Same Game Parlay on blocked markets',
    meaning: 'Allow a blocked market only when part of an SGP.',
  },
  { field: 'liveBetMinParlay', label: 'Min bet parlay', meaning: 'Minimum parlay wager.' },
  { field: 'liveBetMaxParlay', label: 'Max bet parlay', meaning: 'Maximum parlay wager.' },
  {
    field: 'sgpLiveBetMaxParlay',
    label: 'Max bet same game parlay',
    meaning: 'Maximum SGP/Bet Builder wager.',
  },
  {
    field: 'maxSpreadTotalParlayRatio',
    label: 'Max Spread/Total parlay ratio',
    meaning: 'Correlation-risk cap for spread/total combinations in parlays.',
  },
  {
    field: 'maxAllowedParlayOdd',
    label: 'Max allowed parlay odds',
    meaning: 'Maximum combined parlay odds.',
  },
  {
    field: 'maxAllowedParlayWinByEvent',
    label: 'Max allowed parlay win by event',
    meaning: 'Maximum parlay win attributed to one event.',
  },
  { field: 'maxAllowedWinByEvent', label: 'Max Win By Event', meaning: 'Maximum win by event.' },
  { field: 'maxAllowedWinByBet', label: 'Max Bet Win', meaning: 'Maximum win by bet.' },
  {
    field: 'maxBetsAreRisk',
    label: 'Use risk rather than volume when enforcing limits',
    meaning: 'Limit-enforcement basis switch.',
  },
];

export interface ManagerToolsProfileKindContract {
  readonly kind: 'agent' | 'custom' | 'line-type' | 'player';
  readonly label: 'Agent' | 'Custom' | 'Line Type' | 'Player';
  readonly assignableSharedProfile: boolean;
}

/** Actual upstream profile kinds (`Ua` / `Psn` in main bundle). */
export const MANAGER_TOOLS_PROFILE_KINDS: readonly ManagerToolsProfileKindContract[] = [
  { kind: 'agent', label: 'Agent', assignableSharedProfile: true },
  { kind: 'custom', label: 'Custom', assignableSharedProfile: true },
  { kind: 'line-type', label: 'Line Type', assignableSharedProfile: true },
  { kind: 'player', label: 'Player', assignableSharedProfile: false },
] as const;

/**
 * Market-focus categories observed in server `metadata.marketIdsByCategory`
 * (distinct from upstream profile kinds `agent | custom | line-type | player`).
 * Only `"Main Lines"` is a hardcoded literal in the client bundle.
 */
export const MANAGER_TOOLS_MARKET_CATEGORIES = [
  'Main Lines',
  'Game Props',
  'Player Props',
  'Score Props',
  'Outrights',
  'Parlay Specials',
  'Same Game Parlay',
  'Empty',
] as const;

export const MANAGER_TOOLS_SGP_CLASSIFICATION_CONTRACT = {
  sameProduct: true,
  evidence: [
    'Multiple legs on the same eventId/eID in one betGroupId.',
    'betDetails.lg correlated leg group marker (profile correlatedSgpLegs).',
    'betDetails.ms marketStyleId, falling back to marketTemplatesById[marketId].marketStyleId.',
    'marketIdsByCategory["Same Game Parlay"] and ["Parlay Specials"] categories.',
  ],
  fields: {
    marketId: 'betDetails.m',
    marketStyleId: 'betDetails.ms (fallback marketTemplatesById[marketId].marketStyleId)',
    correlatedLegGroup: 'betDetails.lg',
  },
  caution:
    'The current Manager Tools bundle has no literal marketTemplateId field; m is the marketId and ms is marketStyleId. marketStyleId is not itself an SGP flag, and the only client special-case is [87,633] figure scaling. No list of BetBuilder-specific marketStyleId values exists in the bundle; isolate SGP with same-event multi-leg + betDetails.lg correlated group evidence instead of filtering ms values alone.',
} as const;

export const MANAGER_TOOLS_MANUAL_LINE_WAGERTYPE = 1155 as const;

export const MANAGER_TOOLS_WAGER_TICKER_COLUMNS = [
  'betGroupId',
  'wager_number',
  'acceptedTime',
  'playerId',
  'amount',
  'limit_ratio',
  'rotation',
  'teams',
  'scores',
  'description',
  'price',
  'group',
  'partner',
  'sport',
  'league',
  'total_picks',
  'agent',
  'hasManualLine',
  'wagertypeDescription',
] as const;

export const MANAGER_TOOLS_WAGER_TICKER_CONTRACT = {
  componentTag: 'wager-ticker',
  controllerClass: 'TickerController',
  transport: {
    module: 'ticker-connector',
    protocol: 'EventSource',
    urlField: 'signin.tickerUrl',
    withCredentials: true,
  },
  storageKey: 'manager-tools-ticker',
  manualLineWagerType: MANAGER_TOOLS_MANUAL_LINE_WAGERTYPE,
  manualLineRule: 'Boolean(row.hasManualLine) || Number(row.wagertype ?? row.wagerType) === 1155',
  manualLineCssClass: '-has-manual',
  largeWagerThresholds: {
    largeHouseRisk: 200,
    veryLargeHouseRisk: 500,
    formula: 'Math.min(...row.results) / -(row.misc?.xRate || 1)',
    cssClasses: { large: '-large', veryLarge: '-very-large' },
  },
  burstCounter: {
    module: 'wager-counter',
    classifier: '[rotation, misc.offer_id, side].join(":")',
    notifierModule: 'html5-notifier',
    maxConcurrentNotifications: 10,
  },
  limitRatioFormula: 'Math.round(100 * Math.min(limit_ratio, 1)) + "%"',
  newBetWindowMs: 20_000,
  staleBatchCutoffMs: 15_552_000,
  staleBatchCutoffHours: 4.32,
  excludeSyntheticRule: '!row.isSynthetic',
  miscFields: ['player', 'eventId', 'team1', 'team2', 'scores', 'xRate', 'offer_id'],
  columns: MANAGER_TOOLS_WAGER_TICKER_COLUMNS,
  consoleCaveats: [
    'window.managerTools.tickerController does not exist (TickerController is instantiated inside the wager-ticker component).',
    'w.misc.startTime does not exist in ticker-bbbf386a8f.min.js; past-post timing checks must use export eventStartTime / timeUntilScore.',
    'Ticker playerId column reads e.data.misc.player via valueGetter; side is a numeric 0-based index passed as side + 1 to formatMarket.',
    'Exclude synthetic rows (!row.isSynthetic) before auditing live ticker batches.',
    '15552e3 ms is 4.32 hours (not ~18 days); live ticker drops rows older than 4.32h.',
  ],
} as const;

export interface ManagerToolsTickerWagerSize {
  readonly houseRisk: number | null;
  readonly tier: 'very_large' | 'large' | 'normal' | 'unknown';
  readonly isLarge: boolean;
  readonly isVeryLarge: boolean;
}

/**
 * Mirrors upstream `ticker-bbbf386a8f.min.js` `checkForLargeWager`:
 * normalizes worst-case leg result against `misc.xRate` (200 = large, 500 = very large).
 */
export function classifyManagerToolsTickerWagerSize(
  row:
    | {
        readonly results?: readonly unknown[] | null;
        readonly misc?: { readonly xRate?: unknown } | null;
      }
    | null
    | undefined,
): ManagerToolsTickerWagerSize {
  if (!row || !Array.isArray(row.results)) {
    return { houseRisk: null, tier: 'unknown', isLarge: false, isVeryLarge: false };
  }
  const finiteResults: number[] = [];
  for (const val of row.results) {
    const n = Number(val);
    if (Number.isFinite(n)) finiteResults.push(n);
  }
  if (finiteResults.length === 0) {
    return { houseRisk: null, tier: 'unknown', isLarge: false, isVeryLarge: false };
  }
  const rawRate = Number(row.misc?.xRate);
  const xRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;
  const houseRisk = Math.min(...finiteResults) / -xRate;
  if (!Number.isFinite(houseRisk)) {
    return { houseRisk: null, tier: 'unknown', isLarge: false, isVeryLarge: false };
  }
  const isVeryLarge = houseRisk >= 500;
  const isLarge = houseRisk >= 200;
  return {
    houseRisk,
    tier: isVeryLarge ? 'very_large' : isLarge ? 'large' : 'normal',
    isLarge,
    isVeryLarge,
  };
}

function isTruthyFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === '1' || normalized === 'true';
  }
  return false;
}

function parseStrictWagerTypeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Mirrors upstream `ticker-bbbf386a8f.min.js` `checkForManualLine`:
 * matches `hasManualLine` or `wagertype === 1155` (optionally excluding `isSynthetic` rows).
 */
export function isManagerToolsManualLineWager(
  row:
    | {
        readonly hasManualLine?: unknown;
        readonly wagertype?: unknown;
        readonly wagerType?: unknown;
        readonly isSynthetic?: unknown;
      }
    | null
    | undefined,
  options: { readonly excludeSynthetic?: boolean } = {},
): boolean {
  if (!row || typeof row !== 'object') return false;
  if (options.excludeSynthetic && isTruthyFlag(row.isSynthetic)) return false;
  if (isTruthyFlag(row.hasManualLine)) return true;
  const code = parseStrictWagerTypeInt(row.wagertype ?? row.wagerType);
  return code === MANAGER_TOOLS_MANUAL_LINE_WAGERTYPE;
}

export const MANAGER_TOOLS_UNGRADED_EXOTICS_CONTRACT = {
  componentName: 'ungradedExotics',
  bundleFile: 'ungradedExotics-059a462263.min.js',
  sourceMapHint: 'ungradedExotics-059a462263.min.js.map',
  modules: [
    'ungraded-exotics-controller',
    'results-modal-content',
    'player-prop-results-modal-content',
    'matchup-list-modal-content',
    'contest-list-modal-content',
    'contest-modal-content',
    'overs-modal-content',
    'dead-heat-modal-content',
    'ungraded-exotics',
  ],
  readOnlyEndpoints: [
    {
      method: 'GET',
      path: '/manager-tools/ungradedExotics/',
      query: ['eventId'],
      purpose: 'List ungraded exotic offerings and outcome state per event',
    },
    {
      method: 'GET',
      path: '/manager-tools/ungradedExotics/contests/',
      query: ['eventId', 'periodId'],
      purpose: 'List contest participants for an event/period',
    },
    {
      method: 'GET',
      path: '/manager-tools/ungradedExotics/completeList/',
      query: ['eventId'],
      purpose: 'Fetch complete contest offering list',
    },
    {
      method: 'GET',
      path: '/manager-tools/outcomes/',
      query: [],
      purpose: 'Cached outcome ID -> label lookup (JsModules outcomes module)',
    },
  ],
  mutatingEndpoints: [
    {
      action: 'gradeExotics',
      method: 'POST',
      path: '/manager-tools/ungradedExotics/',
      bodyKeys: ['outcomes', 'description'],
    },
    {
      action: 'gradeDeadHeat',
      method: 'POST',
      path: '/manager-tools/ungradedExotics/deadHeat/',
      bodyKeys: ['eventId', 'periodId', 'marketId', 'side', 'figure', 'deadHeat'],
    },
    {
      action: 'setContestWinners',
      method: 'POST',
      path: '/manager-tools/ungradedExotics/contests/',
      bodyKeys: ['eventId', 'winners', 'periodId'],
    },
    {
      action: 'gradeExoticResults',
      method: 'POST',
      path: '/manager-tools/ungradedExotics/results/',
      bodyKeys: ['eventId', 'periods', 'statisticId'],
    },
    {
      action: 'gradePlayerPropResults',
      method: 'POST',
      path: '/manager-tools/ungradedExotics/playerPropResults/',
      bodyKeys: ['eventId', 'results'],
    },
    {
      action: 'setMatchupListWinners',
      method: 'POST',
      path: '/manager-tools/ungradedExotics/matchupListWinners/',
      bodyKeys: ['eventId', 'periodId', 'marketId', 'matchupIds'],
    },
    {
      action: 'gradeOvers',
      method: 'POST',
      path: '/manager-tools/ungradedExotics/overs/',
      bodyKeys: ['eventId', 'period', 'side', 'overs'],
    },
  ],
  modalDispatchOrder: [
    {
      predicate: 'statIds[market]',
      opener: '_openStats',
      endpoint: '/manager-tools/ungradedExotics/results/',
    },
    {
      predicate: 'isOvers(market)',
      opener: '_openOvers',
      endpoint: '/manager-tools/ungradedExotics/overs/',
    },
    {
      predicate: 'isSingleOutcomeOfferingList(+market)',
      opener: '_openOfferingList',
      endpoint: '/manager-tools/ungradedExotics/matchupListWinners/',
    },
    {
      predicate: 'isRankedContest(market)',
      opener: '_openContest',
      endpoint:
        '/manager-tools/ungradedExotics/contests/ + /manager-tools/ungradedExotics/completeList/',
    },
    {
      predicate: 'isPlayerPropWithFigure(market)',
      opener: '_openPlayerProps',
      endpoint: '/manager-tools/ungradedExotics/playerPropResults/',
    },
  ],
  binaryFigurePacking: {
    formula:
      'high = ((abs & 0xFFFFFFFF) >> 16) / (factor0 * sign); low = (abs & 0xFFFF) / (factor1 * sign)',
    playerPropScaleRule: '[87, 633].includes(Number(marketId)) ? 10 : 100',
    contestantIdMask: 'figure & 0xFFFF (lower 16 bits in player-prop grading)',
  },
  auditUses: [
    'Read-only pending exotic backlog visibility via GET /manager-tools/ungradedExotics/?eventId=',
    'Explains dead-heat partial payouts (deadHeat [position, ...tiedCounts]) in settlement oracle review',
    'Decodes binary-packed figure values (exact score, winning margin, tennis game/point, cricket over/runs, player-prop line + contestantId)',
    'Correlates manual exotic grading paths with MANUALLY_GRADED_SETTLEMENT and ADMIN_MANUAL_INTERVENTION findings',
  ],
} as const;

export interface DecodedManagerToolsBinaryFigure {
  readonly high: number;
  readonly low: number;
  readonly sign: 1 | -1 | 0;
  readonly scaledPlayerPropLine: number | null;
  readonly contestantId: number | null;
}

/**
 * Mirrors upstream `JsModules-Despxt7p.js` `extractBinaryStoredFigure(figure, marketId)`
 * used by `ungradedExotics-059a462263.min.js` for packed scores, margins, and player props.
 */
export function decodeManagerToolsBinaryFigure(
  figure: number,
  options: {
    readonly factor?: number | readonly [number, number];
    readonly marketId?: number | string | null;
    readonly isPlayerProp?: boolean;
  } = {},
): DecodedManagerToolsBinaryFigure {
  if (!Number.isFinite(figure) || figure === 0) {
    return {
      high: 0,
      low: 0,
      sign: 0,
      scaledPlayerPropLine: options.isPlayerProp ? 0 : null,
      contestantId: options.isPlayerProp ? 0 : null,
    };
  }
  const sign: 1 | -1 = figure < 0 ? -1 : 1;
  const abs = Math.abs(figure);
  const rawHigh = (abs >>> 0) >>> 16;
  const rawLow = abs & 0xffff;
  const rawFactor = options.factor;
  const safeFactor = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : 1;
  const f0 = Array.isArray(rawFactor) ? safeFactor(rawFactor[0]) : safeFactor(rawFactor);
  const f1 = Array.isArray(rawFactor) ? safeFactor(rawFactor[1]) : safeFactor(rawFactor);
  const high = rawHigh / (f0 * sign);
  const low = rawLow / (f1 * sign);
  if (options.isPlayerProp) {
    const mid = Number(options.marketId);
    const divisor = mid === 87 || mid === 633 ? 10 : 100;
    return {
      high,
      low,
      sign,
      scaledPlayerPropLine: high / divisor,
      contestantId: rawLow,
    };
  }
  return {
    high,
    low,
    sign,
    scaledPlayerPropLine: null,
    contestantId: null,
  };
}

export const MANAGER_TOOLS_UNREMITTABLE_PAUSED_SENTINEL = 2_147_483_647 as const;

export const MANAGER_TOOLS_UNREMITTABLE_CONTRACT = {
  componentName: 'unremittable',
  bundleFile: 'unremittable-83fa50271b.min.js',
  sourceMapHint: 'unremittable-83fa50271b.min.js.map',
  customElementTag: 'unremittable-bets',
  readOnlyEndpoint: {
    method: 'GET',
    path: '/manager-tools/unremittable/',
    purpose: 'List graded bets whose settlement remittance back to the partner wallet failed',
  },
  mutatingEndpoint: {
    method: 'POST',
    path: '/manager-tools/unremittable/',
    actions: ['retry', 'delete', 'pause'],
    bodyKeys: ['action', 'betIds'],
  },
  columns: [
    'ticketNumber',
    'betId',
    'partnerUserId',
    'userId',
    'betAmount',
    'resultAmount',
    'partnerID',
    'gameStartTime',
    'retryAfter',
    'requestsToPartner',
  ],
  betDetailsFlattening:
    'Client parses JSON string row.betDetails and Object.assigns fields onto the row before grid binding',
  retryAfterSentinels: {
    queuedRule: 'retryAfter <= nowSec',
    pausedRule: 'retryAfter >= 2147483647 (INT32_MAX)',
    scheduledRule: 'otherwise epoch seconds timestamp',
  },
} as const;

export type ManagerToolsUnremittableRetryState = 'queued' | 'paused' | 'scheduled' | 'unknown';

export function classifyManagerToolsUnremittableRetryState(
  retryAfter: unknown,
  nowSec = Math.floor(Date.now() / 1000),
): ManagerToolsUnremittableRetryState {
  let parsed: number | null = null;
  if (typeof retryAfter === 'number' && Number.isFinite(retryAfter)) {
    parsed = retryAfter;
  } else if (typeof retryAfter === 'string' && /^-?\d+(?:\.\d+)?$/.test(retryAfter.trim())) {
    const n = Number(retryAfter.trim());
    if (Number.isFinite(n)) parsed = n;
  }
  if (parsed === null) return 'unknown';
  if (parsed >= MANAGER_TOOLS_UNREMITTABLE_PAUSED_SENTINEL) return 'paused';
  if (parsed <= nowSec) return 'queued';
  return 'scheduled';
}

export interface NormalizedManagerToolsUnremittableRow {
  readonly betId: string | null;
  readonly ticketNumber: string | null;
  readonly partnerUserId: string | null;
  readonly partnerId: string | null;
  readonly betAmount: number | null;
  readonly resultAmount: number | null;
  readonly gameStartTimeSec: number | null;
  readonly retryAfterSec: number | null;
  readonly retryState: ManagerToolsUnremittableRetryState;
  readonly requestsToPartner: number | null;
}

function readOptionalFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function readOptionalString(value: unknown): string | null {
  if (typeof value === 'string') {
    const t = value.trim();
    return t || null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

export function normalizeManagerToolsUnremittableRow(
  raw: unknown,
  nowSec = Math.floor(Date.now() / 1000),
): NormalizedManagerToolsUnremittableRow | null {
  if (!isPlainObjectRecord(raw)) return null;
  let merged: Record<string, unknown> = { ...raw };
  const details = raw.betDetails;
  if (isPlainObjectRecord(details)) {
    merged = { ...raw, ...details };
  } else if (typeof details === 'string' && details.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(details);
      if (isPlainObjectRecord(parsed)) {
        merged = { ...raw, ...parsed };
      }
    } catch {
      // Preserve raw row fields even if betDetails contains malformed JSON.
    }
  }
  const retryAfterSec = readOptionalFiniteNumber(merged.retryAfter);
  return {
    betId: readOptionalString(merged.betId),
    ticketNumber: readOptionalString(merged.ticketNumber),
    partnerUserId: readOptionalString(merged.partnerUserId),
    partnerId: readOptionalString(merged.partnerID ?? merged.partnerId),
    betAmount: readOptionalFiniteNumber(merged.betAmount),
    resultAmount: readOptionalFiniteNumber(merged.resultAmount),
    gameStartTimeSec: readOptionalFiniteNumber(merged.gameStartTime),
    retryAfterSec,
    retryState: classifyManagerToolsUnremittableRetryState(retryAfterSec, nowSec),
    requestsToPartner: readOptionalFiniteNumber(merged.requestsToPartner),
  };
}

export const MANAGER_TOOLS_LIVE_EVENTS_CONTRACT = {
  componentName: 'liveEvents',
  bundleFile: 'liveEvents-2f8bec425e.min.js',
  sourceMapHint: 'liveEvents-2f8bec425e.min.js.map',
  endpoint: '/manager-tools/liveEvents/',
  permissionKeys: [
    'events/live-events',
    'events/finished-events',
    'events/finished-events-no-result',
  ],
  accessNote:
    'Staff-level permission required; standard agent sessions receive 403 unless explicitly granted.',
  autoRefreshMs: 30_000,
  columns: [
    'id',
    'Country',
    'Sport',
    'League',
    'sportLeague',
    'team1',
    'team2',
    'startTime',
    'finishTime',
    'currentState',
    'wagerCount',
    'actions',
    'halftime',
    'status',
    'blocking',
    'logs',
    'results',
    'templateNames',
  ],
  stateLifecycle: [
    { code: 0, label: 'bettable', cssSuffix: '-event-bettable' },
    { code: 1, label: 'blocked', cssSuffix: '-event-blocked' },
    { code: 2, label: 'not_bettable', cssSuffix: '-event-not-bettable' },
    { code: 3, label: 'finished', cssSuffix: '-event-finished' },
  ],
  readOnlyActions: [
    {
      method: 'GET',
      action: null,
      query: [],
      purpose: 'List active live events (getLiveEvents)',
    },
    {
      method: 'GET',
      action: 'finished',
      query: ['eventId', 'from', 'to'],
      purpose: 'List finished events in window (getFinishedEvents)',
    },
    {
      method: 'GET',
      action: 'finished-no-results',
      query: [],
      purpose: 'List finished events still awaiting results/grading (getFinishedEventsNoResults)',
    },
    {
      method: 'GET',
      action: 'blocked-markets',
      query: ['eventId'],
      purpose: 'List blocked markets for an event (getBlockedMarkets)',
    },
    {
      method: 'POST',
      action: 'show-log',
      bodyKeys: ['eventId', 'action'],
      purpose: 'Fetch event audit log (showEventLog)',
    },
    {
      method: 'POST',
      action: 'event-coefficients',
      bodyKeys: ['eventId', 'action'],
      purpose: 'Fetch SGP / market correlation coefficients snapshot (getCoefficientsByEventId)',
    },
  ],
  mutatingActions: [
    { action: 'blocked-markets', bodyKeys: ['eventId', 'blockedMarkets', 'action'] },
    { action: 'finish-event', bodyKeys: ['eventId', 'action'] },
    { action: 'inactivate-event', bodyKeys: ['eventId', 'action'] },
    { action: 'unfinish-event', bodyKeys: ['eventId', 'action'] },
    { action: 'cancel-event', bodyKeys: ['eventId', 'action'] },
    { action: 'regrade-event', bodyKeys: ['eventId', 'action'] },
    { action: 'ungrade-event', bodyKeys: ['eventId', 'action'] },
    { action: 'toggle-halftime', bodyKeys: ['eventId', 'newHalftime', 'action'] },
    { action: 'add-message', bodyKeys: ['eventId', 'message', 'action'] },
    { action: 'block-event', bodyKeys: ['eventId', 'state', 'action'] },
    { action: 'block-events', bodyKeys: ['eventIds', 'state', 'action'] },
    { action: 'save-scores', bodyKeys: ['eventId', 'scores', 'isFinished', 'action'] },
  ],
} as const;

/* ------------------------------------------------------------------------- */
/* Customer management, profile/rating & SLE/parlay semantics                */
/* ------------------------------------------------------------------------- */

export const MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT: readonly ManagerToolsSignalContractEntry[] =
  [
    {
      signal: 'Group SLE explicit limit fields',
      verdict: 'Confirmed in live Group SLE settings map',
      detail:
        'The Group SLE grid settings include liveBetMaxStraight, liveBetMinStraight, enableParlays, blockBetBuilder, parlayOnly, sgpParlayOnly, liveBetMaxParlay, sgpLiveBetMaxParlay, maxSpreadTotalParlayRatio, maxAllowedParlayOdd and maxAllowedParlayWinByEvent. enableParlays is a Yes/No switch and blockBetBuilder independently blocks Bet Builder/SGP. The correlation cap is labeled "Max Spread/Total parlay ratio".',
      evidence: 'JsModules-Despxt7p.js group SLE field label map; group-sle-controller',
    },
    {
      signal: 'shared getBetTypeName and BET_STATE lifecycle',
      verdict: 'Confirmed',
      detail:
        'shared.getBetTypeName maps type 0/default -> straight, 1 -> parlay, 2 -> teaser. Wager states are -1 REJECTED, 0 PROCESSING, 1 PENDING, 2 COMPLETE, 3 ECO (Early Cash Out, rendered as "cashout" by getBetValues — not eco-betting).',
      evidence: 'JsModules-Despxt7p.js shared.getBetTypeName + BET_STATE_* constants',
    },
    {
      signal: 'SGP / BetBuilder classification',
      verdict:
        'Confirmed as same product; use same-event multi-leg + lg/ms/template tags, not a literal marketTemplateId field',
      detail:
        'Bet Builder and Same Game Parlay are the same product. SGP legs share an eventId within one betGroupId; the client also carries betDetails.lg (correlated leg group), betDetails.ms (marketStyleId, falling back to marketTemplatesById[marketId].marketStyleId), and marketIdsByCategory has explicit "Same Game Parlay" and "Parlay Specials" buckets. There is no literal marketTemplateId field in the current bundle. marketStyleId is not by itself an SGP flag.',
      evidence:
        'JsModules-Despxt7p.js normalizeBet betDetails {k,sk,d,m,ms}; marketIdsByCategory; no marketTemplateId literal',
    },
    {
      signal: 'Wager ticker row schema & checkForManualLine',
      verdict: 'Confirmed in ticker-bbbf386a8f.min.js; console snippets require corrections',
      detail:
        'checkForManualLine flags rows when hasManualLine is truthy OR wagertype === 1155 (applies -has-manual CSS class). limit_ratio is capped at 100%, accepted_time is epoch ms (20s new-bet window, 15552000ms stale cutoff), and synthetic rows (!isSynthetic) are filtered out. window.managerTools.tickerController and w.misc.startTime do not exist in the bundle; playerId column reads e.data.misc.player.',
      evidence: 'components/ticker/ticker-bbbf386a8f.min.js checkForManualLine & columnDefs',
    },
    {
      signal: 'ungradedExotics grading workflows & binary figure packing',
      verdict: 'Confirmed in ungradedExotics-059a462263.min.js + JsModules-Despxt7p.js',
      detail:
        '9 gsDefine modules cover 4 read-only GET endpoints (ungradedExotics/, contests/, completeList/, outcomes/) and 7 mutating POST grading endpoints (gradeExotics, gradeDeadHeat, setContestWinners, gradeExoticResults, gradePlayerPropResults, setMatchupListWinners, gradeOvers). Packed figures store high 16 bits = value and low 16 bits = secondary/contestantId, scaled by 10 for markets 87/633 else 100 on player props.',
      evidence:
        'components/ungradedExotics/ungradedExotics-059a462263.min.js; extractBinaryStoredFigure',
    },
    {
      signal: 'unremittable partner settlement remittance queue',
      verdict: 'Confirmed in unremittable-83fa50271b.min.js',
      detail:
        'GET /manager-tools/unremittable/ lists graded bets whose settlement callback failed to remit back to the partner wallet (flattens JSON betDetails onto rows). POST accepts { action: "retry" | "delete" | "pause", betIds }. retryAfter <= nowSec is queued, >= 2147483647 (INT32_MAX) is paused.',
      evidence: 'components/unremittable/unremittable-83fa50271b.min.js',
    },
    {
      signal: 'liveEvents controller actions, read-only queries & SGP coefficients',
      verdict: 'Confirmed in liveEvents-2f8bec425e.min.js (staff-gated)',
      detail:
        'Single /manager-tools/liveEvents/ multiplexer with 6 read-only calls (live, finished, finished-no-results, blocked-markets GET, show-log POST, event-coefficients POST) and 12 mutating POST actions. Event states 0..3 (bettable, blocked, not_bettable, finished) stay isolated from bet-row state codes. Current agent session lacks events/live-events permission.',
      evidence: 'components/liveEvents/liveEvents-2f8bec425e.min.js',
    },
    {
      signal: 'users-list-controller / usersList',
      verdict: 'Confirmed List Players grid; profile fields groupName + kind',
      detail:
        'List Players grid calls requestor.getJson("/manager-tools/usersList/") (users-list module) and /manager-tools/agents/index.php?name= for sub-agents; search types Agent Name / Profile / Player Name plus include-subagents. Columns include Player username -> users/find, Agent, Profile (field groupName), Profile kind (field kind), Last Bets -> events/bet-history, Profile edit link using groupId -> users/profiles, and Player Report -> reports/users with filterText=username and filterKind=player.',
      evidence: 'components/usersList/usersList-*.min.js; usersList.html',
    },
    {
      signal: 'group-sle-controller / groupSle',
      verdict:
        'Confirmed group SLE grid + market overrides; "Special Limit Entries" expansion unverified',
      detail:
        'group-sle-manager uses requestor GET /manager-tools/groups/ with {group, withSle:true} and POST /manager-tools/groups/ {group, onlySle:true, sle, id}. group-sle-model rows carry sleId, type, {type}Id, periodId, marketId and sportId/leagueId; UI has Add by Sport / Add by League / Add by Event buttons plus market columns and GROUP_SLE_FIELDS context options. The literal phrase "Special Limit" does not occur in any asset; SLE expansion is not stated by the bundle.',
      evidence: 'components/groupSle/groupSle-*.min.js + groupSle.html; host group-sle-model',
    },
    {
      signal: '/manager-tools/groups/ & /manager-tools/usersList/ via requestor',
      verdict: 'Confirmed',
      detail:
        'group-sle-manager calls requestor.getJson/postJson("/manager-tools/groups/"); users-list calls requestor.getJson("/manager-tools/usersList/") and /manager-tools/agents/index.php; host requestor adds x-gs-session and transport semantics documented in plive-contracts.',
      evidence: 'gsDefine("group-sle-manager"), gsDefine("users-list") module definitions',
    },
    {
      signal: 'Customer rating & profile assignment',
      verdict:
        'Partly confirmed: manual rating exists as separate group/profile rating screen; Sharp/Square/VIP labels rejected',
      detail:
        'Player Ratings route /users/player-ratings (gated o && users/user-groups && users/player-ratings, where o is the prematch/flavor guard) uses GET/POST /manager-tools/playerRatings/ with {playerRatings:[{groupId, rating}]} and DELETE /manager-tools/playerRatings/index.php; table columns groupId/groupName/rating; reports grid has hidden playerRating column averaging rating by groupName. Separately, player card save sends POST /manager-tools/users/ {userId, sportGroup, isBlocked, comments, frozenGroup} assigning a group/profile from allGroups kind !== "player"; usePlayerProfile is true when the assigned group kind is "player". Player Report is a row link to reports/users?text=<username>&searchBy=player. No "Sharp" or "VIP" strings occur (0 matches); "Square" appears only in vendor geometry code.',
      evidence:
        'main bundle Exn/Dvn playerRatings form; Dsn player card save; usersList Player Report link',
    },
    {
      signal: 'Profile kinds',
      verdict: 'Correction: actual profile kinds are agent | custom | line-type | player',
      detail:
        'Bundle constant Ua = { agent: "agent", custom: "custom", lineType: "line-type", player: "player" } with labels Agent, Custom, Line Type, Player; allGroups filter uses kind !== "player" for assignable shared profiles. "Main Lines", "Game Props", "Player Props", "Score Props", "Outrights" and "Empty" are market categories, not profile kinds: only "Main Lines" is a literal (hardcoded default category with preferred ordering Spread/Total/2 way/3 way/Team 1 total/Team 2 total); categories otherwise come from server metadata marketIdsByCategory. Game Props, Score Props and Outrights have 0 occurrences; Player Props appears only in ungradedExotics copy.',
      evidence: 'main Psn/Ua; host marketIdsByCategory/simpleMarketNamesWithCategory; string scan',
    },
    {
      signal: 'maxSpreadTotalParlayRatio',
      verdict: 'Field + label confirmed; enforcement/ratio semantics server-side inference',
      detail:
        'GROUP_SLE_FIELDS entry: label "Max Spread/Total parlay ratio", formatter n; groupSle isValidValue accepts !isNaN(e) (numeric). The client only displays/formats/validates the input; it does not enforce correlation ratios. The claim that it limits risk ratio between Spread and Total parlays is inferred from the label and must be verified server-side.',
      evidence: 'host GROUP_SLE_FIELDS.maxSpreadTotalParlayRatio; groupSle isValidValue',
    },
    {
      signal: 'eventCoefficients / rfc6902 SGP updates',
      verdict:
        'Partial: room template + diff patches confirmed; one-leg trigger not client-implemented',
      detail:
        'LpDataService (production wss://pandora.ganchrow.com; Socket.IO transports:["websocket"], reconnectionAttempts:5, namespace "/") emits subscribe/unsubscribe/getCache and receives room topics via socket.onAny. Binary topic args inflate then UTF-8 JSON parse to LpTopicEnvelope {ti?:{t?,lfh?,h?},isDiff?,payload?:T|JsonPatchOp[],parsedPayload?:T}. A full snapshot loads when the room is uncached or isDiff !== true; otherwise rfc6902.applyPatch applies when cached topicInfo.timestamp <= ti.t, stale updates return cached, and patch errors emit getCache([room]) plus return cached payload. eventCoefficients uses template {flavor}.{flow}.{lineset}.eventCoefficients.{eventId} (outgoing lineset is btoa(btoa(upper-case, underscores to spaces))). liveEvents exposes POST /manager-tools/liveEvents/ {eventId, action:"event-coefficients"}; leg-selection-triggered coefficient diffs remain server-side inference.',
      evidence:
        'plive-contracts LpDataService section; liveEvents component event-coefficients action; vendor templates/rfc6902',
    },
    {
      signal: 'enableParlays',
      verdict: 'Field confirmed in GROUP_SLE_FIELDS; "market template" wording inaccurate',
      detail:
        'Boolean 0/1 toggle in GROUP_SLE_FIELDS (label "Enable parlays", formatter d; groupSle isValidValue checks [0,1].includes(+e)). It is an SLE row field on a group profile, where rows target sport/league/event plus period/market columns; it is not a global market-template field. Server enforcement is assumed.',
      evidence: 'host GROUP_SLE_FIELDS.enableParlays; groupSle isValidValue',
    },
    {
      signal: 'sgpLiveBetMaxParlay',
      verdict: 'Confirmed SLE field; independent-of-straight-limits claim unproven',
      detail:
        'GROUP_SLE_FIELDS entry label "Max bet same game parlay"; groupSle isValidValue requires Number(e) >= 0. The client validates/renders the value only; the server enforces the cap. "Independent of standard straight bet limits" is not statically provable from the client.',
      evidence: 'host GROUP_SLE_FIELDS.sgpLiveBetMaxParlay; groupSle isValidValue',
    },
    {
      signal: 'blockEventBeforeStartTime / allowHalftimeOnly',
      verdict:
        'Correction: blockEventBeforeStartTime is prematch numeric hours; allowHalftimeOnly is SLE boolean',
      detail:
        'GROUP_SLE_FIELDS flavor-specific spread: live flavor exposes blockTimeBeforeFinal (secs); non-live/prematch exposes blockEventBeforeStartTime (hours). groupSle isValidValue treats blockEventBeforeStartTime as numeric ((e=+e)||0===e), not a 0/1 toggle. allowHalftimeOnly is a 0/1 boolean (label "Allow halftime only wagers").',
      evidence: 'host GROUP_SLE_FIELDS flavor spread; groupSle isValidValue',
    },
    {
      signal: 'blockBetBuilder',
      verdict: 'Confirmed SLE boolean; row granularity broader than sport/league',
      detail:
        'GROUP_SLE_FIELDS entry label "Block Bet Builder", formatter d; groupSle isValidValue restricts to [0,1]. SLE grid supports Add by Sport, Add by League, Add by Event plus period/market columns, so rows are not limited to sport/league level. "Instantly disables SGP" and profile-wide effect are server-side assumptions not verifiable from the client.',
      evidence: 'host GROUP_SLE_FIELDS.blockBetBuilder; groupSle.html add buttons; group-sle-model',
    },
    {
      signal: 'usersList partnerUserId',
      verdict: 'Correction: partnerUserId is a link query param, not a grid row field',
      detail:
        'The List Players grid row fields are username (Player), agent, groupName (Profile), kind (Profile kind), groupId (profile link), plus link builders. partnerUserId appears only in link cellRenderer argsExtractor params (partnerUserId: e.username) for users/find and events/bet-history; the raw API row field used by the grid is username. Other player APIs use partnerUserID with a capital ID.',
      evidence: 'components/usersList/usersList-*.min.js cellRendererParams',
    },
    {
      signal: 'lp-data-service EVENT_COEFFICIENTS / lineset / flavor',
      verdict: 'Confirmed in vendor IIFE',
      detail:
        'Vendor lp-data-service.iife.js defines m.EVENT_COEFFICIENTS="eventCoefficients" and all 18 room contracts, including eventCoefficients "{flavor}.{flow}.{lineset}.eventCoefficients.{eventId}" and eventData "{flavor}.{flow}.{lineset}.eventData". Socket.IO client emits subscribe (string[] or Array<{roomName,lastHash}>), unsubscribe and getCache; lifecycle events are connect/connect_error/disconnect/error/exception and acks are subscribed/unsubscribed; room payloads arrive on socket.onAny and parse as binary-inflated LpTopicEnvelope. eventFromServer and exception are client EventTarget emissions, not Socket.IO events. WebSocket provider environments: production wss://pandora.ganchrow.com, staging wss://spandora.ganchrow.com, development ws://localhost:3000; socket options transports:["websocket"], reconnectionAttempts:5, namespace "/". HTTP template https://p<flavor>.ganchrow.com and diffusion exist in vendor but the shared worker initializes WebSocket only. Cache TTL 43200000 ms, max 1000 entries, cleanup 1800000 ms; rfc6902.applyPatch applies isDiff with monotonic timestamps and getCache([room]) on patch errors. patchFailurePolicy returns cached payload pending refetch, but applyPatch mutates in place: clone before patching or mark the entry stale until the refetch resolves; also treat ti.lfh != cached.lastFullHash (when both present) as base-snapshot divergence and bound in-flight getCache refetches to one per room.',
      evidence:
        'assets/vendor/lp-data-service/dist/lib/lp-data-service.iife.js (197,880 B); app shared worker initializes WebSocket provider only',
    },
    {
      signal: 'vigViewer & SGP overround',
      verdict: 'Rejected: vigViewer has no SGP/correlation/overround calculation',
      detail:
        'vig-viewer module only exposes requestor GET /manager-tools/vigs/?groupId=<id> and POST /manager-tools/vigs/ {groupId, vigs}; vig-viewer-controller edits per-group vig values (US odds <-> decimal 0..1). No parlay, SGP, overround or correlation strings occur in vigViewer assets. "Overround Shade" is a separate GROUP_SLE_FIELDS field (overroundShade) in blockManager/groupSle, not vigViewer. Auditing SGP correlation commission requires server-side data/logic, not vigViewer alone.',
      evidence:
        'components/vigViewer/vigViewer-*.min.js + vigViewer.html; 0 matches for overround/parlay/sgp/correlation',
    },
    {
      signal: 'shared snippet code reference',
      verdict: 'Confirmed logically; chunk filename in paste is an older build',
      detail:
        'Current build host chunk is JsModules-Despxt7p.js (not JsModules-DcZuoA_u.js); shared.getBetTypeName maps 0/default -> straight, 1 -> parlay, 2 -> teaser exactly as pasted. BET_STATE_REJECTED=-1, PROCESSING=0, PENDING=1, COMPLETE=2, ECO=3; getBetValues renders state 3 as cashout (Early Cash Out, not eco-betting).',
      evidence: 'host JsModules-Despxt7p.js shared.getBetTypeName + BET_STATE_* constants',
    },
  ];

/* ------------------------------------------------------------------------- */
/* Contract report builder (for MCP tool output)                             */
/* ------------------------------------------------------------------------- */

export const MANAGER_TOOLS_CONTRACT_TOPICS = [
  'all',
  'channels',
  'session',
  'headers',
  'permissions',
  'routes',
  'components',
  'id_lookup',
  'player_signals',
  'customer_management',
  'lp_data_service',
  'versioning',
  'inventory',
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
  readonly permissionKeys?: readonly string[];
  readonly wagerId?: string;
  readonly wagerIds?: readonly string[];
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
    const domainSet = new Set(domains);
    report.channels = MANAGER_TOOLS_CHANNEL_CONTRACTS.filter((c) => domainSet.has(c.domain)).map(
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
    const featureAccess = domains.map((domain) => {
      const session = options.storedSessions?.[domain] ?? null;
      const permissions = session?.permissions;
      return {
        domain,
        channel: formatManagerToolsChannelLabel(domain),
        available: Boolean(session) && permissions !== undefined,
        features: permissions === undefined ? null : evaluateManagerToolsFeatureAccess(permissions),
      };
    });
    const permissionKey = options.permissionKey;
    const evals = permissionKey
      ? domains.map((domain) => {
          const session = options.storedSessions?.[domain] ?? null;
          if (!session || session.permissions === undefined) {
            return {
              domain,
              channel: formatManagerToolsChannelLabel(domain),
              key: permissionKey,
              allowed: null,
              reason: session ? 'no-captured-permissions' : 'no-stored-session',
              note: 'Run manager_tools_session action=probe (with credentials) or action=check to persist session permissions.',
            };
          }
          return {
            domain,
            channel: formatManagerToolsChannelLabel(domain),
            ...evaluateManagerToolsPermission(session.permissions, permissionKey),
          };
        })
      : null;
    const permissionKeys = options.permissionKeys ?? [];
    const keyEvals = permissionKeys.length
      ? domains.flatMap((domain) => {
          const session = options.storedSessions?.[domain] ?? null;
          return permissionKeys.map((key) => {
            if (!session || session.permissions === undefined) {
              return {
                domain,
                channel: formatManagerToolsChannelLabel(domain),
                key,
                allowed: null,
                reason: session ? 'no-captured-permissions' : 'no-stored-session',
              };
            }
            return {
              domain,
              channel: formatManagerToolsChannelLabel(domain),
              ...evaluateManagerToolsPermission(session.permissions, key),
            };
          });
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
      featureGates: MANAGER_TOOLS_FEATURE_GATES,
      storedSessionStatus: storedStatus,
      featureAccess,
      ...(permissionKey ? { permissionKey, evaluation: evals } : {}),
      ...(keyEvals ? { permissionKeys, permissionKeysEvaluation: keyEvals } : {}),
    };
  }

  if (include('routes')) {
    report.routes = {
      count: MANAGER_TOOLS_ROUTES.length,
      menuEntries: MANAGER_TOOLS_ROUTES,
      notes: [
        'permissionKeys are literal isPermittedResource("...") arguments in the bundle permission expression.',
        'conditionalFlags are one-letter bundle guards outside e("...") (e.g. beta preference / prematch flavor); server-side values remain runtime.',
        'logs/activity uses custom expression "n"; ticket-writer/line-sets/translations menu entries use "!0" while their permission keys are tracked separately.',
      ],
    };
  }

  if (include('components')) {
    report.components = {
      count: MANAGER_TOOLS_COMPONENTS.length,
      moduleCount: MANAGER_TOOLS_COMPONENTS.reduce((sum, c) => sum + c.modules.length, 0),
      components: MANAGER_TOOLS_COMPONENTS,
      logicContracts: MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS,
      sourceMapNote:
        'All lazy component bundles reference .min.js.map sourceMappingURLs, but the maps are not served by the live host (404) and are not present in the workspace; logic contracts were verified from minified bundles.',
    };
  }

  if (include('inventory')) {
    report.inventory = {
      staticCounts: MANAGER_TOOLS_BUNDLE_PROVENANCE.staticCounts,
      apiEndpoints: MANAGER_TOOLS_API_ENDPOINTS,
      ajaxActions: MANAGER_TOOLS_AJAX_ACTIONS,
      routeCount: MANAGER_TOOLS_ROUTES.length,
      componentCount: MANAGER_TOOLS_COMPONENTS.length,
      permissionKeyCount: MANAGER_TOOLS_PERMISSION_KEYS.length,
      featureGateCount: MANAGER_TOOLS_FEATURE_GATES.length,
      note: 'ajaxActions is a curated list; localized/placeholder action labels from the bundle are excluded.',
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
      ...(options.wagerIds !== undefined
        ? { wagerIds: classifyManagerToolsWagerIds(options.wagerIds) }
        : {}),
    };
  }

  if (include('player_signals')) {
    report.playerSignals = {
      signals: MANAGER_TOOLS_PLAYER_SIGNAL_CONTRACT,
      corrections: [
        'fVal/fVal_new are original vs final price fields; the client does not compute EV or a beat-closing-line verdict from them.',
        'ev/evRisk are server-supplied bet-row fields normalized by exchangeRate; negative ev is not a client bot rule.',
        'marketStyleId is a market-template/betDetails field; only [87,633] has a player-prop figure-scaling special case, not marketStyleId 9 arbitrage alerts.',
        'behavior is market-template metadata (local market-registry behavior 9 = odd/even, not a player fingerprint).',
        'No wager-server literal exists; realtime WebSocket host is wss://pandora.ganchrow.com.',
        'Branding uses common.partner <= 120 -> gs theme class vs linepros; it is a theme switch, not channel naming.',
      ],
    };
  }

  if (include('customer_management')) {
    report.customerManagement = {
      profileKinds: MANAGER_TOOLS_PROFILE_KINDS,
      marketCategories: MANAGER_TOOLS_MARKET_CATEGORIES,
      betTypeNames: MANAGER_TOOLS_BET_TYPE_NAMES,
      wagerStateLifecycle: MANAGER_TOOLS_WAGER_STATE_LIFECYCLE,
      groupSleFields: MANAGER_TOOLS_GROUP_SLE_FIELDS,
      sgpClassification: MANAGER_TOOLS_SGP_CLASSIFICATION_CONTRACT,
      wagerTicker: MANAGER_TOOLS_WAGER_TICKER_CONTRACT,
      ungradedExotics: MANAGER_TOOLS_UNGRADED_EXOTICS_CONTRACT,
      unremittable: MANAGER_TOOLS_UNREMITTABLE_CONTRACT,
      liveEvents: MANAGER_TOOLS_LIVE_EVENTS_CONTRACT,
      lpDataService: LP_DATA_SERVICE_CONTRACT,
      gsLiveCfgPrematch: GSLIVECFG_PREMATCH_PUBLIC_CONTRACT,
      entries: MANAGER_TOOLS_CUSTOMER_MANAGEMENT_CONTRACT,
      corrections: [
        'Profile kinds in the bundle are agent | custom | line-type | player (labels Agent, Custom, Line Type, Player), not market categories.',
        'Main Lines is the only hardcoded market category literal; other categories come from server marketIdsByCategory.',
        'BET_STATE_ECO = 3 is Early Cash Out (rendered as "cashout" by getBetValues), not "eco-betting".',
        'Rating is a manual groupId -> rating table on /users/player-ratings via /manager-tools/playerRatings/; Sharp/Square/VIP labels do not exist in the bundle.',
        'SLE expansion "Special Limit Entries" is not stated in the bundle; groupSle is a per-group SLE grid with sport/league/event/period/market rows.',
        'maxSpreadTotalParlayRatio, sgpLiveBetMaxParlay, enableParlays and blockBetBuilder are SLE fields validated/displayed client-side; enforcement is server-side.',
        'blockEventBeforeStartTime is prematch-only numeric hours (live uses blockTimeBeforeFinal secs); allowHalftimeOnly and blockBetBuilder are 0/1 SLE booleans.',
        'eventCoefficients room + rfc6902 diff patches are vendor/LpDataService behavior; leg-selection-triggered patch push is server-side inference.',
        'Vendor exposes EVENT_COEFFICIENTS="eventCoefficients" and template {flavor}.{flow}.{lineset}.eventCoefficients.{eventId}; vigViewer has no SGP/overround/correlation logic (overroundShade is a GROUP_SLE_FIELDS field).',
        'usersList row field is username; partnerUserId is a link query param derived from username.',
        'shared getBetTypeName/BET_STATE snippet matches current JsModules-Despxt7p.js (the pasted JsModules-DcZuoA_u.js filename is an older build).',
      ],
    };
  }

  if (include('lp_data_service')) {
    report.lpDataService = LP_DATA_SERVICE_CONTRACT;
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
