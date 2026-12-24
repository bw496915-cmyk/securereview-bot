import { describe, expect, test } from 'bun:test';

import { buildBotHelp } from './command-help.ts';
import {
  BOT_COMMAND_ALIASES,
  BOT_COMMAND_CATALOG,
  BOT_COMMAND_GROUPS,
  BOT_COMMANDS,
  BOT_STANDARD_FLAGS,
  getBotCommandGroup,
  getBotCommandsByGroup,
  getBotCommandSpec,
  getBotFlagSpecByName,
  getBotFlagSpecByShort,
  resolveBotCommand,
} from './commands.ts';

describe('Telegram command catalog', () => {
  test('canonical commands, aliases, groups and Telegram constraints are consistent', () => {
    const canonical = new Set<string>();
    const aliases: string[] = [];

    expect(BOT_COMMAND_CATALOG.length).toBeGreaterThanOrEqual(30);
    expect(BOT_COMMAND_CATALOG.length).toBeLessThanOrEqual(100);
    expect(BOT_COMMANDS).toEqual(
      BOT_COMMAND_CATALOG.map(({ command, description }) => ({ command, description })),
    );

    for (const spec of BOT_COMMAND_CATALOG) {
      expect(canonical.has(spec.command)).toBe(false);
      canonical.add(spec.command);
      expect(spec.command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(spec.description.length).toBeGreaterThanOrEqual(3);
      expect(spec.description.length).toBeLessThanOrEqual(256);
      expect(spec.usage.startsWith('/' + spec.command)).toBe(true);
      expect(BOT_COMMAND_GROUPS.some((group) => group.id === spec.group)).toBe(true);
      for (const alias of spec.aliases ?? []) {
        expect(alias).toMatch(/^[a-z0-9_-]+$/);
        expect(alias).not.toBe(spec.command);
        aliases.push(alias);
      }
    }

    expect(new Set(aliases).size).toBe(aliases.length);
    for (const alias of aliases) {
      expect(canonical.has(alias)).toBe(false);
      expect(BOT_COMMAND_ALIASES[alias]).toBeDefined();
      expect(resolveBotCommand(alias)).toBe(BOT_COMMAND_ALIASES[alias]);
    }
    for (const spec of BOT_COMMAND_CATALOG) {
      expect(resolveBotCommand(spec.command)).toBe(spec.command);
      expect(getBotCommandSpec(spec.command)?.command).toBe(spec.command);
    }
    expect(Object.keys(BOT_COMMAND_ALIASES).sort()).toEqual([...aliases].sort());
  });

  test('domain commands and their short aliases are derived from the adapter registry', () => {
    expect(resolveBotCommand('gslive')).toBe('gslive');
    expect(resolveBotCommand('live')).toBe('gslive');
    expect(resolveBotCommand('builder')).toBe('gsbuilder');
    expect(resolveBotCommand('f402')).toBe('fantasy402');

    const domains = getBotCommandsByGroup('domains');
    expect(domains.map((spec) => spec.command).sort()).toEqual([
      'fantasy402',
      'gsbuilder',
      'gslive',
    ]);
    expect(getBotCommandGroup('domains')?.label).toBe('Domain rollups');
    expect(getBotCommandGroup('domains')?.description).toContain('gsLive');

    const gslive = getBotCommandSpec('gslive');
    expect(gslive?.brand).toEqual({
      domainId: 'gslive',
      emoji: '🟢',
      label: 'gsLive',
      shortLabel: 'gsLive',
      wordmark: 'gsLive',
    });
    expect(gslive?.usage).toBe('/gslive alerts|issues|recon|settlement|pricing');
    expect(gslive?.examples).toEqual(['/gslive', '/gslive alerts', '/gslive issues']);
    expect(getBotCommandSpec('gsbuilder')?.usage).toContain('(alias /builder)');
    expect(getBotCommandSpec('gsbuilder')?.usage).not.toContain('/ppm');
  });

  test('shared flag metadata exposes unique long and short lookup forms', () => {
    const longs = BOT_STANDARD_FLAGS.map((flag) => flag.name);
    const shorts = BOT_STANDARD_FLAGS.map((flag) => flag.short).filter((short): short is string =>
      Boolean(short),
    );
    expect(new Set(longs).size).toBe(longs.length);
    expect(new Set(shorts).size).toBe(shorts.length);
    for (const short of shorts) expect(short).toMatch(/^[a-z]$/);

    expect(getBotFlagSpecByName('min-severity')?.short).toBe('m');
    expect(getBotFlagSpecByShort('n')?.name).toBe('limit');
    expect(getBotFlagSpecByShort('d')?.name).toBe('domain');
    expect(getBotFlagSpecByName('limit')?.type).toBe('integer');
  });

  test('grouped help renders index, group, command, flags and unknown topics', () => {
    const index = buildBotHelp();
    expect(index.matched).toBe(true);
    expect(index.text).toContain('Audit Command Groups');
    expect(index.text).toContain('/help customers');
    expect(index.text).toContain('Smart shortcuts');

    const group = buildBotHelp('customers');
    expect(group.matched).toBe(true);
    expect(group.text).toContain('/customers —');
    expect(group.text).toContain('/winners —');
    expect(group.text).not.toContain('/player —');

    const domainCommand = buildBotHelp('/gslive');
    expect(domainCommand.matched).toBe(true);
    expect(domainCommand.text).toContain('Brand:');
    expect(domainCommand.text).toContain('gsLive');
    expect(domainCommand.text).toContain('alerts|issues');

    const command = buildBotHelp('/customers');
    expect(command.matched).toBe(true);
    expect(command.text).toContain('Usage:');
    expect(command.text).toContain('/customer_audit');
    expect(command.text).toContain('Examples:');

    const aliasCommand = buildBotHelp('cust');
    expect(aliasCommand.matched).toBe(true);
    expect(aliasCommand.text).toContain('/customers');

    const flags = buildBotHelp('flags');
    expect(flags.matched).toBe(true);
    expect(flags.text).toContain('--limit');
    expect(flags.text).toContain('-n');
    expect(flags.text).toContain('--min-severity');

    const unknown = buildBotHelp('does-not-exist');
    expect(unknown.matched).toBe(false);
    expect(unknown.text).toContain('Unknown help topic');
  });
});
