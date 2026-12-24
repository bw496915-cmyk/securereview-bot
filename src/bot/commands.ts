import {
  APP_BRAND_VIEW,
  AUDIT_DOMAIN_ADAPTER_LIST,
  AUDIT_DOMAIN_BRANDING,
  AUDIT_DOMAIN_LIST,
} from '../audit/domains.ts';

export type BotCommandGroupId =
  'overview' | 'customers' | 'players' | 'ppm' | 'risk' | 'recon' | 'policy' | 'ops' | 'domains';

export interface BotCommandGroup {
  readonly id: BotCommandGroupId;
  readonly label: string;
  readonly description: string;
}

export const BOT_COMMAND_GROUPS: readonly BotCommandGroup[] = [
  {
    id: 'overview',
    label: 'Overview & navigation',
    description: 'Executive briefing, cross-domain summaries, issues, anomalies and search.',
  },
  {
    id: 'customers',
    label: 'Customers & winners',
    description: 'Customer audit, winner breakdowns, alerts, agents and lookalike accounts.',
  },
  {
    id: 'players',
    label: 'Players & evidence',
    description: 'Player dossiers, comparisons, forensics, tickets, IPs and watchlists.',
  },
  {
    id: 'ppm',
    label: 'PPM & markets',
    description: 'PPM profiles, syndicate chains, co-bet plays, EV, markets, slices and profiles.',
  },
  {
    id: 'risk',
    label: 'Execution & risk',
    description: 'Trader actions, microstructure, betlogs and platform asymmetries.',
  },
  {
    id: 'recon',
    label: 'Reconciliation & models',
    description: 'Settlement, reconciliation, CLV, replay, predictions and patterns.',
  },
  {
    id: 'policy',
    label: 'Policy & exports',
    description: 'Audit policy, code health, collector snippets and report exports.',
  },
  {
    id: 'ops',
    label: 'Operations & groups',
    description: 'MCP operations, group Q&A, subscriptions, status and audit runs.',
  },
  {
    id: 'domains',
    label: 'Domain rollups',
    description:
      'Per-domain rollups for ' +
      AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => adapter.spec.label).join(', ') +
      '.',
  },
];

export type BotFlagType = 'boolean' | 'string' | 'integer' | 'enum' | 'domain';

export interface BotCommandFlagSpec {
  readonly name: string;
  readonly short?: string;
  readonly type: BotFlagType;
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly description: string;
}

/**
 * Shared flag vocabulary. Short forms are intentionally limited to this table.
 * Command handlers adopt these flags incrementally; --help is active immediately.
 */
export const BOT_STANDARD_FLAGS: readonly BotCommandFlagSpec[] = [
  {
    name: 'help',
    short: 'h',
    type: 'boolean',
    description: 'Show usage, aliases, flags and examples for this command.',
  },
  {
    name: 'limit',
    short: 'n',
    type: 'integer',
    min: 1,
    max: 5000,
    description: 'Maximum number of rows to return.',
  },
  {
    name: 'format',
    short: 'f',
    type: 'enum',
    values: ['text', 'html', 'json', 'csv'],
    description: 'Output format.',
  },
  {
    name: 'json',
    short: 'j',
    type: 'boolean',
    description: 'Shorthand for --format=json.',
  },
  {
    name: 'domain',
    short: 'd',
    type: 'domain',
    values: ['all', ...AUDIT_DOMAIN_LIST.map((spec) => spec.id), 'cross-domain'],
    description: 'Domain filter from the audit adapter registry (ids and aliases accepted).',
  },
  {
    name: 'sort',
    short: 's',
    type: 'string',
    description: 'Sort field.',
  },
  {
    name: 'order',
    short: 'o',
    type: 'enum',
    values: ['asc', 'desc'],
    description: 'Sort direction.',
  },
  {
    name: 'min-severity',
    short: 'm',
    type: 'enum',
    values: ['critical', 'high', 'medium', 'low', 'info', 'all'],
    description: 'Minimum severity.',
  },
  {
    name: 'all',
    short: 'a',
    type: 'boolean',
    description: 'Expand scope or limits where supported.',
  },
];

export const BOT_EXTRA_FLAGS: readonly BotCommandFlagSpec[] = [
  { name: 'tier', type: 'string', description: 'Customer tier or view.' },
  { name: 'mode', type: 'string', description: 'Command mode or sub-view.' },
  { name: 'section', type: 'string', description: 'Report section.' },
  { name: 'category', type: 'string', description: 'Issue or anomaly category.' },
  { name: 'player', type: 'string', description: 'Player identifier.' },
  { name: 'ip', type: 'string', description: 'IP address filter.' },
  { name: 'query', type: 'string', description: 'Free-text filter.' },
  { name: 'window', type: 'string', description: 'Time window or period.' },
  { name: 'exact', type: 'boolean', description: 'Require an exact identity match.' },
  { name: 'include', type: 'string', description: 'Additional section or relation to include.' },
];

export const BOT_FLAG_SPECS: readonly BotCommandFlagSpec[] = [
  ...BOT_STANDARD_FLAGS,
  ...BOT_EXTRA_FLAGS,
];

const FLAG_BY_NAME = new Map<string, BotCommandFlagSpec>(
  BOT_FLAG_SPECS.map((spec) => [spec.name, spec]),
);
const FLAG_BY_SHORT = new Map<string, BotCommandFlagSpec>(
  BOT_FLAG_SPECS.flatMap((spec) => (spec.short ? [[spec.short, spec] as const] : [])),
);

export function getBotFlagSpecByName(name: string): BotCommandFlagSpec | undefined {
  return FLAG_BY_NAME.get(name.trim().toLowerCase());
}

export function getBotFlagSpecByShort(short: string): BotCommandFlagSpec | undefined {
  return FLAG_BY_SHORT.get(short.trim().toLowerCase());
}

export interface BotCommandBrand {
  readonly domainId: string;
  readonly emoji: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly wordmark: string;
}

export interface BotCommandSpec {
  readonly command: string;
  readonly group: BotCommandGroupId;
  readonly description: string;
  readonly usage: string;
  readonly aliases?: readonly string[];
  readonly flags?: readonly string[];
  readonly examples?: readonly string[];
  readonly adminOnly?: boolean;
  readonly groupOnly?: boolean;
  readonly brand?: BotCommandBrand;
}

function cmd(
  command: string,
  group: BotCommandGroupId,
  description: string,
  usage: string,
  extra: Omit<BotCommandSpec, 'command' | 'group' | 'description' | 'usage'> = {},
): BotCommandSpec {
  return { command, group, description, usage, ...extra };
}

function domainExamples(command: string, subviewsHint: string): string[] {
  const normalized = subviewsHint.trim().replace(/^\/\S+\s*/, '');
  const subviews = normalized
    .split('|')
    .map((part) => part.trim().split(/\s+/)[0] ?? '')
    .filter((part) => /^[a-z0-9_-]+$/i.test(part));
  const examples = ['/' + command];
  for (const subview of subviews.slice(0, 2)) {
    const example = '/' + command + ' ' + subview;
    if (!examples.includes(example)) examples.push(example);
  }
  return examples;
}

function domainCommandSpecs(): BotCommandSpec[] {
  return AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => {
    const command = adapter.bot.commandAliases[0] ?? adapter.spec.id;
    const aliases = adapter.bot.commandAliases.filter((alias) => alias !== command);
    if (adapter.spec.id !== command && !aliases.includes(adapter.spec.id)) {
      aliases.push(adapter.spec.id);
    }
    const brand = AUDIT_DOMAIN_BRANDING[adapter.spec.id];
    const hint = adapter.bot.subviewsHint.trim();
    return {
      command,
      group: 'domains',
      description: adapter.bot.commandDescription,
      usage: hint.startsWith('/') ? hint : '/' + command + (hint ? ' ' + hint : ''),
      aliases,
      flags: ['help', 'domain'],
      examples: domainExamples(command, hint),
      brand: {
        domainId: adapter.spec.id,
        emoji: brand.emoji,
        label: brand.label,
        shortLabel: brand.shortLabel,
        wordmark: brand.wordmark,
      },
    };
  });
}

/**
 * Single source of truth for Telegram slash commands.
 * Order here is preserved for BOT_COMMANDS and Telegram setMyCommands.
 */
export const BOT_COMMAND_CATALOG: readonly BotCommandSpec[] = [
  cmd('start', 'overview', 'Open ' + APP_BRAND_VIEW.name + ' Command Center', '/start', {
    aliases: ['menu'],
    flags: ['help'],
  }),
  cmd('app', 'overview', 'Launch interactive Telegram Mini App', '/app', {
    aliases: ['miniapp', 'webapp'],
    flags: ['help'],
  }),
  cmd('digest', 'overview', 'One-screen executive security & sharp briefing', '/digest', {
    aliases: ['dig'],
    flags: ['help'],
    examples: ['/digest'],
  }),
  cmd('summary', 'overview', 'Full gsLive + gsBuilder + Fantasy402 metrics', '/summary', {
    aliases: ['report', 'sum'],
    flags: ['help'],
    examples: ['/summary', '/summary --domain gslive'],
  }),
  cmd(
    'crossdomain',
    'overview',
    'Cross-domain overlaps, flags, writer bridges & infra connections',
    '/crossdomain [infra-live|...]',
    {
      aliases: ['cross_domain', 'connections', 'xdomain'],
      flags: ['help'],
      examples: ['/crossdomain', '/crossdomain infra-live'],
    },
  ),
  cmd(
    'customers',
    'customers',
    'Customer audit across books (/customers high|alerts|cross|agent)',
    '/customers [overview|high|medium|watch|alerts|cross|agent|<query>]',
    {
      aliases: ['customer_audit', 'customer-audit', 'cust'],
      flags: ['help'],
      examples: ['/customers high', '/customers alerts --limit 20'],
    },
  ),
  cmd(
    'winners',
    'customers',
    'Winners & P&L by domain, channel, bet type, market & sub-sport',
    '/winners [domain|states|pending|net|book|winrate|<query>]',
    {
      aliases: ['breakdown', 'breakdowns', 'win'],
      flags: ['help'],
      examples: ['/winners', '/winners pending', '/winners net --limit 20'],
    },
  ),
  cmd(
    'lookalikes',
    'customers',
    'Hidden EMM102-style sharp accounts & why-sharp explainer',
    '/lookalikes [query]',
    {
      aliases: ['lookalike', 'hidden', 'hiddensharps'],
      flags: ['help'],
      examples: ['/lookalikes EMM102'],
    },
  ),
  ...domainCommandSpecs(),
  cmd('ask', 'overview', 'Ask a natural-language question (/ask why EMM102?)', '/ask <question>', {
    aliases: ['q', 'question'],
    flags: ['help'],
    examples: ['/ask why was EMM102 flagged?'],
  }),
  cmd(
    'mcp',
    'ops',
    'MCP hub: status, tools, Cloudflare docs/audit, f402 ops, call',
    '/mcp [status|tools|docs|audit|call|<query>]',
    {
      flags: ['help'],
      examples: ['/mcp status', '/mcp tools'],
      adminOnly: true,
      groupOnly: true,
    },
  ),
  cmd('group', 'ops', 'Connect or manage Telegram Q&A groups', '/group', {
    aliases: ['groups'],
    flags: ['help'],
  }),
  cmd(
    'connect',
    'ops',
    'Connect this group for audit Q&A (/connect open|mentions)',
    '/connect [open|mentions]',
    {
      flags: ['help'],
      groupOnly: true,
    },
  ),
  cmd(
    'domain',
    'ops',
    'Group Q&A default domain (/domain all|' +
      AUDIT_DOMAIN_LIST.map((spec) => spec.id).join('|') +
      ')',
    '/domain [all|<domain>]',
    {
      aliases: ['groupdomain'],
      flags: ['help'],
      groupOnly: true,
    },
  ),
  cmd('disconnect', 'ops', 'Disconnect this group from audit Q&A', '/disconnect', {
    flags: ['help'],
    groupOnly: true,
  }),
  cmd(
    'actions',
    'risk',
    'Prioritized trader collar & hold-delay queue',
    '/actions [immediate|high|review|<query>]',
    {
      flags: ['help'],
      examples: ['/actions immediate', '/actions --all'],
    },
  ),
  cmd(
    'alerts',
    'customers',
    'gsLive winning-player anomalies & watch list',
    '/alerts [severity|query]',
    {
      aliases: ['top'],
      flags: ['help'],
    },
  ),
  cmd(
    'players',
    'customers',
    'Top flagged players ranked by severity & score',
    '/players [query]',
    {
      flags: ['help'],
    },
  ),
  cmd('player', 'players', '360° gsLive + PPM + Co-Bet profile (/player ID)', '/player <id>', {
    aliases: ['p'],
    flags: ['help'],
    examples: ['/player EMM102'],
  }),
  cmd('tickets', 'players', 'Top ticket & leg evidence (/tickets ID)', '/tickets <id>', {
    flags: ['help'],
  }),
  cmd('forensics', 'players', 'Deep player forensic metrics (/forensics [ID])', '/forensics [id]', {
    flags: ['help'],
    examples: ['/forensics EMM102'],
  }),
  cmd(
    'compare',
    'players',
    'Compare 2 accounts head-to-head (/compare A B)',
    '/compare <idA> <idB>',
    {
      aliases: ['cmp'],
      flags: ['help'],
      examples: ['/compare TOWN102 TOWN108'],
    },
  ),
  cmd('dossier', 'players', 'Send interactive HTML dossier(s) (/dossier ID)', '/dossier <id>', {
    aliases: ['d'],
    flags: ['help'],
  }),
  cmd(
    'ppm',
    'ppm',
    'PPM sharp, +EV hunter, profit & linked-peer profiles',
    '/ppm [ev|sharp|profiles|<query>]',
    {
      flags: ['help'],
      examples: ['/ppm ev', '/ppm sharp'],
    },
  ),
  cmd('chains', 'ppm', 'Directed firing-order syndicate chains & rings', '/chains', {
    aliases: ['rings'],
    flags: ['help'],
  }),
  cmd(
    'cobet',
    'ppm',
    'Matching-play lead/lag monitor (before vs after)',
    '/cobet [before|after|<query>]',
    {
      aliases: ['linkage'],
      flags: ['help'],
      examples: ['/cobet before'],
    },
  ),
  cmd('plays', 'ppm', 'Side-by-side play-by-play matching legs (/plays ID)', '/plays <id>', {
    flags: ['help'],
  }),
  cmd('ip', 'players', 'Dedicated & relay IP cross-reference lookup (/ip ...)', '/ip [ip|player]', {
    flags: ['help'],
    examples: ['/ip 66.56.60.67'],
  }),
  cmd(
    'micro',
    'risk',
    'Wager-collar evasion, limit sizing & sharp execution',
    '/micro [uncollared|ring|maxers|<query>]',
    {
      aliases: ['microstructure'],
      flags: ['help'],
      examples: ['/micro uncollared'],
    },
  ),
  cmd(
    'betlogs',
    'risk',
    'Risk profiles, live bot-delays & danger-zone slices',
    '/betlogs [overview|profiles|delays|slices|events]',
    {
      aliases: ['betlog'],
      flags: ['help'],
      examples: ['/betlogs profiles', '/betlogs delays'],
    },
  ),
  cmd('asymmetry', 'risk', 'gsLive vs PPM profile & throttle asymmetries', '/asymmetry [query]', {
    aliases: ['asymmetries'],
    flags: ['help'],
  }),
  cmd('agent', 'customers', 'Agent rollup & linked players (/agent NAME)', '/agent <name>', {
    aliases: ['agents'],
    flags: ['help'],
    examples: ['/agent FRANK'],
  }),
  cmd('watchlist', 'players', 'View monitored watchlist accounts & combined P&L', '/watchlist', {
    aliases: ['wl'],
    flags: ['help'],
  }),
  cmd('watch', 'players', 'Add an account to watchlist (/watch ID)', '/watch <id>', {
    flags: ['help'],
    examples: ['/watch TD114'],
  }),
  cmd('unwatch', 'players', 'Remove an account from watchlist (/unwatch ID)', '/unwatch <id>', {
    flags: ['help'],
  }),
  cmd(
    'issues',
    'overview',
    'Issues across gsLive, gsBuilder & F402 (/issues [code|domain])',
    '/issues [code|domain]',
    {
      flags: ['help'],
      examples: ['/issues', '/issues gsbuilder'],
    },
  ),
  cmd(
    'anomalies',
    'overview',
    'Wager issues: past-posting, sharp copy, IP matches & slow feeds',
    '/anomalies [category|domain|severity|<query>]',
    {
      aliases: ['anomaly', 'wagerissues', 'wager_issues', 'anom'],
      flags: ['help'],
      examples: ['/anomalies sharp-copy', '/anomalies gsbuilder high'],
    },
  ),
  cmd('clusters', 'overview', 'Multi-issue event incident clusters', '/clusters', {
    flags: ['help'],
  }),
  cmd(
    'ev',
    'ppm',
    'Top +EV leaking PPM markets/events & pricing exceptions',
    '/ev [pricing|<query>]',
    {
      aliases: ['pricing'],
      flags: ['help'],
    },
  ),
  cmd('markets', 'ppm', 'Market registry & per-market audit (/markets [id])', '/markets [id]', {
    aliases: ['registry'],
    flags: ['help'],
  }),
  cmd('settlement', 'recon', 'Settlement oracle coverage & market registry', '/settlement', {
    aliases: ['oracle'],
    flags: ['help'],
  }),
  cmd('recon', 'recon', 'Reconciliation mismatches & basis diagnostics', '/recon [query]', {
    aliases: ['reconcile'],
    flags: ['help'],
  }),
  cmd('clv', 'recon', 'CLV coverage & price-movement proxy', '/clv', {
    flags: ['help'],
  }),
  cmd(
    'slices',
    'ppm',
    '19-dim period/market/sport/latency/slippage/EV/CLV slice analytics',
    '/slices [dimension=...|domain=...|sort=...|order=...|limit=...]',
    {
      aliases: ['slice'],
      flags: ['help'],
      examples: ['/slices domain=gsbuilder limit=20', '/slices -d gsbuilder -n 20'],
    },
  ),
  cmd(
    'profile',
    'ppm',
    'Canonical profiling (/profile [ID|top|compare A B])',
    '/profile [id|top|compare <idA> <idB>|exact <id>]',
    {
      aliases: ['profiling', 'profiles', 'prof'],
      flags: ['help'],
      examples: ['/profile top', '/profile compare TOWN102 TOWN108'],
    },
  ),
  cmd(
    'policy',
    'policy',
    'Audit policy presets & tier simulation (/policy [profile])',
    '/policy [profile|compare|presets|<id>]',
    {
      flags: ['help'],
      examples: ['/policy presets', '/policy compare'],
    },
  ),
  cmd(
    'codehealth',
    'policy',
    'Branding, function collision & slow-pattern diagnostics (/codehealth [section])',
    '/codehealth [section]',
    {
      aliases: ['codeinsights', 'insights'],
      flags: ['help'],
    },
  ),
  cmd('replay', 'recon', 'Chronological walk-forward replay & alert lift', '/replay', {
    flags: ['help'],
  }),
  cmd('predictions', 'recon', 'Pattern & snapshot next-window model backtests', '/predictions', {
    aliases: ['prediction', 'predict'],
    flags: ['help'],
  }),
  cmd('patterns', 'recon', 'Behavioral archetypes & alert-lift catalog', '/patterns [query]', {
    flags: ['help'],
  }),
  cmd(
    'search',
    'overview',
    'Search players, IPs, rings, profiles, markets & codes',
    '/search <query>',
    {
      flags: ['help'],
      examples: ['/search EMM102'],
    },
  ),
  cmd('collect', 'policy', 'Generate Manager Tools 4-basis deep-pull snippet', '/collect [id...]', {
    flags: ['help'],
  }),
  cmd(
    'export',
    'policy',
    'Download HTML dashboard, showcase, or CSV report',
    '/export [key|path|bundle]',
    {
      aliases: ['files'],
      flags: ['help'],
      examples: ['/export bundle', '/export actions'],
    },
  ),
  cmd('runaudit', 'ops', 'Re-run full audit pipeline & reload bot data', '/runaudit', {
    aliases: ['refresh'],
    flags: ['help'],
  }),
  cmd('subscribe', 'ops', 'Subscribe chat to automated audit alerts', '/subscribe', {
    flags: ['help'],
  }),
  cmd('unsubscribe', 'ops', 'Unsubscribe chat from automated alerts', '/unsubscribe', {
    flags: ['help'],
  }),
  cmd('status', 'ops', 'Chat ID, automation monitor & snapshot diagnostics', '/status', {
    aliases: ['whoami', 'id', 'automation', 'monitor'],
    flags: ['help'],
  }),
  cmd('help', 'overview', 'List all commands & quick search tips', '/help [group|command|flags]', {
    aliases: ['about'],
    flags: ['help'],
    examples: ['/help', '/help customers', '/help slices', '/help flags'],
  }),
];

const CATALOG_BY_COMMAND = new Map<string, BotCommandSpec>(
  BOT_COMMAND_CATALOG.map((spec) => [spec.command, spec]),
);

const GROUP_BY_ID = new Map<string, BotCommandGroup>(
  BOT_COMMAND_GROUPS.map((group) => [group.id, group]),
);

const aliasMap: Record<string, string> = Object.create(null) as Record<string, string>;
for (const spec of BOT_COMMAND_CATALOG) {
  for (const alias of spec.aliases ?? []) {
    const key = alias.trim().toLowerCase();
    if (!key || key === spec.command) continue;
    if (CATALOG_BY_COMMAND.has(key) || aliasMap[key]) {
      throw new Error('Bot command alias collision: ' + key);
    }
    aliasMap[key] = spec.command;
  }
}

export const BOT_COMMAND_ALIASES: Readonly<Record<string, string>> = Object.freeze(aliasMap);

/** Telegram menu payload — canonical commands only, preserving the catalog order. */
export const BOT_COMMANDS: readonly { command: string; description: string }[] =
  BOT_COMMAND_CATALOG.map(({ command, description }) => ({ command, description }));

export function resolveBotCommand(name: string): string | undefined {
  const key = name.trim().replace(/^\//, '').toLowerCase();
  if (!key) return undefined;
  if (CATALOG_BY_COMMAND.has(key)) return key;
  return BOT_COMMAND_ALIASES[key];
}

export function getBotCommandSpec(nameOrAlias: string): BotCommandSpec | undefined {
  const canonical = resolveBotCommand(nameOrAlias);
  return canonical ? CATALOG_BY_COMMAND.get(canonical) : undefined;
}

export function getBotCommandGroup(groupId: string): BotCommandGroup | undefined {
  return GROUP_BY_ID.get(groupId.trim().toLowerCase());
}

export function getBotCommandsByGroup(groupId: BotCommandGroupId): readonly BotCommandSpec[] {
  return BOT_COMMAND_CATALOG.filter((spec) => spec.group === groupId);
}
