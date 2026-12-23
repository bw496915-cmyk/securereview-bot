export const BOT_BRAND = {
  emoji: '🛡️',
  name: 'Betting Integrity & Pricing Audit',
  profileName: 'Betting Integrity Audit',
  tagline: 'Independent settlement, pricing, reconciliation & player-integrity intelligence',
  shortDescription: 'Independent betting integrity, pricing, settlement & forensic audit assistant.',
  description:
    '🛡️ Betting Integrity & Pricing Audit\n' +
    'Independent audit split across gsLive (in-play) and gsBuilder (Props & Parlays / PPM) domains: pricing, settlement, reconciliation, account linkage, and player behavior.\n\n' +
    'Commands: /summary /gslive /gsbuilder /players /player /issues /clusters /markets /settlement /reconcile /clv /replay /predictions /forensics /linkage /microstructure /ppm /betlogs /patterns /search /export /refresh /help',
  footer: 'Betting Integrity & Pricing Audit · confidential audit workspace',
} as const;

export interface BotCommandDefinition {
  command: string;
  description: string;
}

export const BOT_COMMANDS: readonly BotCommandDefinition[] = [
  { command: 'start', description: 'Open the branded audit home and quick actions' },
  { command: 'summary', description: 'Run-level gsLive + gsBuilder audit summary' },
  { command: 'gslive', description: 'gsLive in-play domain overview & alerts' },
  { command: 'gsbuilder', description: 'gsBuilder (Props & Parlays / PPM) domain audit' },
  { command: 'players', description: 'Top flagged players and risk scores' },
  { command: 'player', description: 'Full dossier card: /player <playerId>' },
  { command: 'alerts', description: 'Player alert candidates only' },
  { command: 'issues', description: 'Deterministic issues and rule-code breakdown' },
  { command: 'clusters', description: 'Multi-issue event incident clusters' },
  { command: 'markets', description: 'Market registry and per-market audit: /markets [marketId]' },
  { command: 'settlement', description: 'Independent settlement oracle: /settlement [marketId]' },
  { command: 'reconcile', description: 'Player and summary reconciliation status' },
  { command: 'clv', description: 'CLV coverage and price-movement proxy' },
  { command: 'replay', description: 'Chronological replay and alert lift' },
  { command: 'predictions', description: 'Pattern and snapshot model backtests' },
  { command: 'forensics', description: 'Deep player forensics: /forensics <playerId>' },
  { command: 'gsbuilder', description: 'gsBuilder (props, parlays & PPM) domain rollup' },
  { command: 'gslive', description: 'gsLive Live (in-play) domain rollup' },
  { command: 'patterns', description: 'Pattern catalog and archetypes' },
  { command: 'linkage', description: 'Account-linkage clusters and shadow peers' },
  { command: 'microstructure', description: 'Collar evasion, limit sizing, and sharp execution' },
  { command: 'ppm', description: 'Alias for /gsbuilder (PPM prematch/props audit)' },
  { command: 'betlogs', description: 'Deep betlog telemetry and bot-delay audit' },
  { command: 'search', description: 'Search players, events, markets, and rule codes' },
  { command: 'export', description: 'Send a report artifact: /export <filename>' },
  { command: 'status', description: 'Workspace, cache, and generation status' },
  { command: 'automation', description: 'Auto-grading, backtest refresh and alert monitor status' },
  { command: 'miniapp', description: 'Open the Audit Mini App dashboard' },
  { command: 'refresh', description: 'Re-run the audit and refresh cached data' },
  { command: 'id', description: 'Show Telegram chat and user IDs' },
  { command: 'help', description: 'Command guide and quick actions' },
];

export function escapeHtml(value: unknown): string {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function num(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function money(value: number, signed = false): string {
  if (!Number.isFinite(value)) return '—';
  const formatted =
    '$' +
    Math.abs(value).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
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
