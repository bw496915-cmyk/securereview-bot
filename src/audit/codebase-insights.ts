import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sha256Hex } from '../core/artifact-provenance.ts';
import { auditBunDependenciesStaticSync, type DepAuditFinding } from '../core/bun-deps-audit.ts';
import { isPlainRecord } from '../core/coerce.ts';
import {
  buildCodebaseInsightsRuntimeBlock,
  type RuntimeTelemetrySummary,
} from '../core/diagnostics-telemetry-format.ts';
import type { TelemetrySnapshot } from '../core/diagnostics-telemetry.ts';
import {
  createEmptyTelemetrySnapshot,
  getRuntimeTelemetrySnapshot,
} from '../core/runtime-telemetry.ts';

export const INSIGHTS_SECTIONS = ['all', 'branding', 'collisions', 'slow', 'deps'] as const;
export type InsightsSection = (typeof INSIGHTS_SECTIONS)[number];

export interface CodebaseInsightsOptions {
  section: InsightsSection;
  maxFindings: number;
  rootDir?: string;
  /** Optional telemetry snapshot override (defaults to the installed runtime singleton). */
  runtimeSnapshot?: TelemetrySnapshot | null;
}

export type CodebaseInsightsInputParse =
  | { ok: true; options: { section: InsightsSection; maxFindings: number } }
  | { ok: false; error: string };

export function parseCodebaseInsightsOptions(
  input: Record<string, unknown>,
): CodebaseInsightsInputParse {
  const rawSection = input.section === undefined ? 'all' : input.section;
  if (
    typeof rawSection !== 'string' ||
    !(INSIGHTS_SECTIONS as readonly string[]).includes(rawSection)
  ) {
    return { ok: false, error: `"section" must be one of ${INSIGHTS_SECTIONS.join(', ')}` };
  }
  let maxFindings = 20;
  if (input.maxFindings !== undefined) {
    if (typeof input.maxFindings !== 'number' || !Number.isFinite(input.maxFindings)) {
      return { ok: false, error: '"maxFindings" must be a number between 1 and 100' };
    }
    if (input.maxFindings < 1 || input.maxFindings > 100) {
      return { ok: false, error: '"maxFindings" must be a number between 1 and 100' };
    }
    maxFindings = Math.floor(input.maxFindings);
  }
  const section = INSIGHTS_SECTIONS.find((s) => s === rawSection);
  if (!section) return { ok: false, error: '"section" is invalid' };
  return { ok: true, options: { section, maxFindings } };
}

export interface NameConflictEntry {
  name: string;
  locations: string[];
}

export interface HelperDupEntry {
  helper: string;
  count: number;
  modules: string[];
}

export interface NearNameEntry {
  a: string;
  b: string;
  distance: number;
  whereA: string;
  whereB: string;
}

export interface BrandingConstantConflict {
  name: string;
  files: string[];
}

export type SlowRule =
  | 'serial-await-in-loop-candidate'
  | 'intentional-sequential-await'
  | 'linear-includes-in-predicate'
  | 'blocking-sync-fs-in-bot'
  | 'cookie-domain-mutation';

export interface SlowPatternFinding {
  rule: SlowRule;
  severity: 'high' | 'medium' | 'low';
  file: string;
  line: number;
  snippet: string;
  recommendation: string;
}

export interface CodebaseInsightsResult {
  provenance: {
    moduleMapSha256: string;
    bunVersion: string;
    rootDir: string;
    heuristicNote: string;
  };
  /** Zero-PII runtime latency / health summary from diagnostics telemetry. */
  runtime: RuntimeTelemetrySummary;
  section: InsightsSection;
  summary: {
    exactDefinitionCollisions: number;
    caseInsensitiveCollisions: number;
    multiExportedSymbols: number;
    nearNamePairs: number;
    duplicatedHelperNames: number;
    brandTagCollisions: number;
    brandingConstantConflicts: number;
    totalSlowFindings: number;
    serialAwaitCandidates: number;
    intentionalSequentialLoops: number;
    linearIncludesFindings: number;
    blockingSyncFsFindings: number;
    cookieDomainMutations: number;
    depsErrors: number;
    depsWarnings: number;
    depsWorkspaces: number;
    depsCatalogEntries: number;
    depsLockedPackages: number;
  };
  branding: {
    constantConflicts: BrandingConstantConflict[];
    brandTagCollisions: NameConflictEntry[];
    domainSymbolMultiExports: NameConflictEntry[];
    duplicatedFormatHelpers: HelperDupEntry[];
    enhancements: string[];
  };
  collisions: {
    exactDefinitions: NameConflictEntry[];
    nearNames: NearNameEntry[];
    helperDuplications: HelperDupEntry[];
    notes: string[];
  };
  slowPatterns: {
    findings: SlowPatternFinding[];
    enhancements: string[];
  };
  deps: {
    available: boolean;
    lockfileVersion: number | null;
    configVersion: number | null;
    bunLockSha256: string | null;
    bunfigExact: boolean | null;
    bunfigLinker: string | null;
    workspacesCount: number;
    catalogEntriesCount: number;
    catalogRefsCount: number;
    lockedPackagesCount: number;
    findings: DepAuditFinding[];
  };
}

function reqRecord(v: unknown, label: string): Record<string, unknown> {
  if (!isPlainRecord(v)) throw new Error(`Invalid module-map.json: expected object at ${label}`);
  return v;
}

function reqArray(v: unknown, label: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`Invalid module-map.json: expected array at ${label}`);
  return v;
}

function reqNum(rec: Record<string, unknown>, key: string, label: string): number {
  const n = rec[key];
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError(`Invalid module-map.json: expected number at ${label}.${key}`);
  }
  return n;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function parseNameConflicts(list: unknown[]): NameConflictEntry[] {
  const out: NameConflictEntry[] = [];
  for (const item of list) {
    if (!isPlainRecord(item)) continue;
    const name = str(item.name);
    if (!name) continue;
    const locations = Array.isArray(item.locations)
      ? item.locations.map(str).filter((s): s is string => s !== null)
      : [];
    out.push({ name, locations });
  }
  return out;
}

function parseHelperDups(list: unknown[]): HelperDupEntry[] {
  const out: HelperDupEntry[] = [];
  for (const item of list) {
    if (!isPlainRecord(item)) continue;
    const helper = str(item.helper);
    if (!helper) continue;
    const modules = Array.isArray(item.modules)
      ? item.modules.map(str).filter((s): s is string => s !== null)
      : [];
    const rawCount = item.count;
    const count =
      modules.length ||
      (typeof rawCount === 'number' && Number.isFinite(rawCount) ? Math.round(rawCount) : 0);
    out.push({ helper, count, modules });
  }
  return out;
}

const INTENTIONAL_SEQUENTIAL_RE =
  /sendMessage|sendDocument|editMessage|answerCallbackQuery|handleUpdate|Bun\.sleep|stopPid|reader\.read|readLine/;
const SERIAL_AWAIT_SKIP_RE = /Promise\.(all|allSettled|allKeyed)/;

function braceDeltaOutsideStrings(text: string): number {
  const clean = text.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/g, '');
  let d = 0;
  for (const ch of clean) {
    if (ch === '{') d++;
    else if (ch === '}') d--;
  }
  return d;
}

/** Pure static heuristic scan over source text for slow-pattern candidates (deterministic by line). */
export function scanSlowPatternsInText(relFile: string, code: string): SlowPatternFinding[] {
  const lines = code.split('\n');
  const findings: SlowPatternFinding[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (
      relFile.startsWith('src/bot/') &&
      !/^\s*(\/\/|\*)/.test(line) &&
      /\b(readFileSync|writeFileSync|readdirSync)\s*\(/.test(line)
    ) {
      findings.push({
        rule: 'blocking-sync-fs-in-bot',
        severity: 'high',
        file: relFile,
        line: i + 1,
        snippet: line.trim().slice(0, 120),
        recommendation:
          'Avoid blocking the Telegram bot event loop with sync fs calls — use node:fs/promises or Bun.file async I/O.',
      });
    }

    if (!/^\s*(\/\/|\*)/.test(line) && /\.domain\s*=\s*(?:null|undefined)\b/.test(line)) {
      findings.push({
        rule: 'cookie-domain-mutation',
        severity: 'high',
        file: relFile,
        line: i + 1,
        snippet: line.trim().slice(0, 120),
        recommendation:
          'Never mutate Bun.Cookie.domain to null or undefined — Bun 1.5 serializes literal Domain=null / Domain=undefined. Construct a fresh new Bun.Cookie(...) with domain omitted (or pass null to the constructor).',
      });
    }

    const incIdx = line.indexOf('.includes(');
    const beforeInc = incIdx >= 0 ? line.slice(0, incIdx) : '';
    const stringSearch =
      /(?:toLowerCase|toUpperCase|trim)\(\)\s*$/.test(beforeInc) ||
      beforeInc.includes('.split(') ||
      beforeInc.includes('.join(') ||
      /String\([^)]*\)\s*$/.test(beforeInc) ||
      /['"`]\s*\)\s*$/.test(beforeInc) ||
      /`\s*$/.test(beforeInc);
    if (incIdx >= 0 && !stringSearch && /\.(filter|find|some|every|map)\s*\(/.test(line)) {
      findings.push({
        rule: 'linear-includes-in-predicate',
        severity: 'low',
        file: relFile,
        line: i + 1,
        snippet: line.trim().slice(0, 120),
        recommendation:
          'Array.includes inside a predicate is O(n*m) — precompute a Set of lookup keys when the collection is non-trivial.',
      });
    }

    if (/\bfor\s*\(/.test(line)) {
      let depth = braceDeltaOutsideStrings(line);
      if (depth <= 0) continue; // single-line / braceless loop — body cannot extend to later lines
      let awaitIdx = -1;
      for (let j = i + 1; j < Math.min(lines.length, i + 45) && depth > 0; j++) {
        const body = lines[j] ?? '';
        if (awaitIdx < 0 && /\bawait\b/.test(body) && !SERIAL_AWAIT_SKIP_RE.test(body)) {
          awaitIdx = j;
        }
        depth += braceDeltaOutsideStrings(body);
      }
      if (awaitIdx >= 0) {
        const ctx = lines.slice(Math.max(0, awaitIdx - 2), awaitIdx + 3).join(' ');
        const intentional = INTENTIONAL_SEQUENTIAL_RE.test(ctx);
        findings.push({
          rule: intentional ? 'intentional-sequential-await' : 'serial-await-in-loop-candidate',
          severity: intentional ? 'low' : 'medium',
          file: relFile,
          line: awaitIdx + 1,
          snippet: (lines[awaitIdx] ?? '').trim().slice(0, 120),
          recommendation: intentional
            ? 'Intentional sequential loop (message delivery order, Telegram update offset order, or lock/backoff timing) — keep sequential.'
            : 'Serial await inside loop: if iterations are independent (not first-match short-circuit), prefetch with Promise.all and write results by index to preserve deterministic merge order.',
        });
      }
    }
  }
  return findings;
}

function extractBrandingConflictsFromTexts(
  botFiles: readonly string[],
  botTexts: readonly string[],
): BrandingConstantConflict[] {
  const owners = new Map<string, Set<string>>();
  for (let i = 0; i < botFiles.length; i++) {
    for (const m of (botTexts[i] ?? '').matchAll(/\bexport const (BOT_[A-Z0-9_]+)\b/g)) {
      const name = m[1];
      if (!name) continue;
      const set = owners.get(name) ?? new Set<string>();
      const file = botFiles[i] ?? '';
      set.add(file.startsWith('src/bot/') ? file : `src/bot/${file}`);
      owners.set(name, set);
    }
  }
  const conflicts: BrandingConstantConflict[] = [];
  for (const [name, fileSet] of owners) {
    if (fileSet.size > 1) conflicts.push({ name, files: [...fileSet].sort() });
  }
  return conflicts.sort((a, b) => a.name.localeCompare(b.name));
}

function assembleInsights(params: {
  options: CodebaseInsightsOptions;
  rootDir: string;
  mapBytes: Uint8Array;
  botFiles: string[];
  botTexts: string[];
  slowFiles: string[];
  slowTexts: string[];
}): CodebaseInsightsResult {
  const { options, rootDir, mapBytes } = params;
  const maxFindings = Math.max(1, Math.min(100, Math.floor(options.maxFindings || 20)));
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(mapBytes)) as unknown;
  } catch (err) {
    throw new Error(
      `Corrupt JSON in module-map.json under ${rootDir} — run bun run map:modules to regenerate.`,
      {
        cause: err,
      },
    );
  }
  const data = reqRecord(parsed, 'root');
  const summaryRaw = reqRecord(data.summary, 'summary');
  const collisions = reqRecord(data.collisions, 'collisions');

  const exactDefinitions = parseNameConflicts(
    reqArray(collisions.exactDefinitions, 'collisions.exactDefinitions'),
  );
  const nearRaw = reqArray(collisions.nearNames, 'collisions.nearNames');
  const nearNames: NearNameEntry[] = [];
  for (const item of nearRaw) {
    if (!isPlainRecord(item)) continue;
    const a = str(item.a);
    const b = str(item.b);
    if (!a || !b) continue;
    nearNames.push({
      a,
      b,
      distance: Math.round(typeof item.distance === 'number' ? item.distance : 0),
      whereA: str(item.whereA) ?? '',
      whereB: str(item.whereB) ?? '',
    });
  }
  const multiExported = parseNameConflicts(
    reqArray(collisions.multiExported, 'collisions.multiExported'),
  );
  const brandTagCollisions = parseNameConflicts(
    reqArray(collisions.brandTagCollisions, 'collisions.brandTagCollisions'),
  );
  const helperDuplications = parseHelperDups(
    reqArray(collisions.helperDuplications, 'collisions.helperDuplications'),
  );
  const constantConflicts = extractBrandingConflictsFromTexts(params.botFiles, params.botTexts);

  const allSlow: SlowPatternFinding[] = [];
  for (let i = 0; i < params.slowFiles.length; i++) {
    allSlow.push(...scanSlowPatternsInText(params.slowFiles[i] ?? '', params.slowTexts[i] ?? ''));
  }
  const severityRank: Record<SlowPatternFinding['severity'], number> = {
    high: 0,
    medium: 1,
    low: 2,
  };
  allSlow.sort((a, b) => {
    const aInt = a.rule === 'intentional-sequential-await' ? 1 : 0;
    const bInt = b.rule === 'intentional-sequential-await' ? 1 : 0;
    if (aInt !== bInt) return aInt - bInt;
    const sev = severityRank[a.severity] - severityRank[b.severity];
    if (sev !== 0) return sev;
    const fileCmp = a.file.localeCompare(b.file);
    if (fileCmp !== 0) return fileCmp;
    return a.line - b.line;
  });
  const countByRule = (rule: SlowRule) => allSlow.filter((f) => f.rule === rule).length;

  const formatNames = new Set([
    'money',
    'moneySigned',
    'pct',
    'fixed',
    'round2',
    'round3',
    'isoTime',
  ]);
  const duplicatedFormatHelpers = helperDuplications.filter((h) => formatNames.has(h.helper));
  const domainSymbolMultiExports = multiExported.filter(
    (m) =>
      m.name.startsWith('AUDIT_DOMAIN') ||
      m.name.includes('DomainBranding') ||
      m.name.startsWith('BOT_'),
  );

  const runtimeSnapshot =
    options.runtimeSnapshot ?? getRuntimeTelemetrySnapshot() ?? createEmptyTelemetrySnapshot();
  const runtime = buildCodebaseInsightsRuntimeBlock(runtimeSnapshot);

  const hasDepManifest =
    existsSync(join(rootDir, 'package.json')) || existsSync(join(rootDir, 'bun.lock'));
  const depAudit = hasDepManifest ? auditBunDependenciesStaticSync(rootDir) : null;
  const depsBlock: CodebaseInsightsResult['deps'] = depAudit
    ? {
        available: true,
        lockfileVersion: depAudit.lockfile.lockfileVersion,
        configVersion: depAudit.lockfile.configVersion,
        bunLockSha256: depAudit.provenance.bunLockSha256,
        bunfigExact: depAudit.bunfig.exact,
        bunfigLinker: depAudit.bunfig.linker,
        workspacesCount: depAudit.workspaces.count,
        catalogEntriesCount: depAudit.catalogs.totalEntries,
        catalogRefsCount: depAudit.catalogs.references.length,
        lockedPackagesCount: depAudit.lockfile.packageCount,
        findings: depAudit.findings.slice(0, maxFindings),
      }
    : {
        available: false,
        lockfileVersion: null,
        configVersion: null,
        bunLockSha256: null,
        bunfigExact: null,
        bunfigLinker: null,
        workspacesCount: 0,
        catalogEntriesCount: 0,
        catalogRefsCount: 0,
        lockedPackagesCount: 0,
        findings: [],
      };

  return {
    provenance: {
      moduleMapSha256: sha256Hex(mapBytes),
      bunVersion: Bun.version,
      rootDir,
      heuristicNote:
        'Collision/helper data from module-map.json; branding-constant, slow-pattern, and Bun.JSONC dependency/workspace/catalog checks run live on source and manifests.',
    },
    runtime,
    section: options.section,
    summary: {
      exactDefinitionCollisions: exactDefinitions.length,
      caseInsensitiveCollisions: reqNum(summaryRaw, 'caseInsensitiveCollisions', 'summary'),
      multiExportedSymbols: multiExported.length,
      nearNamePairs: nearNames.length,
      duplicatedHelperNames: helperDuplications.length,
      brandTagCollisions: brandTagCollisions.length,
      brandingConstantConflicts: constantConflicts.length,
      totalSlowFindings: allSlow.length,
      serialAwaitCandidates: countByRule('serial-await-in-loop-candidate'),
      intentionalSequentialLoops: countByRule('intentional-sequential-await'),
      linearIncludesFindings: countByRule('linear-includes-in-predicate'),
      blockingSyncFsFindings: countByRule('blocking-sync-fs-in-bot'),
      cookieDomainMutations: countByRule('cookie-domain-mutation'),
      depsErrors: depAudit?.summary.errors ?? 0,
      depsWarnings: depAudit?.summary.warnings ?? 0,
      depsWorkspaces: depAudit?.workspaces.count ?? 0,
      depsCatalogEntries: depAudit?.catalogs.totalEntries ?? 0,
      depsLockedPackages: depAudit?.lockfile.packageCount ?? 0,
    },
    branding: {
      constantConflicts: constantConflicts.slice(0, maxFindings),
      brandTagCollisions: brandTagCollisions.slice(0, maxFindings),
      domainSymbolMultiExports: domainSymbolMultiExports.slice(0, maxFindings),
      duplicatedFormatHelpers: duplicatedFormatHelpers.slice(0, maxFindings),
      enhancements: [
        'Keep one canonical source per bot persona description (audit-handlers BOT_* vs handlers AUTOMATION_BOT_*) and include web_app in shared InlineButton types.',
        'Consolidate money/pct/round2 formatters only where rounding/sign semantics match; use Bun.color + DomainBranding palettes for domain badges.',
      ],
    },
    collisions: {
      exactDefinitions: exactDefinitions.slice(0, maxFindings),
      nearNames: nearNames.slice(0, maxFindings),
      helperDuplications: helperDuplications.slice(0, maxFindings),
      notes: [
        'Telegram wire envelopes with different required fields (date, message_thread_id, reply_to_message) stay transport-specific; safe optional-field supersets live in src/bot/telegram-types.ts.',
        'Near-name pairs like buildPlayerProfileRow/buildPlayerProfileRows and probeMcpServer/probeMcpServers are singular-vs-plural counterparts — check call sites before renaming.',
      ],
    },
    slowPatterns: {
      findings: allSlow.slice(0, maxFindings),
      enhancements: [
        'Parallelize independent file stat/text reads with Promise.all while iterating results in sorted input order (preserves merge and fingerprint determinism).',
        'Never parallelize Telegram sendMessage chunk loops or poller update loops — arrival order and offset commits depend on sequential execution.',
        'Use Bun.Glob for arbitrary runtime rootDir scans and literal import.meta.glob for compile-time registries resolved via Bun.build metafile.',
      ],
    },
    deps: depsBlock,
  };
}

function defaultRootDir(): string {
  const meta = import.meta as { dir?: string; dirname?: string; url?: string };
  const baseDir =
    meta.dir ?? meta.dirname ?? (meta.url ? dirname(fileURLToPath(meta.url)) : process.cwd());
  if (/^B:\\~BUN/i.test(baseDir) || baseDir.startsWith('/$bunfs')) {
    return process.cwd();
  }
  return resolve(baseDir, '..', '..');
}

function mapPathOf(rootDir: string): string {
  return join(rootDir, 'docs', 'architecture', 'module-map.json');
}

async function listSourceFiles(rootDir: string, pattern: string): Promise<string[]> {
  const paths: string[] = await Array.fromAsync(
    new Bun.Glob(pattern).scan({ cwd: rootDir, onlyFiles: true }),
  );
  return paths
    .map((p: string) => p.replace(/\\/g, '/'))
    .filter((p: string) => !p.endsWith('.test.ts'))
    .sort();
}

const SOURCE_SCAN_GLOBS = [
  'src/bot/**/*.ts',
  'src/audit/**/*.ts',
  'src/core/**/*.ts',
  'src/mcp/**/*.ts',
  'src/tools/**/*.ts',
] as const;

const TOP_LEVEL_BOT_FILE_RE = /^src\/bot\/[^/]+\.ts$/;

function extractTopLevelBotSources(
  slowFiles: readonly string[],
  slowTexts: readonly string[],
): { botFiles: string[]; botTexts: string[] } {
  const botFiles: string[] = [];
  const botTexts: string[] = [];
  for (let i = 0; i < slowFiles.length; i++) {
    const file = slowFiles[i] ?? '';
    if (!TOP_LEVEL_BOT_FILE_RE.test(file)) continue;
    botFiles.push(file);
    botTexts.push(slowTexts[i] ?? '');
  }
  return { botFiles, botTexts };
}

/** Async loader (parallel single-pass Bun.file reads) — used by the read-only audit tool and async callers. */
export async function queryCodebaseInsights(
  options: CodebaseInsightsOptions,
): Promise<CodebaseInsightsResult> {
  const rootDir = options.rootDir ?? defaultRootDir();
  const mapPath = mapPathOf(rootDir);
  if (!(await Bun.file(mapPath).exists())) {
    throw new Error(
      `Missing ${mapPath} — run \`bun run map:modules\` to generate module map artifacts.`,
    );
  }
  const slowFiles = [
    ...new Set(
      (await Promise.all(SOURCE_SCAN_GLOBS.map((g) => listSourceFiles(rootDir, g)))).flat(),
    ),
  ].sort();
  const [mapBytes, slowTexts] = await Promise.all([
    Bun.file(mapPath).bytes(),
    Promise.all(slowFiles.map((f) => Bun.file(join(rootDir, f)).text())),
  ]);
  const { botFiles, botTexts } = extractTopLevelBotSources(slowFiles, slowTexts);
  return assembleInsights({ options, rootDir, mapBytes, botFiles, botTexts, slowFiles, slowTexts });
}

/** Synchronous loader for Telegram's synchronous routeBotMessage/BotResponse contract. */
export function queryCodebaseInsightsSync(
  options: CodebaseInsightsOptions,
): CodebaseInsightsResult {
  const rootDir = options.rootDir ?? defaultRootDir();
  const mapPath = mapPathOf(rootDir);
  if (!readFileSyncExists(mapPath)) {
    throw new Error(
      `Missing ${mapPath} — run \`bun run map:modules\` to generate module map artifacts.`,
    );
  }
  const slowFiles = [
    ...new Set(SOURCE_SCAN_GLOBS.flatMap((g) => listSourceFilesSync(rootDir, g))),
  ].sort();
  const mapBytes = new Uint8Array(readFileSync(mapPath));
  const slowTexts = slowFiles.map((f) => readFileSync(join(rootDir, f), 'utf8'));
  const { botFiles, botTexts } = extractTopLevelBotSources(slowFiles, slowTexts);
  return assembleInsights({ options, rootDir, mapBytes, botFiles, botTexts, slowFiles, slowTexts });
}

function readFileSyncExists(p: string): boolean {
  return existsSync(p);
}

function listSourceFilesSync(rootDir: string, pattern: string): string[] {
  return [...new Bun.Glob(pattern).scanSync({ cwd: rootDir, onlyFiles: true })]
    .map((p) => p.replace(/\\/g, '/'))
    .filter((p) => !p.endsWith('.test.ts'))
    .sort();
}

/** Plain-text report for CLI (bot formats its own HTML view). */
export function formatCodebaseInsightsText(r: CodebaseInsightsResult): string {
  const s = r.summary;
  const lines = [
    `Codebase Insights (section=${r.section}, map sha256 ${r.provenance.moduleMapSha256.slice(0, 12)})`,
    `Collisions: exact=${s.exactDefinitionCollisions}, case-insensitive=${s.caseInsensitiveCollisions}, multi-exported=${s.multiExportedSymbols}, near-name=${s.nearNamePairs}, dup-helpers=${s.duplicatedHelperNames}`,
    `Branding: constant conflicts=${s.brandingConstantConflicts}, brand-tag collisions=${s.brandTagCollisions}, format-helper groups=${r.branding.duplicatedFormatHelpers.length}`,
    `Slow patterns: serial-await candidates=${s.serialAwaitCandidates} (intentional sequential=${s.intentionalSequentialLoops}), includes-in-predicate=${s.linearIncludesFindings}, sync-fs-in-bot=${s.blockingSyncFsFindings}${s.cookieDomainMutations > 0 ? `, cookie-domain=${s.cookieDomainMutations}` : ''}`,
    `Dependencies: errors=${s.depsErrors}, warnings=${s.depsWarnings}, workspaces=${s.depsWorkspaces}, catalogs=${s.depsCatalogEntries}, locked-packages=${s.depsLockedPackages}`,
  ];
  if (r.section === 'all' || r.section === 'branding') {
    lines.push('', 'Branding findings:');
    if (r.branding.constantConflicts.length === 0) lines.push('  - BOT_* constant conflicts: none');
    for (const c of r.branding.constantConflicts.slice(0, 8)) {
      lines.push(`  - ${c.name}: ${c.files.join(', ')}`);
    }
    for (const h of r.branding.duplicatedFormatHelpers.slice(0, 5)) {
      lines.push(`  - format helper ${h.helper} duplicated in ${h.count} modules`);
    }
  }
  if (r.section === 'all' || r.section === 'collisions') {
    lines.push('', 'Exact-name definition conflicts (top):');
    for (const c of r.collisions.exactDefinitions.slice(0, 8)) {
      lines.push(`  - ${c.name}: ${c.locations.join(' | ')}`);
    }
    lines.push('Near-name confusable pairs:');
    for (const n of r.collisions.nearNames.slice(0, 5)) {
      lines.push(`  - ${n.a} <-> ${n.b} (${n.whereA} / ${n.whereB})`);
    }
  }
  if (r.section === 'all' || r.section === 'slow') {
    lines.push('', 'Slow-pattern candidates (non-intentional):');
    const slowOnly = r.slowPatterns.findings.filter(
      (f) => f.rule !== 'intentional-sequential-await',
    );
    for (const f of slowOnly.slice(0, 10)) {
      lines.push(`  - [${f.rule}] ${f.file}:${f.line} -> ${f.snippet}`);
    }
  }
  if (r.section === 'all' || r.section === 'deps') {
    lines.push('', 'Dependencies (Bun.JSONC bun.lock / workspaces / catalogs):');
    if (!r.deps.available) {
      lines.push('  - No package.json or bun.lock found in rootDir.');
    } else if (r.deps.findings.length === 0) {
      lines.push('  - No dependency, workspace, or catalog findings.');
    } else {
      for (const f of r.deps.findings.slice(0, 10)) {
        lines.push(`  - [${f.severity.toUpperCase()}:${f.code}] ${f.target} -> ${f.message}`);
      }
    }
  }
  return lines.join('\n');
}
