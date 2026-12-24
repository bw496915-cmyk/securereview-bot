import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { helpText as auditCliHelpText, runCli as runAuditCli } from '../../audit-cli.ts';
import {
  DOMAIN_FMT_ARGS,
  formatDomainSource,
  newDomainHelpText,
  parseArgs,
  scaffoldDomain,
} from '../../scripts/new-domain.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  AUDIT_DOMAINS,
  detectDomainInText,
  getDomainAdapter,
  getDomainAdapterByCommand,
  normalizeAuditDomain,
} from './domains.ts';
import { getManagerToolsChannelContract } from './manager-tools-contract.ts';

describe('domain adapter registry', () => {
  test('exposes adapter metadata, views, metrics and bot configuration', () => {
    expect(AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => adapter.spec.id)).toEqual([
      'gslive',
      'gsbuilder',
      'fantasy402',
    ]);
    expect(getDomainAdapterByCommand('live')?.spec.id).toBe('gslive');
    expect(getDomainAdapterByCommand('builder')?.spec.id).toBe('gsbuilder');
    expect(getDomainAdapter('gsbuilder')?.miniApp.chipLabel).toBe('gsBuilder (PPM)');
    expect(getDomainAdapter('gslive')?.miniApp.dossierIndexPath).toBe(
      '/reports/dossiers/index.html',
    );
    expect(getDomainAdapter('gslive')?.miniApp.metrics.length).toBeGreaterThan(0);
    expect(
      getDomainAdapter('gsbuilder')?.views.some((view) => view.command === '/gsbuilder ev'),
    ).toBe(true);
    expect(normalizeAuditDomain('prematch')).toBe('gsbuilder');
    expect(detectDomainInText('show gsBuilder props')).toBe('gsbuilder');
    expect(detectDomainInText('show plive live alerts')).toBe('gslive');
    expect(AUDIT_DOMAINS.gsbuilder.managerToolsHost).toBe('ppm.sportswidgets.pro');
    expect(normalizeAuditDomain('buckeye')).toBe('fantasy402');
    expect(normalizeAuditDomain('buckeye pph')).toBe('fantasy402');
    expect(normalizeAuditDomain('linepros props & sgp')).toBe('gsbuilder');
    expect(normalizeAuditDomain('props-sgp')).toBe('gsbuilder');
    expect(normalizeAuditDomain('linepros live')).toBe('gslive');
    expect(AUDIT_DOMAINS.gslive.upstreamProduct).toBe('LinePros Live');
    expect(AUDIT_DOMAINS.gsbuilder.upstreamProduct).toBe('LinePros Props & SGP');
    expect(detectDomainInText('show f402 flags')).toBe('fantasy402');
    expect(getDomainAdapter('fantasy402')?.playerUrl?.('KYM242')).toBe(
      'https://fantasy402.com/manager.html?player=KYM242',
    );
  });

  test('keeps Manager Tools domain specs aligned with verified upstream channel contracts', () => {
    for (const domain of ['gslive', 'gsbuilder'] as const) {
      const spec = AUDIT_DOMAINS[domain];
      const upstream = getManagerToolsChannelContract(domain);
      expect(spec.managerToolsHost).toBe(upstream.host);
      expect(spec.managerToolsOrigin).toBe(upstream.origin);
      expect(spec.upstreamProduct).toBe(upstream.channel);
    }
  });
});

describe('new-domain scaffold', () => {
  test('creates adapter and test stubs and registers the adapter in domains.ts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'audit-domain-scaffold-'));
    try {
      mkdirSync(join(root, 'src', 'audit', 'domain-adapters'), { recursive: true });
      const sourceDomains = readFileSync(join(process.cwd(), 'src', 'audit', 'domains.ts'), 'utf8');
      writeFileSync(join(root, 'src', 'audit', 'domains.ts'), sourceDomains, 'utf8');

      const result = scaffoldDomain(
        {
          id: 'gspoker',
          label: 'gsPoker',
          host: 'poker.sportswidgets.pro',
          aliases: ['poker', 'gs-poker'],
        },
        root,
      );

      expect(result.id).toBe('gspoker');
      expect(existsSync(result.adapterPath)).toBe(true);
      expect(existsSync(result.testPath)).toBe(true);
      const adapterSource = readFileSync(result.adapterPath, 'utf8');
      expect(adapterSource).toContain("id: 'gspoker'");
      expect(adapterSource).toContain("managerToolsHost: 'poker.sportswidgets.pro'");
      expect(adapterSource).toContain('satisfies DomainAdapter<');
      const testSource = readFileSync(result.testPath, 'utf8');
      expect(testSource).toContain("getDomainAdapter('gspoker')");
      const domainsSource = readFileSync(result.domainsPath, 'utf8');
      expect(domainsSource).toContain(
        "import { gspokerAdapter } from './domain-adapters/gspoker.ts';",
      );
      expect(domainsSource).toContain('gspoker: gspokerAdapter,');
      expect(domainsSource.startsWith('// Domain Adapter Registry')).toBe(true);
      expect(domainsSource).toContain('// @domain-adapter-imports:end');
      expect(domainsSource.indexOf('gsliveAdapter')).toBeLessThan(
        domainsSource.indexOf('gspokerAdapter'),
      );

      // Verify Bun 1.5 fmt idempotence and --debug-check pass on all scaffolded & updated domain files
      for (const [virtualPath, content] of [
        ['src/audit/domain-adapters/gspoker.ts', adapterSource],
        ['src/audit/domain-adapters/gspoker.test.ts', testSource],
        ['src/audit/domains.ts', domainsSource],
      ] as const) {
        expect(formatDomainSource(content, virtualPath)).toBe(content);
        const debugCheck = Bun.spawnSync(
          [process.execPath, ...DOMAIN_FMT_ARGS, '--debug-check', '--stdin-filepath', virtualPath],
          {
            stdin: new TextEncoder().encode(content),
            stdout: 'pipe',
            stderr: 'pipe',
            windowsHide: true,
          },
        );
        expect(debugCheck.exitCode).toBe(0);
      }

      // Second domain at opposite ends of alphabet preserves header & marker under --sort-imports
      scaffoldDomain({ id: 'aaa', label: 'AAA' }, root);
      scaffoldDomain({ id: 'zbook', label: 'ZBook' }, root);
      const afterMulti = readFileSync(result.domainsPath, 'utf8');
      expect(afterMulti.startsWith('// Domain Adapter Registry')).toBe(true);
      expect(afterMulti.indexOf('aaaAdapter')).toBeLessThan(
        afterMulti.indexOf('fantasy402Adapter'),
      );
      expect(afterMulti.indexOf('zbookAdapter')).toBeLessThan(
        afterMulti.indexOf('// @domain-adapter-imports:end'),
      );

      expect(() => scaffoldDomain({ id: 'gspoker' }, root)).toThrow(/already exists/);
      expect(() => scaffoldDomain({ id: 'Bad Id' }, root)).toThrow(/Invalid domain id/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('parses CLI options and supports dry-run without writing files', async () => {
    const parsed = parseArgs([
      'gsarcade',
      '--label',
      'gsArcade',
      '--host',
      'arcade.example.com',
      '--aliases',
      'arcade,gs-arcade',
      '--dry-run',
    ]);
    expect(parsed).toMatchObject({
      id: 'gsarcade',
      label: 'gsArcade',
      host: 'arcade.example.com',
      aliases: ['arcade', 'gs-arcade'],
      dryRun: true,
      help: false,
    });
    expect(parseArgs(['--help'])).toMatchObject({ id: '', help: true });
    expect(newDomainHelpText()).toContain('--dry-run');

    const root = await mkdtemp(join(tmpdir(), 'audit-domain-scaffold-dry-'));
    try {
      mkdirSync(join(root, 'src', 'audit', 'domain-adapters'), { recursive: true });
      writeFileSync(
        join(root, 'src', 'audit', 'domains.ts'),
        readFileSync(join(process.cwd(), 'src', 'audit', 'domains.ts'), 'utf8'),
        'utf8',
      );
      const before = readFileSync(join(root, 'src', 'audit', 'domains.ts'), 'utf8');
      const result = scaffoldDomain({ ...parsed, dryRun: true }, root);
      expect(existsSync(result.adapterPath)).toBe(false);
      expect(readFileSync(join(root, 'src', 'audit', 'domains.ts'), 'utf8')).toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('exposes new-domain and registered domains through the audit CLI help', async () => {
    const help = auditCliHelpText();
    expect(help).toContain('bun audit-cli.ts new-domain <id>');
    expect(help).toContain('new-domain --help');
    expect(help).toContain(
      'Registered domains: gslive (/gslive), gsbuilder (/gsbuilder), fantasy402 (/fantasy402)',
    );

    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    try {
      expect(await runAuditCli(['new-domain', '--help'])).toBe(0);
      expect(await runAuditCli(['--help'])).toBe(0);
    } finally {
      console.log = originalLog;
    }
    expect(logs.join('\n')).toContain('Usage: bun audit-cli.ts new-domain <id> [options]');
    expect(logs.join('\n')).toContain('Domain adapters:');
  });
});
