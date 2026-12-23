import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  formatCodebaseInsightsText,
  parseCodebaseInsightsOptions,
  queryCodebaseInsights,
  queryCodebaseInsightsSync,
  scanSlowPatternsInText,
} from './codebase-insights.ts';
import { handleCodehealthCommand } from '../bot/format-codehealth.ts';
import { routeBotMessage, BOT_COMMANDS } from '../bot/audit-handlers.ts';
import { loadAuditBotStore } from '../bot/store.ts';
import { callAuditTool } from './audit-tools.ts';

const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('codebase_insights options, slow scanner, and live repo analysis', () => {
  test('parseCodebaseInsightsOptions validates section enum and maxFindings bounds strictly', () => {
    const def = parseCodebaseInsightsOptions({});
    expect(def).toEqual({ ok: true, options: { section: 'all', maxFindings: 20 } });
    const custom = parseCodebaseInsightsOptions({ section: 'slow', maxFindings: 5.7 });
    expect(custom).toEqual({ ok: true, options: { section: 'slow', maxFindings: 5 } });
    expect(parseCodebaseInsightsOptions({ section: 'bogus' }).ok).toBe(false);
    expect(parseCodebaseInsightsOptions({ maxFindings: 0 }).ok).toBe(false);
    expect(parseCodebaseInsightsOptions({ maxFindings: 101 }).ok).toBe(false);
    expect(parseCodebaseInsightsOptions({ maxFindings: '10' }).ok).toBe(false);
  });

  test('scanSlowPatternsInText flags parallelizable loops, keeps Telegram sends intentional, and catches O(n^2) & sync fs', () => {
    const code = [
      'for (const f of files) {',
      '  const s = await stat(f);',
      '}',
      'for (const c of chunks) {',
      '  await client.sendMessage(c);',
      '}',
      'for (const f of files) {',
      '  const [a, b] = await Promise.all([readA(f), readB(f)]);',
      '}',
      'const hit = rows.filter((r) => ids.includes(r.id));',
      'const sub = rows.some((r) => r.label.toLowerCase().includes(needle));',
    ].join('\n');
    const botFindings = scanSlowPatternsInText(
      'src/bot/sample.ts',
      code + '\nconst x = readFileSync("a");',
    );
    expect(botFindings.some((f) => f.rule === 'serial-await-in-loop-candidate')).toBe(true);
    expect(botFindings.filter((f) => f.rule === 'serial-await-in-loop-candidate')).toHaveLength(1);
    expect(botFindings.some((f) => f.rule === 'intentional-sequential-await')).toBe(true);
    expect(botFindings.filter((f) => f.rule === 'linear-includes-in-predicate')).toHaveLength(1);
    const singleLine = scanSlowPatternsInText(
      'src/audit/a.ts',
      'for (const x of xs) doIt(x);\nconst v = await loadX();',
    );
    expect(singleLine.some((f) => f.rule === 'serial-await-in-loop-candidate')).toBe(false);
    expect(botFindings.some((f) => f.rule === 'blocking-sync-fs-in-bot')).toBe(true);
    // readFileSync outside src/bot is not flagged by the bot event-loop rule
    expect(
      scanSlowPatternsInText('src/audit/sample.ts', 'const x = readFileSync("a");').some(
        (f) => f.rule === 'blocking-sync-fs-in-bot',
      ),
    ).toBe(false);
  });

  test('async and sync queries agree on live repo and report zero BOT_* constant conflicts after rename', async () => {
    const a = await queryCodebaseInsights({ section: 'all', maxFindings: 8 });
    const s = queryCodebaseInsightsSync({ section: 'all', maxFindings: 8 });
    expect(a).toEqual(s);
    expect(a.provenance.moduleMapSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(s.branding.constantConflicts).toEqual([]);
    expect(s.summary.brandingConstantConflicts).toBe(0);
    expect(formatCodebaseInsightsText(a)).toContain('Codebase Insights');
  });

  test('fails loudly without fallback on missing or corrupt module-map.json', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'ci-missing-'));
    tempDirs.push(empty);
    await expect(
      queryCodebaseInsights({ section: 'all', maxFindings: 5, rootDir: empty }),
    ).rejects.toThrow('run `bun run map:modules`');

    const corrupt = await mkdtemp(join(tmpdir(), 'ci-corrupt-'));
    tempDirs.push(corrupt);
    await mkdir(join(corrupt, 'docs', 'architecture'), { recursive: true });
    await writeFile(join(corrupt, 'docs', 'architecture', 'module-map.json'), '{bad json');
    let caught: unknown;
    try {
      await queryCodebaseInsights({ section: 'all', maxFindings: 5, rootDir: corrupt });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('Corrupt JSON');
    expect((caught as Error).cause).toBeInstanceOf(SyntaxError);
  });

  test('Telegram /codehealth command renders HTML cards and section filters via routeBotMessage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ci-bot-store-'));
    tempDirs.push(dir);
    const store = await loadAuditBotStore(dir);
    expect(BOT_COMMANDS.some((c) => c.command === 'codehealth')).toBe(true);
    const r = routeBotMessage('/codehealth', store);
    expect(r.parseMode).toBe('HTML');
    expect(r.text).toContain('Codebase Insights');
    expect(r.text.length).toBeLessThan(4096);
    const slow = routeBotMessage('/codehealth slow', store);
    expect(slow.text).toContain('Slow patterns');
    expect(routeBotMessage('/codehealth nope', store).text).toContain('Usage:');
    expect(handleCodehealthCommand('branding').text).toContain('Branding');

    const bridged = await callAuditTool(
      'telegram_command',
      { command: '/codehealth slow' },
      { store, routeBot: routeBotMessage },
    );
    expect(JSON.stringify(bridged)).toContain('Slow patterns');
  });
});
