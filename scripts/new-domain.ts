#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  contrastRatio,
  DEFAULT_DOMAIN_ICON_SVG,
  type DomainBranding,
  type HexColor,
  MIN_BRAND_CONTRAST_AA,
  normalizeAccentHexInput,
  validateBrandingContrast,
} from '../src/audit/domain-adapters/types.ts';

export { normalizeAccentHexInput } from '../src/audit/domain-adapters/types.ts';

export interface ScaffoldDomainOptions {
  id: string;
  label?: string;
  host?: string;
  origin?: string;
  emoji?: string;
  accent?: string;
  aliases?: string[];
  description?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface ParsedScaffoldArgs extends ScaffoldDomainOptions {
  help: boolean;
}

export interface ScaffoldDomainResult {
  id: string;
  adapterPath: string;
  testPath: string;
  domainsPath: string;
  files: Array<{ path: string; content: string }>;
  registrations: { importLine: string; adapterEntry: string };
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function camelCase(value: string): string {
  return value.replace(/[-_]+([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function normalizeId(raw: string): string {
  const id = raw.trim().toLowerCase();
  if (!/^[a-z][a-z0-9]*$/.test(id)) {
    throw new Error(
      `Invalid domain id "${raw}". Use lowercase letters/digits only, starting with a letter (e.g. "gspoker").`,
    );
  }
  return id;
}

function parseHexChannels(hex: HexColor): [number, number, number] {
  const h = hex.slice(1);
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
}

function blendWithBase(hex: HexColor, weight: number, base: HexColor = '#0b1220'): HexColor {
  const [r1, g1, b1] = parseHexChannels(hex);
  const [r2, g2, b2] = parseHexChannels(base);
  const mix = (a: number, b: number) => Math.round(a * weight + b * (1 - weight));
  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  return ('#' + toHex(mix(r1, r2)) + toHex(mix(g1, g2)) + toHex(mix(b1, b2))) as HexColor;
}

export function buildScaffoldBranding(label: string, accentInput?: string): DomainBranding {
  const raw = accentInput?.trim() || '#38bdf8';
  const accent = normalizeAccentHexInput(raw);
  if (!accent) {
    throw new Error(
      'Invalid --accent color "' + raw + '". Expected #RGB or #RRGGBB hex (e.g. #f00 -> #ff0000).',
    );
  }
  // Dark surfaces are preferred, but very dark accents cannot satisfy AA as text on a
  // dark surface. In that case derive a light surface and matching dark body tokens.
  const darkSurface = blendWithBase(accent, 0.18);
  const deepestDark = '#080b12' as HexColor;
  const lightSurface = blendWithBase(accent, 0.05, '#f8fafc');
  const surfaceCandidates: HexColor[] = [
    darkSurface,
    deepestDark,
    '#000000',
    lightSurface,
    '#ffffff',
  ];
  const surface =
    surfaceCandidates.find((cand) => contrastRatio(accent, cand) >= MIN_BRAND_CONTRAST_AA) ??
    surfaceCandidates.reduce((best, cand) =>
      contrastRatio(accent, cand) > contrastRatio(accent, best) ? cand : best,
    );
  const text: HexColor =
    contrastRatio('#e9edf5', surface) >= MIN_BRAND_CONTRAST_AA ? '#e9edf5' : '#0b1220';
  const muted: HexColor =
    contrastRatio('#a5b3c7', surface) >= MIN_BRAND_CONTRAST_AA ? '#a5b3c7' : '#475569';
  const badgeBg = blendWithBase(accent, 0.3);
  const badgeText: HexColor =
    contrastRatio(accent, badgeBg) >= MIN_BRAND_CONTRAST_AA
      ? accent
      : contrastRatio(blendWithBase(accent, 0.25, '#ffffff'), badgeBg) >= MIN_BRAND_CONTRAST_AA
        ? blendWithBase(accent, 0.25, '#ffffff')
        : '#f8fafc';
  const textOnAccent: HexColor =
    contrastRatio('#0b1220', accent) >= contrastRatio('#ffffff', accent) ? '#0b1220' : '#ffffff';
  const cleanTag =
    label
      .replace(/[^a-z0-9]/gi, '')
      .toUpperCase()
      .slice(0, 10) || 'DOMAIN';
  const branding: DomainBranding = {
    mode: 'dark',
    accent,
    surface,
    badgeBg,
    badgeText,
    textOnAccent,
    text,
    muted,
    shortTag: cleanTag,
    tagline: label + ' domain integrity & audit stream',
    iconSvg: DEFAULT_DOMAIN_ICON_SVG,
    wordmark: label,
    rasterLogoSource: 'icon-svg',
  };
  const contrast = validateBrandingContrast(branding);
  if (!contrast.ok) {
    const details = contrast.violations
      .map(
        (v) => `${v.pair} (${v.foreground} on ${v.background} = ${v.ratio}:1 < ${v.threshold}:1)`,
      )
      .join('; ');
    throw new Error(`Derived branding for "${label}" failed WCAG AA contrast: ${details}`);
  }
  return branding;
}

function renderAdapterSource(
  options: Required<Pick<ScaffoldDomainOptions, 'id'>> & {
    label: string;
    host: string;
    origin: string;
    emoji: string;
    accent: HexColor;
    aliases: readonly string[];
    description: string;
  },
): string {
  const { id, label, host, origin, emoji, accent, aliases, description } = options;
  const branding = buildScaffoldBranding(label, accent);
  const adapterName = camelCase(id) + 'Adapter';
  return `import { recordNumber, type DomainAdapter } from './types.ts';

export const ${adapterName} = {
  spec: {
    id: '${id}',
    emoji: '${emoji}',
    label: '${label}',
    shortLabel: '${label}',
    longLabel: '${label} Domain',
    description:
      '${description.replaceAll("'", "\\'")}',
    managerToolsHost: '${host}',
    managerToolsOrigin: '${origin}',
    managerToolsUrl: '${origin.replace(/\/+$/, '')}/manager-tools/',
    bundlePrefix: '${id}-audit-bundle-',
    legacyBundlePrefixes: [],
    dossierDir: '${id}-dossiers',
    aliases: ${JSON.stringify(aliases)},
    channelLabel: '${label} audit channel',
    settledDataAvailable: true,
    auditNote: '${label} domain scaffold note; replace with domain-specific rating semantics.',
  },
  branding: {
    mode: 'dark',
    accent: '${branding.accent}',
    surface: '${branding.surface}',
    badgeBg: '${branding.badgeBg}',
    badgeText: '${branding.badgeText}',
    textOnAccent: '${branding.textOnAccent}',
    text: '${branding.text}',
    muted: '${branding.muted}',
    shortTag: '${branding.shortTag}',
    tagline: '${branding.tagline.replaceAll("'", "\\'")}',
    wordmark: '${branding.wordmark}',
    rasterLogoSource: 'icon-svg',
    iconSvg:
      '${branding.iconSvg.replaceAll("'", "\\'")}',
  },
  views: [
    {
      id: 'overview',
      label: 'Domain Rollup',
      command: '/${id}',
      description: '${label} domain overview and headline metrics',
      tab: 'overview',
    },
  ],
  rollupKeys: ['records', 'alerts', 'issues'],
  bot: {
    commandAliases: ['${id}'],
    commandDescription: '${label} domain rollup & links',
    rollupTitle: '${label} Domain',
    questionHintPattern: /\\b(${aliases.map((alias) => alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b/i,
    subviewsHint: '/${id}',
  },
  miniApp: {
    dossierIndexPath: '/reports/${id}-dossiers/index.html',
    chipLabel: '${label}',
    metrics: [
      { key: 'records', label: 'records', format: 'count' },
      { key: 'alerts', label: 'alerts', format: 'count' },
      { key: 'issues', label: 'issues', format: 'count' },
    ],
  },
  customer: {
    presence: () => false,
    severity: () => 'none',
    activity: () => ({ activity: 0, exposure: 0, flags: '' }),
    settledDataAvailable: true,
    note: '${label} domain scaffold note; replace with domain-specific rating semantics.',
  },
  extractCandidates: () => [],
  rollup: (context) => ({
    // TODO: replace with domain-specific analysis/rollup calculations.
    records: 0,
    alerts: 0,
    issues: context.issues.filter((issue) => (issue as { domain?: string }).domain === '${id}').length,
  }),
  snapshotRollup: (context) => ({
    // TODO: read domain-specific fields emitted by the audit pipeline/run summary.
    records: recordNumber(context.runSummary, '${id}Records'),
    alerts: recordNumber(context.runSummary, '${id}Alerts'),
    issues: recordNumber(context.runSummary, '${id}Issues'),
  }),
} as const satisfies DomainAdapter<'${id}'>;
`;
}

function renderTestSource(id: string, label: string, aliases: readonly string[]): string {
  return `import { describe, expect, test } from 'bun:test';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  AUDIT_DOMAINS,
  detectDomainInText,
  getDomainAdapter,
  normalizeAuditDomain,
} from '../domains.ts';

describe('${label} domain adapter', () => {
  test('registers metadata, aliases and host detection', () => {
    expect(AUDIT_DOMAINS.${id}.label).toBe('${label}');
    expect(getDomainAdapter('${id}')?.spec.id).toBe('${id}');
    expect(normalizeAuditDomain('${id}')).toBe('${id}');
    expect(normalizeAuditDomain('${aliases[aliases.length - 1] ?? id}')).toBe('${id}');
    expect(detectDomainInText('show ${id} overview')).toBe('${id}');
    expect(AUDIT_DOMAIN_ADAPTER_LIST.some((adapter) => adapter.spec.id === '${id}')).toBe(true);
  });
});
`;
}

export const DOMAIN_FMT_ARGS = [
  'fmt',
  '--no-script',
  '--no-config',
  '--print-width=100',
  '--tab-width=2',
  '--single-quote',
  '--end-of-line=lf',
  '--sort-imports',
] as const;

export function formatDomainSource(code: string, virtualPath: string): string {
  const proc = Bun.spawnSync(
    [process.execPath, ...DOMAIN_FMT_ARGS, '--stdin-filepath', virtualPath],
    {
      stdin: new TextEncoder().encode(code),
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    },
  );
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(
      `bun fmt failed on scaffolded domain source (${virtualPath}, exit ${proc.exitCode}): ${stderr}`,
    );
  }
  return new TextDecoder().decode(proc.stdout);
}

export function scaffoldDomain(
  options: ScaffoldDomainOptions,
  rootDir = process.cwd(),
): ScaffoldDomainResult {
  const id = normalizeId(options.id);
  const label = options.label?.trim() || capitalize(camelCase(id));
  const host = options.host?.trim() || `${id}.example.com`;
  const origin = (options.origin?.trim() || `https://${host}`).replace(/\/+$/, '');
  const emoji = options.emoji?.trim() || '🔹';
  const aliases = [
    ...new Set(
      [id, ...(options.aliases ?? [])]
        .flatMap((entry) => entry.split(','))
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const brandingAccent = buildScaffoldBranding(label, options.accent).accent;
  const description =
    options.description?.trim() ||
    `${label} audit domain adapter scaffold. Replace with domain-specific description.`;

  const adapterPath = resolve(rootDir, 'src', 'audit', 'domain-adapters', `${id}.ts`);
  const testPath = resolve(rootDir, 'src', 'audit', 'domain-adapters', `${id}.test.ts`);
  const domainsPath = resolve(rootDir, 'src', 'audit', 'domains.ts');

  if (!existsSync(domainsPath)) {
    throw new Error(`domains registry not found at ${domainsPath}`);
  }
  if (!options.force && (existsSync(adapterPath) || existsSync(testPath))) {
    throw new Error(
      `Adapter for "${id}" already exists. Pass --force to overwrite scaffold files.`,
    );
  }

  const adapterContent = formatDomainSource(
    renderAdapterSource({
      id,
      label,
      host,
      origin,
      emoji,
      accent: brandingAccent,
      aliases,
      description,
    }),
    `src/audit/domain-adapters/${id}.ts`,
  );
  const testContent = formatDomainSource(
    renderTestSource(id, label, aliases),
    `src/audit/domain-adapters/${id}.test.ts`,
  );
  const adapterName = camelCase(id) + 'Adapter';
  const importLine = `import { ${adapterName} } from './domain-adapters/${id}.ts';`;
  const adapterEntry = `  ${id}: ${adapterName},`;

  const files = [
    { path: adapterPath, content: adapterContent },
    { path: testPath, content: testContent },
  ];

  if (!options.dryRun) {
    writeFileSync(adapterPath, adapterContent, 'utf8');
    writeFileSync(testPath, testContent, 'utf8');
    let domainsSource = readFileSync(domainsPath, 'utf8');
    const hasImport = domainsSource.includes(importLine);
    if (!hasImport) {
      const importsEnd = domainsSource.indexOf('// @domain-adapter-imports:end');
      if (importsEnd < 0) {
        throw new Error('Missing // @domain-adapter-imports:end marker in src/audit/domains.ts');
      }
      domainsSource =
        domainsSource.slice(0, importsEnd) + importLine + '\n' + domainsSource.slice(importsEnd);
    }
    if (!domainsSource.includes(adapterEntry.trim())) {
      const registryMarker = '// @domain-adapters:end';
      const registryEnd = domainsSource.indexOf(registryMarker);
      if (registryEnd < 0) {
        throw new Error('Missing // @domain-adapters:end marker in src/audit/domains.ts');
      }
      domainsSource =
        domainsSource.slice(0, registryEnd) +
        adapterEntry +
        '\n' +
        domainsSource.slice(registryEnd);
    }
    writeFileSync(domainsPath, formatDomainSource(domainsSource, 'src/audit/domains.ts'), 'utf8');
  }

  return {
    id,
    adapterPath,
    testPath,
    domainsPath,
    files,
    registrations: { importLine, adapterEntry },
  };
}

export function parseArgs(argv: readonly string[]): ParsedScaffoldArgs {
  const args = [...argv];
  const options: Partial<ScaffoldDomainOptions> = {};
  const positional: string[] = [];
  let help = false;
  while (args.length > 0) {
    const arg = args.shift()!;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--force') {
      options.force = true;
    } else if (
      arg === '--label' ||
      arg === '--host' ||
      arg === '--origin' ||
      arg === '--emoji' ||
      arg === '--accent' ||
      arg === '--aliases' ||
      arg === '--description'
    ) {
      const value = args.shift();
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      if (arg === '--label') options.label = value;
      if (arg === '--host') options.host = value;
      if (arg === '--origin') options.origin = value;
      if (arg === '--emoji') options.emoji = value;
      if (arg === '--accent') options.accent = value;
      if (arg === '--aliases') options.aliases = value.split(',');
      if (arg === '--description') options.description = value;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (help) {
    return { id: positional[0] ?? '', ...options, help };
  }
  const id = positional[0];
  if (!id) {
    throw new Error('Missing domain id. Run "bun scripts/new-domain.ts --help" for usage.');
  }
  return { id, ...options, help };
}

export function newDomainHelpText(command = 'bun scripts/new-domain.ts'): string {
  return [
    `Usage: ${command} <id> [options]`,
    '',
    'Scaffolds an audit domain adapter, its test stub, and registers it in src/audit/domains.ts.',
    '',
    'Arguments:',
    '  <id>                   Lowercase letters/digits, starting with a letter (e.g. gspoker)',
    '',
    'Options:',
    '  --label <label>        Human-readable domain label (default: capitalized id)',
    '  --host <host>          Manager Tools host (default: <id>.example.com)',
    '  --origin <url>         Manager Tools origin (default: https://<host>)',
    '  --emoji <emoji>        Domain emoji used in bot and Mini App UI (default: 🔹)',
    '  --accent <#hex>        Branding accent color (#RRGGBB, default: #38bdf8)',
    '  --aliases <a,b>        Comma-separated aliases for domain detection and /domain',
    '  --description <text>   Domain description',
    '  --dry-run              Preview files/registration without writing',
    '  --force                Overwrite existing scaffold files',
    '  --help, -h             Show this help',
    '',
    'Examples:',
    `  ${command} gspoker --label "gsPoker" --host poker.sportswidgets.pro --aliases "poker,gs-poker"`,
    `  ${command} gspoker --dry-run`,
    '  bun run audit -- new-domain gspoker --label "gsPoker" --host poker.sportswidgets.pro',
  ].join('\n');
}

export function runNewDomainCli(
  argv: readonly string[] = process.argv.slice(2),
  command = 'bun scripts/new-domain.ts',
): number {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(newDomainHelpText(command));
    return 0;
  }
  const result = scaffoldDomain(options);
  console.log(`${options.dryRun ? 'Would scaffold' : 'Scaffolded'} audit domain "${result.id}"`);
  for (const file of result.files) {
    console.log(`  ${options.dryRun ? 'would write' : 'created'} ${file.path}`);
  }
  console.log(`  ${options.dryRun ? 'would register' : 'registered'} in ${result.domainsPath}`);
  console.log('');
  console.log('Next steps:');
  console.log('  1. Implement domain-specific analyzer/rollup logic in the adapter rollup hooks.');
  console.log(
    '  2. Add input loading/collector metadata if this domain has its own export folder or collector script.',
  );
  console.log('  3. Add custom bot sub-view routing in src/bot/audit-handlers.ts if needed.');
  console.log('  4. Update README.md and .env.example for the new domain.');
  console.log('  5. Run: bun run verify');
  console.log('');
  console.log('Registry entries:');
  console.log('  ' + result.registrations.importLine);
  console.log(result.registrations.adapterEntry);
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = runNewDomainCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
