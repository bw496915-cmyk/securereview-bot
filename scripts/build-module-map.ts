import { mkdir } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';

import { AUDIT_DOMAIN_BRANDING } from '../src/audit/domains.ts';
import { buildDeterministicManifest, sha256Hex } from '../src/core/artifact-provenance.ts';
import { summarizeTextDrift } from '../src/core/diff-summary.ts';

export type SymbolKind = 'function' | 'class' | 'interface' | 'type' | 'const' | 'reexport';

export interface ModuleSymbol {
  name: string;
  kind: SymbolKind;
  isTypeOnly: boolean;
  brandedTag?: string;
}

export interface ModuleRecord {
  id: string;
  path: string;
  area: string;
  layer: string;
  lineCount: number;
  isTest: boolean;
  exportNames: string[];
  symbols: ModuleSymbol[];
  starReExports: string[];
  localImports: string[];
  dynamicLocalImports?: string[];
  externalImports: string[];
  fanIn: number;
  fanOut: number;
  bundledBytes?: number;
  metafileStaticDeps?: string[];
  metafileDynamicDeps?: string[];
  brandingSymbols: string[];
}

export interface CollisionGroup {
  name: string;
  kind: 'exact-definition' | 'case-insensitive' | 'exported-in-multiple' | 'brand-tag';
  locations: string[];
}

export interface HelperDuplication {
  helper: string;
  count: number;
  modules: string[];
}

export interface CycleGroup {
  modules: string[];
}

export interface MapSummary {
  modules: number;
  sourceModules: number;
  testModules: number;
  totalExportedSymbols: number;
  localFunctions: number;
  classes: number;
  interfaces: number;
  typeAliases: number;
  constExports: number;
  brandedTypes: number;
  visualBrandingSymbols: number;
  exactDefinitionCollisions: number;
  caseInsensitiveCollisions: number;
  exportedInMultiple: number;
  brandTagCollisions: number;
  nearNamePairs: number;
  duplicatedHelpers: number;
  dependencyCycles: number;
  dynamicBackEdgeCycles: number;
  proposedMoves: number;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function extractTypeOnlyExportNames(code: string): string[] {
  const names = new Set<string>();
  for (const m of code.matchAll(
    /export\s+(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)/g,
  )) {
    names.add(m[1]!);
  }
  for (const m of code.matchAll(/export\s+type\s*\{([^}]+)\}/g)) {
    for (const part of m[1]!.split(',')) {
      const t = part.trim();
      if (!t) continue;
      const asParts = t.split(/\s+as\s+/);
      names.add((asParts[asParts.length - 1] ?? t).trim());
    }
  }
  for (const m of code.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1]!.split(',')) {
      const t = part.trim();
      if (t.startsWith('type ')) {
        const clean = t.slice(5).trim();
        const asParts = clean.split(/\s+as\s+/);
        names.add((asParts[asParts.length - 1] ?? clean).trim());
      }
    }
  }
  return [...names].filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
}

export function classifyModuleSymbols(code: string, exportNames: string[]): ModuleSymbol[] {
  const out: ModuleSymbol[] = [];
  for (const name of [...exportNames].sort()) {
    if (name === 'default') {
      out.push({ name, kind: 'reexport', isTypeOnly: false });
      continue;
    }
    const n = escapeRegExp(name);
    if (new RegExp(`export\\s+(?:declare\\s+)?(?:async\\s+)?function\\s+${n}\\b`).test(code)) {
      out.push({ name, kind: 'function', isTypeOnly: false });
      continue;
    }
    if (new RegExp(`export\\s+(?:declare\\s+)?class\\s+${n}\\b`).test(code)) {
      out.push({ name, kind: 'class', isTypeOnly: false });
      continue;
    }
    if (new RegExp(`export\\s+interface\\s+${n}\\b`).test(code)) {
      out.push({ name, kind: 'interface', isTypeOnly: true });
      continue;
    }
    const typeIdx = code.search(new RegExp(`export\\s+type\\s+${n}\\b`));
    if (typeIdx >= 0) {
      const snippet = code.slice(typeIdx, typeIdx + 500);
      const semi = snippet.indexOf(';');
      const decl = semi >= 0 ? snippet.slice(0, semi) : snippet;
      const bm = decl.match(/Brand<[^,]+,\s*['"]([^'"]+)['"]/);
      out.push({
        name,
        kind: 'type',
        isTypeOnly: true,
        ...(bm ? { brandedTag: bm[1]! } : {}),
      });
      continue;
    }
    if (new RegExp(`export\\s+(?:declare\\s+)?(?:const|let|var)\\s+${n}\\b`).test(code)) {
      out.push({ name, kind: 'const', isTypeOnly: false });
      continue;
    }
    out.push({ name, kind: 'reexport', isTypeOnly: false });
  }
  return out;
}

export function layerForPath(relPath: string): { area: string; layer: string } {
  const p = toPosix(relPath);
  if (p.startsWith('src/audit/domain-adapters/'))
    return { area: 'src/audit/domain-adapters', layer: 'domain-adapters' };
  if (p.startsWith('src/audit/')) {
    if (/^src\/audit\/(profiling|slice-analytics|format-profiling)/.test(p))
      return { area: 'src/audit', layer: 'audit-profiling' };
    if (/^src\/audit\/(policy|pattern-variants)/.test(p))
      return { area: 'src/audit', layer: 'audit-policy' };
    if (p.startsWith('src/audit/lookalikes'))
      return { area: 'src/audit', layer: 'audit-lookalikes' };
    if (/^src\/audit\/(audit-tool|branded|brand)/.test(p))
      return { area: 'src/audit', layer: 'audit-tools-and-brands' };
    return { area: 'src/audit', layer: 'audit-engine' };
  }
  if (p.startsWith('src/bot/')) {
    if (p.startsWith('src/bot/format-')) return { area: 'src/bot', layer: 'bot-formatters' };
    if (/^src\/bot\/(webapp|miniapp-html|export-bundle|miniapp)/.test(p))
      return { area: 'src/bot', layer: 'miniapp-server-ui' };
    if (/^src\/bot\/(store|snapshot-store|instance-lock|automation)/.test(p))
      return { area: 'src/bot', layer: 'bot-runtime-store' };
    return { area: 'src/bot', layer: 'bot-handlers-core' };
  }
  if (p.startsWith('src/mcp/')) return { area: 'src/mcp', layer: 'mcp-integration' };
  if (p.startsWith('src/test-support/')) return { area: 'src/test-support', layer: 'test-support' };
  if (p.startsWith('scripts/')) return { area: 'scripts', layer: 'automation-scripts' };
  return { area: 'root', layer: 'entrypoints' };
}

function assertNeverImportKind(_kind: never): never {
  throw new Error('Unhandled Bun.ImportKind in classifier');
}

const LOCAL_ASSET_EXT_RE = /\.(?:svg|png|webp|jpg|jpeg|gif|ico|woff2?|ttf)$/i;

/** Relative media/font specifiers (including ?raw/?url suffix imports) are file-loader assets, not npm packages. */
export function isLocalAssetSpecifier(spec: string): boolean {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return false;
  const bare = spec.split(/[?#]/, 1)[0] ?? spec;
  return LOCAL_ASSET_EXT_RE.test(bare);
}

const STATIC_MODULE_KINDS: ReadonlySet<Bun.ImportKind> = new Set([
  'import-statement',
  'require-call',
  'require-resolve',
]);

export interface ClassifiedImports {
  localImports: string[];
  dynamicLocalImports: string[];
  externalImports: string[];
  assetRefs: string[];
}

/**
 * Classifies imports by official Bun.ImportKind (11-member union, exhaustive switch).
 * Note: Bun Transpiler.scan already omits type-only imports/exports.
 */
export function classifyImports(
  imports: readonly Bun.Import[],
  fromFile: string,
  knownIds: ReadonlySet<string>,
): ClassifiedImports {
  const localImports = new Set<string>();
  const dynamicLocalImports = new Set<string>();
  const externalImports = new Set<string>();
  const assetRefs = new Set<string>();

  for (const imp of imports) {
    switch (imp.kind) {
      case 'import-statement':
      case 'require-call':
      case 'require-resolve': {
        if (!STATIC_MODULE_KINDS.has(imp.kind)) break;
        const local = resolveLocalImport(fromFile, imp.path, knownIds);
        if (local) localImports.add(local);
        else if (isLocalAssetSpecifier(imp.path)) assetRefs.add(imp.path);
        else externalImports.add(imp.path);
        break;
      }
      case 'dynamic-import': {
        const local = resolveLocalImport(fromFile, imp.path, knownIds);
        if (local) dynamicLocalImports.add(local);
        else externalImports.add(imp.path);
        break;
      }
      case 'import-rule':
      case 'url-token':
      case 'composes-from': {
        assetRefs.add(imp.path);
        break;
      }
      case 'internal':
      case 'entry-point-run':
      case 'entry-point-build': {
        // Bundler bookkeeping kinds — not user module or asset dependencies.
        break;
      }
      default:
        assertNeverImportKind(imp.kind);
    }
  }
  return {
    localImports: [...localImports].sort(),
    dynamicLocalImports: [...dynamicLocalImports].sort(),
    externalImports: [...externalImports].sort(),
    assetRefs: [...assetRefs].sort(),
  };
}

/**
 * Fast import-only scan via Bun.Transpiler.scanImports.
 * Faster than .scan() on large files when exports aren't needed, but per Bun docs
 * "marginally less accurate due to its performance optimizations".
 */
export function scanImportsFast(code: string): Bun.Import[] {
  return new Bun.Transpiler({ target: 'bun', trimUnusedImports: false, loader: 'ts' }).scanImports(
    code,
  );
}

export type ScriptLoader = 'js' | 'jsx' | 'ts' | 'tsx';

const SCRIPT_LOADERS: Readonly<Record<string, ScriptLoader>> = {
  '.cjs': 'js',
  '.mjs': 'js',
  '.js': 'jsx',
  '.jsx': 'jsx',
  '.ts': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.tsx': 'tsx',
};

export function getScriptLoader(filePath: string): ScriptLoader | null {
  return SCRIPT_LOADERS[extname(filePath).toLowerCase()] ?? null;
}

export interface ModuleGraphNode {
  filePath: string;
  imports: string[];
  exports: string[];
}

export type ModuleNode = ModuleGraphNode;

const GRAPH_RESOLVE_EXTENSIONS = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.json5',
  '.toml',
  '.yaml',
  '.yml',
  '.xml',
  '.txt',
  '.text',
  '.md',
  '.markdown',
  '.css',
  '.html',
  '.wasm',
  '.node',
  '.sh',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
  '/index.mjs',
  '/index.cjs',
];

function stripQueryHash(spec: string): string {
  const idx = spec.search(/[?#]/);
  return idx >= 0 ? spec.slice(0, idx) : spec;
}

async function resolveGraphPath(fromAbs: string, spec: string): Promise<string | null> {
  if (!spec.startsWith('.')) return null;
  const clean = stripQueryHash(spec);
  const base = resolve(dirname(fromAbs), clean);
  for (const ext of GRAPH_RESOLVE_EXTENSIONS) {
    const candidate = base + ext;
    if (await Bun.file(candidate).exists()) return candidate;
  }
  return null;
}

/**
 * Recursively scan local JS/TS imports using the matching Bun script loader.
 * Non-script built-in file types (JSON/TOML/YAML/CSS/HTML/assets/etc.) are
 * recorded as leaf nodes instead of being fed to a hardcoded TS/TSX transpiler.
 */
export async function scanModuleGraph(
  entrypoints: readonly string[],
  rootDir = process.cwd(),
): Promise<Map<string, ModuleGraphNode>> {
  const transpilers: Record<ScriptLoader, Bun.Transpiler> = {
    js: new Bun.Transpiler({ target: 'bun', trimUnusedImports: false, loader: 'js' }),
    jsx: new Bun.Transpiler({ target: 'bun', trimUnusedImports: false, loader: 'jsx' }),
    ts: new Bun.Transpiler({ target: 'bun', trimUnusedImports: false, loader: 'ts' }),
    tsx: new Bun.Transpiler({ target: 'bun', trimUnusedImports: false, loader: 'tsx' }),
  };
  const moduleMap = new Map<string, ModuleGraphNode>();
  const queue = entrypoints.map((ep) => resolve(rootDir, ep));

  while (queue.length > 0) {
    const absPath = queue.pop()!;
    if (moduleMap.has(absPath)) continue;
    const file = Bun.file(absPath);
    if (!(await file.exists())) continue;

    const loader = getScriptLoader(absPath);
    if (!loader) {
      moduleMap.set(absPath, {
        filePath: absPath,
        imports: [],
        exports: [],
      });
      continue;
    }

    const code = await file.text();
    const scanned = transpilers[loader].scan(code);
    const importSpecs = scanned.imports.map((imp) => imp.path);
    moduleMap.set(absPath, {
      filePath: absPath,
      imports: importSpecs,
      exports: scanned.exports,
    });
    for (const spec of importSpecs) {
      const resolved = await resolveGraphPath(absPath, spec);
      if (resolved && !moduleMap.has(resolved)) queue.push(resolved);
    }
  }
  return moduleMap;
}

export function resolveLocalImport(
  fromFile: string,
  spec: string,
  knownIds: ReadonlySet<string>,
): string | null {
  if (!spec.startsWith('.')) return null;
  const fromDir = toPosix(dirname(toPosix(fromFile)));
  const parts = (fromDir + '/' + spec).split('/');
  const norm: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') norm.pop();
    else norm.push(seg);
  }
  const joined = norm.join('/');
  if (knownIds.has(joined)) return joined;
  const noExt = joined.endsWith('.ts') ? joined.slice(0, -3) : joined;
  if (knownIds.has(noExt)) return noExt;
  return null;
}

export function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
    }
  }
  return dp[a.length]![b.length]!;
}

export function findExactDefinitionCollisions(modules: readonly ModuleRecord[]): CollisionGroup[] {
  const byName = new Map<string, Set<string>>();
  for (const m of modules) {
    if (m.isTest) continue;
    for (const s of m.symbols) {
      if (s.kind === 'reexport') continue;
      const set = byName.get(s.name) ?? new Set<string>();
      set.add(m.id + ' (' + s.kind + ')');
      byName.set(s.name, set);
    }
  }
  const out: CollisionGroup[] = [];
  for (const [name, locs] of [...byName.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  )) {
    if (locs.size > 1) out.push({ name, kind: 'exact-definition', locations: [...locs].sort() });
  }
  return out;
}

export function findCaseInsensitiveCollisions(modules: readonly ModuleRecord[]): CollisionGroup[] {
  const byLower = new Map<string, Set<string>>();
  for (const m of modules) {
    if (m.isTest) continue;
    for (const name of m.exportNames) {
      if (name === 'default') continue;
      const set = byLower.get(name.toLowerCase()) ?? new Set<string>();
      set.add(name + ' @ ' + m.id);
      byLower.set(name.toLowerCase(), set);
    }
  }
  const out: CollisionGroup[] = [];
  for (const [lower, entries] of [...byLower.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  )) {
    const distinctNames = new Set([...entries].map((e) => e.split(' @ ')[0]!));
    if (distinctNames.size > 1) {
      out.push({ name: lower, kind: 'case-insensitive', locations: [...entries].sort() });
    }
  }
  return out;
}

export function findNearNamePairs(
  modules: readonly ModuleRecord[],
): Array<{ a: string; b: string; distance: number; whereA: string; whereB: string }> {
  const defs: Array<{ name: string; where: string }> = [];
  const seen = new Set<string>();
  for (const m of modules) {
    if (m.isTest) continue;
    for (const s of m.symbols) {
      if ((s.kind === 'function' || s.kind === 'class') && s.name.length >= 8) {
        const key = s.name + '@' + m.id;
        if (!seen.has(key)) {
          seen.add(key);
          defs.push({ name: s.name, where: m.id });
        }
      }
    }
  }
  defs.sort((a, b) => a.name.localeCompare(b.name));
  const out: Array<{ a: string; b: string; distance: number; whereA: string; whereB: string }> = [];
  for (let i = 0; i < defs.length; i++) {
    for (let j = i + 1; j < defs.length; j++) {
      const A = defs[i]!,
        B = defs[j]!;
      if (A.name === B.name) continue;
      // Skip trivial pairs differing only in common suffix words (Cli, Test, etc.)
      if (Math.abs(A.name.length - B.name.length) > 2) continue;
      const d = levenshtein(A.name.toLowerCase(), B.name.toLowerCase());
      if (d >= 1 && d <= 2)
        out.push({ a: A.name, b: B.name, distance: d, whereA: A.where, whereB: B.where });
    }
  }
  return out.slice(0, 80);
}

export function findCycles(modules: readonly ModuleRecord[], includeDynamic = false): CycleGroup[] {
  const adj = new Map<string, string[]>();
  for (const m of modules)
    if (!m.isTest)
      adj.set(
        m.id,
        (includeDynamic
          ? [...m.localImports, ...(m.dynamicLocalImports ?? [])]
          : m.localImports
        ).filter((t) => adj.has(t) || !t.endsWith('.test')),
      );
  const nonTestIds = new Set(modules.filter((m) => !m.isTest).map((m) => m.id));
  for (const [k, list] of adj)
    adj.set(
      k,
      list.filter((t) => nonTestIds.has(t)),
    );

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const found: CycleGroup[] = [];
  const seenCycles = new Set<string>();

  const visit = (node: string): void => {
    if (found.length >= 20) return;
    state.set(node, 1);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      const st = state.get(next) ?? 0;
      if (st === 0) visit(next);
      else if (st === 1) {
        const idx = stack.indexOf(next);
        const cyc = stack.slice(idx).concat(next);
        const norm = [...new Set(cyc)].sort().join('|');
        if (!seenCycles.has(norm)) {
          seenCycles.add(norm);
          found.push({ modules: cyc });
        }
      }
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const id of [...adj.keys()].sort()) if ((state.get(id) ?? 0) === 0) visit(id);
  return found;
}

export function proposedTargetFor(relPath: string): string {
  const p = toPosix(relPath);
  const file = p.split('/').pop() ?? p;
  if (p.startsWith('scripts/')) return p;
  if (p.startsWith('src/test-support/')) return p;
  if (p === 'index.ts' || p.startsWith('src/')) {
    if (p.startsWith('src/audit/domain-adapters/')) return 'src/domains/' + file;
    if (file === 'domains.ts') return 'src/domains/registry.ts';
    if (file === 'domain-art.ts') return 'src/branding/domain-art.ts';
    if (file === 'branded.ts') return 'src/core/branded.ts';
    if (file === 'sport-league.ts') return 'src/core/sport-league.ts';
    if (file === 'policy.ts') return 'src/policy/engine.ts';
    if (file.startsWith('pattern-variants')) return 'src/policy/' + file;
    if (p.startsWith('src/audit/lookalikes')) return 'src/lookalikes/' + file;
    if (/^src\/audit\/(profiling|slice-analytics)/.test(p)) return 'src/profiling/' + file;
    if (p.startsWith('src/audit/audit-tool')) return 'src/tools/' + file;
    if (p.startsWith('src/bot/format-')) {
      const clean = file.replace(/^format-/, 'view-');
      return 'src/bot/commands/' + clean;
    }
    if (p.startsWith('src/bot/')) {
      if (/^(webapp|miniapp-html|export-bundle)/.test(file)) return 'src/miniapp/' + file;
      if (/^(store|snapshot-store|instance-lock|automation|customer-audit-service)/.test(file))
        return 'src/runtime/' + file;
      if (file === 'branding.ts') return 'src/branding/telegram.ts';
      if (
        file.startsWith('bot') ||
        file.startsWith('telegram') ||
        file.startsWith('handlers') ||
        file.startsWith('group-qa') ||
        file.startsWith('mcp-commands')
      )
        return 'src/telegram/' + file;
      return 'src/bot/' + file;
    }
    if (p.startsWith('src/mcp/')) {
      if (file.startsWith('manager-tools')) return 'src/mcp/sessions/' + file;
      return p;
    }
    if (p.startsWith('src/audit/')) return 'src/engine/' + file;
    return p;
  }
  return p;
}

function shortList(items: readonly string[], max = 8): string {
  return items.length <= max
    ? items.join(', ')
    : items.slice(0, max).join(', ') + ` … (+${items.length - max})`;
}

function renderMarkdown(data: Record<string, unknown>): string {
  const summary = data.summary as MapSummary;
  const prov = data.provenance as {
    runtime: { bun: string; revision: string };
    bunLockSha256: string;
  };
  const modules = data.modules as ModuleRecord[];
  const branding = data.branding as {
    visual: Array<{ symbol: string; where: string }>;
    domainPalettes: Record<string, { accent: string; shortTag: string; tagline: string }>;
    brands: Array<{ typeName: string; brandTag: string; file: string }>;
  };
  const collisions = data.collisions as {
    exactDefinitions: CollisionGroup[];
    caseInsensitive: CollisionGroup[];
    multiExported: CollisionGroup[];
    brandTagCollisions: CollisionGroup[];
    nearNames: Array<{ a: string; b: string; distance: number; whereA: string; whereB: string }>;
    helperDuplications: HelperDuplication[];
    cycles: CycleGroup[];
    dynamicBackEdgeCycles: CycleGroup[];
    barrelStarOverlaps: Array<{ name: string; sources: string[] }>;
  };
  const moves = (data.proposedMoves as Array<{ from: string; to: string }>).filter(
    (m) => m.from !== m.to,
  );
  const layerGroups = new Map<string, ModuleRecord[]>();
  for (const m of modules) {
    const arr = layerGroups.get(m.layer) ?? [];
    arr.push(m);
    layerGroups.set(m.layer, arr);
  }

  const lines: string[] = [
    '# Codebase Module, Naming, Branding & Organization Map',
    '',
    '> Generated by `bun run map:modules` (`scripts/build-module-map.ts`, using Bun 1.5 native `Bun.Transpiler.scan` + static declaration analysis).',
    '> Provenance: Bun ' +
      prov.runtime.bun +
      ' (' +
      prov.runtime.revision.slice(0, 12) +
      ') · bun.lock sha256 ' +
      prov.bunLockSha256,
    `> Machine-readable graph: [\`module-map.json\`](./module-map.json) · Interactive HTML: [\`module-map.html\`](./module-map.html)`,
    '',
    '## 1. Overview & baseline metrics',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Modules scanned | ${summary.modules} (${summary.sourceModules} source, ${summary.testModules} test) |`,
    `| Exported symbols (incl. re-exports) | ${summary.totalExportedSymbols} |`,
    `| Local exported functions / classes | ${summary.localFunctions} functions · ${summary.classes} classes |`,
    `| Exported interfaces / type aliases / consts | ${summary.interfaces} · ${summary.typeAliases} · ${summary.constExports} |`,
    `| Nominal branded types (Brand<T, Tag>) | ${summary.brandedTypes} |`,
    `| Visual branding / palette symbols | ${summary.visualBrandingSymbols} |`,
    `| Exact exported-definition collisions | **${summary.exactDefinitionCollisions}** |`,
    `| Case-insensitive collisions | **${summary.caseInsensitiveCollisions}** |`,
    `| Same name exported from multiple modules (incl. aliases) | **${summary.exportedInMultiple}** |`,
    `| Brand tag literal collisions | **${summary.brandTagCollisions}** |`,
    `| Near-name pairs (edit distance 1–2) | ${summary.nearNamePairs} |`,
    `| Duplicated private helper groups (≥3 modules) | ${summary.duplicatedHelpers} |`,
    `| Static module-init circular import chains | **${summary.dependencyCycles}** |`,
    `| Lazy dynamic import() back-edge loops (no init deadlock; coupling smell) | **${summary.dynamicBackEdgeCycles}** |`,
    `| Proposed file moves in target layout | ${summary.proposedMoves} |`,
    '',
    '## 2. Branding & nominal brand inventory',
    '',
    '### Visual / palette branding exports',
    '',
    ...branding.visual.map((b) => `- \`${b.symbol}\` — \`${b.where}\``),
    '',
    '### Domain color palettes (`AUDIT_DOMAIN_BRANDING`)',
    '',
    '| Domain | Short tag | Accent hex | Tagline |',
    '| --- | --- | --- | --- |',
    ...Object.entries(branding.domainPalettes).map(
      ([id, p]) => `| ${id} | ${p.shortTag} | \`${p.accent}\` | ${p.tagline} |`,
    ),
    '',
    '### Nominal `Brand<T, Tag>` types',
    '',
    '| Type name | Brand tag literal | File |',
    '| --- | --- | --- |',
    ...branding.brands.map((b) => `| \`${b.typeName}\` | \`${b.brandTag}\` | \`${b.file}\` |`),
    '',
    '## 3. Naming collision & hygiene report',
    '',
  ];

  const sectionList = (title: string, items: string[], emptyMsg: string) => {
    lines.push(`### ${title}`, '');
    if (items.length === 0) lines.push(`_${emptyMsg}_`, '');
    else lines.push(...items.map((i) => `- ${i}`), '');
  };

  sectionList(
    'Exact local definition name collisions (same symbol defined in multiple modules)',
    collisions.exactDefinitions.map(
      (c) => `**\`${c.name}\`** — ${c.locations.map((l) => `\`${l}\``).join(' · ')}`,
    ),
    'No exact exported-definition collisions across non-test modules.',
  );
  sectionList(
    'Case-insensitive exported name collisions',
    collisions.caseInsensitive.map(
      (c) => `**\`${c.name}\`** — ${c.locations.map((l) => `\`${l}\``).join(' · ')}`,
    ),
    'No case-only collisions found.',
  );
  sectionList(
    'Same symbol exported from multiple modules (excluding root barrel; review barrel star-export ambiguity)',
    collisions.multiExported
      .slice(0, 60)
      .map(
        (c) =>
          `**\`${c.name}\`** (${c.locations.length}) — ${c.locations.map((l) => `\`${l}\``).join(' · ')}`,
      ),
    'None.',
  );
  sectionList(
    'Nominal brand tag literal collisions (two types sharing a Brand tag string)',
    collisions.brandTagCollisions.map((c) => `**\`${c.name}\`** — ${c.locations.join(' · ')}`),
    'All `Brand` tag literals are unique.',
  );
  sectionList(
    'Root barrel `index.ts` star-export overlaps (names exported by more than one `export *` source)',
    collisions.barrelStarOverlaps.map(
      (b) =>
        `**\`${b.name}\`** — exported by ${b.sources.map((s) => `\`${s}\``).join(' and ')} (ambiguous for \`import * as\`; explicit exports in barrel should resolve intentionally)`,
    ),
    'No overlapping names between barrel star-export sources.',
  );
  sectionList(
    'Duplicated private helper functions (same unexported helper declared in ≥3 modules — extract to shared util)',
    collisions.helperDuplications.map(
      (h) =>
        `**\`${h.helper}()\`** — duplicated in **${h.count}** modules: ${shortList(
          h.modules.map((m) => `\`${m}\``),
          10,
        )}`,
    ),
    'None above threshold.',
  );
  sectionList(
    'Near-identical exported function/class names (edit distance 1–2 — naming clarity review)',
    collisions.nearNames
      .slice(0, 40)
      .map(
        (n) =>
          `\`${n.a}\` (\`${n.whereA}\`) ↔ \`${n.b}\` (\`${n.whereB}\`) — distance ${n.distance}`,
      ),
    'None.',
  );
  sectionList(
    'Static module-initialization circular imports (non-test runtime imports, excluding dynamic import())',
    collisions.cycles.map((c) => c.modules.map((m) => `${m}`).join(' → ')),
    'No static circular local import cycles found.',
  );
  sectionList(
    'Lazy dynamic import() back-edge loops (static + dynamic graph; safe at init, still a layering smell)',
    collisions.dynamicBackEdgeCycles.map((c) => c.modules.map((m) => `${m}`).join(' → ')),
    'None.',
  );

  lines.push('## 4. Module inventory by architectural layer', '');
  for (const [layer, list] of [...layerGroups.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  )) {
    lines.push(`### \`${layer}\` (${list.length} modules)`, '');
    lines.push(
      '| Module path | Lines | Exports (f=fn, C=class, I=iface, T=type, K=const, R=reexp) | Fan-in / Fan-out | Branding symbols |',
    );
    lines.push('| --- | --- | --- | --- | --- |');
    for (const m of list.sort((a, b) => a.path.localeCompare(b.path))) {
      const counts: Record<string, number> = {};
      for (const s of m.symbols) counts[s.kind] = (counts[s.kind] ?? 0) + 1;
      const summaryStr =
        [
          counts.function ? `f:${counts.function}` : '',
          counts.class ? `C:${counts.class}` : '',
          counts.interface ? `I:${counts.interface}` : '',
          counts.type ? `T:${counts.type}` : '',
          counts.const ? `K:${counts.const}` : '',
          counts.reexport ? `R:${counts.reexport}` : '',
        ]
          .filter(Boolean)
          .join(' · ') || '—';
      const bSyms = m.brandingSymbols.length
        ? shortList(
            m.brandingSymbols.map((s) => `\`${s}\``),
            3,
          )
        : '—';
      lines.push(
        `| \`${m.path}\` | ${m.lineCount} | ${summaryStr} (total ${m.exportNames.length}) | ${m.fanIn} / ${m.fanOut} | ${bSyms} |`,
      );
    }
    lines.push('');
  }

  lines.push('## 5. Proposed target organization (non-destructive mapping plan)', '');
  lines.push(
    'Goal: reduce flat `src/audit/` crowding, separate command views (`format-*` → `src/bot/commands/view-*`), unify domain adapters/registry under `src/domains/`, group profiling & policy & lookalikes into feature folders, and place branding under one `src/branding/` roof (while splitting Telegram UI branding from domain art). File moves require updating relative imports and running `bun run verify`.',
    '',
  );
  lines.push('| Current path | Proposed path |', '| --- | --- |');
  for (const m of moves) lines.push(`| \`${m.from}\` | \`${m.to}\` |`);

  lines.push('', '## 6. Naming conventions recommended', '');
  lines.push(
    '- **Files:** kebab-case (`player-profile.ts`), with feature folders (`src/profiling/`, `src/lookalikes/`, `src/policy/`, `src/domains/`).',
    '- **Functions:** verb-first `camelCase` (`load…`, `build…`, `render…`, `resolve…`); avoid bare generic names like `run` or `handle` across layers.',
    '- **Classes / Interfaces / Type aliases:** `PascalCase` (`AuditDomainSpec`, `DomainAdapter`).',
    '- **Bot view formatters:** `format<X>Card` / `format<X>List` exported from `src/bot/commands/view-<domain>.ts` instead of unrelated same-name `formatSummary` functions.',
    '- **Nominal brands:** type `<Domain>Id` / `<Metric>Unit` and matching constructor `as<Brand>` (e.g. `ExactPValue` → `asExactPValue`) with globally unique tag strings.',
    '- **Branding symbols:** visual palettes under `DomainBranding` / `AUDIT_DOMAIN_BRANDING`; avoid overloading the word `brand` (nominal type brand vs visual brand — use `brandTag` / `NominalBrand` for type brands in docs).',
    '',
  );
  return lines.join('\n');
}

function renderHtml(data: Record<string, unknown>): string {
  const jsonPayload = JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
  const accents = Object.values(AUDIT_DOMAIN_BRANDING).map((b) => b.accent);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Codebase Module, Naming & Branding Map</title>
<style>
:root{--bg:#0c0f15;--panel:#141923;--panel2:#1b2230;--border:#252e40;--text:#edf1f8;--muted:#8b98b1;--a1:${accents[0]};--a2:${accents[1]};--a3:${accents[2]};--bad:#f87171;--warn:#fbbf24;--ok:#34d399}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:13px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
header{padding:22px 26px;border-bottom:1px solid var(--border);background:linear-gradient(120deg,rgba(34,197,94,.10),rgba(168,85,247,.08),rgba(59,130,246,.08))}
h1{margin:0 0 4px;font-size:22px}.sub{color:var(--muted);margin-bottom:16px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.kpi{background:rgba(20,25,35,.85);border:1px solid var(--border);border-radius:10px;padding:10px 12px}
.kpi b{display:block;font-size:21px}.kpi span{color:var(--muted);font-size:11px}
nav{display:flex;flex-wrap:wrap;gap:8px;padding:12px 26px;border-bottom:1px solid var(--border);position:sticky;top:0;background:var(--bg);z-index:2}
nav button{background:var(--panel);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:7px 13px;cursor:pointer}
nav button.active{background:var(--a3);color:#fff;border-color:var(--a3)}
main{padding:20px 26px;max-width:1600px;margin:0 auto}.tab{display:none}.tab.active{display:block}
.card{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin-bottom:14px}
table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:7px 9px;border-bottom:1px solid var(--border);vertical-align:top}
th{color:var(--muted);font-weight:600;position:sticky;top:54px;background:var(--panel)}code{color:#c4b5fd;font-size:11.5px}
.pill{display:inline-block;padding:1px 7px;border-radius:99px;font-size:10px;font-weight:700;background:var(--panel2);border:1px solid var(--border);margin:1px 3px 1px 0}
.pill.bad{color:var(--bad);border-color:var(--bad)}.pill.warn{color:var(--warn);border-color:var(--warn)}.pill.ok{color:var(--ok);border-color:var(--ok)}
input,select{background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:7px 10px;margin-right:8px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:14px}.scroll{overflow:auto;max-height:70vh}
</style>
</head>
<body>
<header>
<h1>Codebase Module, Naming &amp; Branding Map</h1>
<div class="sub">Generated by <code>bun run map:modules</code> · Bun ${Bun.version} native Transpiler scan · full artifact map</div>
<div class="kpis" id="kpis"></div>
</header>
<nav id="tabs">
<button data-t="overview" class="active">Overview &amp; Layers</button>
<button data-t="collisions">Collisions &amp; Hygiene</button>
<button data-t="branding">Branding &amp; Brand Types</button>
<button data-t="explorer">Module Explorer</button>
<button data-t="plan">Organization Plan</button>
</nav>
<main>
<section id="overview" class="tab active"><div class="card" id="bundleOverlay"></div><div class="grid2" id="layerCards"></div></section>
<section id="collisions" class="tab"></section>
<section id="branding" class="tab"></section>
<section id="explorer" class="tab">
<div class="card">
<input id="q" placeholder="Filter module path or symbol…" size="38">
<select id="layerSel"><option value="">All layers</option></select>
<span class="muted" id="countLabel"></span>
</div>
<div class="card scroll"><table id="modTable"><thead><tr><th>Module</th><th>Layer</th><th>Exports by kind</th><th>Key exported symbols</th><th>Fan in/out</th><th>Branding</th></tr></thead><tbody></tbody></table></div>
</section>
<section id="plan" class="tab"><div class="card"><h3>Proposed non-destructive target mapping</h3><p class="sub">Move only with import updates and full verify. Naming conventions in README / MD report.</p><div class="scroll"><table id="moveTable"><thead><tr><th>Current</th><th>Proposed target</th></tr></thead><tbody></tbody></table></div></div></section>
</main>
<script>
const DATA = ${jsonPayload};
const esc = (s) => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const S = DATA.summary;
const kpis = [
  [S.modules,'Modules ('+S.sourceModules+' src / '+S.testModules+' test)'],
  [S.totalExportedSymbols,'Exported symbols'],
  [S.localFunctions + ' / ' + S.classes,'Functions / Classes'],
  [S.brandedTypes,'Nominal Brand types'],
  [S.exactDefinitionCollisions,'Exact def collisions'],
  [S.caseInsensitiveCollisions,'Case collisions'],
  [S.duplicatedHelpers,'Duplicated helpers'],
  [S.dependencyCycles,'Import cycles'],
];
document.getElementById('kpis').innerHTML = kpis.map(([v,l]) => '<div class="kpi"><b>'+esc(v)+'</b><span>'+esc(l)+'</span></div>').join('');
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#tabs button').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); document.getElementById(b.dataset.t).classList.add('active');
});
const bw = DATA.modules.filter(m => (m.bundledBytes || 0) > 0).sort((a,b) => b.bundledBytes - a.bundledBytes).slice(0, 20);
const maxB = bw.length ? bw[0].bundledBytes : 1;
document.getElementById('bundleOverlay').innerHTML = '<h3>Bundle byte-weight overlay (executable JS: entry-point / chunk)</h3><p class="sub">Sum of bytesInOutput across bot-cli, audit-cli, audit-tools-cli — highlights heavy modules</p>' + bw.map(m => { const w = Math.max(1, Math.round(m.bundledBytes / maxB * 100)); return '<div style="margin:6px 0"><code>'+esc(m.path)+'</code> <b>'+m.bundledBytes.toLocaleString()+' B</b><div style="height:5px;background:#22c55e;width:'+w+'%;max-width:100%;border-radius:4px"></div></div>'; }).join('');
document.getElementById('bundleOverlay').innerHTML += '<div>' + Object.entries(DATA.bundleOverlay.kindSummary || {}).map(function(e){ return '<span class="pill">'+e[0]+': '+e[1].count+' files</span>'; }).join('') + '</div>';
if (DATA.bundleOverlay.metafileEdgeSummary) { const ms = DATA.bundleOverlay.metafileEdgeSummary; document.getElementById('bundleOverlay').innerHTML += '<p class="sub">Bundler metafile local edges (resolves import.meta.glob expansions): <b>'+ms.staticCount+'</b> static import / <b>'+ms.dynamicCount+'</b> dynamic-import · edges beyond source Transpiler.scan: <b>'+ms.bundlerOnlyCount+'</b></p>' + ms.bundlerOnlySample.map(function(e){ return '<div><code>'+esc(e.fromId)+'</code> → <code>'+esc(e.toId)+'</code> <span class="pill">'+e.kind+'</span></div>'; }).join(''); }
const layers = {};
for (const m of DATA.modules) { (layers[m.layer] = layers[m.layer] || []).push(m); }
document.getElementById('layerCards').innerHTML = Object.entries(layers).sort().map(([l, list]) =>
  '<div class="card"><h3>'+esc(l)+' <span class="pill">'+list.length+' modules</span></h3>' +
  '<table><thead><tr><th>Module</th><th>Exports</th><th>Fan in/out</th></tr></thead><tbody>' +
  list.sort((a,b)=>a.path.localeCompare(b.path)).map(m => '<tr><td><code>'+esc(m.path)+'</code></td><td>'+m.exportNames.length+'</td><td>'+m.fanIn+' / '+m.fanOut+'</td></tr>').join('') +
  '</tbody></table></div>'
).join('');

const col = DATA.collisions;
const block = (title, rows, emptyMsg) => '<div class="card"><h3>'+esc(title)+' <span class="pill '+(rows.length?'warn':'ok')+'">'+rows.length+'</span></h3>' + (rows.length ? rows.join('') : '<p class="muted">'+esc(emptyMsg)+'</p>') + '</div>';
document.getElementById('collisions').innerHTML =
  block('Exact exported-definition collisions', col.exactDefinitions.map(c => '<div><code><b>'+esc(c.name)+'</b></code> — '+c.locations.map(l => '<span class="pill">'+esc(l)+'</span>').join(' ')+'</div>'), 'None found') +
  block('Case-insensitive collisions', col.caseInsensitive.map(c => '<div><b>'+esc(c.name)+'</b>: '+c.locations.map(l => '<code>'+esc(l)+'</code>').join(', ')+'</div>'), 'None') +
  block('Barrel star-export overlaps', col.barrelStarOverlaps.map(c => '<div><code>'+esc(c.name)+'</code> from '+c.sources.map(s => '<code>'+esc(s)+'</code>').join(' & ')+'</div>'), 'No star-export overlaps') +
  block('Brand tag literal collisions', col.brandTagCollisions.map(c => '<div><b>'+esc(c.name)+'</b>: '+esc(c.locations.join(', '))+'</div>'), 'All Brand tags unique') +
  block('Duplicated private helpers (≥3 modules)', col.helperDuplications.map(h => '<div><code>'+esc(h.helper)+'()</code> in <b>'+h.count+'</b> modules: '+h.modules.slice(0,12).map(m => '<code>'+esc(m)+'</code>').join(', ')+'</div>'), 'None') +
  block('Near-name pairs (distance 1–2)', col.nearNames.slice(0,50).map(n => '<div><code>'+esc(n.a)+'</code> ('+esc(n.whereA)+') ↔ <code>'+esc(n.b)+'</code> ('+esc(n.whereB)+') · d='+n.distance+'</div>'), 'None') +
  block('Circular import chains', col.cycles.map(c => '<div>'+c.modules.map(m => '<code>'+esc(m)+'</code>').join(' → ')+'</div>'), 'No local cycles'); +
  block('Lazy dynamic import() back-edge loops', col.dynamicBackEdgeCycles.map(c => '<div>'+c.modules.map(m => '<code>'+esc(m)+'</code>').join(' → ')+'</div>'), 'None')

const B = DATA.branding;
document.getElementById('branding').innerHTML =
  '<div class="card"><h3>Domain palettes (AUDIT_DOMAIN_BRANDING)</h3><table><thead><tr><th>Domain</th><th>Tag</th><th>Accent</th><th>Swatch</th><th>Tagline</th></tr></thead><tbody>' +
  Object.entries(B.domainPalettes).map(([id,p]) => '<tr><td>'+esc(id)+'</td><td>'+esc(p.shortTag)+'</td><td><code>'+esc(p.accent)+'</code></td><td><span style="display:inline-block;width:42px;height:16px;border-radius:4px;background:'+esc(p.accent)+'"></span></td><td>'+esc(p.tagline)+'</td></tr>').join('') + '</tbody></table></div>' +
  '<div class="card"><h3>Nominal Brand&lt;T, Tag&gt; types</h3><table><thead><tr><th>Type</th><th>Tag literal</th><th>File</th></tr></thead><tbody>' +
  B.brands.map(b => '<tr><td><code>'+esc(b.typeName)+'</code></td><td><code>'+esc(b.brandTag)+'</code></td><td><code>'+esc(b.file)+'</code></td></tr>').join('') + '</tbody></table></div>' +
  '<div class="card"><h3>Visual / palette symbols</h3>' + B.visual.map(v => '<span class="pill">'+esc(v.symbol)+' <small>'+esc(v.where)+'</small></span>').join('') + '</div>';

const layerSel = document.getElementById('layerSel');
Object.keys(layers).sort().forEach(l => { const o = document.createElement('option'); o.value=l; o.textContent=l; layerSel.appendChild(o); });
function renderMods() {
  const q = document.getElementById('q').value.toLowerCase();
  const lyr = layerSel.value;
  const filtered = DATA.modules.filter(m => (!lyr || m.layer === lyr) && (!q || m.path.toLowerCase().includes(q) || m.exportNames.some(n => n.toLowerCase().includes(q))));
  document.getElementById('countLabel').textContent = filtered.length + ' modules';
  document.querySelector('#modTable tbody').innerHTML = filtered.map(m => {
    const c = {}; for (const s of m.symbols) c[s.kind] = (c[s.kind]||0)+1;
    const parts = Object.entries(c).map(([k,v]) => '<span class="pill">'+esc(k)+':'+v+'</span>').join('');
    return '<tr><td><code>'+esc(m.path)+'</code>'+(m.bundledBytes ? ' <span class="pill">'+Math.round(m.bundledBytes/1024)+'KB</span>' : '')+'</td><td>'+esc(m.layer)+'</td><td>'+parts+'</td><td><code>'+esc(m.exportNames.slice(0,12).join(', '))+(m.exportNames.length>12?' …':'')+'</code></td><td>'+m.fanIn+' / '+m.fanOut+'</td><td>'+m.brandingSymbols.map(s => '<span class="pill ok">'+esc(s)+'</span>').join('')+'</td></tr>';
  }).join('');
}
document.getElementById('q').oninput = renderMods; layerSel.onchange = renderMods; renderMods();
document.querySelector('#moveTable tbody').innerHTML = DATA.proposedMoves.filter(m => m.from !== m.to).map(m => '<tr><td><code>'+esc(m.from)+'</code></td><td><code>'+esc(m.to)+'</code></td></tr>').join('');
</script>
</body>
</html>`;
}

export type ModuleMapFiles = Record<
  'module-map.json' | 'module-map.md' | 'module-map.html' | 'manifest.json',
  Uint8Array
>;

export interface MetafileLocalEdge {
  fromId: string;
  toId: string;
  kind: 'static' | 'dynamic';
}

/**
 * Extracts bundler-resolved local dependency edges from `Bun.build({ metafile: true })` inputs.
 * Unlike source-only `Transpiler.scan()`, these include edges expanded from `import.meta.glob(...)`:
 * `eager: true` expansions appear as `import-statement` and `eager: false` as `dynamic-import` edges.
 */
export function collectMetafileLocalEdges(
  inputs: Bun.BuildMetafile['inputs'],
  rootDir: string,
  knownIds: ReadonlySet<string>,
  cwd: string = process.cwd(),
): MetafileLocalEdge[] {
  const rootAbs = resolve(rootDir);
  const idByAbsTs = new Map<string, string>();
  for (const id of knownIds) {
    idByAbsTs.set(toPosix(resolve(rootAbs, id + '.ts')), id);
  }
  const toLocalId = (p: string): string | null => idByAbsTs.get(toPosix(resolve(cwd, p))) ?? null;

  const seen = new Set<string>();
  const out: MetafileLocalEdge[] = [];
  for (const [fromPath, entry] of Object.entries(inputs)) {
    const fromId = toLocalId(fromPath);
    if (!fromId) continue;
    for (const imp of entry.imports) {
      if (imp.external) continue;
      const edgeKind: 'static' | 'dynamic' | null =
        imp.kind === 'dynamic-import'
          ? 'dynamic'
          : imp.kind === 'import-statement' ||
              imp.kind === 'require-call' ||
              imp.kind === 'require-resolve'
            ? 'static'
            : null;
      if (!edgeKind) continue;
      const toId = toLocalId(imp.path);
      if (!toId || toId === fromId) continue;
      const dedupeKey = `${fromId}|${edgeKind}|${toId}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({ fromId, toId, kind: edgeKind });
    }
  }
  return out.sort(
    (a, b) =>
      a.fromId.localeCompare(b.fromId) ||
      a.kind.localeCompare(b.kind) ||
      a.toId.localeCompare(b.toId),
  );
}

export type ArtifactKind = Bun.BuildArtifact['kind'];
export type ArtifactKindSummary = Partial<Record<ArtifactKind, { count: number; bytes: number }>>;

export function isExecutableJsArtifact(kind: ArtifactKind): boolean {
  return kind === 'entry-point' || kind === 'chunk';
}

export function summarizeArtifactKinds(
  items: ReadonlyArray<{ kind: ArtifactKind; bytes: number }>,
): ArtifactKindSummary {
  const out: ArtifactKindSummary = {};
  for (const item of items) {
    const entry = out[item.kind] ?? { count: 0, bytes: 0 };
    entry.count += 1;
    entry.bytes += item.bytes;
    out[item.kind] = entry;
  }
  return out;
}

export async function generateModuleMap(
  rootDir: string,
  options: { write?: boolean } = {},
): Promise<{ modules: ModuleRecord[]; summary: MapSummary; files: ModuleMapFiles }> {
  const transpiler = new Bun.Transpiler({ target: 'bun', trimUnusedImports: false, loader: 'ts' });
  const files = [...new Bun.Glob('**/*.ts').scanSync({ cwd: rootDir, onlyFiles: true })]
    .map(toPosix)
    .filter(
      (f) => !f.startsWith('node_modules/') && !f.startsWith('dist/') && !f.startsWith('coverage/'),
    )
    .sort();

  const knownIds = new Set(files.map((f) => (f.endsWith('.ts') ? f.slice(0, -3) : f)));
  const rawRecords: ModuleRecord[] = [];
  const privateHelpers = new Map<string, Set<string>>();
  const brandTypes: Array<{ typeName: string; brandTag: string; file: string }> = [];
  const brandTagLocs = new Map<string, Set<string>>();
  const starMap = new Map<string, string[]>();

  for (const f of files) {
    const abs = join(rootDir, f);
    const code = await Bun.file(abs).text();
    const scan = transpiler.scan(code);
    const id = f.endsWith('.ts') ? f.slice(0, -3) : f;
    const { area, layer } = layerForPath(f);
    const typeOnlyNames = f.endsWith('.test.ts') ? [] : extractTypeOnlyExportNames(code);
    const allExports = [...new Set([...scan.exports, ...typeOnlyNames])].sort();
    const symbols = classifyModuleSymbols(code, allExports);

    const starReExports: string[] = [];
    for (const m of code.matchAll(/export\s*\*\s*from\s*['"]([^'"]+)['"]/g)) {
      starReExports.push(m[1]!);
    }
    starMap.set(id, starReExports);

    const classified = classifyImports(scan.imports, f, knownIds);

    // Private top-level helpers (unexported functions) for duplication analysis
    for (const m of code.matchAll(/(?:^|\n)\s{0,2}function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
      const fnName = m[1]!;
      if (!allExports.includes(fnName) && !f.endsWith('.test.ts')) {
        const set = privateHelpers.get(fnName) ?? new Set<string>();
        set.add(id);
        privateHelpers.set(fnName, set);
      }
    }

    for (const s of symbols) {
      if (s.brandedTag) {
        brandTypes.push({ typeName: s.name, brandTag: s.brandedTag, file: f });
        const set = brandTagLocs.get(s.brandedTag) ?? new Set<string>();
        set.add(s.name + ' @ ' + f);
        brandTagLocs.set(s.brandedTag, set);
      }
    }

    const brandingSymbols = symbols
      .filter(
        (s) => /brand|accent|palette|color|art|icon/i.test(s.name) && !/brandTag/i.test(s.name),
      )
      .map((s) => s.name);

    rawRecords.push({
      id,
      path: f,
      area,
      layer,
      lineCount: code.split('\n').length,
      isTest: f.endsWith('.test.ts') || f.startsWith('src/test-support/'),
      exportNames: allExports,
      symbols,
      starReExports,
      localImports: classified.localImports,
      dynamicLocalImports: classified.dynamicLocalImports,
      externalImports: classified.externalImports,
      fanIn: 0,
      fanOut: classified.localImports.length,
      brandingSymbols: brandingSymbols.sort(),
    });
  }

  // Fan-in from localImports
  const fanInMap = new Map<string, number>();
  for (const r of rawRecords)
    for (const dep of r.localImports) fanInMap.set(dep, (fanInMap.get(dep) ?? 0) + 1);
  for (const r of rawRecords) r.fanIn = fanInMap.get(r.id) ?? 0;

  // Bun.build metafile byte weights (in-memory only, never writes dist bundles).
  const buildRes = await Bun.build({
    entrypoints: ['bot-cli.ts', 'audit-cli.ts', 'audit-tools-cli.ts'].map((e) => join(rootDir, e)),
    target: 'bun',
    metafile: true,
  });
  const byteMap = new Map<string, number>();
  const rootPosix = toPosix(rootDir).replace(/\/$/, '');
  const mf = buildRes.metafile;
  const kindSummary: ArtifactKindSummary = {};
  const jsOutputs = buildRes.outputs.filter((a) => isExecutableJsArtifact(a.kind));
  if (mf) {
    for (const a of buildRes.outputs) {
      const mOut = mf.outputs[a.path];
      const b = mOut ? Number(mOut.bytes) : 0;
      const prev = kindSummary[a.kind] ?? { count: 0, bytes: 0 };
      prev.count += 1;
      prev.bytes += b;
      kindSummary[a.kind] = prev;
    }
    for (const out of jsOutputs.map((a) => mf.outputs[a.path]).filter((x) => x !== undefined)) {
      for (const [inp, info] of Object.entries(out.inputs)) {
        let ip = toPosix(inp);
        if (ip.startsWith(rootPosix + '/')) ip = ip.slice(rootPosix.length + 1);
        if (!ip.endsWith('.ts') || ip.includes('node_modules/')) continue;
        const id = ip.slice(0, -3);
        byteMap.set(id, (byteMap.get(id) ?? 0) + Number(info.bytesInOutput ?? 0));
      }
    }
  }
  for (const r of rawRecords) r.bundledBytes = byteMap.get(r.id) ?? 0;

  // Metafile-resolved local edges (captures bundler-expanded import.meta.glob edges Transpiler.scan misses).
  const metafileEdges = mf ? collectMetafileLocalEdges(mf.inputs, rootDir, knownIds) : [];
  const mfStaticByFrom = new Map<string, Set<string>>();
  const mfDynamicByFrom = new Map<string, Set<string>>();
  for (const e of metafileEdges) {
    const map = e.kind === 'static' ? mfStaticByFrom : mfDynamicByFrom;
    const set = map.get(e.fromId) ?? new Set<string>();
    set.add(e.toId);
    map.set(e.fromId, set);
  }
  const recById = new Map(rawRecords.map((r) => [r.id, r]));
  for (const r of rawRecords) {
    r.metafileStaticDeps = [...(mfStaticByFrom.get(r.id) ?? [])].sort();
    r.metafileDynamicDeps = [...(mfDynamicByFrom.get(r.id) ?? [])].sort();
  }
  const bundlerOnlyEdges = metafileEdges.filter((e) => {
    const r = recById.get(e.fromId);
    if (!r) return false;
    if (e.kind === 'static') return !r.localImports.includes(e.toId);
    return !r.localImports.includes(e.toId) && !(r.dynamicLocalImports ?? []).includes(e.toId);
  });
  const metafileEdgeSummary = {
    staticCount: metafileEdges.filter((e) => e.kind === 'static').length,
    dynamicCount: metafileEdges.filter((e) => e.kind === 'dynamic').length,
    bundlerOnlyCount: bundlerOnlyEdges.length,
    bundlerOnlySample: bundlerOnlyEdges.slice(0, 30),
  };
  const nonTest = rawRecords.filter((r) => !r.isTest);

  const exactDefinitions = findExactDefinitionCollisions(rawRecords);
  const caseInsensitive = findCaseInsensitiveCollisions(rawRecords);

  const multiByName = new Map<string, Set<string>>();
  for (const m of nonTest) {
    for (const n of m.exportNames) {
      const set = multiByName.get(n) ?? new Set<string>();
      set.add(m.id);
      multiByName.set(n, set);
    }
  }
  const multiExported: CollisionGroup[] = [...multiByName.entries()]
    .filter(([, s]) => s.size > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, s]) => ({ name, kind: 'exported-in-multiple', locations: [...s].sort() }));

  const brandTagCollisions: CollisionGroup[] = [...brandTagLocs.entries()]
    .filter(([, s]) => s.size > 1)
    .map(([name, s]) => ({ name, kind: 'brand-tag', locations: [...s].sort() }));

  // Barrel star-export overlaps on root index.ts
  const starSources = (starMap.get('index') ?? []).map((spec) => {
    const resolved = resolveLocalImport('index.ts', spec, knownIds);
    return resolved ?? spec;
  });
  const starOverlapMap = new Map<string, Set<string>>();
  for (const src of starSources) {
    const recMod = rawRecords.find((r) => r.id === src);
    for (const n of recMod?.exportNames ?? []) {
      const set = starOverlapMap.get(n) ?? new Set<string>();
      set.add(src);
      starOverlapMap.set(n, set);
    }
  }
  const barrelStarOverlaps = [...starOverlapMap.entries()]
    .filter(([, s]) => s.size > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, s]) => ({ name, sources: [...s].sort() }));

  const helperDuplications: HelperDuplication[] = [...privateHelpers.entries()]
    .filter(([, s]) => s.size >= 3)
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .map(([helper, s]) => ({ helper, count: s.size, modules: [...s].sort() }));

  const nearNames = findNearNamePairs(rawRecords);
  const cycles = findCycles(rawRecords, false);
  const dynamicBackEdgeCycles = findCycles(rawRecords, true);

  const visual = nonTest
    .flatMap((m) =>
      m.symbols
        .filter((s) =>
          /^(AUDIT_DOMAIN_BRANDING|getDomainBranding|resolveDomainBranding|DomainBranding|ResolvedDomainBranding|renderDomainBadgeImage|renderAppIconImage|ansiPaint|rgbChannels|BOT_BRAND|isHexColor)$/.test(
            s.name,
          ),
        )
        .map((s) => ({ symbol: s.name, where: m.path })),
    )
    .sort((a, b) => a.symbol.localeCompare(b.symbol));

  const domainPalettes = Object.fromEntries(
    Object.entries(AUDIT_DOMAIN_BRANDING).map(([id, b]) => [
      id,
      { accent: b.accent, shortTag: b.shortTag, tagline: b.tagline },
    ]),
  );

  const proposedMoves = nonTest.map((m) => ({ from: m.path, to: proposedTargetFor(m.path) }));

  const countKind = (k: string) =>
    nonTest.reduce((s, m) => s + m.symbols.filter((x) => x.kind === k).length, 0);
  const summary: MapSummary = {
    modules: rawRecords.length,
    sourceModules: nonTest.length,
    testModules: rawRecords.length - nonTest.length,
    totalExportedSymbols: nonTest.reduce((s, m) => s + m.exportNames.length, 0),
    localFunctions: countKind('function'),
    classes: countKind('class'),
    interfaces: countKind('interface'),
    typeAliases: countKind('type'),
    constExports: countKind('const'),
    brandedTypes: brandTypes.length,
    visualBrandingSymbols: visual.length,
    exactDefinitionCollisions: exactDefinitions.length,
    caseInsensitiveCollisions: caseInsensitive.length,
    exportedInMultiple: multiExported.length,
    brandTagCollisions: brandTagCollisions.length,
    nearNamePairs: nearNames.length,
    duplicatedHelpers: helperDuplications.length,
    dependencyCycles: cycles.length,
    dynamicBackEdgeCycles: dynamicBackEdgeCycles.length,
    proposedMoves: proposedMoves.filter((m) => m.from !== m.to).length,
  };

  const bunLockSha256 = sha256Hex(await Bun.file(join(rootDir, 'bun.lock')).bytes());
  const data: Record<string, unknown> = {
    provenance: { runtime: { bun: Bun.version, revision: Bun.revision }, bunLockSha256 },
    bundleOverlay: { executableKinds: ['entry-point', 'chunk'], kindSummary, metafileEdgeSummary },
    bunVersion: Bun.version,
    summary,
    branding: {
      visual,
      domainPalettes,
      brands: brandTypes.sort((a, b) => a.typeName.localeCompare(b.typeName)),
    },
    collisions: {
      exactDefinitions,
      caseInsensitive,
      multiExported,
      brandTagCollisions,
      nearNames,
      helperDuplications,
      cycles,
      dynamicBackEdgeCycles,
      barrelStarOverlaps,
    },
    modules: rawRecords,
    proposedMoves,
  };

  const outDir = join(rootDir, 'docs', 'architecture');
  const enc = (t: string) => new TextEncoder().encode(t);
  const jsonBytes = enc(JSON.stringify(data, null, 2) + '\n');
  const mdBytes = enc(renderMarkdown(data));
  const htmlBytes = enc(renderHtml(data));
  const manifest = buildDeterministicManifest({
    bunLockSha256,
    artifacts: {
      'module-map.json': jsonBytes,
      'module-map.md': mdBytes,
      'module-map.html': htmlBytes,
    },
  });
  const artifactFiles: ModuleMapFiles = {
    'module-map.json': jsonBytes,
    'module-map.md': mdBytes,
    'module-map.html': htmlBytes,
    'manifest.json': enc(JSON.stringify(manifest, null, 2) + '\n'),
  };

  if (options.write !== false) {
    await mkdir(outDir, { recursive: true });
    for (const [name, bytes] of Object.entries(artifactFiles)) {
      await Bun.write(join(outDir, name), new Response(new Uint8Array(bytes)));
    }
  }
  return { modules: rawRecords, summary, files: artifactFiles };
}

export interface CheckSummary {
  moduleCount: number;
  caseInsensitiveCollisions: number;
  dependencyCycles: number;
}

export interface CheckDecision {
  exitCode: 0 | 1;
  stale: boolean;
  failures: string[];
}

export function decideCheckExit(summary: CheckSummary, stale: boolean): CheckDecision {
  const failures: string[] = [];
  if (stale) {
    failures.push('module map is stale — run `bun run map:modules`');
  }
  if (summary.dependencyCycles > 0) {
    failures.push(`dependency cycles: ${summary.dependencyCycles}`);
  }
  if (summary.caseInsensitiveCollisions > 0) {
    failures.push(`case-insensitive collisions: ${summary.caseInsensitiveCollisions}`);
  }
  return { exitCode: failures.length > 0 ? 1 : 0, stale, failures };
}

export function formatCheckSummary(d: CheckDecision, s: CheckSummary): string {
  const ok = d.exitCode === 0;
  const parts = [
    `${s.moduleCount} modules`,
    `${s.dependencyCycles} cycles`,
    `${s.caseInsensitiveCollisions} collisions`,
    d.stale ? 'stale' : 'fresh',
  ];
  return `${ok ? '✓' : '✗'} map:check — ${parts.join(', ')}`;
}

export function evaluateModuleMapInvariants(
  summary: Pick<MapSummary, 'caseInsensitiveCollisions' | 'dependencyCycles'>,
): { ok: boolean; violations: string[] } {
  const violations: string[] = [];
  if (summary.caseInsensitiveCollisions > 0) {
    violations.push(`caseInsensitiveCollisions=${summary.caseInsensitiveCollisions} (expected 0)`);
  }
  if (summary.dependencyCycles > 0) {
    violations.push(`dependencyCycles=${summary.dependencyCycles} (expected 0)`);
  }
  return { ok: violations.length === 0, violations };
}

export async function checkModuleMapDrift(
  rootDir: string,
): Promise<{ ok: boolean; diverging: string[]; summary: MapSummary; files: ModuleMapFiles }> {
  const { files, summary } = await generateModuleMap(rootDir, { write: false });
  const dir = join(rootDir, 'docs', 'architecture');
  const diverging: string[] = [];
  for (const [name, expectedBytes] of Object.entries(files)) {
    const p = join(dir, name);
    if (!(await Bun.file(p).exists())) {
      diverging.push(name + ' (missing on disk)');
      continue;
    }
    const diskHash = sha256Hex(await Bun.file(p).bytes());
    const memHash = sha256Hex(expectedBytes);
    if (diskHash !== memHash) diverging.push(name);
  }
  return { ok: diverging.length === 0, diverging, summary, files };
}

if (import.meta.main) {
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      process.exitCode = sig === 'SIGINT' ? 130 : 143;
    });
  }
  const rootDir = resolve(import.meta.dirname, '..');
  const args = process.argv.slice(2);
  const unknownArg = args.find((arg) => arg !== '--check' && arg !== '--json');
  if (unknownArg !== undefined) {
    console.error(`error: unknown argument: ${unknownArg}`);
    process.exitCode = 2;
  } else {
    try {
      const checkMode = args.includes('--check');
      const jsonMode = args.includes('--json');
      if (checkMode) {
        const drift = await checkModuleMapDrift(rootDir);
        const checkSummary: CheckSummary = {
          moduleCount: drift.summary.modules,
          caseInsensitiveCollisions: drift.summary.caseInsensitiveCollisions,
          dependencyCycles: drift.summary.dependencyCycles,
        };
        const decision = decideCheckExit(checkSummary, !drift.ok);
        if (jsonMode) {
          console.log(
            JSON.stringify({
              exitCode: decision.exitCode,
              stale: decision.stale,
              cycles: checkSummary.dependencyCycles,
              collisions: checkSummary.caseInsensitiveCollisions,
              diverging: drift.diverging,
              failures: decision.failures,
              summary: checkSummary,
            }),
          );
        } else {
          console.log(formatCheckSummary(decision, checkSummary));
          if (!drift.ok) {
            for (const item of drift.diverging) {
              const name = item.replace(/ \(missing on disk\)$/, '') as keyof ModuleMapFiles;
              const expectedBytes = drift.files[name];
              if (!expectedBytes) continue;
              const diskPath = join(
                rootDir,
                'docs',
                'architecture',
                item.replace(/ \(missing on disk\)$/, ''),
              );
              const onDisk = (await Bun.file(diskPath).exists())
                ? await Bun.file(diskPath).text()
                : '';
              console.error(
                summarizeTextDrift(item, onDisk, new TextDecoder().decode(expectedBytes), 16),
              );
            }
          }
          for (const f of decision.failures) {
            console.error(`error: ${f}`);
          }
        }
        process.exitCode = decision.exitCode;
      } else {
        const { summary } = await generateModuleMap(rootDir);
        if (jsonMode) {
          console.log(JSON.stringify(summary));
        } else {
          console.log('Module map + manifest written to docs/architecture/');
          console.log(JSON.stringify(summary, null, 2));
        }
      }
    } catch (error) {
      console.error('error: ' + (error instanceof Error ? error.message : String(error)));
      process.exitCode = 2;
    }
  }
}
