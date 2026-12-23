import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { extractPpmChainId, extractRingClusterId, isRingOrChainId } from '../audit/cluster-id.ts';
import {
  AUDIT_DOMAIN_LIST,
  type AuditDomainFilter,
  type AuditDomainId,
  detectDomainInText,
  normalizeAuditDomain,
  normalizeAuditDomainFilter,
} from '../audit/domains.ts';
import type { AuditBotStore } from './store.ts';

export type GroupQaMode = 'open' | 'mentions';
export type GroupDefaultDomain = AuditDomainFilter;

export interface ConnectedGroup {
  chatId: number;
  title: string;
  chatType: string;
  connectedAt: string;
  connectedBy?: string;
  qaMode: GroupQaMode;
  defaultDomain: GroupDefaultDomain;
  alertsEnabled: boolean;
  questionCount: number;
  lastQuestionAt?: string;
  lastQuestionBy?: string;
}

export async function loadConnectedGroups(path: string): Promise<ConnectedGroup[]> {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is ConnectedGroup => {
        if (!item || typeof item !== 'object') return false;
        const rec = item as Record<string, unknown>;
        return typeof rec.chatId === 'number' && Number.isFinite(rec.chatId);
      })
      .map((item) => ({
        chatId: item.chatId,
        title:
          typeof item.title === 'string' && item.title.trim() ? item.title : `Group ${item.chatId}`,
        chatType: typeof item.chatType === 'string' ? item.chatType : 'group',
        connectedAt:
          typeof item.connectedAt === 'string' ? item.connectedAt : new Date().toISOString(),
        connectedBy: typeof item.connectedBy === 'string' ? item.connectedBy : undefined,
        qaMode: item.qaMode === 'mentions' ? 'mentions' : 'open',
        defaultDomain: normalizeGroupDomain(item.defaultDomain),
        alertsEnabled: item.alertsEnabled !== false,
        questionCount:
          typeof item.questionCount === 'number' && Number.isFinite(item.questionCount)
            ? Math.max(0, Math.floor(item.questionCount))
            : 0,
        lastQuestionAt:
          typeof item.lastQuestionAt === 'string' && item.lastQuestionAt
            ? item.lastQuestionAt
            : undefined,
        lastQuestionBy:
          typeof item.lastQuestionBy === 'string' && item.lastQuestionBy
            ? item.lastQuestionBy
            : undefined,
      }));
  } catch {
    return [];
  }
}

function normalizeGroupDomain(raw: unknown): GroupDefaultDomain {
  return normalizeAuditDomainFilter(typeof raw === 'string' ? raw : '');
}

export async function saveConnectedGroups(
  path: string,
  groups: readonly ConnectedGroup[],
): Promise<ConnectedGroup[]> {
  const byId = new Map<number, ConnectedGroup>();
  for (const g of groups) {
    byId.set(g.chatId, g);
  }
  const sorted = [...byId.values()].sort((a, b) => a.chatId - b.chatId);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
  return sorted;
}

export function upsertConnectedGroup(
  groups: readonly ConnectedGroup[],
  entry: Partial<ConnectedGroup> & { chatId: number },
): ConnectedGroup[] {
  const existing = groups.find((g) => g.chatId === entry.chatId);
  const next: ConnectedGroup = {
    chatId: entry.chatId,
    title: entry.title || existing?.title || `Group ${entry.chatId}`,
    chatType: entry.chatType || existing?.chatType || 'group',
    connectedAt: existing?.connectedAt ?? entry.connectedAt ?? new Date().toISOString(),
    connectedBy: entry.connectedBy ?? existing?.connectedBy,
    qaMode: entry.qaMode ?? existing?.qaMode ?? 'open',
    defaultDomain: entry.defaultDomain ?? existing?.defaultDomain ?? 'all',
    alertsEnabled: entry.alertsEnabled ?? existing?.alertsEnabled ?? true,
    questionCount: entry.questionCount ?? existing?.questionCount ?? 0,
    lastQuestionAt: entry.lastQuestionAt ?? existing?.lastQuestionAt,
    lastQuestionBy: entry.lastQuestionBy ?? existing?.lastQuestionBy,
  };
  return [...groups.filter((g) => g.chatId !== entry.chatId), next];
}

export function recordGroupQuestion(
  groups: readonly ConnectedGroup[],
  chatId: number,
  username?: string,
): ConnectedGroup[] {
  const existing = groups.find((g) => g.chatId === chatId);
  if (!existing) return [...groups];
  return upsertConnectedGroup(groups, {
    chatId,
    questionCount: existing.questionCount + 1,
    lastQuestionAt: new Date().toISOString(),
    lastQuestionBy: username,
  });
}

export function parseGroupDomain(raw: string): GroupDefaultDomain | null {
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  if (
    value === 'all' ||
    value === 'both' ||
    value === 'any' ||
    value === 'combined' ||
    value === 'unified'
  ) {
    return 'all';
  }
  return normalizeAuditDomain(value);
}

const GROUP_ADMIN_COMMANDS = new Set([
  'connect',
  'disconnect',
  'domain',
  'groupdomain',
  'mcp',
  'start',
  'menu',
]);

export function groupCommandRequiresAdmin(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) {
    const cmd = (trimmed.split(/\s+/)[0] ?? '').slice(1).split('@')[0]!.toLowerCase();
    return GROUP_ADMIN_COMMANDS.has(cmd);
  }
  if (trimmed.startsWith('cmd:')) {
    const cmd = trimmed.slice(4).split(/\s+/)[0]!.toLowerCase();
    return GROUP_ADMIN_COMMANDS.has(cmd);
  }
  return false;
}

export function isGroupQaQuestion(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (!trimmed.startsWith('/')) return true;
  const cmd = (trimmed.split(/\s+/)[0] ?? '').slice(1).split('@')[0]!.toLowerCase();
  return cmd === 'ask' || cmd === 'q' || cmd === 'question';
}

export function resolveDomainHint(
  explicit: AuditDomainId | undefined,
  defaultDomain: GroupDefaultDomain | undefined,
): AuditDomainId | undefined {
  if (explicit) return explicit;
  if (defaultDomain && defaultDomain !== 'all') return defaultDomain;
  return undefined;
}

export function removeConnectedGroup(
  groups: readonly ConnectedGroup[],
  chatId: number,
): ConnectedGroup[] {
  return groups.filter((g) => g.chatId !== chatId);
}

function isWordCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

function hasBotMention(text: string, botUsername: string): boolean {
  const needle = '@' + botUsername.toLowerCase();
  const hay = text.toLowerCase();
  let from = 0;
  for (;;) {
    const idx = hay.indexOf(needle, from);
    if (idx < 0) return false;
    const end = idx + needle.length;
    if (end >= hay.length || !isWordCharCode(hay.charCodeAt(end))) return true;
    from = end;
  }
}

export function stripBotMention(text: string, botUsername?: string): string {
  if (!botUsername) return text.trim();
  const needle = '@' + botUsername.toLowerCase();
  const hay = text.toLowerCase();
  let out = '';
  let cursor = 0;
  for (;;) {
    const idx = hay.indexOf(needle, cursor);
    if (idx < 0) {
      out += text.slice(cursor);
      break;
    }
    const end = idx + needle.length;
    if (end >= hay.length || !isWordCharCode(hay.charCodeAt(end))) {
      out += text.slice(cursor, idx) + ' ';
      cursor = end;
    } else {
      out += text.slice(cursor, end);
      cursor = end;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function isGroupChatType(chatType?: string): boolean {
  return chatType === 'group' || chatType === 'supergroup';
}

const QUESTION_STARTER_RE =
  /^(why|who|what|how|where|when|which|show|explain|compare|check|tell|list|find|get|top|is|are|was|were|did|does|can|any|summarize|summary|status)\b/i;

export function shouldHandleGroupMessage(params: {
  text: string;
  chatType?: string;
  botUsername?: string;
  isReplyToBot?: boolean;
  qaMode?: GroupQaMode;
  store: AuditBotStore;
}): boolean {
  const { text, chatType, botUsername, isReplyToBot, qaMode = 'mentions', store } = params;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (!isGroupChatType(chatType)) return true;

  // Slash commands: handle unless addressed to a different bot
  if (trimmed.startsWith('/')) {
    const first = trimmed.split(/\s+/)[0] ?? '';
    const atIdx = first.indexOf('@');
    if (atIdx > 0 && botUsername) {
      const target = first.slice(atIdx + 1).toLowerCase();
      if (target !== botUsername.toLowerCase()) return false;
    }
    return true;
  }

  // Direct mention or reply to bot
  if (isReplyToBot) return true;
  if (botUsername && hasBotMention(trimmed, botUsername)) return true;

  if (qaMode === 'mentions') return false;

  // In open Q&A mode, respond to questions or exact audit entity lookups without spamming normal chat
  if (trimmed.includes('?') || QUESTION_STARTER_RE.test(trimmed)) return true;

  const upper = trimmed.toUpperCase();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(trimmed)) return true;
  if (isRingOrChainId(trimmed)) return true;
  if (
    store.gsPlayerById.has(upper) ||
    store.ppmPlayerById.has(upper) ||
    store.fantasy402PlayerById.has(upper) ||
    store.customerAuditById.has(upper) ||
    Boolean(store.playerProfileById?.has(upper))
  ) {
    return true;
  }
  if (
    store.agentSummary.some((a) => (a.agent ?? '').toUpperCase() === upper) ||
    store.ppmPlayers.some((p) => (p.agent ?? '').toUpperCase() === upper) ||
    store.fantasy402Players.some((p) => (p.agent ?? '').toUpperCase() === upper)
  ) {
    return true;
  }
  if (store.ppmEvents.some((e) => e.eventId === trimmed)) return true;
  return false;
}

export interface QuestionIntent {
  command: string;
  arg: string;
  domainHint?: AuditDomainId;
}

const STOP_WORDS = new Set([
  'WHY',
  'WHO',
  'WHAT',
  'HOW',
  'WHERE',
  'WHEN',
  'WHICH',
  'WAS',
  'WERE',
  'IS',
  'ARE',
  'THE',
  'FOR',
  'AND',
  'WITH',
  'FROM',
  'ABOUT',
  'SHOW',
  'EXPLAIN',
  'CHECK',
  'TELL',
  'ME',
  'US',
  'FLAGGED',
  'FLAG',
  'PLAYER',
  'ACCOUNT',
  'USER',
  'AGENT',
  'EVENT',
  'MARKET',
  'ISSUE',
  'ISSUES',
  'ALERT',
  'ALERTS',
  'GSLIVE',
  'GSBUILDER',
  'PPM',
  'BUILDER',
  'LIVE',
  'FANTASY402',
  'F402',
  'FANTASY',
  'BUCKEYE',
  'TOP',
  'ALL',
  'GET',
  'FIND',
  'COMPARE',
  'VS',
  'VERSUS',
  'DOSSIER',
  'TICKETS',
  'PLAYS',
  'COBET',
  'CHAIN',
  'CHAINS',
  'RING',
  'RINGS',
  'IP',
  'IPS',
  'SHARES',
  'SHARED',
  'ACTION',
  'ACTIONS',
  'TRADER',
  'SHOULD',
  'DO',
  'WE',
  'ON',
  'IN',
  'OF',
  'TO',
  'A',
  'AN',
  'HAS',
  'HAVE',
  'DID',
  'DOES',
  'WIN',
  'WON',
  'PROFIT',
  'PNL',
  'ROI',
  'EV',
]);

function extractKnownPlayers(text: string, store: AuditBotStore): string[] {
  const tokens = text
    .replace(/[^A-Za-z0-9_.-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim().toUpperCase())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  const found: string[] = [];
  for (const tok of tokens) {
    if (
      (store.gsPlayerById.has(tok) ||
        store.ppmPlayerById.has(tok) ||
        store.fantasy402PlayerById.has(tok) ||
        store.customerAuditById.has(tok) ||
        Boolean(store.playerProfileById?.has(tok))) &&
      !found.includes(tok)
    ) {
      found.push(tok);
    }
  }
  return found;
}

function extractKnownAgent(text: string, store: AuditBotStore): string | null {
  const tokens = text
    .replace(/[^A-Za-z0-9_.-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim().toUpperCase())
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  for (const tok of tokens) {
    if (
      store.agentSummary.some((a) => (a.agent ?? '').toUpperCase() === tok) ||
      store.ppmPlayers.some((p) => (p.agent ?? '').toUpperCase() === tok) ||
      store.fantasy402Players.some((p) => (p.agent ?? '').toUpperCase() === tok)
    ) {
      return tok;
    }
  }
  return null;
}

export function classifyAuditQuestion(rawQuestion: string, store: AuditBotStore): QuestionIntent {
  const text = rawQuestion.trim();
  const lower = text.toLowerCase();

  const domainHint: AuditDomainId | undefined = detectDomainInText(text);

  // 1. IPv4 address mentioned anywhere
  const ipMatch = text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
  if (ipMatch) {
    return { command: 'ip', arg: ipMatch[0], domainHint };
  }

  // 2. Ring ID or Chain ID mentioned
  const ringId = extractRingClusterId(text);
  if (ringId) {
    return { command: 'search', arg: ringId, domainHint };
  }
  const chainId = extractPpmChainId(text);
  if (chainId) {
    return { command: 'chains', arg: '', domainHint: 'gsbuilder' };
  }

  // 3. Explicit player mentions (1 or 2+)
  const players = extractKnownPlayers(text, store);
  if (players.length >= 2 && /\b(compare|vs\.?|versus|between|head[- ]to[- ]head)\b/i.test(text)) {
    return { command: 'compare', arg: `${players[0]} ${players[1]}`, domainHint };
  }
  if (players.length >= 1) {
    const pid = players[0]!;
    if (/\b(past[- ]?post(?:ing)?|courtsid\w*|delay bypass)\b/i.test(text)) {
      return { command: 'anomalies', arg: `pastpost ${pid}`, domainHint };
    }
    if (/\b(slow\s*feeds?|feed\s+(?:lag|stall\w*|slowness)|latency\s+spikes?)\b/i.test(text)) {
      return { command: 'anomalies', arg: `slowfeed ${pid}`, domainHint };
    }
    if (/\b(copy|copying|copycats?)\b/i.test(text)) {
      return { command: 'anomalies', arg: `copy ${pid}`, domainHint };
    }
    if (
      /\b(ticket|tickets|bet|bets|leg|legs)\b/i.test(text) &&
      !/\bwhy|flag|explain\b/i.test(text)
    ) {
      return { command: 'tickets', arg: pid, domainHint };
    }
    if (/\b(play|plays|co-?bet|match|matching|follow|lead)\b/i.test(text)) {
      return { command: 'plays', arg: pid, domainHint };
    }
    if (/\b(dossier|html|report file)\b/i.test(text)) {
      return { command: 'dossier', arg: pid, domainHint };
    }
    if (/\b(forensic|forensics|streak|hhi)\b/i.test(text)) {
      return { command: 'forensics', arg: pid, domainHint };
    }
    if (/\b(issue|issues|regrade|clawback|error)\b/i.test(text)) {
      return { command: 'issues', arg: pid, domainHint };
    }
    if (/\b(ip|ips|address)\b/i.test(text)) {
      return { command: 'ip', arg: pid, domainHint };
    }
    if (/\b(customer audit|audit score|cross[- ]book|cross[- ]domain audit)\b/i.test(text)) {
      return { command: 'customers', arg: pid, domainHint };
    }
    if (
      /\b(sibling|siblings|canonical|period|quarter|half|1h|2h|q1|q2|q3|q4|slippage|slice|slices|profiling)\b/i.test(
        text,
      )
    ) {
      return { command: 'profile', arg: pid, domainHint };
    }
    return { command: 'player', arg: pid, domainHint };
  }

  // 4. Event ID mentioned
  const evMatch = text.match(/\b\d{8,10}\b/);
  if (evMatch && store.ppmEvents.some((e) => e.eventId === evMatch[0])) {
    return { command: 'search', arg: evMatch[0], domainHint: 'gsbuilder' };
  }

  // 5. Known Agent mentioned
  const agent = extractKnownAgent(text, store);
  if (agent) {
    return { command: 'agent', arg: agent, domainHint };
  }

  // 6. Topic-based intents
  const anomalySuffix = domainHint ? ` ${domainHint}` : '';
  if (/\b(past[- ]?post(?:ing)?|courtsid\w*|delay\s+bypass)\b/i.test(lower)) {
    return { command: 'anomalies', arg: 'pastpost' + anomalySuffix, domainHint };
  }
  if (
    /\b(sharp\s+copy\w*|copycats?|wager\s+copy\w*|copying\s+(?:sharp|wagers|bets))\b/i.test(lower)
  ) {
    return { command: 'anomalies', arg: 'copy' + anomalySuffix, domainHint };
  }
  if (
    /\b(slow\s*feeds?|feed\s+(?:lag|latency|stall\w*|slowness)|latency\s+spikes?)\b/i.test(lower)
  ) {
    return { command: 'anomalies', arg: 'slowfeed' + anomalySuffix, domainHint };
  }
  if (
    /\b(backend\s+errors?|system\s+errors?|grading\s+errors?|settlement\s+errors?)\b/i.test(lower)
  ) {
    return { command: 'anomalies', arg: 'errors' + anomalySuffix, domainHint };
  }
  if (/\b(hidden sharps?|lookalikes?|unflagged sharps?|emm102[- ]?type)\b/i.test(lower)) {
    return { command: 'lookalikes', arg: /\ball\b/.test(lower) ? 'all' : '', domainHint };
  }
  if (/\b(customer audit|audit customers?|customer triage|cross[- ]book audit)\b/i.test(lower)) {
    const cArg = /\balert/.test(lower)
      ? 'alerts'
      : /\bsharp|clv\b/.test(lower)
        ? 'sharp'
        : /\bhigh|top\b/.test(lower)
          ? 'high'
          : '';
    return { command: 'customers', arg: cArg, domainHint };
  }
  if (/\b(book alert|alert writer|blocked writer|clean elsewhere)\b/i.test(lower)) {
    return { command: 'customers', arg: 'alerts', domainHint };
  }
  if (/\b(closing line sharp|closing-line sharp|sharp customers?)\b/i.test(lower)) {
    return { command: 'customers', arg: 'sharp', domainHint };
  }
  if (
    /\b(winners|winner breakdown|win rate|winrate|who is winning|bettors winning|house hold|book hold)\b/i.test(
      lower,
    )
  ) {
    const wArg = /\bchannel|writer\b/.test(lower)
      ? 'channel'
      : /\bmarket\b/.test(lower)
        ? 'market'
        : /\bbet type|parlay|straight\b/.test(lower)
          ? 'type'
          : /\bsport|league|sub-sport\b/.test(lower)
            ? 'sub'
            : /\bpending|liability\b/.test(lower)
              ? 'pending'
              : '';
    return { command: 'winners', arg: wArg, domainHint };
  }
  if (/\b(cross-?domain|overlap|intersection|shared accounts?|shared players?)\b/i.test(lower)) {
    return { command: 'crossdomain', arg: '', domainHint };
  }
  if (/\b(infra|infrastructure|dns|tunnels?|cors|dangling|cname)\b/i.test(lower)) {
    return { command: 'crossdomain', arg: 'infra', domainHint };
  }
  if (domainHint === 'fantasy402') {
    if (/\b(pending|liability)\b/i.test(lower)) {
      return { command: 'fantasy402', arg: 'pending', domainHint };
    }
    if (/\b(bridge|pipeline|r2|freshness|writer|gate|gates|weblog)\b/i.test(lower)) {
      return { command: 'fantasy402', arg: 'bridge', domainHint };
    }
    if (/\b(wager|wagers|ticket|tickets|open risk|writer flow)\b/i.test(lower) && !players.length) {
      return { command: 'fantasy402', arg: 'wagers', domainHint };
    }
  }
  if (
    /\b(action|actions|remediat|collar|recommend|what should traders|cut limit|raise delay)\b/i.test(
      lower,
    )
  ) {
    const urg = /\bimmediate\b/i.test(lower) ? 'immediate' : /\bhigh\b/i.test(lower) ? 'high' : '';
    return { command: 'actions', arg: urg, domainHint };
  }
  if (/\b(asymmetr|mismatch between|profile gap)\b/i.test(lower)) {
    return { command: 'asymmetry', arg: '', domainHint };
  }
  if (
    /\b(delay|hold|throttle|bot[- ]?delay|profile template|switched|betlog|supplemental)\b/i.test(
      lower,
    )
  ) {
    const mode = /\bprofile|template|switch\b/i.test(lower)
      ? 'profiles'
      : /\bdelay|hold|throttle\b/i.test(lower)
        ? 'delays'
        : /\bslice\b/i.test(lower)
          ? 'slices'
          : '';
    return { command: 'betlogs', arg: mode, domainHint };
  }
  if (/\b(microstructure|max[- ]?limit|to[- ]?win|alt[- ]?line|evasion)\b/i.test(lower)) {
    return { command: 'micro', arg: '', domainHint };
  }
  if (/\b(chain|chains|ring|rings|syndicate|firing[- ]?order|leader)\b/i.test(lower)) {
    return { command: 'chains', arg: '', domainHint };
  }
  if (/\b(co-?bet|lead\/?lag|before|after|copycat|steam)\b/i.test(lower)) {
    const flt = /\bbefore\b/i.test(lower) ? 'before' : /\bafter\b/i.test(lower) ? 'after' : '';
    return { command: 'cobet', arg: flt, domainHint };
  }
  if (/\b(dedicated ip|shared ip|relay ip|ip match|ip cross)\b/i.test(lower)) {
    return { command: 'ip', arg: '', domainHint };
  }
  if (
    /\b(issue|issues|regrade|clawback|bad[- ]?credit|payout|contradiction|latency)\b/i.test(lower)
  ) {
    return { command: 'issues', arg: domainHint ?? '', domainHint };
  }
  if (/\b(cluster|incident)\b/i.test(lower)) {
    return { command: 'clusters', arg: '', domainHint };
  }
  if (/(?:^|\s)\+ev\b|\b(ev leak|positive ev|pricing exception|leaking market)\b/i.test(lower)) {
    return { command: 'ev', arg: '', domainHint };
  }
  if (/\b(settlement|oracle|grading|reconstruct)\b/i.test(lower)) {
    return { command: 'settlement', arg: '', domainHint: 'gslive' };
  }
  if (/\b(reconcil|recon|basis|calctime|logtime)\b/i.test(lower)) {
    return { command: 'recon', arg: '', domainHint: 'gslive' };
  }
  if (
    /\b(slice|slices|by period|1st half|2nd half|\b1h\b|\b2h\b|\bq[1-4]\b|sport\s*x\s*period|market\s*x\s*period|slippage|latency p90)\b/i.test(
      lower,
    )
  ) {
    const sArg = /\blatency|p90\b/.test(lower)
      ? 'latency'
      : /\bslippage\b/.test(lower)
        ? 'slippage'
        : /\bmarket\b/.test(lower) && /\bperiod|1h|2h|q[1-4]|half|quarter\b/.test(lower)
          ? 'market_period'
          : /\bperiod|1h|2h|q[1-4]|half|quarter\b/.test(lower)
            ? 'period'
            : 'sport_period';
    return { command: 'slices', arg: sArg + (domainHint ? ' ' + domainHint : ''), domainHint };
  }
  if (
    /\b(canonical profile|sibling profile|player profiling|multi[- ]domain profiles?)\b/i.test(
      lower,
    )
  ) {
    const pArg = /\bmulti\b/.test(lower) ? 'multi' : /\bclv\b/.test(lower) ? 'clv' : 'top';
    return { command: 'profile', arg: pArg, domainHint };
  }
  if (/\b(clv|closing line|price movement)\b/i.test(lower)) {
    return { command: 'clv', arg: '', domainHint };
  }
  if (/\b(replay|walk[- ]?forward)\b/i.test(lower)) {
    return { command: 'replay', arg: '', domainHint };
  }
  if (/\b(predict|forecast|next[- ]?window|auc|backtest)\b/i.test(lower)) {
    return { command: 'predictions', arg: '', domainHint };
  }
  if (/\b(pattern|archetype|behavior)\b/i.test(lower)) {
    return { command: 'patterns', arg: '', domainHint };
  }
  if (/\b(watchlist|watched)\b/i.test(lower)) {
    return { command: 'watchlist', arg: '', domainHint };
  }
  if (/\b(agent|agents)\b/i.test(lower)) {
    return { command: 'agent', arg: '', domainHint };
  }
  if (/\b(market|markets|registry)\b/i.test(lower)) {
    return { command: 'markets', arg: '', domainHint };
  }
  if (/\b(sharp|sharps|winner|winners|alert|alerts|flagged|winning|flags)\b/i.test(lower)) {
    if (domainHint === 'gsbuilder') return { command: 'ppm', arg: '', domainHint: 'gsbuilder' };
    if (domainHint === 'gslive') return { command: 'alerts', arg: '', domainHint: 'gslive' };
    if (domainHint === 'fantasy402') {
      return { command: 'fantasy402', arg: 'flags', domainHint: 'fantasy402' };
    }
    return { command: 'digest', arg: '', domainHint };
  }
  if (
    /\b(summary|overview|status|how many|total|stats|kpi|digest|briefing|domain|domains)\b/i.test(
      lower,
    )
  ) {
    if (domainHint) return { command: domainHint, arg: '', domainHint };
    return { command: 'summary', arg: '', domainHint };
  }
  if (domainHint) return { command: domainHint, arg: '', domainHint };

  return { command: 'search', arg: text, domainHint };
}

export function buildGroupConnectGuide(params: {
  botUsername?: string;
  canReadAllGroupMessages?: boolean;
  connectedGroups?: readonly ConnectedGroup[];
  currentChatId?: number;
  currentChatType?: string;
}): string {
  const bot = params.botUsername ? `@${params.botUsername}` : 'this bot';
  const startGroupUrl = params.botUsername
    ? `https://t.me/${params.botUsername}?startgroup=audit_qa`
    : null;
  const groups = params.connectedGroups ?? [];
  const lines: string[] = [
    '👥 <b>Telegram Audit Q&amp;A Group Setup &amp; Connections</b>',
    '',
    `<b>Connected Domains:</b> ${AUDIT_DOMAIN_LIST.map((spec) => `${spec.emoji} ${spec.label} (<code>${spec.managerToolsHost}</code>)`).join(' · ')}`,
  ];

  if (groups.length > 0) {
    lines.push('', `<b>Connected Groups (${groups.length})</b>`);
    for (const g of groups) {
      const marker = params.currentChatId === g.chatId ? ' (this chat)' : '';
      lines.push(
        `• <b>${g.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</b>${marker} — mode <code>${g.qaMode}</code> · domain <code>${g.defaultDomain}</code> · alerts ${g.alertsEnabled ? '🔔 on' : '🔕 off'} · Q&amp;A <code>${g.questionCount}</code> · ID <code>${g.chatId}</code>`,
      );
    }
  } else {
    lines.push('', '<i>No Telegram groups connected yet.</i>');
  }

  lines.push(
    '',
    '<b>How to create &amp; connect a new Q&amp;A group:</b>',
    `1. Tap the <b>Add to Group</b> button below (or create a new group in Telegram and add <code>${bot}</code>).`,
    '2. Make the bot a group <b>Admin</b> (or disable Group Privacy in @BotFather → <code>/setprivacy</code> → <code>Disable</code>) so it can read plain-text questions without <code>@</code> mentions.',
    '3. Once added, it auto-connects — or a group admin can run <code>/connect</code> inside the group.',
    '',
    '<b>Group settings (admins only):</b>',
    '• Mode: <code>/connect open</code> · <code>/connect mentions</code> · <code>/disconnect</code>',
    `Default domain: <code>/domain all</code> · ${AUDIT_DOMAIN_LIST.map((spec) => `<code>/domain ${spec.id}</code>`).join(' · ')}`,
    '• Alerts: <code>/subscribe</code> · <code>/unsubscribe</code>',
    '',
    '<b>Ask questions in the group:</b>',
    '• <code>/ask why was EMM102 flagged?</code>',
    '• <code>why was TOWN111 flagged?</code> or <code>compare TOWN102 vs TOWN108</code>',
    '• <code>top gsLive alerts</code> · <code>top gsBuilder +EV markets</code> · <code>fantasy402 flags</code> · <code>cross-domain overlap</code> · <code>who shares 66.56.60.67?</code>',
  );

  if (params.canReadAllGroupMessages === false) {
    lines.push(
      '',
      '⚠️ <i>BotFather Group Privacy is currently ON: make the bot a Group Admin or run <code>/setprivacy</code> → <code>Disable</code> in @BotFather so plain-text questions work without <code>/ask</code> or @mention.</i>',
    );
  }
  if (startGroupUrl) {
    lines.push('', `Direct add link: ${startGroupUrl}`);
  }
  return lines.join('\n');
}
