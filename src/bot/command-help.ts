import { APP_BRAND_VIEW } from '../audit/domains.ts';
import { escapeHtmlBasic as esc } from '../core/coerce.ts';
import {
  BOT_COMMAND_GROUPS,
  BOT_EXTRA_FLAGS,
  BOT_STANDARD_FLAGS,
  type BotCommandGroup,
  type BotCommandGroupId,
  type BotCommandSpec,
  getBotCommandGroup,
  getBotCommandsByGroup,
  getBotCommandSpec,
  getBotFlagSpecByName,
} from './commands.ts';

export interface BotHelpResult {
  readonly text: string;
  readonly matched: boolean;
}

function formatCatalogCommandLine(spec: BotCommandSpec): string {
  const brand = spec.brand ? esc(spec.brand.emoji) + ' ' : '';
  const label = spec.brand ? ' <i>(' + esc(spec.brand.shortLabel) + ')</i>' : '';
  return brand + '/' + spec.command + label + ' — ' + esc(spec.description);
}

const SMART_SHORTCUT_LINES = [
  '<b>Smart shortcuts (just type text):</b>',
  '• Player ID → <code>TOWN111</code>, <code>TD114</code>, <code>J549547520</code>, <code>EMM102</code>',
  '• IP Address → <code>66.56.60.67</code>, <code>76.32.180.177</code>, <code>72.197.206.51</code>',
  '• Agent → <code>KFLATS69</code>, <code>FRANK</code>, <code>CAKEJAKE</code>, <code>TODD</code>',
  '• Event ID → <code>197770021</code>, <code>197769831</code>',
];

function groupIndexHelp(): string {
  const lines = [
    '📘 <b>Audit Command Groups</b>',
    '<i>' + esc(APP_BRAND_VIEW.name) + ' · ' + esc(APP_BRAND_VIEW.shortName) + '</i>',
    '',
    ...BOT_COMMAND_GROUPS.map((group) => {
      const count = getBotCommandsByGroup(group.id).length;
      return (
        '• <b>' +
        esc(group.label) +
        '</b> (' +
        count +
        ') — ' +
        esc(group.description) +
        '\n  <code>/help ' +
        group.id +
        '</code>'
      );
    }),
    '',
    '<b>Help is generated from the command catalog:</b>',
    '• <code>/help &lt;group&gt;</code> — commands in a group',
    '• <code>/help /&lt;command&gt;</code> or <code>/help &lt;alias&gt;</code> — usage, aliases, flags &amp; examples',
    '• <code>/help flags</code> — shared flag table and short forms',
    '',
    ...SMART_SHORTCUT_LINES,
  ];
  return lines.join('\n');
}

function groupHelp(group: BotCommandGroup): string {
  const specs = getBotCommandsByGroup(group.id);
  const lines = [
    '📘 <b>' + esc(group.label) + '</b>',
    '',
    esc(group.description),
    '',
    ...specs.map(formatCatalogCommandLine),
    '',
    'Use <code>/help /&lt;command&gt;</code> for usage, aliases and examples.',
    'Use <code>/help ' + group.id + '</code> to return to this group.',
  ];
  return lines.join('\n');
}

function formatFlagList(spec: BotCommandSpec): string {
  const flagNames = spec.flags && spec.flags.length > 0 ? spec.flags : ['help'];
  return flagNames
    .map((name) => {
      const flag = getBotFlagSpecByName(name);
      if (!flag) return '<code>--' + esc(name) + '</code>';
      const short = flag.short ? ' / <code>-' + esc(flag.short) + '</code>' : '';
      return '<code>--' + esc(flag.name) + '</code>' + short;
    })
    .join(', ');
}

function commandHelp(spec: BotCommandSpec): string {
  const group = getBotCommandGroup(spec.group);
  const aliases =
    spec.aliases && spec.aliases.length > 0
      ? spec.aliases.map((alias) => '<code>/' + esc(alias) + '</code>').join(', ')
      : '<span>—</span>';
  const lines = ['📘 <b>/' + esc(spec.command) + '</b>', '', esc(spec.description)];
  if (spec.brand) {
    lines.push(
      '<b>Brand:</b> ' +
        esc(spec.brand.emoji + ' ' + spec.brand.label) +
        ' · <code>' +
        esc(spec.brand.domainId) +
        '</code> · ' +
        esc(spec.brand.wordmark),
    );
  }
  lines.push(
    '',
    '<b>Usage:</b> <code>' + esc(spec.usage) + '</code>',
    '<b>Group:</b> ' + esc(group?.label ?? spec.group),
    '<b>Aliases:</b> ' + aliases,
    '<b>Flags:</b> ' + formatFlagList(spec),
  );
  if (spec.examples && spec.examples.length > 0) {
    lines.push('', '<b>Examples:</b>');
    for (const example of spec.examples) lines.push('• <code>' + esc(example) + '</code>');
  }
  if (spec.adminOnly || spec.groupOnly) {
    lines.push(
      '',
      '<b>Access:</b> ' +
        [spec.adminOnly ? 'group admin' : '', spec.groupOnly ? 'group chat' : '']
          .filter(Boolean)
          .join(' · '),
    );
  }
  lines.push('', 'Use <code>/help flags</code> for the shared flag table.');
  return lines.join('\n');
}

function flagsHelp(): string {
  const standard = BOT_STANDARD_FLAGS.map((flag) => {
    const short = flag.short ? '<code>-' + esc(flag.short) + '</code>' : '<span>—</span>';
    const values =
      (flag.type === 'enum' || flag.type === 'domain') && flag.values
        ? ' (' +
          flag.values.map((value) => esc(value)).join('|') +
          ')' +
          (flag.type === 'domain' ? ' + registry aliases' : '')
        : flag.type === 'integer' && flag.min !== undefined && flag.max !== undefined
          ? ' (' + flag.min + '..' + flag.max + ')'
          : '';
    return (
      '• <code>--' + esc(flag.name) + '</code> / ' + short + ' — ' + esc(flag.description) + values
    );
  });
  const extra = BOT_EXTRA_FLAGS.map(
    (flag) => '• <code>--' + esc(flag.name) + '</code> — ' + esc(flag.description),
  );
  return [
    '⚙️ <b>Shared Command Flags</b>',
    '',
    'Syntax: <code>/command [target...] [--flag=value | --flag value] [--]</code>',
    '',
    ...standard,
    '',
    '<b>Long-only command flags</b>',
    ...extra,
    '',
    'Legacy positional forms remain supported while handlers migrate to shared flags.',
  ].join('\n');
}

function unknownHelp(topic: string): string {
  return [
    'Unknown help topic <code>' + esc(topic) + '</code>.',
    '',
    'Use <code>/help</code> for command groups, <code>/help /&lt;command&gt;</code> for a command, or <code>/help flags</code>.',
  ].join('\n');
}

/**
 * Renders grouped help from the command catalog.
 * A leading slash or `command:` forces command lookup for names that are also group ids.
 */
export function buildBotHelp(topic = ''): BotHelpResult {
  const trimmed = topic.trim();
  if (!trimmed) return { text: groupIndexHelp(), matched: true };

  const lower = trimmed.toLowerCase();
  if (lower === 'flags' || lower === 'flag') {
    return { text: flagsHelp(), matched: true };
  }

  if (lower.startsWith('group:')) {
    const group = getBotCommandGroup(lower.slice('group:'.length));
    return group
      ? { text: groupHelp(group), matched: true }
      : { text: unknownHelp(trimmed), matched: false };
  }

  if (lower.startsWith('command:')) {
    const spec = getBotCommandSpec(lower.slice('command:'.length));
    return spec
      ? { text: commandHelp(spec), matched: true }
      : { text: unknownHelp(trimmed), matched: false };
  }

  if (trimmed.startsWith('/')) {
    const spec = getBotCommandSpec(trimmed.slice(1));
    return spec
      ? { text: commandHelp(spec), matched: true }
      : { text: unknownHelp(trimmed), matched: false };
  }

  const group = getBotCommandGroup(lower);
  if (group) return { text: groupHelp(group), matched: true };

  const spec = getBotCommandSpec(trimmed);
  if (spec) return { text: commandHelp(spec), matched: true };

  return { text: unknownHelp(trimmed), matched: false };
}

export function buildBotHelpGroup(groupId: BotCommandGroupId): BotHelpResult {
  const group = getBotCommandGroup(groupId);
  return group
    ? { text: groupHelp(group), matched: true }
    : { text: unknownHelp(groupId), matched: false };
}
