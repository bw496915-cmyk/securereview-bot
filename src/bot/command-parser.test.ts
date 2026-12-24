import { describe, expect, test } from 'bun:test';

import { parseBotCommandLine } from './command-parser.ts';

describe('Telegram command parser', () => {
  test('resolves canonical aliases and preserves the original argument text', () => {
    const parsed = parseBotCommandLine('/customer_audit high --limit=10 --format=json');
    expect(parsed).not.toBeNull();
    expect(parsed!.requestedCommand).toBe('customer_audit');
    expect(parsed!.command).toBe('customers');
    expect(parsed!.spec?.command).toBe('customers');
    expect(parsed!.group).toBe('customers');
    expect(parsed!.arg).toBe('high --limit=10 --format=json');
    expect(parsed!.positionals).toEqual(['high']);
    expect(parsed!.flags).toEqual({ limit: 10, format: 'json' });
    expect(parsed!.errors).toEqual([]);
  });

  test('parses short flags, attached integers, equals syntax and booleans', () => {
    const slices = parseBotCommandLine('/slices -d gsbuilder -s netUsd -o desc -n20 --json');
    expect(slices!.command).toBe('slices');
    expect(slices!.flags).toEqual({
      domain: 'gsbuilder',
      sort: 'netUsd',
      order: 'desc',
      limit: 20,
      json: true,
    });
    expect(slices!.errors).toEqual([]);

    const summary = parseBotCommandLine('/summary -n=25 --min-severity HIGH --all');
    expect(summary!.flags).toEqual({ limit: 25, 'min-severity': 'high', all: true });
    expect(summary!.errors).toEqual([]);
  });

  test('normalizes domain flags through the adapter registry aliases', () => {
    expect(parseBotCommandLine('/summary -d ppm')!.flags.domain).toBe('gsbuilder');
    expect(parseBotCommandLine('/summary --domain live')!.flags.domain).toBe('gslive');
    expect(parseBotCommandLine('/summary -d buckeye')!.flags.domain).toBe('fantasy402');
    expect(parseBotCommandLine('/summary -d cross-domain')!.flags.domain).toBe('cross-domain');
    expect(parseBotCommandLine('/summary -d all')!.flags.domain).toBe('all');

    const invalid = parseBotCommandLine('/summary -d nope')!;
    expect(invalid.flags).toEqual({});
    expect(invalid.errors[0]).toContain('registry aliases accepted');
  });

  test('supports -- terminator and leaves legacy key=value positionals untouched', () => {
    const parsed = parseBotCommandLine('/slices domain=gsbuilder -- --limit');
    expect(parsed!.flags).toEqual({});
    expect(parsed!.positionals).toEqual(['domain=gsbuilder', '--limit']);
    expect(parsed!.arg).toBe('domain=gsbuilder -- --limit');
    expect(parsed!.errors).toEqual([]);
  });

  test('reports typed errors for unknown flags, invalid values and missing values', () => {
    const parsed = parseBotCommandLine('/summary --limit nope --format xml --unknown 1 --domain');
    expect(parsed!.errors).toContain('Flag --limit expects an integer');
    expect(parsed!.errors.some((error) => error.startsWith('Flag --format must be one of:'))).toBe(
      true,
    );
    expect(parsed!.errors).toContain('Unknown flag --unknown');
    expect(parsed!.errors).toContain('Flag --domain requires a value');
    expect(parsed!.flags).toEqual({});
  });

  test('handles bot mentions, domain aliases, non-slash input and --help', () => {
    expect(parseBotCommandLine('summary')).toBeNull();

    const domain = parseBotCommandLine('/f402@SecReviewBot summary');
    expect(domain!.requestedCommand).toBe('f402');
    expect(domain!.command).toBe('fantasy402');
    expect(domain!.spec?.group).toBe('domains');
    expect(domain!.arg).toBe('summary');

    const help = parseBotCommandLine('/winners --help');
    expect(help!.command).toBe('winners');
    expect(help!.flags.help).toBe(true);
    expect(help!.arg).toBe('--help');
  });
});
