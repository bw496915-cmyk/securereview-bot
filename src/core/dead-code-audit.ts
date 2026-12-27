/**
 * Zero-dependency native dead-code auditor for TypeScript / Bun repositories.
 *
 * Combines:
 * 1. `Bun.Transpiler.scan()` runtime imports/exports
 * 2. Comment-stripped TypeScript syntax scanning for `import type`,
 *    inline type specifiers, `export type` / `export interface` / `export enum`,
 *    re-exports (`export { ... } from`, `export * from`, `export * as ns from`),
 *    and dynamic `import('...')` — keeping re-exports separate from direct imports
 * 3. Fixed-point symbol-level barrel propagation (exposes barrel-masked dead modules/exports)
 * 4. 4-way export classification: `dead-export`, `unused-reexport`, `over-exported`, `test-only-export`
 * 5. Bun `.html` entrypoint tracing (`<script src="...">`)
 * 6. `package.json` unused dependency audit
 * 7. Optional `bun check --no-script --noUnusedLocals --noUnusedParameters` pass
 *
 * Strictly offline and read-only: never modifies source files, touches secrets/data,
 * or makes network calls.
 */
import { readdir } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve } from 'node:path';

export type DeadCodeSeverity = 'error' | 'warning' | 'info';

export type DeadCodeKind =
  | 'unreachable-file'
  | 'test-only-file'
  | 'orphan-script'
  | 'dead-export'
  | 'unused-reexport'
  | 'over-exported'
  | 'test-only-export'
  | 'unused-local'
  | 'unused-dependency';

export interface DeadCodeFinding {
  severity: DeadCodeSeverity;
  kind: DeadCodeKind;
  file: string;
  line?: number;
  symbol?: string;
  message: string;
}

export interface DeadCodeAuditOptions {
  rootDir?: string;
  includeTsc?: boolean;
  includeTestOnly?: boolean;
  includeOverExported?: boolean;
  extraEntrypoints?: readonly string[];
  ignorePatterns?: readonly string[];
  tscRunner?: (rootDir: string) => TscUnusedCheckResult;
}

export interface TscUnusedCheckResult {
  ran: boolean;
  exitCode: number;
  findings: DeadCodeFinding[];
  error?: string;
}

export interface DeadCodeAuditSummary {
  errors: number;
  warnings: number;
  info: number;
  unreachableFiles: number;
  testOnlyFiles: number;
  orphanScripts: number;
  deadExports: number;
  deadRuntimeExports: number;
  deadTypeExports: number;
  unusedReexports: number;
  overExported: number;
  testOnlyExports: number;
  unusedLocals: number;
  unusedDependencies: number;
}

export interface DeadCodeAuditReport {
  rootDir: string;
  scannedFiles: number;
  sourceFiles: number;
  testFiles: number;
  entrypoints: string[];
  summary: DeadCodeAuditSummary;
  tsc: {
    ran: boolean;
    findings: number;
    error?: string;
  };
  findings: DeadCodeFinding[];
}

export interface ParsedImportEntry {
  specifier: string;
  importedNames: string[];
  hasNamespaceOrStar: boolean;
  hasDefault: boolean;
  isSideEffectOnly: boolean;
  isTypeOnly: boolean;
}

export interface ParsedExportEntry {
  name: string;
  kind: 'function' | 'class' | 'const' | 'interface' | 'type' | 'enum' | 'reexport' | 'default';
  isTypeOnly: boolean;
  line: number;
}

export interface ParsedReExportEntry {
  specifier: string;
  names: '*' | Array<{ imported: string; exported: string }>;
  namespaceAlias?: string;
  isTypeOnly: boolean;
  line: number;
}

export interface ParsedModuleGraphInfo {
  imports: ParsedImportEntry[];
  exports: ParsedExportEntry[];
  reExports: ParsedReExportEntry[];
}

const DEFAULT_EXCLUDE_PREFIXES = [
  'node_modules/',
  'dist/',
  '.git/',
  'docs/',
  'reports/',
  'data/',
  'coverage/',
];

const FIXTURE_DIR_RE = /(?:^|\/)(?:__glob_fixtures__|__fixtures__)(?:\/|$)/;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SCRIPT_PATH_TOKEN_RE = /(?:\.\/)?([A-Za-z0-9_./-]+\.(?:[cm]?[jt]sx?))/g;
const HTML_SCRIPT_SRC_RE = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const TSC_UNUSED_RE = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS6133|TS6192|TS6196):\s+(.+)$/;

const SEVERITY_RANK: Record<DeadCodeSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isIdentCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 36 // $
  );
}

function isPkgLeftCharCode(code: number): boolean {
  return isIdentCharCode(code) || code === 45 || code === 47; // - or /
}

function isPkgRightCharCode(code: number): boolean {
  return isIdentCharCode(code) || code === 45; // -
}

function containsPackageToken(text: string, dep: string): boolean {
  if (!dep) return false;
  let from = 0;
  for (;;) {
    const idx = text.indexOf(dep, from);
    if (idx < 0) return false;
    const leftOk = idx === 0 || !isPkgLeftCharCode(text.charCodeAt(idx - 1));
    const end = idx + dep.length;
    const rightOk = end >= text.length || !isPkgRightCharCode(text.charCodeAt(end));
    if (leftOk && rightOk) return true;
    from = idx + 1;
  }
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  const end = Math.min(index, text.length);
  for (let i = 0; i < end; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function exportKeywordLine(text: string, match: RegExpMatchArray): number {
  const base = match.index ?? 0;
  const kwOffset = match[0].indexOf('export');
  return lineNumberAt(text, base + (kwOffset >= 0 ? kwOffset : 0));
}

function normalizePackageRoot(specifier: string): string | null {
  const trimmed = specifier.trim();
  if (
    !trimmed ||
    trimmed.startsWith('.') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('node:') ||
    trimmed.startsWith('bun:') ||
    trimmed === 'bun'
  ) {
    return null;
  }
  if (trimmed.startsWith('@')) {
    const parts = trimmed.split('/');
    return parts.length >= 2 && parts[0] && parts[1] ? `${parts[0]}/${parts[1]}` : null;
  }
  const slash = trimmed.indexOf('/');
  return slash >= 0 ? trimmed.slice(0, slash) : trimmed;
}

/**
 * Strips `//` line comments and `/* ... *\/` block comments while preserving string literals,
 * template literals, and newline positions so line numbers stay accurate.
 */
export function stripCommentsPreservingStrings(code: string): string {
  let out = '';
  const len = code.length;
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';

  while (i < len) {
    const ch = code[i]!;
    const next = i + 1 < len ? code[i + 1]! : '';

    if (state === 'line') {
      if (ch === '\n') {
        out += '\n';
        state = 'code';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }

    if (state === 'block') {
      if (ch === '*' && next === '/') {
        out += '  ';
        i += 2;
        state = 'code';
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    if (state === 'single' || state === 'double' || state === 'template') {
      const quote = state === 'single' ? "'" : state === 'double' ? '"' : '`';
      if (ch === '\\' && i + 1 < len) {
        out += ch + next;
        i += 2;
        continue;
      }
      out += ch;
      if (ch === quote) state = 'code';
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      state = 'line';
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      state = 'block';
      continue;
    }
    if (ch === "'") {
      out += ch;
      state = 'single';
      i += 1;
      continue;
    }
    if (ch === '"') {
      out += ch;
      state = 'double';
      i += 1;
      continue;
    }
    if (ch === '`') {
      out += ch;
      state = 'template';
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function parseNamedClause(
  clause: string,
): Array<{ imported: string; exported: string; isType: boolean }> {
  const entries: Array<{ imported: string; exported: string; isType: boolean }> = [];
  for (const rawPart of clause.split(',')) {
    let part = rawPart.trim();
    if (!part) continue;
    let isType = false;
    if (part.startsWith('type ')) {
      isType = true;
      part = part.slice(5).trim();
    }
    const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
    if (asMatch?.[1] && asMatch[2]) {
      entries.push({ imported: asMatch[1], exported: asMatch[2], isType });
    } else if (/^[A-Za-z_$][\w$]*$/.test(part)) {
      entries.push({ imported: part, exported: part, isType });
    }
  }
  return entries;
}

function inferLoader(filePath: string): 'ts' | 'tsx' | 'js' | 'jsx' {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.tsx') return 'tsx';
  if (ext === '.jsx') return 'jsx';
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'js';
  return 'ts';
}

function addOrMergeImport(map: Map<string, ParsedImportEntry>, entry: ParsedImportEntry): void {
  const existing = map.get(entry.specifier);
  if (!existing) {
    map.set(entry.specifier, {
      specifier: entry.specifier,
      importedNames: [...new Set(entry.importedNames)].sort(compareStrings),
      hasNamespaceOrStar: entry.hasNamespaceOrStar,
      hasDefault: entry.hasDefault,
      isSideEffectOnly: entry.isSideEffectOnly,
      isTypeOnly: entry.isTypeOnly,
    });
    return;
  }
  const mergedNames = new Set([...existing.importedNames, ...entry.importedNames]);
  existing.importedNames = [...mergedNames].sort(compareStrings);
  existing.hasNamespaceOrStar = existing.hasNamespaceOrStar || entry.hasNamespaceOrStar;
  existing.hasDefault = existing.hasDefault || entry.hasDefault;
  existing.isSideEffectOnly =
    existing.isSideEffectOnly && entry.isSideEffectOnly && mergedNames.size === 0;
  existing.isTypeOnly = existing.isTypeOnly && entry.isTypeOnly;
}

/**
 * Parses a module's direct imports, exports, and re-exports (kept separate from direct imports)
 * by combining `Bun.Transpiler.scan()` with comment-stripped TypeScript syntax matching.
 */
export function parseModuleImportsAndExports(
  code: string,
  loader: 'ts' | 'tsx' | 'js' | 'jsx' = 'ts',
): ParsedModuleGraphInfo {
  const stripped = stripCommentsPreservingStrings(code);
  const importsBySpec = new Map<string, ParsedImportEntry>();
  const exportsByName = new Map<string, ParsedExportEntry>();
  const reExports: ParsedReExportEntry[] = [];
  const reExportSpecifiers = new Set<string>();

  const recordExport = (entry: ParsedExportEntry): void => {
    const existing = exportsByName.get(entry.name);
    if (!existing) {
      exportsByName.set(entry.name, entry);
      return;
    }
    if (existing.kind === 'reexport' && entry.kind !== 'reexport') {
      exportsByName.set(entry.name, entry);
    } else if (existing.isTypeOnly && !entry.isTypeOnly) {
      existing.isTypeOnly = false;
    }
  };

  // 1. Static `import ... from '...'` (including `import type`, multi-line braces, default + named)
  const importFromRe = /(?:^|[;\n])\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  for (const match of stripped.matchAll(importFromRe)) {
    const isStatementType = Boolean(match[1]);
    const clause = (match[2] ?? '').trim();
    const specifier = match[3] ?? '';
    if (!specifier || !clause) continue;

    let hasDefault = false;
    let hasNamespaceOrStar = false;
    const importedNames: string[] = [];

    const braceStart = clause.indexOf('{');
    const braceEnd = braceStart >= 0 ? clause.indexOf('}', braceStart) : -1;
    const outside =
      braceStart >= 0 && braceEnd > braceStart
        ? `${clause.slice(0, braceStart)} ${clause.slice(braceEnd + 1)}`
        : clause;

    if (/\*\s+as\s+[A-Za-z_$][\w$]*/.test(outside)) {
      hasNamespaceOrStar = true;
    }
    const defaultPart = outside
      .replace(/\*\s+as\s+[A-Za-z_$][\w$]*/g, '')
      .replace(/,/g, ' ')
      .trim();
    if (/^[A-Za-z_$][\w$]*$/.test(defaultPart)) {
      hasDefault = true;
    }

    if (braceStart >= 0 && braceEnd > braceStart) {
      const inner = clause.slice(braceStart + 1, braceEnd);
      for (const spec of parseNamedClause(inner)) {
        importedNames.push(spec.imported);
      }
    }

    addOrMergeImport(importsBySpec, {
      specifier,
      importedNames,
      hasNamespaceOrStar,
      hasDefault,
      isSideEffectOnly: false,
      isTypeOnly: isStatementType,
    });
  }

  // 2. Side-effect `import '...'`
  const sideEffectImportRe = /(?:^|[;\n])\s*import\s+['"]([^'"]+)['"]/g;
  for (const match of stripped.matchAll(sideEffectImportRe)) {
    const specifier = match[1] ?? '';
    if (!specifier) continue;
    addOrMergeImport(importsBySpec, {
      specifier,
      importedNames: [],
      hasNamespaceOrStar: false,
      hasDefault: false,
      isSideEffectOnly: true,
      isTypeOnly: false,
    });
  }

  // 3. Dynamic `import('...')` and CJS `require('...')` — conservative namespace usage
  for (const match of stripped.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)) {
    const specifier = match[1] ?? '';
    if (!specifier) continue;
    addOrMergeImport(importsBySpec, {
      specifier,
      importedNames: [],
      hasNamespaceOrStar: true,
      hasDefault: false,
      isSideEffectOnly: false,
      isTypeOnly: false,
    });
  }
  for (const match of stripped.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const specifier = match[1] ?? '';
    if (!specifier) continue;
    addOrMergeImport(importsBySpec, {
      specifier,
      importedNames: [],
      hasNamespaceOrStar: true,
      hasDefault: false,
      isSideEffectOnly: false,
      isTypeOnly: false,
    });
  }

  // 4. Re-exports (kept separate from `imports` so barrels don't mask dead targets)
  const exportStarRe =
    /(?:^|[;\n])\s*export\s+(type\s+)?\*(?:\s+as\s+([A-Za-z_$][\w$]*))?\s+from\s+['"]([^'"]+)['"]/g;
  for (const match of stripped.matchAll(exportStarRe)) {
    const isTypeOnly = Boolean(match[1]);
    const alias = match[2];
    const specifier = match[3] ?? '';
    if (!specifier) continue;
    const line = exportKeywordLine(stripped, match);
    reExportSpecifiers.add(specifier);
    reExports.push({
      specifier,
      names: '*',
      ...(alias ? { namespaceAlias: alias } : {}),
      isTypeOnly,
      line,
    });
    if (alias) {
      recordExport({
        name: alias,
        kind: 'reexport',
        isTypeOnly,
        line,
      });
    }
  }

  const exportNamedFromRe =
    /(?:^|[;\n])\s*export\s+(type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g;
  for (const match of stripped.matchAll(exportNamedFromRe)) {
    const isTypeOnly = Boolean(match[1]);
    const inner = match[2] ?? '';
    const specifier = match[3] ?? '';
    if (!specifier) continue;
    const line = exportKeywordLine(stripped, match);
    const items = parseNamedClause(inner);
    reExportSpecifiers.add(specifier);
    reExports.push({
      specifier,
      names: items.map((i) => ({ imported: i.imported, exported: i.exported })),
      isTypeOnly: isTypeOnly || (items.length > 0 && items.every((i) => i.isType)),
      line,
    });
    for (const item of items) {
      recordExport({
        name: item.exported,
        kind: 'reexport',
        isTypeOnly: isTypeOnly || item.isType,
        line,
      });
    }
  }

  // 5. Local export declarations
  const exportDeclPatterns: Array<{
    re: RegExp;
    kind: ParsedExportEntry['kind'];
    isTypeOnly: boolean;
  }> = [
    {
      re: /(?:^|[;\n])\s*export\s+(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g,
      kind: 'function',
      isTypeOnly: false,
    },
    {
      re: /(?:^|[;\n])\s*export\s+(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g,
      kind: 'class',
      isTypeOnly: false,
    },
    {
      re: /(?:^|[;\n])\s*export\s+(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
      kind: 'const',
      isTypeOnly: false,
    },
    {
      re: /(?:^|[;\n])\s*export\s+(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/g,
      kind: 'enum',
      isTypeOnly: false,
    },
    {
      re: /(?:^|[;\n])\s*export\s+(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/g,
      kind: 'interface',
      isTypeOnly: true,
    },
    {
      re: /(?:^|[;\n])\s*export\s+(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<|=)/g,
      kind: 'type',
      isTypeOnly: true,
    },
  ];
  for (const pat of exportDeclPatterns) {
    for (const match of stripped.matchAll(pat.re)) {
      const name = match[1];
      if (!name) continue;
      recordExport({
        name,
        kind: pat.kind,
        isTypeOnly: pat.isTypeOnly,
        line: exportKeywordLine(stripped, match),
      });
    }
  }

  // `export default ...`
  const defaultExportMatch = /(?:^|[;\n])\s*export\s+default\b/.exec(stripped);
  if (defaultExportMatch) {
    recordExport({
      name: 'default',
      kind: 'default',
      isTypeOnly: false,
      line: exportKeywordLine(stripped, defaultExportMatch),
    });
  }

  // Local `export [type] { foo, bar as baz }` (without `from`)
  const localExportListRe = /(?:^|[;\n])\s*export\s+(type\s+)?\{([^}]*)\}(?!\s*from\b)/g;
  for (const match of stripped.matchAll(localExportListRe)) {
    const isTypeOnly = Boolean(match[1]);
    const inner = match[2] ?? '';
    const line = exportKeywordLine(stripped, match);
    for (const item of parseNamedClause(inner)) {
      recordExport({
        name: item.exported,
        kind: item.isType || isTypeOnly ? 'type' : 'reexport',
        isTypeOnly: isTypeOnly || item.isType,
        line,
      });
    }
  }

  // 6. Augment with Bun.Transpiler.scan() without promoting re-export targets into direct imports.
  try {
    const scanned = new Bun.Transpiler({ target: 'bun', trimUnusedImports: false, loader }).scan(
      code,
    );
    for (const imp of scanned.imports) {
      if (!imp.path) continue;
      if (reExportSpecifiers.has(imp.path)) continue;
      if (!importsBySpec.has(imp.path)) {
        addOrMergeImport(importsBySpec, {
          specifier: imp.path,
          importedNames: [],
          hasNamespaceOrStar: imp.kind === 'dynamic-import' || imp.kind === 'require-call',
          hasDefault: false,
          isSideEffectOnly: imp.kind === 'import-statement',
          isTypeOnly: false,
        });
      }
    }
    for (const name of scanned.exports) {
      if (!name || exportsByName.has(name)) continue;
      recordExport({ name, kind: 'reexport', isTypeOnly: false, line: 1 });
    }
  } catch {
    // Non-standard syntax falls back cleanly to the comment-stripped parse above.
  }

  return {
    imports: [...importsBySpec.values()].sort((a, b) => compareStrings(a.specifier, b.specifier)),
    exports: [...exportsByName.values()].sort((a, b) => compareStrings(a.name, b.name)),
    reExports,
  };
}

function resolveRelativeSpecifier(
  fromRelFile: string,
  specifier: string,
  allFiles: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
  const bare = specifier.split(/[?#]/, 1)[0] ?? specifier;
  const fromDir = dirname(fromRelFile);
  const rawJoined = toPosix(join(fromDir === '.' ? '' : fromDir, bare)).replace(/^\.\//, '');

  const candidates = [rawJoined];
  if (rawJoined.endsWith('.js') || rawJoined.endsWith('.mjs')) {
    const stem = rawJoined.slice(0, rawJoined.lastIndexOf('.'));
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }
  candidates.push(
    `${rawJoined}.ts`,
    `${rawJoined}.tsx`,
    `${rawJoined}.js`,
    `${rawJoined}.mjs`,
    `${rawJoined}/index.ts`,
    `${rawJoined}/index.tsx`,
    `${rawJoined}/index.js`,
  );

  for (const candidate of candidates) {
    if (allFiles.has(candidate)) return candidate;
  }
  return null;
}

function resolveHtmlRelativeScript(
  htmlRelFile: string,
  src: string,
  allFiles: ReadonlySet<string>,
): string | null {
  const trimmed = src.trim();
  if (!trimmed || /^(?:https?:|data:|\/\/)/i.test(trimmed)) return null;
  const normalized = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
  if (allFiles.has(normalized)) return normalized;
  return resolveRelativeSpecifier(
    htmlRelFile,
    trimmed.startsWith('.') ? trimmed : `./${trimmed}`,
    allFiles,
  );
}

function addScriptReferencesFromText(
  text: string,
  allFiles: ReadonlySet<string>,
  target: Set<string>,
): void {
  for (const match of text.matchAll(SCRIPT_PATH_TOKEN_RE)) {
    const raw = (match[1] ?? '').replace(/^\.\//, '');
    if (allFiles.has(raw)) {
      target.add(raw);
    }
  }
}

async function readToolingReferenceTexts(rootDir: string): Promise<string[]> {
  const texts: string[] = [];
  try {
    const pkgFile = Bun.file(join(rootDir, 'package.json'));
    const pkg = (await pkgFile.exists()) ? ((await pkgFile.json()) as { scripts?: unknown }) : null;
    if (pkg?.scripts && typeof pkg.scripts === 'object') {
      for (const cmd of Object.values(pkg.scripts as Record<string, unknown>)) {
        if (typeof cmd === 'string') texts.push(cmd);
      }
    }
  } catch {
    // ignore malformed package.json
  }
  const scanDir = async (dirRel: string, filterExt: boolean): Promise<void> => {
    const absDir = join(rootDir, dirRel);
    let names: string[];
    try {
      names = await readdir(absDir);
    } catch {
      return;
    }
    const targets = names.filter(
      (name) => !filterExt || name.endsWith('.yml') || name.endsWith('.yaml'),
    );
    await Promise.all(
      targets.map(async (name) => {
        try {
          texts.push(await Bun.file(join(absDir, name)).text());
        } catch {
          // ignore unreadable files
        }
      }),
    );
  };
  await Promise.all([scanDir('.github/workflows', true), scanDir('.githooks', false)]);
  return texts;
}

/**
 * Discovers production entrypoints from `package.json`, `bunfig.toml`,
 * `.github/workflows/*.{yml,yaml}`, `.githooks/*`, and optional extra entrypoints.
 */
export async function discoverEntrypoints(
  rootDir: string,
  allFiles: ReadonlySet<string>,
  extraEntrypoints: readonly string[] = [],
): Promise<string[]> {
  const entrypoints = new Set<string>();

  const addIfKnown = (raw: string | undefined): void => {
    if (!raw) return;
    const normalized = toPosix(raw.trim()).replace(/^\.\//, '');
    if (allFiles.has(normalized)) entrypoints.add(normalized);
  };

  // 1. package.json
  {
    try {
      const pkgFile = Bun.file(join(rootDir, 'package.json'));
      const pkg = (await pkgFile.exists())
        ? ((await pkgFile.json()) as {
            main?: unknown;
            module?: unknown;
            bin?: unknown;
            files?: unknown;
            scripts?: unknown;
          })
        : null;
      if (pkg) {
        if (typeof pkg.main === 'string') addIfKnown(pkg.main);
        if (typeof pkg.module === 'string') addIfKnown(pkg.module);
        if (typeof pkg.bin === 'string') {
          addIfKnown(pkg.bin);
        } else if (pkg.bin && typeof pkg.bin === 'object') {
          for (const val of Object.values(pkg.bin as Record<string, unknown>)) {
            if (typeof val === 'string') addIfKnown(val);
          }
        }
        if (Array.isArray(pkg.files)) {
          for (const item of pkg.files) {
            if (typeof item === 'string') addIfKnown(item);
          }
        }
        if (pkg.scripts && typeof pkg.scripts === 'object') {
          for (const cmd of Object.values(pkg.scripts as Record<string, unknown>)) {
            if (typeof cmd === 'string') addScriptReferencesFromText(cmd, allFiles, entrypoints);
          }
        }
      }
    } catch {
      // ignore malformed package.json
    }
  }

  // 2. bunfig.toml ([test] preload)
  {
    try {
      const bunfigFile = Bun.file(join(rootDir, 'bunfig.toml'));
      const bunfigText = (await bunfigFile.exists()) ? await bunfigFile.text() : null;
      const parsed = bunfigText
        ? (Bun.TOML.parse(bunfigText) as {
            test?: { preload?: unknown };
          })
        : null;
      if (Array.isArray(parsed?.test?.preload)) {
        for (const item of parsed.test.preload) {
          if (typeof item === 'string') addIfKnown(item);
        }
      }
    } catch {
      // ignore malformed bunfig.toml
    }
  }

  // 3. .github/workflows/*.{yml,yaml} and .githooks/*
  const scanRefDir = async (dirRel: string, filterExt: boolean): Promise<void> => {
    const absDir = join(rootDir, dirRel);
    let names: string[];
    try {
      names = await readdir(absDir);
    } catch {
      return;
    }
    const targets = names.filter(
      (name) => !filterExt || name.endsWith('.yml') || name.endsWith('.yaml'),
    );
    await Promise.all(
      targets.map(async (name) => {
        try {
          const text = await Bun.file(join(absDir, name)).text();
          addScriptReferencesFromText(text, allFiles, entrypoints);
        } catch {
          // ignore unreadable files
        }
      }),
    );
  };
  await Promise.all([scanRefDir('.github/workflows', true), scanRefDir('.githooks', false)]);

  for (const extra of extraEntrypoints) {
    addIfKnown(extra);
  }

  return [...entrypoints].sort(compareStrings);
}

/**
 * Runs `bun check --no-script --noUnusedLocals --noUnusedParameters` and converts
 * TS6133/TS6192/TS6196 diagnostics into `unused-local` findings.
 */
export function runTscUnusedCheck(rootDir: string): TscUnusedCheckResult {
  try {
    const proc = Bun.spawnSync(
      [process.execPath, 'check', '--no-script', '--noUnusedLocals', '--noUnusedParameters'],
      {
        cwd: rootDir,
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      },
    );
    const combined = `${proc.stdout?.toString() ?? ''}\n${proc.stderr?.toString() ?? ''}`;
    const findings: DeadCodeFinding[] = [];
    for (const rawLine of combined.split(/\r?\n/)) {
      const line = rawLine.trim();
      const match = TSC_UNUSED_RE.exec(line);
      if (!match?.[1] || !match[2] || !match[5]) continue;
      const rawFile = match[1].trim();
      const relFile = toPosix(
        rawFile.startsWith(rootDir) ? relative(rootDir, rawFile) : rawFile,
      ).replace(/^\.\//, '');
      findings.push({
        severity: 'warning',
        kind: 'unused-local',
        file: relFile,
        line: Number(match[2]),
        message: `${match[4]}: ${match[5].trim()}`,
      });
    }
    return {
      ran: true,
      exitCode: proc.exitCode ?? -1,
      findings,
    };
  } catch (err) {
    return {
      ran: false,
      exitCode: -1,
      findings: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function matchSimpleGlob(pattern: string, value: string): boolean {
  const pat = toPosix(pattern);
  const val = toPosix(value);
  const m = pat.length;
  const n = val.length;
  const memo = new Uint8Array((m + 1) * (n + 1));

  const matchAt = (pi: number, vi: number): boolean => {
    if (pi === m && vi === n) return true;
    if (pi === m) return false;
    const key = pi * (n + 1) + vi;
    if (memo[key] === 1) return false;

    const ch = pat[pi]!;
    let ok: boolean;
    if (ch === '*' && pat[pi + 1] === '*') {
      let nextPi = pi + 2;
      while (pat[nextPi] === '*') nextPi += 1;
      ok = matchAt(nextPi, vi) || (vi < n && matchAt(pi, vi + 1));
    } else if (ch === '*') {
      ok = matchAt(pi + 1, vi) || (vi < n && val[vi] !== '/' && matchAt(pi, vi + 1));
    } else if (ch === '?') {
      ok = vi < n && val[vi] !== '/' && matchAt(pi + 1, vi + 1);
    } else {
      ok = vi < n && val[vi] === ch && matchAt(pi + 1, vi + 1);
    }

    if (!ok) memo[key] = 1;
    return ok;
  };

  return matchAt(0, 0);
}

function isExcludedPath(relPath: string, ignorePatterns: readonly string[]): boolean {
  for (const prefix of DEFAULT_EXCLUDE_PREFIXES) {
    if (relPath.startsWith(prefix)) return true;
  }
  if (relPath.endsWith('.d.ts')) return true;
  if (FIXTURE_DIR_RE.test(relPath)) return true;
  for (const pattern of ignorePatterns) {
    if (matchSimpleGlob(pattern, relPath)) return true;
  }
  return false;
}

function isTestFile(relPath: string): boolean {
  return TEST_FILE_RE.test(relPath) || relPath.startsWith('src/test-support/');
}

interface DemandState {
  reachedFiles: Set<string>;
  activatedDirectImports: Set<string>;
  demandedSymbols: Map<string, Set<string>>;
  wildcardDemanded: Set<string>;
}

/**
 * Fixed-point symbol-level demand propagation across direct imports, HTML script refs,
 * and barrel re-exports. Barrels only forward demand for symbols that are actually imported
 * (unless the barrel itself is a seed entrypoint or wildcard-demanded).
 */
function propagateDemand(
  seeds: readonly string[],
  parsedByFile: ReadonlyMap<string, ParsedModuleGraphInfo>,
  allFiles: ReadonlySet<string>,
  htmlEdgesByFile: ReadonlyMap<string, readonly string[]>,
  expandSeedReExports: boolean,
): DemandState {
  const reachedFiles = new Set<string>();
  const activatedDirectImports = new Set<string>();
  const demandedSymbols = new Map<string, Set<string>>();
  const wildcardDemanded = new Set<string>();
  const queuedSymbols = new Set<string>();
  const queuedWildcards = new Set<string>();
  const queuedDirectActivate = new Set<string>();

  const directQueue: string[] = [];
  const symbolQueue: Array<{ file: string; symbol: string }> = [];
  const wildcardQueue: string[] = [];

  const getLocalDeclaredNames = (file: string): Set<string> => {
    const info = parsedByFile.get(file);
    const local = new Set<string>();
    if (!info) return local;
    for (const exp of info.exports) {
      if (exp.kind !== 'reexport') local.add(exp.name);
    }
    return local;
  };

  const localCache = new Map<string, Set<string>>();
  const localNamesOf = (file: string): Set<string> => {
    let set = localCache.get(file);
    if (!set) {
      set = getLocalDeclaredNames(file);
      localCache.set(file, set);
    }
    return set;
  };

  const enqueueDirectActivate = (file: string): void => {
    reachedFiles.add(file);
    if (!queuedDirectActivate.has(file)) {
      queuedDirectActivate.add(file);
      directQueue.push(file);
    }
  };

  const enqueueWildcard = (file: string): void => {
    reachedFiles.add(file);
    wildcardDemanded.add(file);
    if (!queuedWildcards.has(file)) {
      queuedWildcards.add(file);
      wildcardQueue.push(file);
    }
    enqueueDirectActivate(file);
  };

  const enqueueSymbol = (file: string, symbol: string): void => {
    reachedFiles.add(file);
    let set = demandedSymbols.get(file);
    if (!set) {
      set = new Set<string>();
      demandedSymbols.set(file, set);
    }
    set.add(symbol);
    const key = `${file}\0${symbol}`;
    if (!queuedSymbols.has(key)) {
      queuedSymbols.add(key);
      symbolQueue.push({ file, symbol });
    }
  };

  for (const seed of seeds) {
    enqueueDirectActivate(seed);
    if (expandSeedReExports) {
      enqueueWildcard(seed);
    }
  }

  let directIdx = 0;
  let symIdx = 0;
  let wildIdx = 0;

  while (
    directIdx < directQueue.length ||
    symIdx < symbolQueue.length ||
    wildIdx < wildcardQueue.length
  ) {
    while (directIdx < directQueue.length) {
      const file = directQueue[directIdx]!;
      directIdx += 1;
      if (activatedDirectImports.has(file)) continue;
      activatedDirectImports.add(file);

      const htmlScripts = htmlEdgesByFile.get(file);
      if (htmlScripts) {
        for (const s of htmlScripts) {
          enqueueDirectActivate(s);
          enqueueWildcard(s);
        }
      }

      const info = parsedByFile.get(file);
      if (!info) continue;
      for (const imp of info.imports) {
        const target = resolveRelativeSpecifier(file, imp.specifier, allFiles);
        if (!target) continue;
        if (imp.hasNamespaceOrStar) {
          enqueueWildcard(target);
        }
        if (imp.hasDefault) {
          enqueueSymbol(target, 'default');
        }
        for (const name of imp.importedNames) {
          enqueueSymbol(target, name);
        }
        if (imp.isSideEffectOnly) {
          enqueueDirectActivate(target);
        }
      }
    }

    while (wildIdx < wildcardQueue.length) {
      const file = wildcardQueue[wildIdx]!;
      wildIdx += 1;
      const info = parsedByFile.get(file);
      if (!info) continue;
      for (const re of info.reExports) {
        const target = resolveRelativeSpecifier(file, re.specifier, allFiles);
        if (!target) continue;
        if (re.names === '*') {
          enqueueWildcard(target);
        } else {
          for (const item of re.names) {
            enqueueSymbol(target, item.imported);
          }
        }
      }
    }

    while (symIdx < symbolQueue.length) {
      const { file, symbol } = symbolQueue[symIdx]!;
      symIdx += 1;
      const info = parsedByFile.get(file);
      if (!info) continue;

      let matchedReExport = false;
      for (const re of info.reExports) {
        const target = resolveRelativeSpecifier(file, re.specifier, allFiles);
        if (!target) continue;
        if (re.names === '*') {
          if (re.namespaceAlias === symbol) {
            enqueueWildcard(target);
            matchedReExport = true;
          }
        } else {
          for (const item of re.names) {
            if (item.exported === symbol) {
              enqueueSymbol(target, item.imported);
              matchedReExport = true;
            }
          }
        }
      }

      if (localNamesOf(file).has(symbol)) {
        enqueueDirectActivate(file);
      } else if (!matchedReExport) {
        // Could come from `export * from '...'`
        for (const re of info.reExports) {
          if (re.names !== '*' || re.namespaceAlias) continue;
          const target = resolveRelativeSpecifier(file, re.specifier, allFiles);
          if (target) enqueueSymbol(target, symbol);
        }
        // Fallback: keep file's direct imports active if symbol isn't matched via re-export
        enqueueDirectActivate(file);
      }
    }
  }

  return { reachedFiles, activatedDirectImports, demandedSymbols, wildcardDemanded };
}

function isSymbolDemanded(state: DemandState, file: string, symbol: string): boolean {
  if (state.wildcardDemanded.has(file)) return true;
  return Boolean(state.demandedSymbols.get(file)?.has(symbol));
}

function hasInternalReferences(strippedCode: string, symbol: string): boolean {
  if (symbol === 'default' || !symbol) return false;
  let count = 0;
  let from = 0;
  for (;;) {
    const idx = strippedCode.indexOf(symbol, from);
    if (idx < 0) return false;
    const leftOk = idx === 0 || !isIdentCharCode(strippedCode.charCodeAt(idx - 1));
    const end = idx + symbol.length;
    const rightOk = end >= strippedCode.length || !isIdentCharCode(strippedCode.charCodeAt(end));
    if (leftOk && rightOk) {
      count += 1;
      if (count > 1) return true;
    }
    from = idx + 1;
  }
}

/**
 * Runs a full offline dead-code audit across `options.rootDir` (defaults to `process.cwd()`).
 */
export async function auditDeadCode(
  options: DeadCodeAuditOptions = {},
): Promise<DeadCodeAuditReport> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const includeTsc = options.includeTsc ?? true;
  const includeTestOnly = options.includeTestOnly ?? false;
  const includeOverExported = options.includeOverExported ?? false;
  const ignorePatterns = options.ignorePatterns ?? [];

  const scanner = new Bun.Glob('**/*.{ts,tsx,js,mjs,cjs}');
  const fileList: string[] = [];
  for await (const raw of scanner.scan({ cwd: rootDir, dot: false })) {
    const rel = toPosix(raw).replace(/^\.\//, '');
    if (isExcludedPath(rel, ignorePatterns)) continue;
    fileList.push(rel);
  }
  fileList.sort(compareStrings);

  const allFiles = new Set<string>(fileList);
  const testFiles = fileList.filter((f) => isTestFile(f));
  const sourceFiles = fileList.filter((f) => !isTestFile(f));
  const entrypoints = await discoverEntrypoints(rootDir, allFiles, options.extraEntrypoints);
  const entrypointSet = new Set<string>(entrypoints);

  // Parse all modules once in parallel and cache stripped text for internal-ref checks.
  const parsedByFile = new Map<string, ParsedModuleGraphInfo>();
  const strippedByFile = new Map<string, string>();
  const htmlScriptCache = new Map<string, string[]>();

  const loadHtmlScripts = async (htmlRel: string): Promise<string[]> => {
    const cached = htmlScriptCache.get(htmlRel);
    if (cached) return cached;
    let htmlText: string;
    try {
      const file = Bun.file(join(rootDir, htmlRel));
      if (!(await file.exists())) {
        htmlScriptCache.set(htmlRel, []);
        return [];
      }
      htmlText = await file.text();
    } catch {
      htmlScriptCache.set(htmlRel, []);
      return [];
    }
    const found: string[] = [];
    for (const match of htmlText.matchAll(HTML_SCRIPT_SRC_RE)) {
      const resolved = resolveHtmlRelativeScript(htmlRel, match[1] ?? '', allFiles);
      if (resolved) found.push(resolved);
    }
    htmlScriptCache.set(htmlRel, found);
    return found;
  };

  await Promise.all(
    fileList.map(async (rel) => {
      try {
        const text = await Bun.file(join(rootDir, rel)).text();
        parsedByFile.set(rel, parseModuleImportsAndExports(text, inferLoader(rel)));
        strippedByFile.set(rel, stripCommentsPreservingStrings(text));
      } catch {
        parsedByFile.set(rel, { imports: [], exports: [], reExports: [] });
        strippedByFile.set(rel, '');
      }
    }),
  );

  // Pre-resolve HTML <script src="..."> edges per file.
  const htmlEdgesByFile = new Map<string, string[]>();
  const htmlEntrypoints = new Set<string>();
  for (const rel of fileList) {
    const info = parsedByFile.get(rel);
    if (!info) continue;
    const scripts: string[] = [];
    for (const imp of info.imports) {
      const bare = imp.specifier.split(/[?#]/, 1)[0] ?? imp.specifier;
      if (bare.endsWith('.html') && (bare.startsWith('./') || bare.startsWith('../'))) {
        const htmlRel = toPosix(join(dirname(rel) === '.' ? '' : dirname(rel), bare)).replace(
          /^\.\//,
          '',
        );
        // Sequential per-file lookup cached in htmlScriptCache.
        const resolved = await loadHtmlScripts(htmlRel);
        for (const s of resolved) {
          scripts.push(s);
          htmlEntrypoints.add(s);
        }
      }
    }
    if (scripts.length > 0) htmlEdgesByFile.set(rel, scripts);
  }

  // Fixed-point symbol-level reachability for prod vs tests.
  const prodDemand = propagateDemand(entrypoints, parsedByFile, allFiles, htmlEdgesByFile, true);
  const testDemand = propagateDemand(testFiles, parsedByFile, allFiles, htmlEdgesByFile, false);

  const findings: DeadCodeFinding[] = [];
  let unreachableFiles = 0;
  let testOnlyFiles = 0;
  let orphanScripts = 0;
  let deadExports = 0;
  let deadRuntimeExports = 0;
  let deadTypeExports = 0;
  let unusedReexports = 0;
  let overExported = 0;
  let testOnlyExports = 0;
  let unusedDependencies = 0;

  for (const rel of sourceFiles) {
    const isEntry = entrypointSet.has(rel);
    const inProd = prodDemand.reachedFiles.has(rel);
    const inTest = testDemand.reachedFiles.has(rel);

    if (rel.startsWith('scripts/')) {
      if (!isEntry && !inProd && !inTest) {
        orphanScripts += 1;
        findings.push({
          severity: 'warning',
          kind: 'orphan-script',
          file: rel,
          message:
            'Script is not referenced by package.json, workflows, hooks, or any module/test import',
        });
      }
      continue;
    }

    if (!rel.startsWith('src/')) continue;

    if (!inProd && !inTest) {
      unreachableFiles += 1;
      findings.push({
        severity: 'error',
        kind: 'unreachable-file',
        file: rel,
        message: 'Module is unreachable from all production entrypoints and tests',
      });
      continue;
    }

    if (!inProd && inTest) {
      testOnlyFiles += 1;
      findings.push({
        severity: 'warning',
        kind: 'test-only-file',
        file: rel,
        message: 'Module is only imported by tests and unreachable from production entrypoints',
      });
      continue;
    }

    if (isEntry || htmlEntrypoints.has(rel)) continue;

    const info = parsedByFile.get(rel);
    if (!info || info.exports.length === 0) continue;
    const stripped = strippedByFile.get(rel) ?? '';

    for (const exp of info.exports) {
      if (isSymbolDemanded(prodDemand, rel, exp.name)) continue;

      if (isSymbolDemanded(testDemand, rel, exp.name)) {
        testOnlyExports += 1;
        if (includeTestOnly) {
          findings.push({
            severity: 'info',
            kind: 'test-only-export',
            file: rel,
            line: exp.line,
            symbol: exp.name,
            message: `Export "${exp.name}" (${exp.kind}) is imported only by tests`,
          });
        }
        continue;
      }

      if (exp.kind === 'reexport') {
        unusedReexports += 1;
        findings.push({
          severity: 'warning',
          kind: 'unused-reexport',
          file: rel,
          line: exp.line,
          symbol: exp.name,
          message: `Re-export "${exp.name}" has no consumers in source or tests`,
        });
        continue;
      }

      if (hasInternalReferences(stripped, exp.name)) {
        overExported += 1;
        if (includeOverExported) {
          findings.push({
            severity: 'info',
            kind: 'over-exported',
            file: rel,
            line: exp.line,
            symbol: exp.name,
            message: `Export "${exp.name}" (${exp.kind}) is used only inside this file (remove export)`,
          });
        }
        continue;
      }

      deadExports += 1;
      if (exp.isTypeOnly) deadTypeExports += 1;
      else deadRuntimeExports += 1;
      findings.push({
        severity: 'warning',
        kind: 'dead-export',
        file: rel,
        line: exp.line,
        symbol: exp.name,
        message: `Export "${exp.name}" (${exp.kind}) has 0 internal references and 0 external imports`,
      });
    }
  }

  // Check package.json dependencies and devDependencies for unused packages.
  try {
    const pkgFile = Bun.file(join(rootDir, 'package.json'));
    const pkg = (await pkgFile.exists())
      ? ((await pkgFile.json()) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        })
      : null;
    if (pkg) {
      const declared = new Set<string>([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]);
      if (declared.size > 0) {
        const usedPkgs = new Set<string>();
        for (const rel of fileList) {
          const info = parsedByFile.get(rel);
          if (!info) continue;
          for (const imp of info.imports) {
            const root = normalizePackageRoot(imp.specifier);
            if (root) usedPkgs.add(root);
          }
          for (const re of info.reExports) {
            const root = normalizePackageRoot(re.specifier);
            if (root) usedPkgs.add(root);
          }
        }
        const toolingTexts = await readToolingReferenceTexts(rootDir);
        const combinedTooling = toolingTexts.join('\n');
        for (const dep of [...declared].sort(compareStrings)) {
          if (dep.startsWith('@types/') || dep === 'typescript') continue;
          if (usedPkgs.has(dep)) continue;
          if (containsPackageToken(combinedTooling, dep)) continue;
          unusedDependencies += 1;
          findings.push({
            severity: 'warning',
            kind: 'unused-dependency',
            file: 'package.json',
            symbol: dep,
            message: `Dependency "${dep}" is not imported in source/tests or referenced in scripts/workflows/hooks`,
          });
        }
      }
    }
  } catch {
    // ignore malformed package.json
  }

  let tscResult: TscUnusedCheckResult = { ran: false, exitCode: 0, findings: [] };
  if (includeTsc) {
    tscResult = (options.tscRunner ?? runTscUnusedCheck)(rootDir);
    findings.push(...tscResult.findings);
  }

  findings.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const fileDiff = compareStrings(a.file, b.file);
    if (fileDiff !== 0) return fileDiff;
    const lineDiff = (a.line ?? 0) - (b.line ?? 0);
    if (lineDiff !== 0) return lineDiff;
    return compareStrings(a.symbol ?? '', b.symbol ?? '');
  });

  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  const info = findings.filter((f) => f.severity === 'info').length;

  return {
    rootDir,
    scannedFiles: fileList.length,
    sourceFiles: sourceFiles.length,
    testFiles: testFiles.length,
    entrypoints,
    summary: {
      errors,
      warnings,
      info,
      unreachableFiles,
      testOnlyFiles,
      orphanScripts,
      deadExports,
      deadRuntimeExports,
      deadTypeExports,
      unusedReexports,
      overExported,
      testOnlyExports,
      unusedLocals: tscResult.findings.length,
      unusedDependencies,
    },
    tsc: {
      ran: tscResult.ran,
      findings: tscResult.findings.length,
      ...(tscResult.error ? { error: tscResult.error } : {}),
    },
    findings,
  };
}

/**
 * Formats a `DeadCodeAuditReport` as concise human-readable text.
 */
export function formatDeadCodeAuditText(
  report: DeadCodeAuditReport,
  options: { maxFindings?: number; includeTestOnly?: boolean; includeOverExported?: boolean } = {},
): string {
  const maxFindings = options.maxFindings ?? 50;
  const showTestOnly = options.includeTestOnly ?? false;
  const showOverExported = options.includeOverExported ?? false;
  const s = report.summary;
  const lines: string[] = [
    `Dead-Code Audit (${report.scannedFiles} files: ${report.sourceFiles} source, ${report.testFiles} test, ${report.entrypoints.length} entrypoints)`,
    `Root: ${report.rootDir}`,
    `Unreachable src files: ${s.unreachableFiles} | Test-only src files: ${s.testOnlyFiles} | Orphan scripts: ${s.orphanScripts}`,
    `Dead exports: ${s.deadExports} (${s.deadRuntimeExports} runtime, ${s.deadTypeExports} type) | Unused re-exports: ${s.unusedReexports} | Over-exported: ${s.overExported}`,
    `Test-only exports: ${s.testOnlyExports} | Unused locals/params: ${s.unusedLocals} | Unused deps: ${s.unusedDependencies}`,
  ];
  if (report.tsc.error) {
    lines.push(`TypeScript unused check unavailable: ${report.tsc.error}`);
  }

  const visible = report.findings.filter((f) => {
    if (f.kind === 'test-only-export') return showTestOnly;
    if (f.kind === 'over-exported') return showOverExported;
    return true;
  });
  if (visible.length > 0) {
    lines.push('');
    const shown = visible.slice(0, maxFindings);
    for (const f of shown) {
      const loc = f.line ? `${f.file}:${f.line}` : f.file;
      const tag = f.severity.toUpperCase().padEnd(7);
      lines.push(`  [${tag}] ${f.kind} ${loc} — ${f.message}`);
    }
    if (visible.length > shown.length) {
      lines.push(
        `  ... (+${visible.length - shown.length} more finding(s); use --json or --max-findings)`,
      );
    }
  }

  lines.push('');
  lines.push(`Summary: ${s.errors} error(s), ${s.warnings} warning(s), ${s.info} info`);
  return lines.join('\n');
}

export const DEFAULT_DEADCODE_BASELINE_REL_PATH = 'docs/architecture/deadcode-baseline.json';

export interface DeadCodeBaseline {
  readonly schemaVersion: 1;
  readonly totalWarnings: number;
  readonly byGroup: Readonly<Record<string, number>>;
  readonly byModule: Readonly<Record<string, number>>;
}

export interface DeadCodeRatchetDelta {
  readonly module: string;
  readonly group: string;
  readonly baseline: number;
  readonly current: number;
  readonly delta: number;
}

export interface DeadCodeRatchetResult {
  readonly passed: boolean;
  readonly errors: number;
  readonly baselineTotalWarnings: number;
  readonly currentTotalWarnings: number;
  readonly regressions: readonly DeadCodeRatchetDelta[];
  readonly burnedDown: readonly DeadCodeRatchetDelta[];
  readonly byGroupCurrent: Readonly<Record<string, number>>;
}

export function deadCodeModuleGroup(file: string): string {
  const posix = toPosix(file).replace(/^\.\//, '');
  const parts = posix.split('/');
  if (parts.length <= 1) return 'root';
  if ((parts[0] === 'src' || parts[0] === 'workers') && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? 'root';
}

export function buildDeadCodeBaseline(report: DeadCodeAuditReport): DeadCodeBaseline {
  const moduleCounts = new Map<string, number>();
  const groupCounts = new Map<string, number>();
  let totalWarnings = 0;
  for (const finding of report.findings) {
    if (finding.severity !== 'warning') continue;
    totalWarnings += 1;
    const mod = toPosix(finding.file);
    moduleCounts.set(mod, (moduleCounts.get(mod) ?? 0) + 1);
    const grp = deadCodeModuleGroup(mod);
    groupCounts.set(grp, (groupCounts.get(grp) ?? 0) + 1);
  }
  const byGroup: Record<string, number> = {};
  for (const key of [...groupCounts.keys()].sort(compareStrings)) {
    byGroup[key] = groupCounts.get(key) ?? 0;
  }
  const byModule: Record<string, number> = {};
  for (const key of [...moduleCounts.keys()].sort(compareStrings)) {
    byModule[key] = moduleCounts.get(key) ?? 0;
  }
  return {
    schemaVersion: 1,
    totalWarnings,
    byGroup,
    byModule,
  };
}

export function parseDeadCodeBaseline(raw: unknown): DeadCodeBaseline {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TypeError('Invalid deadcode baseline: expected JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw new Error(`Unsupported deadcode baseline schemaVersion: ${String(obj.schemaVersion)}`);
  }
  if (typeof obj.totalWarnings !== 'number' || !Number.isInteger(obj.totalWarnings)) {
    throw new TypeError('Invalid deadcode baseline: totalWarnings must be an integer');
  }
  const readMap = (field: string): Record<string, number> => {
    const value = obj[field];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new TypeError(`Invalid deadcode baseline: ${field} must be an object`);
    }
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        throw new TypeError(
          `Invalid deadcode baseline: ${field}[${k}] must be a non-negative integer`,
        );
      }
      out[k] = v;
    }
    return out;
  };
  return {
    schemaVersion: 1,
    totalWarnings: obj.totalWarnings,
    byGroup: readMap('byGroup'),
    byModule: readMap('byModule'),
  };
}

export function evaluateDeadCodeRatchet(
  report: DeadCodeAuditReport,
  baseline: DeadCodeBaseline,
): DeadCodeRatchetResult {
  const current = buildDeadCodeBaseline(report);
  const allModules = new Set<string>([
    ...Object.keys(baseline.byModule),
    ...Object.keys(current.byModule),
  ]);
  const regressions: DeadCodeRatchetDelta[] = [];
  const burnedDown: DeadCodeRatchetDelta[] = [];
  for (const mod of [...allModules].sort(compareStrings)) {
    const baseCount = baseline.byModule[mod] ?? 0;
    const curCount = current.byModule[mod] ?? 0;
    if (curCount > baseCount) {
      regressions.push({
        module: mod,
        group: deadCodeModuleGroup(mod),
        baseline: baseCount,
        current: curCount,
        delta: curCount - baseCount,
      });
    } else if (curCount < baseCount) {
      burnedDown.push({
        module: mod,
        group: deadCodeModuleGroup(mod),
        baseline: baseCount,
        current: curCount,
        delta: curCount - baseCount,
      });
    }
  }
  const passed =
    report.summary.errors === 0 &&
    current.totalWarnings <= baseline.totalWarnings &&
    regressions.length === 0;
  return {
    passed,
    errors: report.summary.errors,
    baselineTotalWarnings: baseline.totalWarnings,
    currentTotalWarnings: current.totalWarnings,
    regressions,
    burnedDown,
    byGroupCurrent: current.byGroup,
  };
}

export function formatDeadCodeRatchetText(result: DeadCodeRatchetResult): string {
  const status = result.passed ? 'PASS' : 'FAIL';
  const lines: string[] = [
    `Ratchet [${status}]: errors=${result.errors}, warnings=${result.currentTotalWarnings}/${result.baselineTotalWarnings} baseline`,
  ];
  const groups = Object.entries(result.byGroupCurrent)
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([g, n]) => `${g}=${n}`);
  if (groups.length > 0) {
    lines.push(`  By group: ${groups.join(', ')}`);
  }
  if (result.regressions.length > 0) {
    lines.push(`  Regressions (${result.regressions.length} module(s)):`);
    for (const r of result.regressions) {
      lines.push(`    + ${r.module} (${r.group}): ${r.baseline} -> ${r.current} (+${r.delta})`);
    }
  }
  if (result.burnedDown.length > 0) {
    lines.push(
      `  Burned down (${result.burnedDown.length} module(s); run --write-baseline to lock lower watermark):`,
    );
    for (const b of result.burnedDown.slice(0, 15)) {
      lines.push(`    - ${b.module} (${b.group}): ${b.baseline} -> ${b.current} (${b.delta})`);
    }
  }
  return lines.join('\n');
}
