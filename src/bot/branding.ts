import { AUDIT_DOMAIN_ADAPTER_LIST } from '../audit/domains.ts';
import { getBotCommandSpec } from './commands.ts';

const BOT_DOMAIN_LABELS = AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => adapter.spec.label).join(', ');
const BOT_PROFILE_COMMAND_NAMES = [
  'start',
  'digest',
  'summary',
  'customers',
  'winners',
  'players',
  'player',
  ...AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => adapter.bot.commandAliases[0] ?? adapter.spec.id),
  'crossdomain',
  'anomalies',
  'slices',
  'profile',
  'mcp',
  'export',
  'help',
];
const BOT_PROFILE_COMMAND_MENU = BOT_PROFILE_COMMAND_NAMES.map((name) => {
  const canonical = getBotCommandSpec(name)?.command ?? name;
  return '/' + canonical;
}).join(' ');

export const BOT_BRAND = {
  emoji: '🛡️',
  name: 'Betting Integrity & Pricing Audit',
  profileName: 'Betting Integrity Audit',
  tagline: 'Independent settlement, pricing, reconciliation & player-integrity intelligence',
  shortDescription:
    'Independent betting integrity, pricing, settlement & forensic audit assistant.',
  description:
    '🛡️ Betting Integrity & Pricing Audit\n' +
    'Independent cross-domain audit across ' +
    BOT_DOMAIN_LABELS +
    ': pricing, settlement, reconciliation, account linkage, open risk, and player behavior.\n\n' +
    'Commands: ' +
    BOT_PROFILE_COMMAND_MENU,
  footer: 'Betting Integrity & Pricing Audit · confidential audit workspace',
} as const;

export interface BotCommandDefinition {
  command: string;
  description: string;
}

export function escapeHtml(value: unknown): string {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const BRAND_MONEY_FMT = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const BRAND_NUM_FMT_CACHE = new Map<number, Intl.NumberFormat>();

function getBrandNumFormatter(digits: number): Intl.NumberFormat {
  let fmt = BRAND_NUM_FMT_CACHE.get(digits);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    BRAND_NUM_FMT_CACHE.set(digits, fmt);
  }
  return fmt;
}

export function num(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return '—';
  if (digits === 0) {
    const rounded = Math.round(value);
    return (rounded === 0 ? 0 : rounded).toLocaleString('en-US');
  }
  return getBrandNumFormatter(digits).format(value);
}

export function money(value: number, signed = false): string {
  if (!Number.isFinite(value)) return '—';
  const formatted = '$' + BRAND_MONEY_FMT.format(Math.abs(value));
  if (signed) return value > 0 ? '+' + formatted : value < 0 ? '-' + formatted : formatted;
  return value < 0 ? '-' + formatted : formatted;
}

export function pct(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '—';
  return (value * 100).toFixed(digits) + '%';
}

export function signedPct(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '—';
  return (value > 0 ? '+' : '') + (value * 100).toFixed(digits) + '%';
}

export function severityBadge(severity: string): string {
  switch (severity.toLowerCase()) {
    case 'critical':
      return '🚨 critical';
    case 'high':
      return '🔴 high';
    case 'medium':
      return '🟠 medium';
    case 'low':
      return '🟡 low';
    case 'watch':
      return '👁 watch';
    default:
      return '⚪ none';
  }
}

export function brandFooter(): string {
  return '<i>' + escapeHtml(BOT_BRAND.footer) + '</i>';
}

export function brandMessage(title: string, body: string): string {
  return (
    BOT_BRAND.emoji +
    ' <b>' +
    escapeHtml(BOT_BRAND.name) +
    '</b>\n' +
    '<i>' +
    escapeHtml(BOT_BRAND.tagline) +
    '</i>\n\n' +
    '<b>' +
    escapeHtml(title) +
    '</b>\n' +
    body +
    '\n\n' +
    brandFooter()
  );
}

export function splitMessage(text: string, limit = 3600): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < Math.floor(limit * 0.55)) cut = rest.lastIndexOf(' ', limit);
    if (cut < Math.floor(limit * 0.55)) cut = limit;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

export function parseBotCommand(text: string): { command: string; args: string[] } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.slice(1).split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const command = (parts[0] ?? '').split('@')[0]?.toLowerCase() ?? '';
  if (!command) return null;
  return { command, args: parts.slice(1) };
}
