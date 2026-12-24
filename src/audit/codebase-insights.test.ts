import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCodehealthCli } from '../../audit-cli.ts';
import { BOT_COMMANDS, routeBotMessage } from '../bot/audit-handlers.ts';
import { handleCodehealthCommand, renderCodehealthHtml } from '../bot/format-codehealth.ts';
import { describeGsSignal } from '../bot/player-explainer.ts';
import { loadAuditBotStore } from '../bot/store.ts';
import { callAuditTool } from './audit-tools.ts';
import {
  formatCodebaseInsightsText,
  parseCodebaseInsightsOptions,
  queryCodebaseInsights,
  queryCodebaseInsightsSync,
  scanSlowPatternsInText,
} from './codebase-insights.ts';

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
    expect(parseCodebaseInsightsOptions({ section: 'deps' })).toEqual({
      ok: true,
      options: { section: 'deps', maxFindings: 20 },
    });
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
      "const delim = rows.filter((r) => (';' + (r.playerIds ?? '') + ';').includes(';' + key + ';'));",
      'const joined = rows.filter((r) => a.join(",").includes(k));',
      'const sliced = rows.filter((r) => ids.slice(0, 10).includes(r.id));',
    ].join('\n');
    const botFindings = scanSlowPatternsInText(
      'src/bot/sample.ts',
      code + '\nconst x = readFileSync("a");',
    );
    expect(botFindings.some((f) => f.rule === 'serial-await-in-loop-candidate')).toBe(true);
    expect(botFindings.filter((f) => f.rule === 'serial-await-in-loop-candidate')).toHaveLength(1);
    expect(botFindings.some((f) => f.rule === 'intentional-sequential-await')).toBe(true);
    expect(botFindings.filter((f) => f.rule === 'linear-includes-in-predicate')).toHaveLength(2);
    const streamLoop = scanSlowPatternsInText(
      'src/mcp/stream.ts',
      'for (let i = 0; i < 10; i++) {\n  const chunk = await reader.read();\n}',
    );
    expect(streamLoop.some((f) => f.rule === 'intentional-sequential-await')).toBe(true);
    expect(streamLoop.some((f) => f.rule === 'serial-await-in-loop-candidate')).toBe(false);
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

    // Bun 1.5 Cookie.domain mutation footgun vs safe construction/string assignment
    const cookieHits = scanSlowPatternsInText(
      'src/bot/cookie.ts',
      [
        'cookie.domain = null;',
        'cookie.domain = undefined;',
        "cookie.domain = 'example.com';",
        'const ok = new Bun.Cookie({ name: "s", value: "1", domain: null });',
        '// cookie.domain = null;',
      ].join('\n'),
    ).filter((f) => f.rule === 'cookie-domain-mutation');
    expect(cookieHits).toHaveLength(2);
    expect(cookieHits[0]?.severity).toBe('high');
    expect(cookieHits[0]?.line).toBe(1);
    expect(cookieHits[1]?.line).toBe(2);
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
    const deps = routeBotMessage('/codehealth deps', store);
    expect(deps.text).toContain('Dependencies');
    expect(deps.text.length).toBeLessThan(4096);
    expect(routeBotMessage('/codehealth nope', store).text).toContain('Usage:');
    expect(handleCodehealthCommand('branding').text).toContain('Branding');

    const bridged = await callAuditTool(
      'telegram_command',
      { command: '/codehealth slow' },
      { store, routeBot: routeBotMessage },
    );
    expect(JSON.stringify(bridged)).toContain('Slow patterns');
  });

  test('hermetic synthetic map fixtures cover empty-field defaults, invalid summary numbers, and conflict renderers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ci-synth-'));
    tempDirs.push(root);
    const docs = join(root, 'docs', 'architecture');
    await mkdir(docs, { recursive: true });
    const baseSummary = {
      caseInsensitiveCollisions: 1,
    };
    const makeMap = (summary: Record<string, unknown>) => ({
      summary,
      collisions: {
        exactDefinitions: [
          { name: 'OnlyName' }, // missing locations -> []
          'not-an-object',
          { locations: ['nowhere'] }, // missing name -> skipped
        ],
        nearNames: [{ a: 'fnA', b: 'fnB' }, { b: 'noA' }, null], // default distance 0, skipped invalids
        multiExported: [{ name: 'AUDIT_DOMAIN_X', locations: ['a', 'b'] }],
        brandTagCollisions: [],
        helperDuplications: [
          { helper: 'money', count: 4.6 }, // modules missing -> [] and numeric count rounds
          { helper: 'moneySigned', modules: [], count: 'bad' }, // non-number count -> 0
          { modules: ['m'] }, // missing helper -> skipped
          'bad-entry',
        ],
      },
    });
    const mapFile = join(docs, 'module-map.json');
    await writeFile(mapFile, JSON.stringify(makeMap(baseSummary)));
    const r = await queryCodebaseInsights({ section: 'all', maxFindings: 10, rootDir: root });
    expect(r.collisions.exactDefinitions).toEqual([{ name: 'OnlyName', locations: [] }]);
    expect(r.collisions.nearNames).toEqual([
      { a: 'fnA', b: 'fnB', distance: 0, whereA: '', whereB: '' },
    ]);
    expect(r.branding.duplicatedFormatHelpers).toEqual([
      { helper: 'money', count: 5, modules: [] },
      { helper: 'moneySigned', count: 0, modules: [] },
    ]);
    expect(r.summary.brandTagCollisions).toBe(0);

    // Corrupt summary number fails loudly via reqNum guard.
    await writeFile(mapFile, JSON.stringify(makeMap({ caseInsensitiveCollisions: 'oops' })));
    await expect(
      queryCodebaseInsights({ section: 'all', maxFindings: 5, rootDir: root }),
    ).rejects.toThrow('expected number');

    // Sync missing-map branch fails loudly without fallback.
    const emptyDir = await mkdtemp(join(tmpdir(), 'ci-sync-missing-'));
    tempDirs.push(emptyDir);
    expect(() =>
      queryCodebaseInsightsSync({ section: 'all', maxFindings: 5, rootDir: emptyDir }),
    ).toThrow('bun run map:modules');

    // Renderer branches with synthetic branding constant conflicts (both plain text & Telegram HTML).
    const live = await queryCodebaseInsights({ section: 'all', maxFindings: 10 });
    const withConflict = {
      ...live,
      branding: {
        ...live.branding,
        constantConflicts: [{ name: 'BOT_FAKE_TEST', files: ['src/bot/a.ts', 'src/bot/b.ts'] }],
      },
    };
    expect(formatCodebaseInsightsText(withConflict)).toContain('BOT_FAKE_TEST');
    const html = renderCodehealthHtml(withConflict);
    expect(html).toContain('BOT_FAKE_TEST');
    expect(html.length).toBeLessThan(4096);

    // Real bot source scan: no double `src/bot/src/bot/` prefix, cookieDomainMutations summary,
    // and severity-first sorting keeps high findings ahead of intentional sequential loops.
    const botDir = join(root, 'src', 'bot');
    await mkdir(botDir, { recursive: true });
    await writeFile(
      join(botDir, 'a.ts'),
      [
        'export const BOT_DUP = 1;',
        'for (const c of chunks) {',
        '  await client.sendMessage(c);',
        '}',
        'for (const d of docs) {',
        '  await client.sendDocument(d);',
        '}',
      ].join('\n'),
    );
    await writeFile(
      join(botDir, 'b.ts'),
      ['export const BOT_DUP = 2;', 'cookie.domain = null;'].join('\n'),
    );
    await writeFile(mapFile, JSON.stringify(makeMap(baseSummary)));
    const scanned = await queryCodebaseInsights({ section: 'all', maxFindings: 2, rootDir: root });
    expect(scanned.branding.constantConflicts).toEqual([
      { name: 'BOT_DUP', files: ['src/bot/a.ts', 'src/bot/b.ts'] },
    ]);
    expect(scanned.summary.cookieDomainMutations).toBe(1);
    expect(scanned.slowPatterns.findings[0]?.rule).toBe('cookie-domain-mutation');
    expect(formatCodebaseInsightsText(scanned)).toContain('cookie-domain=1');
    expect(renderCodehealthHtml(scanned)).toContain('cookie-domain <b>1</b>');
  });

  test('runCodehealthCli parses --format json after positional arg, --max-findings, and rejects bad args', async () => {
    const origLog = console.log;
    const origErr = console.error;
    const captured: string[] = [];
    const errors: string[] = [];
    console.log = (...args: unknown[]) => captured.push(args.join(' '));
    console.error = (...args: unknown[]) => errors.push(args.join(' '));
    try {
      const jsonCode = await runCodehealthCli(['slow', '--format', 'json', '--max-findings=5']);
      expect(jsonCode).toBe(0);
      const parsed = JSON.parse(captured.join('\n')) as {
        section: string;
        summary: { cookieDomainMutations: number };
        slowPatterns: { findings: unknown[] };
      };
      expect(parsed.section).toBe('slow');
      expect(typeof parsed.summary.cookieDomainMutations).toBe('number');
      expect(parsed.slowPatterns.findings.length).toBeLessThanOrEqual(5);

      const badSection = await runCodehealthCli(['bogus']);
      expect(badSection).toBe(2);
      const badFlag = await runCodehealthCli(['--nope']);
      expect(badFlag).toBe(2);
      const badFmt = await runCodehealthCli(['--format', 'yaml']);
      expect(badFmt).toBe(2);
      const extraPos = await runCodehealthCli(['slow', 'extra']);
      expect(extraPos).toBe(2);
      expect(errors.length).toBeGreaterThanOrEqual(4);

      const liveCheck = await runCodehealthCli(['--check']);
      expect(liveCheck).toBe(0);

      const badRoot = await mkdtemp(join(tmpdir(), 'ci-check-fail-'));
      tempDirs.push(badRoot);
      await mkdir(join(badRoot, 'docs', 'architecture'), { recursive: true });
      await mkdir(join(badRoot, 'src', 'bot'), { recursive: true });
      await writeFile(
        join(badRoot, 'docs', 'architecture', 'module-map.json'),
        JSON.stringify({
          summary: {
            exactDefinitionCollisions: 0,
            caseInsensitiveCollisions: 0,
            brandTagCollisions: 0,
          },
          collisions: {},
        }),
      );
      await writeFile(join(badRoot, 'src', 'bot', 'bad-cookie.ts'), 'cookie.domain = null;\n');
      const failCheck = await runCodehealthCli(['--check'], badRoot);
      expect(failCheck).toBe(1);

      const depFailRoot = await mkdtemp(join(tmpdir(), 'ci-dep-check-fail-'));
      tempDirs.push(depFailRoot);
      await mkdir(join(depFailRoot, 'docs', 'architecture'), { recursive: true });
      await writeFile(
        join(depFailRoot, 'docs', 'architecture', 'module-map.json'),
        JSON.stringify({
          summary: {
            exactDefinitionCollisions: 0,
            caseInsensitiveCollisions: 0,
            brandTagCollisions: 0,
          },
          collisions: {},
        }),
      );
      await writeFile(
        join(depFailRoot, 'package.json'),
        JSON.stringify({ name: 'bad-deps', dependencies: { missing: 'catalog:' } }),
      );
      await writeFile(
        join(depFailRoot, 'bun.lock'),
        '{"lockfileVersion":2,"configVersion":1,"workspaces":{"":{"name":"bad-deps","dependencies":{"missing":"catalog:"}}},"packages":{}}',
      );
      const depFailCheck = await runCodehealthCli(['deps', '--check'], depFailRoot);
      expect(depFailCheck).toBe(1);
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
  });

  test('describeGsSignal covers all named mappings and underscore fallback', () => {
    expect(describeGsSignal('multi_account_ring')).toContain('Dedicated IP');
    expect(describeGsSignal('same_agent_dedicated_ip')).toBe('Dedicated IP + same agent');
    expect(describeGsSignal('dedicated_ip_bridge')).toContain('Shared dedicated');
    expect(describeGsSignal('agent_handle_family')).toContain('handle stem');
    expect(describeGsSignal('flagged_user_group')).toContain('user group');
    expect(describeGsSignal('same_user_group')).toBe('Shared user group');
    expect(describeGsSignal('synchronized_cobetting')).toContain('Synchronized');
    expect(describeGsSignal('relay_ip_overlap')).toBe('Shared relay/NAT IP');
    expect(describeGsSignal('custom_signal_code')).toBe('custom signal code');
  });
});
