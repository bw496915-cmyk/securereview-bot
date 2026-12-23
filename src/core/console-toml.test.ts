import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { asToml, installConsoleToml, logToml } from './console-toml.ts';

describe('console-toml', () => {
  const restoreInstallers: Array<() => void> = [];
  afterEach(() => {
    for (const r of restoreInstallers.splice(0)) r();
  });

  test('asToml omits null/undefined, formats via Bun.inspect.custom, and round-trips', () => {
    const doc = asToml(
      { player: 'A1', netUsd: 12.5, win: true, tags: ['a', 'b'], note: null, skipped: undefined },
      { label: 'profile' },
    );
    const text = doc.toString();
    expect(text.startsWith('# profile\n')).toBe(true);
    expect(text).toContain('player = "A1"');
    expect(text).not.toContain('note');
    expect(text).not.toContain('skipped');
    const parsed = Bun.TOML.parse(text) as Record<string, unknown>;
    expect(parsed.player).toBe('A1');
    expect(parsed.netUsd).toBe(12.5);
    expect(String(doc)).toBe(text);
    const inspect = Bun.inspect(doc);
    expect(inspect).toContain('player = "A1"');
  });

  test('logToml logs a plain string without global mutation and routes label option', () => {
    const logged: unknown[] = [];
    const spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(...args);
    });
    try {
      expect(typeof console.toml).toBe('undefined');
      logToml({ p50: 18 }, { label: 'profile' });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(logged).toEqual(['# profile\np50 = 18']);
    } finally {
      spy.mockRestore();
    }
  });

  test('installConsoleToml routes console.log spies, accepts label string, and uninstalls cleanly', () => {
    const logged: unknown[] = [];
    const spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(...args);
    });
    const uninstall = installConsoleToml();
    restoreInstallers.push(uninstall);
    try {
      const uninstallAgain = installConsoleToml(); // idempotent second install
      uninstallAgain();
      console.toml({ net: 100 }, 'profile');
      console.toml({ net: 50 }, { label: 'half' });
      expect(logged).toEqual(['# profile\nnet = 100', '# half\nnet = 50']);
      expect(typeof console.toml).toBe('function'); // still active after second disposer
      uninstall();
      expect(typeof console.toml).toBe('undefined');
      uninstall(); // idempotent disposer
    } finally {
      spy.mockRestore();
    }
  });
});
