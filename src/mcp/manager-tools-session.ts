import { chmod, mkdir, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { AUDIT_DOMAINS, type AuditDomainId } from '../audit/domains.ts';
import { GANCHROW_DOMAINS, type GanchrowDomainId } from '../audit/ganchrow-flavors.ts';
import { findSharpLookalikes } from '../audit/lookalikes.ts';
import {
  extractManagerToolsSessionFields,
  type ManagerToolsChannelLabel,
  summarizeManagerToolsSession,
} from '../audit/manager-tools-contract.ts';
import { aggregateSlices } from '../audit/slice-analytics.ts';
import type { AuditBotStore } from '../bot/store.ts';
import { getOrBuildStoreProfilingDataset } from '../bot/store.ts';
import { parseRetryAfterMs } from '../core/api-rate-limit.ts';
import {
  extractSetCookieHeader,
  formatRawCookiePair,
  hasCookieName,
  mergeCookieHeader,
} from '../core/cookie-jar.ts';
import { buildRemoteTlsFetchOptions } from '../core/remote-url.ts';
import { isLiveNetworkAllowed } from '../tools/live-network-policy.ts';
import type { McpEnv } from './types.ts';

export type ManagerToolsDomain = GanchrowDomainId;

export interface StoredManagerToolsSession {
  domain: ManagerToolsDomain;
  origin: string;
  cookie?: string;
  sessionId?: string;
  gsSession?: string;
  pfeed?: string;
  bearerToken?: string;
  username?: string;
  flavor?: string;
  tickerUrl?: string;
  accountRole?: 'agent' | 'staff';
  partner?: string;
  permissions?: Record<string, unknown>;
  lineSetObfuscated?: string;
  marketsFilterBySport?: Record<string, string[]>;
  updatedAt: string;
}

export const SESSION_STALE_HINT_HOURS = 12;

export interface ManagerToolsAuthStatus {
  domain: ManagerToolsDomain;
  channel: ManagerToolsChannelLabel;
  host: string;
  origin: string;
  applySettingsUrl: string;
  status: 'ready' | 'needs_session';
  authMode: 'cookie' | 'bearer' | 'credentials' | 'none';
  cookieEnv: string;
  tokenEnv: string;
  usernameEnv: string;
  passwordEnv: string;
  configuredEnv: string | null;
  hasCredentials: boolean;
  hasStoredSession: boolean;
  partner: string | null;
  hasPermissions: boolean;
  permissionCount: number | null;
  hasLineSetObfuscated: boolean;
  marketsFilterBySportSports: number | null;
  sessionUpdatedAt: string | null;
  sessionAgeHours: number | null;
  sessionLikelyExpired: boolean;
  sessionFile: string;
}

const DOMAIN_AUTH_SPECS: Record<
  ManagerToolsDomain,
  {
    cookieEnvs: readonly string[];
    tokenEnvs: readonly string[];
    usernameEnvs: readonly string[];
    passwordEnvs: readonly string[];
    credentialPairs: ReadonlyArray<readonly [string, string]>;
    baseUrlEnv: string;
  }
> = {
  gslive: {
    cookieEnvs: ['GSLIVE_MT_COOKIE', 'PLIVE_MT_COOKIE', 'MANAGER_TOOLS_COOKIE'],
    tokenEnvs: ['GSLIVE_MT_TOKEN', 'PLIVE_MT_TOKEN', 'MANAGER_TOOLS_TOKEN'],
    usernameEnvs: ['GSLIVE_MT_USERNAME', 'PLIVE_MT_USERNAME', 'MANAGER_TOOLS_USERNAME'],
    passwordEnvs: ['GSLIVE_MT_PASSWORD', 'PLIVE_MT_PASSWORD', 'MANAGER_TOOLS_PASSWORD'],
    credentialPairs: [
      ['GSLIVE_MT_USERNAME', 'GSLIVE_MT_PASSWORD'],
      ['PLIVE_MT_USERNAME', 'PLIVE_MT_PASSWORD'],
      ['MANAGER_TOOLS_USERNAME', 'MANAGER_TOOLS_PASSWORD'],
    ],
    baseUrlEnv: 'GSLIVE_MT_BASE_URL',
  },
  gsbuilder: {
    cookieEnvs: ['GSBUILDER_MT_COOKIE', 'PPM_MT_COOKIE'],
    tokenEnvs: ['GSBUILDER_MT_TOKEN', 'PPM_MT_TOKEN'],
    usernameEnvs: ['GSBUILDER_MT_USERNAME', 'PPM_MT_USERNAME', 'MANAGER_TOOLS_USERNAME'],
    passwordEnvs: ['GSBUILDER_MT_PASSWORD', 'PPM_MT_PASSWORD', 'MANAGER_TOOLS_PASSWORD'],
    credentialPairs: [
      ['GSBUILDER_MT_USERNAME', 'GSBUILDER_MT_PASSWORD'],
      ['PPM_MT_USERNAME', 'PPM_MT_PASSWORD'],
      ['MANAGER_TOOLS_USERNAME', 'MANAGER_TOOLS_PASSWORD'],
    ],
    baseUrlEnv: 'GSBUILDER_MT_BASE_URL',
  },
};

const DEFAULT_SIGNIN_FAILURE_COOLDOWN_MS = 60_000;
// Matches createCooldownGate's 5m rate-limit floor when HTTP 429 omits Retry-After.
const DEFAULT_429_COOLDOWN_MS = 300_000;
const inFlightSignIns = new Map<string, Promise<SignInResult>>();
const failedSignInCooldowns = new Map<
  string,
  { untilMs: number; error: string; httpStatus: number | null }
>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstEnv(env: McpEnv, names: readonly string[]): { name: string; value: string } | null {
  for (const name of names) {
    const raw = env[name]?.trim();
    if (raw) return { name, value: raw };
  }
  return null;
}

export function resolveManagerToolsSessionFile(env: McpEnv = process.env): string {
  const custom = env.MANAGER_TOOLS_SESSION_FILE?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), 'data', 'mt-sessions.json');
}

export async function readAllStoredManagerToolsSessions(
  env: McpEnv = process.env,
): Promise<Partial<Record<ManagerToolsDomain, StoredManagerToolsSession>>> {
  const filePath = resolveManagerToolsSessionFile(env);
  if (!(await Bun.file(filePath).exists())) return {};
  let parsed: unknown;
  try {
    parsed = await Bun.file(filePath).json();
  } catch (error) {
    throw new Error(
      `Corrupt Manager Tools session store at ${filePath}: ${error instanceof Error ? error.message : String(error)}. Refusing to treat as empty or overwrite it; repair or remove the file before retrying.`,
      { cause: error },
    );
  }
  if (!isRecord(parsed)) {
    throw new Error(
      `Invalid Manager Tools session store at ${filePath}: expected a JSON object. Refusing to overwrite it.`,
    );
  }
  const out: Partial<Record<ManagerToolsDomain, StoredManagerToolsSession>> = {};
  for (const domain of ['gslive', 'gsbuilder'] as const) {
    const entry = parsed[domain];
    if (
      !isRecord(entry) ||
      typeof entry.origin !== 'string' ||
      typeof entry.updatedAt !== 'string'
    ) {
      continue;
    }
    const contractFields = extractManagerToolsSessionFields(entry);
    out[domain] = {
      domain,
      origin: entry.origin,
      updatedAt: entry.updatedAt,
      ...(typeof entry.cookie === 'string' && entry.cookie ? { cookie: entry.cookie } : {}),
      ...(typeof entry.sessionId === 'string' && entry.sessionId
        ? { sessionId: entry.sessionId }
        : {}),
      ...(typeof entry.gsSession === 'string' && entry.gsSession
        ? { gsSession: entry.gsSession }
        : {}),
      ...(typeof entry.pfeed === 'string' && entry.pfeed ? { pfeed: entry.pfeed } : {}),
      ...(typeof entry.bearerToken === 'string' && entry.bearerToken
        ? { bearerToken: entry.bearerToken }
        : {}),
      ...(typeof entry.username === 'string' && entry.username ? { username: entry.username } : {}),
      ...(typeof entry.flavor === 'string' && entry.flavor ? { flavor: entry.flavor } : {}),
      ...(typeof entry.tickerUrl === 'string' && entry.tickerUrl
        ? { tickerUrl: entry.tickerUrl }
        : {}),
      ...(entry.accountRole === 'agent' || entry.accountRole === 'staff'
        ? { accountRole: entry.accountRole }
        : {}),
      ...(contractFields.partner ? { partner: contractFields.partner } : {}),
      ...(contractFields.permissions ? { permissions: contractFields.permissions } : {}),
      ...(contractFields.lineSetObfuscated
        ? { lineSetObfuscated: contractFields.lineSetObfuscated }
        : {}),
      ...(contractFields.marketsFilterBySport
        ? { marketsFilterBySport: contractFields.marketsFilterBySport }
        : {}),
    };
  }
  return out;
}

export async function readStoredManagerToolsSession(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
): Promise<StoredManagerToolsSession | null> {
  const all = await readAllStoredManagerToolsSessions(env);
  return all[domain] ?? null;
}

let sessionStoreWriteChain: Promise<void> = Promise.resolve();

function enqueueSessionStoreWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = sessionStoreWriteChain.then(task, task);
  sessionStoreWriteChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function writeSessionsFileAtomic(
  filePath: string,
  all: Partial<Record<ManagerToolsDomain, StoredManagerToolsSession>>,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await Bun.write(tempPath, `${JSON.stringify(all, null, 2)}\n`);
    // Bun.write's documented two-argument form has no mode option; restrict the
    // credential store separately (best-effort on platforms where chmod is limited).
    await chmod(tempPath, 0o600).catch(() => undefined);
    await rename(tempPath, filePath);
  } catch (error) {
    await Bun.file(tempPath)
      .delete()
      .catch(() => undefined);
    throw error;
  }
}

async function writeStoredManagerToolsSession(
  session: StoredManagerToolsSession,
  env: McpEnv = process.env,
): Promise<void> {
  const filePath = resolveManagerToolsSessionFile(env);
  await enqueueSessionStoreWrite(async () => {
    const all = await readAllStoredManagerToolsSessions(env);
    all[session.domain] = session;
    await writeSessionsFileAtomic(filePath, all);
  });
}

export async function clearStoredManagerToolsSession(
  domain: ManagerToolsDomain | 'all',
  env: McpEnv = process.env,
): Promise<void> {
  const filePath = resolveManagerToolsSessionFile(env);
  await enqueueSessionStoreWrite(async () => {
    if (domain === 'all') {
      await Bun.file(filePath)
        .delete()
        .catch(() => undefined);
      return;
    }
    const all = await readAllStoredManagerToolsSessions(env);
    delete all[domain];
    if (Object.keys(all).length === 0) {
      await Bun.file(filePath)
        .delete()
        .catch(() => undefined);
      return;
    }
    await writeSessionsFileAtomic(filePath, all);
  });
}

export function getManagerToolsCredentials(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
): { username: string; password: string; usernameEnv: string; passwordEnv: string } | null {
  const spec = DOMAIN_AUTH_SPECS[domain];
  for (const [usernameEnv, passwordEnv] of spec.credentialPairs) {
    const username = env[usernameEnv]?.trim();
    const password = env[passwordEnv]?.trim();
    if (username && password) {
      return { username, password, usernameEnv, passwordEnv };
    }
  }
  return null;
}

function findIncompleteCredentialPair(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
): { setEnv: string; missingEnv: string } | null {
  const spec = DOMAIN_AUTH_SPECS[domain];
  for (const [usernameEnv, passwordEnv] of spec.credentialPairs) {
    const hasUser = Boolean(env[usernameEnv]?.trim());
    const hasPass = Boolean(env[passwordEnv]?.trim());
    if (hasUser && !hasPass) return { setEnv: usernameEnv, missingEnv: passwordEnv };
    if (!hasUser && hasPass) return { setEnv: passwordEnv, missingEnv: usernameEnv };
  }
  return null;
}

export interface ManagerToolsEnvMetadata {
  domain: ManagerToolsDomain;
  usernameEnv: string | null;
  usernameLen: number | null;
  passwordEnv: string | null;
  passwordLen: number | null;
  hasEdgeSpace: boolean;
  hasCR: boolean;
  hasCookieEnv: boolean;
  hasTokenEnv: boolean;
  incompletePair: { setEnv: string; missingEnv: string } | null;
}

/**
 * Returns strictly secret-free credential/env metadata for troubleshooting
 * `.env.local` quoting, whitespace, CRLF, or incomplete-pair issues.
 */
export function inspectManagerToolsEnvMetadata(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
): ManagerToolsEnvMetadata {
  const spec = DOMAIN_AUTH_SPECS[domain];
  const incompletePair = findIncompleteCredentialPair(domain, env);
  let usernameEnv: string | null = null;
  let passwordEnv: string | null = null;
  let rawUser: string | undefined;
  let rawPass: string | undefined;
  for (const [uEnv, pEnv] of spec.credentialPairs) {
    const u = env[uEnv];
    const p = env[pEnv];
    if (u?.trim() && p?.trim()) {
      usernameEnv = uEnv;
      passwordEnv = pEnv;
      rawUser = u;
      rawPass = p;
      break;
    }
  }
  if (!usernameEnv && incompletePair) {
    const pair = spec.credentialPairs.find(
      ([uEnv, pEnv]) => uEnv === incompletePair.setEnv || pEnv === incompletePair.setEnv,
    );
    if (pair) {
      usernameEnv = env[pair[0]]?.trim() ? pair[0] : null;
      passwordEnv = env[pair[1]]?.trim() ? pair[1] : null;
      rawUser = usernameEnv ? env[usernameEnv] : undefined;
      rawPass = passwordEnv ? env[passwordEnv] : undefined;
    }
  }
  const hasEdgeSpace = Boolean(
    (rawUser !== undefined && rawUser !== rawUser.trim()) ||
    (rawPass !== undefined && rawPass !== rawPass.trim()),
  );
  const hasCR = Boolean(rawUser?.includes('\r') || rawPass?.includes('\r'));
  return {
    domain,
    usernameEnv,
    usernameLen: rawUser !== undefined ? rawUser.length : null,
    passwordEnv,
    passwordLen: rawPass !== undefined ? rawPass.length : null,
    hasEdgeSpace,
    hasCR,
    hasCookieEnv: firstEnv(env, spec.cookieEnvs) !== null,
    hasTokenEnv: firstEnv(env, spec.tokenEnvs) !== null,
    incompletePair,
  };
}

export function getManagerToolsAuthStatus(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
  storedSession: StoredManagerToolsSession | null = null,
  nowMs = Date.now(),
): ManagerToolsAuthStatus {
  const spec = DOMAIN_AUTH_SPECS[domain];
  const domainMeta = AUDIT_DOMAINS[domain as AuditDomainId];
  const origin = (env[spec.baseUrlEnv]?.trim() || domainMeta.managerToolsOrigin).replace(
    /\/+$/,
    '',
  );
  const cookie = firstEnv(env, spec.cookieEnvs);
  const token = firstEnv(env, spec.tokenEnvs);
  const creds = getManagerToolsCredentials(domain, env);
  const hasStoredSession = Boolean(
    storedSession &&
    (storedSession.cookie ||
      storedSession.bearerToken ||
      storedSession.sessionId ||
      storedSession.gsSession),
  );
  const authMode: ManagerToolsAuthStatus['authMode'] = cookie
    ? 'cookie'
    : token
      ? 'bearer'
      : hasStoredSession
        ? storedSession?.cookie
          ? 'cookie'
          : 'bearer'
        : creds
          ? 'credentials'
          : 'none';
  const summary = summarizeManagerToolsSession(domain, storedSession);
  const parsedUpdatedMs =
    hasStoredSession && storedSession?.updatedAt ? Date.parse(storedSession.updatedAt) : Number.NaN;
  const sessionAgeHours = Number.isFinite(parsedUpdatedMs)
    ? Math.max(0, Math.round(((nowMs - parsedUpdatedMs) / 3_600_000) * 10) / 10)
    : null;
  const sessionLikelyExpired =
    sessionAgeHours !== null && sessionAgeHours >= SESSION_STALE_HINT_HOURS;
  return {
    domain,
    channel: summary.channel,
    host: domainMeta.managerToolsHost,
    origin,
    applySettingsUrl: `${origin}/manager-tools/#/users/profiles/apply-settings`,
    status: authMode === 'none' ? 'needs_session' : 'ready',
    authMode,
    cookieEnv: spec.cookieEnvs[0]!,
    tokenEnv: spec.tokenEnvs[0]!,
    usernameEnv: spec.usernameEnvs[0]!,
    passwordEnv: spec.passwordEnvs[0]!,
    configuredEnv:
      cookie?.name ??
      token?.name ??
      (hasStoredSession ? 'MANAGER_TOOLS_SESSION_FILE' : (creds?.usernameEnv ?? null)),
    hasCredentials: creds !== null,
    hasStoredSession,
    partner: summary.partner,
    hasPermissions: summary.hasPermissions,
    permissionCount: summary.permissionCount,
    hasLineSetObfuscated: summary.hasLineSetObfuscated,
    marketsFilterBySportSports: summary.marketsFilterBySportSports,
    sessionUpdatedAt: storedSession?.updatedAt ?? null,
    sessionAgeHours,
    sessionLikelyExpired,
    sessionFile: resolveManagerToolsSessionFile(env),
  };
}

export async function getManagerToolsAuthStatusAsync(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
): Promise<ManagerToolsAuthStatus> {
  const stored = await readStoredManagerToolsSession(domain, env);
  return getManagerToolsAuthStatus(domain, env, stored);
}

export interface PruneSessionEntry {
  domain: ManagerToolsDomain;
  status: 'none' | 'alive' | 'would_prune' | 'pruned';
  httpStatus: number | null;
  updatedAt: string | null;
  error: string | null;
}

/**
 * Checks every stored session for the requested domains, keeping live ones and
 * pruning (or reporting with `dryRun: true`) expired/rejected entries.
 */
export async function pruneManagerToolsSessions(
  domains: readonly ManagerToolsDomain[],
  options: { dryRun?: boolean; env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<PruneSessionEntry[]> {
  const env = options.env ?? process.env;
  const results: PruneSessionEntry[] = [];
  for (const d of domains) {
    const st = await getManagerToolsAuthStatusAsync(d, env);
    if (!st.hasStoredSession) {
      results.push({
        domain: d,
        status: 'none',
        httpStatus: null,
        updatedAt: null,
        error: null,
      });
      continue;
    }
    const checked = await checkManagerToolsSession(d, {
      env,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    });
    if (checked.authenticated) {
      results.push({
        domain: d,
        status: 'alive',
        httpStatus: checked.httpStatus,
        updatedAt: checked.updatedAt,
        error: null,
      });
    } else if (options.dryRun) {
      results.push({
        domain: d,
        status: 'would_prune',
        httpStatus: checked.httpStatus,
        updatedAt: st.sessionUpdatedAt,
        error: checked.error,
      });
    } else {
      await clearStoredManagerToolsSession(d, env);
      results.push({
        domain: d,
        status: 'pruned',
        httpStatus: checked.httpStatus,
        updatedAt: st.sessionUpdatedAt,
        error: checked.error,
      });
    }
  }
  return results;
}

function buildHeadersFromSources(
  cookie: string | null,
  token: string | null,
  extras?: { sessionId?: string | null; gsSession?: string | null; pfeed?: string | null },
): Record<string, string> | null {
  const sessionId = extras?.sessionId?.trim() || null;
  const gsSession = extras?.gsSession?.trim() || null;
  const pfeed = extras?.pfeed?.trim() || null;
  if (!cookie && !token && !sessionId && !gsSession) return null;
  const headers: Record<string, string> = {
    accept: 'application/json, text/plain, */*',
  };
  if (cookie) headers.cookie = cookie;
  if (token) {
    headers.authorization = token.toLowerCase().startsWith('bearer ') ? token : `Bearer ${token}`;
  }
  // Note: live plive.sportswidgets.pro rejects echoed x-gsid with HTTP 401 when GSID cookie is sent.
  if (sessionId && !cookie) headers['x-gsid'] = sessionId;
  if (gsSession) headers['x-gs-session'] = gsSession;
  if (pfeed) headers['x-pfeed'] = pfeed;
  return headers;
}

export function buildManagerToolsAuthHeaders(
  domain: ManagerToolsDomain,
  env: McpEnv = process.env,
  storedSession: StoredManagerToolsSession | null = null,
  preferStored = true,
): Record<string, string> | null {
  const spec = DOMAIN_AUTH_SPECS[domain];
  const envCookie = firstEnv(env, spec.cookieEnvs)?.value ?? null;
  const envToken = firstEnv(env, spec.tokenEnvs)?.value ?? null;
  const cookie = preferStored
    ? (storedSession?.cookie ?? envCookie)
    : (envCookie ?? storedSession?.cookie ?? null);
  const token = preferStored
    ? (storedSession?.bearerToken ?? envToken)
    : (envToken ?? storedSession?.bearerToken ?? null);
  const envPfeed = firstEnv(env, [
    domain === 'gslive' ? 'GSLIVE_MT_PFEED' : 'GSBUILDER_MT_PFEED',
    'MANAGER_TOOLS_PFEED',
  ])?.value;
  return buildHeadersFromSources(cookie, token, {
    sessionId: storedSession?.sessionId ?? null,
    // Matches JsModules-Despxt7p.js requestor: `"x-gs-session": window.managerTools.ganchrowSessionId`.
    gsSession: storedSession?.gsSession ?? storedSession?.sessionId ?? null,
    pfeed: storedSession?.pfeed ?? envPfeed ?? null,
  });
}

function extractGanchrowHeaders(headers: Headers): {
  gsid?: string;
  gsSession?: string;
  pfeed?: string;
} {
  const gsid = headers.get('x-gsid')?.trim() || undefined;
  const gsSession = headers.get('x-gs-session')?.trim() || undefined;
  const pfeed = headers.get('x-pfeed')?.trim() || undefined;
  return {
    ...(gsid ? { gsid } : {}),
    ...(gsSession ? { gsSession } : {}),
    ...(pfeed ? { pfeed } : {}),
  };
}

function extractEnvelopeError(data: unknown): string | null {
  if (!isRecord(data)) return null;
  if (typeof data.d === 'string' && data.d.trim()) return data.d.trim();
  if (typeof data.message === 'string' && data.message.trim()) return data.message.trim();
  if (typeof data.error === 'string' && data.error.trim()) return data.error.trim();
  return null;
}

export interface SignInResult {
  domain: ManagerToolsDomain;
  ok: boolean;
  httpStatus: number | null;
  hasCookie: boolean;
  hasSessionId: boolean;
  flavor: string | null;
  accountRole: 'agent' | 'staff' | null;
  tickerUrl: string | null;
  updatedAt: string | null;
  error: string | null;
}

/**
 * Signs in to Ganchrow Manager Tools using credentials from gitignored env vars
 * (`GSLIVE_MT_USERNAME` / `GSLIVE_MT_PASSWORD`, etc.), captures the `GSID` session cookie
 * and optional `ganchrowSessionId`, and persists ONLY the session state (never the password)
 * to `data/mt-sessions.json` (or `MANAGER_TOOLS_SESSION_FILE`).
 */
function extractSetCookieNames(headers: Headers): string[] {
  const rawList =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie')!]
        : [];
  const names = new Set<string>();
  for (const raw of rawList) {
    const eq = raw.indexOf('=');
    const name = (eq === -1 ? raw : raw.slice(0, eq)).trim();
    if (name) names.add(name);
  }
  return [...names];
}

function sanitizeRedirectLocation(raw: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed, 'https://invalid.local');
    return /^https?:\/\//i.test(trimmed) ? `${parsed.origin}${parsed.pathname}` : parsed.pathname;
  } catch {
    return trimmed.split(/[?#]/, 1)[0] || null;
  }
}

export async function signInManagerTools(
  domain: ManagerToolsDomain,
  options: {
    env?: McpEnv;
    fetch?: typeof fetch;
    timeoutMs?: number;
    failureCooldownMs?: number;
    force?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<SignInResult> {
  if (options.signal?.aborted) {
    return {
      domain,
      ok: false,
      httpStatus: null,
      hasCookie: false,
      hasSessionId: false,
      flavor: null,
      accountRole: null,
      tickerUrl: null,
      updatedAt: null,
      error: 'Aborted',
    };
  }
  const env = options.env ?? process.env;
  if (!isLiveNetworkAllowed(env)) {
    return {
      domain,
      ok: false,
      httpStatus: null,
      hasCookie: false,
      hasSessionId: false,
      flavor: null,
      accountRole: null,
      tickerUrl: null,
      updatedAt: null,
      error:
        '[PAUSED] Outbound Manager Tools sign-in is disabled by default. Set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in.',
    };
  }
  const status = getManagerToolsAuthStatus(domain, env);
  const flightKey = `${domain}:${status.origin}:${resolveManagerToolsSessionFile(env)}`;
  const cooldownMs = Math.max(0, options.failureCooldownMs ?? DEFAULT_SIGNIN_FAILURE_COOLDOWN_MS);
  const existing = inFlightSignIns.get(flightKey);
  if (existing) return existing;

  if (!options.force) {
    const cooled = failedSignInCooldowns.get(flightKey);
    if (cooled && Date.now() < cooled.untilMs) {
      const remainingSec = Math.max(1, Math.ceil((cooled.untilMs - Date.now()) / 1000));
      return {
        domain,
        ok: false,
        httpStatus: cooled.httpStatus,
        hasCookie: false,
        hasSessionId: false,
        flavor: null,
        accountRole: null,
        tickerUrl: null,
        updatedAt: null,
        error: `Sign-in paused (${remainingSec}s cooldown after previous failure): ${cooled.error}`,
      };
    }
  }

  const recordFailure = (
    error: string,
    httpStatus: number | null,
    overrideCooldownMs?: number,
  ): SignInResult => {
    const effectiveCooldownMs =
      overrideCooldownMs !== undefined
        ? Math.max(cooldownMs, Math.floor(overrideCooldownMs))
        : cooldownMs;
    if (effectiveCooldownMs > 0) {
      failedSignInCooldowns.set(flightKey, {
        untilMs: Date.now() + effectiveCooldownMs,
        error,
        httpStatus,
      });
    }
    return {
      domain,
      ok: false,
      httpStatus,
      hasCookie: false,
      hasSessionId: false,
      flavor: null,
      accountRole: null,
      tickerUrl: null,
      updatedAt: null,
      error,
    };
  };

  const task = (async (): Promise<SignInResult> => {
    const creds = getManagerToolsCredentials(domain, env);
    if (!creds) {
      const partial = findIncompleteCredentialPair(domain, env);
      const errMsg = partial
        ? `Incomplete credential pair for ${domain}: ${partial.setEnv} is set without ${partial.missingEnv} in .env.local.`
        : `Missing ${status.usernameEnv} / ${status.passwordEnv} in .env.local`;
      return {
        domain,
        ok: false,
        httpStatus: null,
        hasCookie: false,
        hasSessionId: false,
        flavor: null,
        accountRole: null,
        tickerUrl: null,
        updatedAt: null,
        error: errMsg,
      };
    }
    const fetchImpl = options.fetch ?? fetch;
    const signinUrl = `${status.origin}${GANCHROW_DOMAINS[domain].signinPath}`;
    try {
      const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 12_000);
      const requestSignal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;
      const res = await fetchImpl(signinUrl, {
        method: 'POST',
        headers: {
          accept: 'application/json, text/plain, */*',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          username: creds.username,
          password: creds.password,
        }),
        redirect: 'manual',
        signal: requestSignal,
        ...buildRemoteTlsFetchOptions(signinUrl),
      });
      if (res.status === 429) {
        const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
        await res.text().catch(() => '');
        const retryNote =
          retryAfterMs !== null ? ` (Retry-After: ${Math.ceil(retryAfterMs / 1000)}s)` : '';
        return recordFailure(
          `Rate limited (HTTP 429) during sign-in on ${status.host}${retryNote}.`,
          429,
          retryAfterMs ?? DEFAULT_429_COOLDOWN_MS,
        );
      }
      const text = await res.text().catch(() => '');
      let parsed: unknown = null;
      try {
        parsed = text ? (JSON.parse(text) as unknown) : null;
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        const redirectLoc =
          res.status >= 300 && res.status < 400
            ? sanitizeRedirectLocation(res.headers.get('location'))
            : null;
        const locNote = redirectLoc ? ` (location=${redirectLoc})` : '';
        return recordFailure(
          extractEnvelopeError(parsed) ??
            `Sign-in failed for ${status.host} (HTTP ${res.status})${locNote}.`,
          res.status,
        );
      }
      if (isRecord(parsed) && Number(parsed.e) === 1) {
        return recordFailure(
          extractEnvelopeError(parsed) ?? `Sign-in rejected by ${status.host}.`,
          res.status,
        );
      }
      if (!text.trim() || !isRecord(parsed)) {
        const contentType = res.headers.get('content-type') || 'none';
        const cfMitigated = res.headers.get('cf-mitigated')?.trim();
        const cookieNames = extractSetCookieNames(res.headers);
        const diag = `bodyLen=${text.length}, contentType=${contentType}${cfMitigated ? `, cfMitigated=${cfMitigated}` : ''}, setCookies=${cookieNames.length > 0 ? cookieNames.join(',') : 'none'}, pwLen=${creds.password.length}, creds=${creds.usernameEnv}+${creds.passwordEnv}`;
        return recordFailure(
          `Sign-in returned HTTP ${res.status} with an empty or non-JSON body from ${status.host} (Ganchrow returns an empty 200 when credentials are rejected; ${diag}); verify ${creds.usernameEnv}/${creds.passwordEnv} (quote passwords containing $ or # in single quotes) or set ${status.cookieEnv} in .env.local.`,
          res.status,
        );
      }
      const cookie = extractSetCookieHeader(res.headers, { requestHost: status.host });
      const customHeaders = extractGanchrowHeaders(res.headers);
      const dataObj = isRecord(parsed.r) ? parsed.r : parsed;
      const sessionId =
        customHeaders.gsid ??
        (typeof dataObj.ganchrowSessionId === 'string'
          ? dataObj.ganchrowSessionId.trim() || undefined
          : undefined);
      const fallbackCookie = sessionId ? formatRawCookiePair('GSID', sessionId) : null;
      const rawFlavor =
        typeof dataObj.FLAVOR === 'string'
          ? dataObj.FLAVOR
          : typeof dataObj.flavor === 'string'
            ? dataObj.flavor
            : undefined;
      const flavor = rawFlavor?.trim() || undefined;
      const tickerUrl =
        typeof dataObj.tickerUrl === 'string' ? dataObj.tickerUrl.trim() || undefined : undefined;
      const hasAgentName =
        typeof dataObj.agentName === 'string' && dataObj.agentName.trim().length > 0;
      const accountRole: 'agent' | 'staff' = hasAgentName ? 'agent' : 'staff';
      const contractFields = extractManagerToolsSessionFields(dataObj);
      if (!cookie && !sessionId && !customHeaders.gsSession) {
        return {
          ...recordFailure(
            `Sign-in returned HTTP ${res.status} without a Set-Cookie, x-gsid, x-gs-session, or ganchrowSessionId.`,
            res.status,
          ),
          flavor: flavor ?? null,
          accountRole,
          tickerUrl: tickerUrl ?? null,
        };
      }
      failedSignInCooldowns.delete(flightKey);
      const updatedAt = new Date().toISOString();
      const session: StoredManagerToolsSession = {
        domain,
        origin: status.origin,
        updatedAt,
        username: creds.username,
        ...(cookie ? { cookie } : fallbackCookie ? { cookie: fallbackCookie } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(customHeaders.gsSession || sessionId
          ? { gsSession: customHeaders.gsSession ?? sessionId }
          : {}),
        ...(customHeaders.pfeed ? { pfeed: customHeaders.pfeed } : {}),
        ...(flavor ? { flavor } : {}),
        ...(tickerUrl ? { tickerUrl } : {}),
        ...(contractFields.partner ? { partner: contractFields.partner } : {}),
        ...(contractFields.permissions ? { permissions: contractFields.permissions } : {}),
        ...(contractFields.lineSetObfuscated
          ? { lineSetObfuscated: contractFields.lineSetObfuscated }
          : {}),
        ...(contractFields.marketsFilterBySport
          ? { marketsFilterBySport: contractFields.marketsFilterBySport }
          : {}),
        accountRole,
      };
      await writeStoredManagerToolsSession(session, env);
      return {
        domain,
        ok: true,
        httpStatus: res.status,
        hasCookie: Boolean(session.cookie),
        hasSessionId: Boolean(sessionId),
        flavor: flavor ?? null,
        accountRole,
        tickerUrl: tickerUrl ?? null,
        updatedAt,
        error: null,
      };
    } catch (error) {
      return recordFailure(
        `Sign-in failed for ${status.host}: ${error instanceof Error ? error.message : String(error)}`,
        null,
      );
    }
  })();

  inFlightSignIns.set(flightKey, task);
  try {
    return await task;
  } finally {
    inFlightSignIns.delete(flightKey);
  }
}

export interface CheckSessionResult {
  domain: ManagerToolsDomain;
  authenticated: boolean;
  httpStatus: number | null;
  flavor: string | null;
  accountRole: 'agent' | 'staff' | null;
  tickerUrl: string | null;
  hasSessionId: boolean;
  updatedAt: string | null;
  error: string | null;
}

/**
 * Validates and refreshes the stored Manager Tools session using upstream's exact
 * `POST /api/v3/manager-tools/signin/` `{ checkSession: true }` contract
 * (confirmed in both `index-Cq04sl2S.js` and `index-CYul3X2D.js`).
 */
export async function checkManagerToolsSession(
  domain: ManagerToolsDomain,
  options: { env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<CheckSessionResult> {
  const env = options.env ?? process.env;
  if (!isLiveNetworkAllowed(env)) {
    return {
      domain,
      authenticated: false,
      httpStatus: null,
      flavor: null,
      accountRole: null,
      tickerUrl: null,
      hasSessionId: false,
      updatedAt: null,
      error:
        '[PAUSED] Outbound Manager Tools session check is disabled by default. Set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in.',
    };
  }
  const stored = await readStoredManagerToolsSession(domain, env);
  const status = getManagerToolsAuthStatus(domain, env, stored);
  const headers = buildManagerToolsAuthHeaders(domain, env, stored);
  if (!headers) {
    return {
      domain,
      authenticated: false,
      httpStatus: null,
      flavor: null,
      accountRole: null,
      tickerUrl: null,
      hasSessionId: false,
      updatedAt: null,
      error: `No session configured. Set ${status.cookieEnv} or run login for ${domain}.`,
    };
  }
  const fetchImpl = options.fetch ?? fetch;
  const signinUrl = `${status.origin}${GANCHROW_DOMAINS[domain].signinPath}`;
  try {
    const res = await fetchImpl(signinUrl, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ checkSession: true }),
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      ...buildRemoteTlsFetchOptions(signinUrl),
    });
    const text = await res.text().catch(() => '');
    let parsed: unknown = null;
    try {
      parsed = text.trim() ? (JSON.parse(text) as unknown) : null;
    } catch {
      parsed = null;
    }
    if (res.status === 401 || !res.ok || !text.trim() || !isRecord(parsed)) {
      return {
        domain,
        authenticated: false,
        httpStatus: res.status,
        flavor: null,
        accountRole: null,
        tickerUrl: null,
        hasSessionId: false,
        updatedAt: null,
        error:
          extractEnvelopeError(parsed) ??
          `Session check returned HTTP ${res.status}${!text.trim() ? ' (empty body — signed out)' : ''}.`,
      };
    }
    if (Number(parsed.e) === 1) {
      return {
        domain,
        authenticated: false,
        httpStatus: res.status,
        flavor: null,
        accountRole: null,
        tickerUrl: null,
        hasSessionId: false,
        updatedAt: null,
        error: extractEnvelopeError(parsed) ?? `Session rejected by ${status.host}.`,
      };
    }
    const cookie = extractSetCookieHeader(res.headers, { requestHost: status.host });
    const customHeaders = extractGanchrowHeaders(res.headers);
    const dataObj = isRecord(parsed.r) ? parsed.r : parsed;
    const sessionId =
      customHeaders.gsid ??
      (typeof dataObj.ganchrowSessionId === 'string'
        ? dataObj.ganchrowSessionId.trim() || undefined
        : stored?.sessionId);
    const rawFlavor =
      typeof dataObj.FLAVOR === 'string'
        ? dataObj.FLAVOR
        : typeof dataObj.flavor === 'string'
          ? dataObj.flavor
          : stored?.flavor;
    const flavor = rawFlavor?.trim() || undefined;
    const tickerUrl =
      typeof dataObj.tickerUrl === 'string'
        ? dataObj.tickerUrl.trim() || undefined
        : stored?.tickerUrl;
    const hasAgentName =
      typeof dataObj.agentName === 'string' && dataObj.agentName.trim().length > 0;
    const accountRole: 'agent' | 'staff' = hasAgentName ? 'agent' : 'staff';
    const contractFields = extractManagerToolsSessionFields(dataObj);
    const partner = contractFields.partner ?? stored?.partner;
    const permissions = contractFields.permissions ?? stored?.permissions;
    const lineSetObfuscated = contractFields.lineSetObfuscated ?? stored?.lineSetObfuscated;
    const marketsFilterBySport =
      contractFields.marketsFilterBySport ?? stored?.marketsFilterBySport;
    const gsSession = customHeaders.gsSession ?? sessionId ?? stored?.gsSession;
    const mergedCookie = mergeCookieHeader(stored?.cookie ?? headers.cookie, cookie);
    const updatedAt = new Date().toISOString();
    const nextSession: StoredManagerToolsSession = {
      ...(stored ?? { domain, origin: status.origin, updatedAt }),
      domain,
      origin: status.origin,
      updatedAt,
      ...(mergedCookie ? { cookie: mergedCookie } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(gsSession ? { gsSession } : {}),
      ...(customHeaders.pfeed ? { pfeed: customHeaders.pfeed } : {}),
      ...(flavor ? { flavor } : {}),
      ...(tickerUrl ? { tickerUrl } : {}),
      ...(partner ? { partner } : {}),
      ...(permissions ? { permissions } : {}),
      ...(lineSetObfuscated ? { lineSetObfuscated } : {}),
      ...(marketsFilterBySport ? { marketsFilterBySport } : {}),
      accountRole,
    };
    await writeStoredManagerToolsSession(nextSession, env);
    return {
      domain,
      authenticated: true,
      httpStatus: res.status,
      flavor: flavor ?? null,
      accountRole,
      tickerUrl: tickerUrl ?? null,
      hasSessionId: Boolean(sessionId),
      updatedAt,
      error: null,
    };
  } catch (error) {
    return {
      domain,
      authenticated: false,
      httpStatus: null,
      flavor: null,
      accountRole: null,
      tickerUrl: null,
      hasSessionId: false,
      updatedAt: null,
      error: `Session check failed for ${status.host}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function probeManagerToolsSession(
  domain: ManagerToolsDomain,
  options: { env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number; autoRefresh?: boolean } = {},
): Promise<{
  domain: ManagerToolsDomain;
  authenticated: boolean;
  httpStatus: number | null;
  refreshed: boolean;
  partnerCount: number | null;
  detail: string;
}> {
  const env = options.env ?? process.env;
  if (!isLiveNetworkAllowed(env)) {
    return {
      domain,
      authenticated: false,
      httpStatus: null,
      refreshed: false,
      partnerCount: null,
      detail:
        '[PAUSED] Outbound Manager Tools session probe is disabled by default. Set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in.',
    };
  }
  const stored = await readStoredManagerToolsSession(domain, env);
  const status = getManagerToolsAuthStatus(domain, env, stored);
  const creds = getManagerToolsCredentials(domain, env);
  let refreshed = false;

  if (!buildManagerToolsAuthHeaders(domain, env, stored)) {
    if (options.autoRefresh !== false && creds) {
      const signIn = await signInManagerTools(domain, {
        env,
        fetch: options.fetch,
        timeoutMs: options.timeoutMs,
      });
      if (!signIn.ok) {
        return {
          domain,
          authenticated: false,
          httpStatus: signIn.httpStatus,
          refreshed: false,
          partnerCount: null,
          detail: signIn.error ?? `Auto sign-in failed for ${status.host}.`,
        };
      }
      refreshed = true;
    } else {
      return {
        domain,
        authenticated: false,
        httpStatus: null,
        refreshed: false,
        partnerCount: null,
        detail: `No session configured. Set ${status.usernameEnv}/${status.passwordEnv} (auto sign-in) or ${status.cookieEnv} in .env.local (gitignored).`,
      };
    }
  }

  const probe = await fetchManagerToolsJson(domain, '/manager-tools/partnerConfig/', {
    env,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
    autoRefresh: options.autoRefresh,
  });
  if (probe.ok) {
    const partnerCount = Array.isArray(probe.data) ? probe.data.length : null;
    return {
      domain,
      authenticated: true,
      httpStatus: probe.httpStatus,
      refreshed: refreshed || probe.refreshed,
      partnerCount,
      detail: `Session accepted by ${status.host} (HTTP ${probe.httpStatus}, mode=${status.authMode}${partnerCount !== null ? `, partners=${partnerCount}` : ''}).`,
    };
  }
  return {
    domain,
    authenticated: false,
    httpStatus: probe.httpStatus,
    refreshed: refreshed || probe.refreshed,
    partnerCount: null,
    detail: probe.error ?? `Session rejected by ${status.host}.`,
  };
}

export async function ensureManagerToolsSession(
  domain: ManagerToolsDomain,
  options: { env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<{
  ok: boolean;
  refreshed: boolean;
  headers: Record<string, string> | null;
  error: string | null;
}> {
  const env = options.env ?? process.env;
  const probe = await probeManagerToolsSession(domain, { ...options, autoRefresh: true });
  const stored = await readStoredManagerToolsSession(domain, env);
  const headers = buildManagerToolsAuthHeaders(domain, env, stored, probe.refreshed);
  return {
    ok: probe.authenticated,
    refreshed: probe.refreshed,
    headers: probe.authenticated ? headers : null,
    error: probe.authenticated ? null : probe.detail,
  };
}

export async function fetchManagerToolsJson(
  domain: ManagerToolsDomain,
  path: string,
  options: {
    env?: McpEnv;
    fetch?: typeof fetch;
    timeoutMs?: number;
    autoRefresh?: boolean;
    method?: 'GET' | 'POST';
    body?: unknown;
    signal?: AbortSignal;
  } = {},
): Promise<{
  ok: boolean;
  authExpired: boolean;
  permissionDenied: boolean;
  refreshed: boolean;
  httpStatus: number | null;
  aborted?: boolean;
  url: string;
  data: unknown;
  error: string | null;
}> {
  const env = options.env ?? process.env;
  if (!isLiveNetworkAllowed(env)) {
    return {
      ok: false,
      authExpired: false,
      permissionDenied: false,
      refreshed: false,
      httpStatus: null,
      url: path.startsWith('/') ? path : '/' + path,
      data: null,
      error:
        '[PAUSED] Outbound Manager Tools API request is disabled by default. Set AUDIT_TOOLS_LIVE_NETWORK=1 to opt in.',
    };
  }
  const cleanPath = path.startsWith('/') ? path : '/' + path;
  const fetchImpl = options.fetch ?? fetch;
  const creds = getManagerToolsCredentials(domain, env);
  const method = options.method ?? 'GET';
  const serializedBody =
    method === 'POST' && options.body !== undefined ? JSON.stringify(options.body) : undefined;

  const attempt = async (
    allowRetry: boolean,
    alreadyRefreshed: boolean,
    preferStored = true,
    triedEnvCookie = false,
  ) => {
    if (options.signal?.aborted) {
      return {
        ok: false,
        authExpired: false,
        permissionDenied: false,
        refreshed: alreadyRefreshed,
        httpStatus: null,
        aborted: true,
        url: '',
        data: null,
        error: 'Aborted',
      };
    }
    const stored = await readStoredManagerToolsSession(domain, env);
    const status = getManagerToolsAuthStatus(domain, env, stored);
    const url = `${status.origin}${cleanPath}`;
    let headers = buildManagerToolsAuthHeaders(domain, env, stored, preferStored);
    const envCookie = firstEnv(env, DOMAIN_AUTH_SPECS[domain].cookieEnvs)?.value ?? null;
    const sentCookie = headers?.cookie ?? null;

    if (!headers && allowRetry && options.autoRefresh !== false && creds) {
      const signIn = await signInManagerTools(domain, {
        env,
        fetch: fetchImpl,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
      if (!signIn.ok) {
        return {
          ok: false,
          authExpired: true,
          permissionDenied: false,
          refreshed: false,
          httpStatus: signIn.httpStatus,
          url,
          data: null,
          error: signIn.error ?? `Missing session for ${status.host}`,
        };
      }
      const nextStored = await readStoredManagerToolsSession(domain, env);
      headers = buildManagerToolsAuthHeaders(domain, env, nextStored, true);
      alreadyRefreshed = true;
    }

    if (!headers) {
      return {
        ok: false,
        authExpired: true,
        permissionDenied: false,
        refreshed: alreadyRefreshed,
        httpStatus: null,
        url,
        data: null,
        error: `Missing ${status.cookieEnv} or ${status.usernameEnv}/${status.passwordEnv} in .env.local`,
      };
    }

    try {
      const requestHeaders =
        method === 'POST' ? { ...headers, 'content-type': 'application/json' } : headers;
      const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 10_000);
      const requestSignal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;
      const res = await fetchImpl(url, {
        method,
        headers: requestHeaders,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        redirect: 'manual',
        signal: requestSignal,
        ...buildRemoteTlsFetchOptions(url),
      });
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (res.status === 403) {
        const text = await res.text().catch(() => '');
        let parsed: unknown = null;
        try {
          parsed = text ? (JSON.parse(text) as unknown) : null;
        } catch {
          parsed = null;
        }
        return {
          ok: false,
          authExpired: false,
          permissionDenied: true,
          refreshed: alreadyRefreshed,
          httpStatus: 403,
          url,
          data: parsed,
          error:
            extractEnvelopeError(parsed) ??
            `Forbidden (HTTP 403) on ${status.host}${cleanPath}: account lacks permission.`,
        };
      }
      if (res.status === 429) {
        const retryAfter = res.headers.get('retry-after')?.trim();
        await res.text().catch(() => '');
        return {
          ok: false,
          authExpired: false,
          permissionDenied: false,
          refreshed: alreadyRefreshed,
          httpStatus: 429,
          url,
          data: null,
          error:
            `Rate limited (HTTP 429) on ${status.host}${cleanPath}` +
            (retryAfter ? ` (Retry-After: ${retryAfter})` : '') +
            '; stopping without retry or sign-in refresh.',
        };
      }
      if (res.status === 401 || (res.status >= 300 && res.status < 400)) {
        if (
          allowRetry &&
          !triedEnvCookie &&
          preferStored &&
          envCookie &&
          sentCookie &&
          envCookie !== sentCookie
        ) {
          await res.text().catch(() => '');
          return attempt(true, alreadyRefreshed, false, true);
        }
        let refreshError: string | null = null;
        if (allowRetry && options.autoRefresh !== false && creds) {
          const signIn = await signInManagerTools(domain, {
            env,
            fetch: fetchImpl,
            timeoutMs: options.timeoutMs,
            signal: options.signal,
          });
          if (signIn.ok) return attempt(false, true, true, triedEnvCookie);
          refreshError = signIn.error;
        }
        return {
          ok: false,
          authExpired: true,
          permissionDenied: false,
          refreshed: alreadyRefreshed,
          httpStatus: res.status,
          url,
          data: null,
          error:
            `Session unauthorized or redirected (HTTP ${res.status}); sign in again or refresh ${status.configuredEnv}.` +
            (refreshError ? ` (auto sign-in failed: ${refreshError})` : ''),
        };
      }
      const text = await res.text();
      const trimmed = text.trimStart();
      // Live PHP endpoints return `content-type: text/html; charset=UTF-8` even for JSON payloads.
      const looksHtml =
        trimmed.startsWith('<!') ||
        trimmed.startsWith('<html') ||
        (contentType.includes('text/html') && !trimmed.startsWith('{') && !trimmed.startsWith('['));
      if (looksHtml) {
        let refreshError: string | null = null;
        if (allowRetry && options.autoRefresh !== false && creds) {
          const signIn = await signInManagerTools(domain, {
            env,
            fetch: fetchImpl,
            timeoutMs: options.timeoutMs,
            signal: options.signal,
          });
          if (signIn.ok) return attempt(false, true, true, triedEnvCookie);
          refreshError = signIn.error;
        }
        return {
          ok: false,
          authExpired: true,
          permissionDenied: false,
          refreshed: alreadyRefreshed,
          httpStatus: res.status,
          url,
          data: null,
          error:
            `Received HTML login page instead of JSON from ${status.host}; refresh session.` +
            (refreshError ? ` (auto sign-in failed: ${refreshError})` : ''),
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          authExpired: false,
          permissionDenied: false,
          refreshed: alreadyRefreshed,
          httpStatus: res.status,
          url,
          data: null,
          error: `HTTP ${res.status}: ${text.slice(0, 200)}`,
        };
      }
      const rotated = extractGanchrowHeaders(res.headers);
      const rotatedCookie = extractSetCookieHeader(res.headers, { requestHost: status.host });
      if (rotatedCookie || rotated.gsSession || rotated.gsid || rotated.pfeed) {
        const gsidCookieFallback =
          rotated.gsid && !hasCookieName(rotatedCookie, 'GSID')
            ? formatRawCookiePair('GSID', rotated.gsid)
            : undefined;
        const baseCookie = mergeCookieHeader(stored?.cookie ?? sentCookie, rotatedCookie);
        const mergedCookie = mergeCookieHeader(baseCookie, gsidCookieFallback);
        const nextSession: StoredManagerToolsSession = {
          ...(stored ?? {
            domain,
            origin: status.origin,
            updatedAt: new Date().toISOString(),
          }),
          updatedAt: new Date().toISOString(),
          ...(mergedCookie ? { cookie: mergedCookie } : {}),
          ...(rotated.gsid ? { sessionId: rotated.gsid } : {}),
          ...(rotated.gsSession ? { gsSession: rotated.gsSession } : {}),
          ...(rotated.pfeed ? { pfeed: rotated.pfeed } : {}),
        };
        await writeStoredManagerToolsSession(nextSession, env).catch(() => undefined);
      }
      return {
        ok: true,
        authExpired: false,
        permissionDenied: false,
        refreshed: alreadyRefreshed,
        httpStatus: res.status,
        url,
        data: JSON.parse(text) as unknown,
        error: null,
      };
    } catch (error) {
      if (options.signal?.aborted) {
        return {
          ok: false,
          authExpired: false,
          permissionDenied: false,
          refreshed: alreadyRefreshed,
          httpStatus: null,
          aborted: true,
          url,
          data: null,
          error: 'Aborted',
        };
      }
      return {
        ok: false,
        authExpired: false,
        permissionDenied: false,
        refreshed: alreadyRefreshed,
        httpStatus: null,
        url,
        data: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  return attempt(true, false);
}

export function buildSportRoiPolicyMap(store: AuditBotStore): {
  sportPolicyTiers: Array<{
    sport: string;
    tier: 'bleed_tighten' | 'core_keep_open';
    legs: number;
    settledRiskUsd: number;
    bookProfitUsd: number;
    bookHoldPct: number | null;
    p90AcceptSec: number | null;
    recommendedAction: string;
  }>;
  bleedingMarkets: Array<{
    marketId: string;
    label: string;
    legs: number;
    players: number;
    settledRiskUsd: number;
    bookLossUsd: number;
    bookHoldPct: number | null;
    recommendedAction: string;
  }>;
} {
  const ds = getOrBuildStoreProfilingDataset(store);
  if (!ds) return { sportPolicyTiers: [], bleedingMarkets: [] };

  const sports = aggregateSlices(ds.legs, ds.pipelineClvByBetId, ds.customerClv, {
    dimension: 'sport',
    scopeDomain: 'gslive',
    minCount: 20,
    sortBy: 'netUsd',
    sortOrder: 'desc',
    limit: 20,
  }).rows;

  const sportPolicyTiers = sports.map((r) => {
    const bookProfitUsd = Math.round(-r.playerNetUsd);
    const bleeding = bookProfitUsd < 0;
    return {
      sport: r.sliceKey,
      tier: bleeding ? ('bleed_tighten' as const) : ('core_keep_open' as const),
      legs: r.legs,
      settledRiskUsd: Math.round(r.settledRiskUsd),
      bookProfitUsd,
      bookHoldPct: r.bookHoldPct,
      p90AcceptSec: r.p90AcceptSec,
      recommendedAction: bleeding
        ? `Tighten live collar & raise delay 5s -> 10-12s on ${r.sliceKey} (book hold ${r.bookHoldPct !== null ? r.bookHoldPct.toFixed(1) + '%' : 'neg'})`
        : `Keep AGENT_* defaults open on ${r.sliceKey}; override individual sharps via PLAYER_* only`,
    };
  });

  const markets = aggregateSlices(ds.legs, ds.pipelineClvByBetId, ds.customerClv, {
    dimension: 'marketId',
    scopeDomain: 'gslive',
    minCount: 5,
    sortBy: 'netUsd',
    sortOrder: 'desc',
    limit: 10,
  }).rows;

  const bleedingMarkets = markets
    .filter((r) => r.playerNetUsd > 500)
    .map((r) => ({
      marketId: r.sliceKey,
      label: r.label,
      legs: r.legs,
      players: r.customers,
      settledRiskUsd: Math.round(r.settledRiskUsd),
      bookLossUsd: Math.round(-r.playerNetUsd),
      bookHoldPct: r.bookHoldPct,
      recommendedAction: `Cap Market ID ${r.sliceKey} (${r.label}) live collar and audit top ${r.customers} player(s)`,
    }));

  return { sportPolicyTiers, bleedingMarkets };
}

export function buildManagerToolsApplyPlan(
  store: AuditBotStore,
  limit = 15,
): Record<string, unknown> {
  const immediateActionRows = store.traderActions.filter(
    (a) => (a.urgency ?? '').toLowerCase() === 'immediate',
  );
  const immediateActions = immediateActionRows.slice(0, limit).map((a) => ({
    priorityRank: Number(a.priorityRank ?? 0),
    targetType: a.targetType ?? '',
    targetId: a.targetId ?? '',
    agent: a.agent ?? '',
    linkedAccounts: (a.linkedAccounts ?? '').split(';').filter(Boolean),
    currentProfile: a.gsliveProfile ?? '',
    currentCollarUsd: Number(a.currentCollar ?? 0),
    currentDelaySec: Number(a.currentDelaySec ?? 0),
    recommendedCollar: a.recommendedCollar ?? '',
    recommendedDelaySec: a.recommendedDelaySec ?? '',
    spec: a.recommendedActionSpec ?? '',
  }));

  const hiddenSharps = findSharpLookalikes(store, {
    unflaggedOnly: true,
    limit: Math.min(10, limit),
  }).map((r) => ({
    playerId: r.playerId,
    canonicalStem: r.canonicalStem,
    agent: r.agent,
    lookalikeScore: r.lookalikeScore,
    profit: r.profit,
    profitExcludingTopWin: r.profitExcludingTopWin,
    maxLimitSharePct: r.maxLimitSharePct,
    topSport: r.topSport,
    topMarket: r.topMarket,
    recommendedAction: `Move ${r.playerId} to PLAYER_${r.playerId} override ($200-$250 collar, 12-15s live delay)`,
  }));

  const { sportPolicyTiers, bleedingMarkets } = buildSportRoiPolicyMap(store);

  return {
    mode: 'dry_run',
    note: 'Read-only dry-run plan derived from trader_action_queue.csv, live lookalike screening, and gsLive Sport/Market ROI slices. Review before applying in Manager Tools.',
    sportPolicyTiers,
    bleedingMarkets,
    immediateActionsTotal: immediateActionRows.length,
    immediateActionsReturned: immediateActions.length,
    immediateActionsCount: immediateActions.length,
    immediateActions,
    hiddenSharpLookalikesCount: hiddenSharps.length,
    hiddenSharpLookalikesReturned: hiddenSharps.length,
    hiddenSharpLookalikes: hiddenSharps,
  };
}
