/**
 * Bun 1.5 dependency management auditor:
 * - Parses `bun.lock` using native `Bun.JSONC.parse`.
 * - Parses `bunfig.toml` install policies using native `Bun.TOML.parse`.
 * - Discovers Bun workspaces (including negative `!` globs, explicit literal paths,
 *   `selfContained`, and unnamed workspace detection) using `Bun.Glob`.
 * - Audits `catalog` and named `catalogs` (default collision, `catalog:default`/whitespace
 *   normalization, `overrides` `catalog:` refs, lockfile drift, unused entries, uncataloged
 *   shared dependencies, and non-exact ranges under `[install] exact = true`).
 * - Validates `workspace:` protocol references and workspace dependency cycles.
 * - Optionally collects read-only local `bun pm` telemetry (`hash`, `ls --all`, `ls --trusted`,
 *   `licenses --json`, `untrusted`, `pkg fix --dry-run`, `install --frozen-lockfile --dry-run
 *   --offline`). Network-touching `bun audit --json` / `bun pm scan` run ONLY when
 *   `includeLiveAudit: true` is passed explicitly.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { sha256Hex } from './artifact-provenance.ts';
import { isPlainRecord } from './coerce.ts';

export type DepAuditSeverity = 'error' | 'warn' | 'info';

export type DepAuditScope = 'lockfile' | 'workspaces' | 'catalog' | 'bunfig' | 'pm' | 'toolchain';

export interface DepAuditFinding {
  code: string;
  severity: DepAuditSeverity;
  scope: DepAuditScope;
  target: string;
  message: string;
  recommendation: string;
}

export type DepGroupName =
  'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies';

const DEP_GROUPS: readonly DepGroupName[] = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

const SEVERITY_RANK: Readonly<Record<DepAuditSeverity, number>> = {
  error: 0,
  warn: 1,
  info: 2,
};

const FOREIGN_LOCKFILES = [
  'bun.lockb',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
] as const;

const NON_EXACT_PROTOCOL_PREFIXES = [
  'catalog:',
  'workspace:',
  'file:',
  'link:',
  'git:',
  'git+',
  'github:',
  'http:',
  'https:',
  'patch:',
  'npm:',
] as const;

export interface BunLockWorkspaceEntry {
  name: string | null;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
}

export type BunLockSourceKind =
  'registry' | 'workspace' | 'file' | 'git' | 'github' | 'tarball' | 'link' | 'unknown';

export interface BunLockPackageEntry {
  key: string;
  specifier: string;
  name: string;
  version: string | null;
  sourceKind: BunLockSourceKind;
  registryOrPath: string;
  integrity: string | null;
  hasIntegrity: boolean;
  os: string[];
  cpu: string[];
  isPlatformOptional: boolean;
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  bin: Record<string, string>;
}

export interface ParsedBunLock {
  lockfileVersion: number | null;
  configVersion: number | null;
  workspaces: Record<string, BunLockWorkspaceEntry>;
  catalog: Record<string, string>;
  catalogs: Record<string, Record<string, string>>;
  overrides: Record<string, unknown>;
  patchedDependencies: Record<string, string>;
  trustedDependencies: string[];
  packages: BunLockPackageEntry[];
}

export interface BunfigInstallPolicy {
  present: boolean;
  auto: string | null;
  exact: boolean | null;
  linker: string | null;
  saveTextLockfile: boolean | null;
  hoist: boolean | null;
  globalStore: boolean | null;
  minimumReleaseAge: number | null;
  lockfilePrint: string | null;
  securityScanner: string | null;
}

export interface DiscoveredWorkspace {
  relPath: string;
  name: string | null;
  version: string | null;
  private: boolean;
  isRoot: boolean;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
}

export interface WorkspaceDiscoveryResult {
  patterns: string[];
  negativePatterns: string[];
  selfContained: string[];
  workspaces: DiscoveredWorkspace[];
  skippedUnnamedWorkspaces: Array<{ relPath: string; hasDependencies: boolean }>;
}

export interface CatalogReference {
  workspacePath: string;
  workspaceName: string;
  depGroup: DepGroupName | 'overrides';
  packageName: string;
  rawSpec: string;
  catalogName: string;
  resolvedRange: string | null;
  ok: boolean;
}

export interface BunPmCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type BunPmCommandRunner = (args: readonly string[], cwd: string) => BunPmCommandResult;

export interface BunPmLicenseSummary {
  byLicense: Record<string, number>;
  totalPackages: number;
  unknownPackages: string[];
}

export interface BunPmUntrustedSummary {
  count: number;
  packages: string[];
  cannotTrustByName: string[];
}

export interface BunPmFrozenCheck {
  status: 'ok' | 'mismatch' | 'skipped-offline-cache' | 'error';
  detail: string;
}

export interface BunPmPruneCheck {
  ok: boolean;
  removablePackages: string[];
  detail: string;
}

export interface BunPmDedupeCheck {
  ok: boolean;
  removableCount: number;
  detail: string;
}

export interface BunPmLiveAuditSummary {
  executed: boolean;
  vulnerabilities: number;
  severities: Record<string, number>;
  rawError?: string;
}

export interface BunPmAuditSection {
  executed: boolean;
  hash: string | null;
  installedPackages: string[];
  installedCount: number;
  trustedPackages: string[];
  licenses: BunPmLicenseSummary | null;
  untrusted: BunPmUntrustedSummary | null;
  pkgFixDryRun: { ok: boolean; needsFix: boolean } | null;
  frozenLockfileCheck: BunPmFrozenCheck | null;
  pruneCheck: BunPmPruneCheck | null;
  dedupeCheck: BunPmDedupeCheck | null;
  liveAudit: BunPmLiveAuditSummary | null;
}

export interface BunDependencyAuditOptions {
  rootDir?: string;
  includePm?: boolean;
  includeLiveAudit?: boolean;
  pmRunner?: BunPmCommandRunner;
}

export type ReplaceableDepCategory =
  'typecheck' | 'lint-format' | 'runtime-builtin' | 'test-property';

export interface ReplaceableDepSpec {
  category: ReplaceableDepCategory;
  replacement: string;
}

export interface ReplaceableDepFindingDetail {
  workspace: string;
  depGroup: DepGroupName;
  packageName: string;
  spec: string;
  category: ReplaceableDepCategory;
  replacement: string;
  exclusiveTransitivePackages: string[];
  exclusiveTransitiveCount: number;
  totalRemovablePackages: number;
}

/**
 * Packages superseded by Bun 1.5 built-in toolchain/runtime APIs or repo-local helpers.
 */
export const BUN_NATIVE_REPLACEABLE_DEPS: Readonly<Record<string, ReplaceableDepSpec>> = {
  typescript: {
    category: 'typecheck',
    replacement: 'Use built-in `bun check` instead of installing the `typescript` package.',
  },
  prettier: {
    category: 'lint-format',
    replacement: 'Use built-in `bun fmt` instead of `prettier`.',
  },
  eslint: {
    category: 'lint-format',
    replacement: 'Use built-in `bun lint --type-aware` instead of `eslint`.',
  },
  oxlint: {
    category: 'lint-format',
    replacement: 'Use built-in `bun lint` instead of `oxlint`.',
  },
  '@biomejs/biome': {
    category: 'lint-format',
    replacement: 'Use built-in `bun fmt` and `bun lint` instead of `@biomejs/biome`.',
  },
  dotenv: {
    category: 'runtime-builtin',
    replacement: 'Bun loads `.env` files natively (and supports `--env-file` / `--no-env-file`).',
  },
  'dotenv-expand': {
    category: 'runtime-builtin',
    replacement: 'Bun expands `.env` variables natively.',
  },
  'node-fetch': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `fetch` / `Bun.FetchSession`.',
  },
  'cross-fetch': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `fetch` / `Bun.FetchSession`.',
  },
  'isomorphic-fetch': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `fetch` / `Bun.FetchSession`.',
  },
  undici: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `fetch` / `Bun.FetchSession`.',
  },
  ws: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `WebSocket` / `Bun.serve` WebSocket handlers.',
  },
  glob: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `new Bun.Glob(...)`.',
  },
  'fast-glob': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `new Bun.Glob(...)`.',
  },
  tinyglobby: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `new Bun.Glob(...)`.',
  },
  uuid: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `crypto.randomUUID()`.',
  },
  bcryptjs: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.password`.',
  },
  bcrypt: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.password`.',
  },
  argon2: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.password`.',
  },
  'better-sqlite3': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `bun:sqlite`.',
  },
  sqlite3: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `bun:sqlite`.',
  },
  'sql.js': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `bun:sqlite`.',
  },
  yaml: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.YAML.parse`.',
  },
  'js-yaml': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.YAML.parse`.',
  },
  toml: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.TOML.parse`.',
  },
  '@iarna/toml': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.TOML.parse`.',
  },
  'jsonc-parser': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.JSONC.parse`.',
  },
  'strip-json-comments': {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.JSONC.parse`.',
  },
  'fast-check': {
    category: 'test-property',
    replacement:
      'Use the zero-dependency `src/test-support/prop-test.ts` helper instead of `fast-check`.',
  },
  chokidar: {
    category: 'runtime-builtin',
    replacement: 'Use `node:fs` `watch` or `bun --watch`.',
  },
  chalk: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.color` / ANSI escape helpers.',
  },
  kleur: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.color` / ANSI escape helpers.',
  },
  picocolors: {
    category: 'runtime-builtin',
    replacement: 'Use built-in `Bun.color` / ANSI escape helpers.',
  },
};

function collectReachablePackages(
  roots: Iterable<string>,
  adjacency: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const root of roots) {
    if (!visited.has(root)) {
      visited.add(root);
      queue.push(root);
    }
  }
  let idx = 0;
  while (idx < queue.length) {
    const current = queue[idx]!;
    idx += 1;
    const neighbors = adjacency.get(current);
    if (!neighbors) continue;
    for (const next of neighbors) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

/**
 * Identifies direct dependencies replaceable by Bun 1.5 built-ins or repo-local helpers
 * and computes exclusive transitive packages that would also be removed from `bun.lock`.
 */
export function findReplaceableBunDependencies(
  workspaces: readonly DiscoveredWorkspace[],
  parsedLock: ParsedBunLock | null,
): ReplaceableDepFindingDetail[] {
  const adjacency = new Map<string, Set<string>>();
  for (const pkg of parsedLock?.packages ?? []) {
    const deps = adjacency.get(pkg.name) ?? new Set<string>();
    for (const depName of Object.keys(pkg.dependencies)) {
      deps.add(depName);
    }
    for (const depName of Object.keys(pkg.optionalDependencies)) {
      deps.add(depName);
    }
    adjacency.set(pkg.name, deps);
  }

  const keptRoots = new Set<string>();
  const candidateEntries: Array<{
    workspace: string;
    depGroup: DepGroupName;
    packageName: string;
    spec: string;
    meta: ReplaceableDepSpec;
  }> = [];

  for (const ws of workspaces) {
    const wsLabel = ws.relPath === '' ? '<root>' : ws.relPath;
    for (const group of DEP_GROUPS) {
      const deps = getWorkspaceDepGroup(ws, group);
      for (const [packageName, spec] of Object.entries(deps)) {
        const meta = BUN_NATIVE_REPLACEABLE_DEPS[packageName];
        if (meta) {
          candidateEntries.push({
            workspace: wsLabel,
            depGroup: group,
            packageName,
            spec,
            meta,
          });
        } else {
          keptRoots.add(packageName);
        }
      }
    }
  }

  const keptReachable = collectReachablePackages(keptRoots, adjacency);
  const results: ReplaceableDepFindingDetail[] = [];

  for (const entry of candidateEntries) {
    const directDeps = adjacency.get(entry.packageName) ?? new Set<string>();
    const transitiveReachable = collectReachablePackages(directDeps, adjacency);
    const exclusiveTransitivePackages = [...transitiveReachable]
      .filter((name) => name !== entry.packageName && !keptReachable.has(name))
      .sort(cmpStr);
    const exclusiveTransitiveCount = exclusiveTransitivePackages.length;
    results.push({
      workspace: entry.workspace,
      depGroup: entry.depGroup,
      packageName: entry.packageName,
      spec: entry.spec,
      category: entry.meta.category,
      replacement: entry.meta.replacement,
      exclusiveTransitivePackages,
      exclusiveTransitiveCount,
      totalRemovablePackages: 1 + exclusiveTransitiveCount,
    });
  }

  return results.sort(
    (a, b) =>
      cmpStr(a.workspace, b.workspace) ||
      cmpStr(a.depGroup, b.depGroup) ||
      cmpStr(a.packageName, b.packageName),
  );
}

export interface BunDependencyAuditReport {
  provenance: {
    rootDir: string;
    bunVersion: string;
    pinnedBunVersion: string | null;
    bunLockSha256: string | null;
    parser: 'Bun.JSONC';
  };
  bunfig: BunfigInstallPolicy;
  lockfile: {
    present: boolean;
    parseError: string | null;
    lockfileVersion: number | null;
    configVersion: number | null;
    packageCount: number;
    registryPackageCount: number;
    platformOptionalCount: number;
    missingIntegrityCount: number;
    duplicatePackageNames: Array<{ name: string; versions: string[] }>;
    patchedCount: number;
    trustedDependencies: string[];
    foreignLockfiles: string[];
  };
  workspaces: {
    patterns: string[];
    negativePatterns: string[];
    selfContained: string[];
    count: number;
    discovered: Array<{
      relPath: string;
      name: string | null;
      version: string | null;
      private: boolean;
      isRoot: boolean;
      declaredDepsCount: number;
    }>;
    skippedUnnamed: Array<{ relPath: string; hasDependencies: boolean }>;
    cycles: string[][];
  };
  catalogs: {
    defaultEntries: Record<string, string>;
    namedCatalogs: Record<string, Record<string, string>>;
    totalEntries: number;
    references: CatalogReference[];
    unusedEntries: Array<{ catalogName: string; packageName: string; range: string }>;
    uncatalogedSharedDeps: Array<{
      packageName: string;
      specsByWorkspace: Record<string, string>;
      divergent: boolean;
    }>;
  };
  replaceable: {
    count: number;
    totalRemovablePackages: number;
    entries: ReplaceableDepFindingDetail[];
  };
  pm: BunPmAuditSection;
  findings: DepAuditFinding[];
  summary: {
    errors: number;
    warnings: number;
    info: number;
    totalFindings: number;
    ok: boolean;
  };
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosix(p: string): string {
  return p.replaceAll('\\', '/');
}

function toStringRecord(value: unknown): Record<string, string> {
  if (!isPlainRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const key of Object.keys(value).sort(cmpStr)) {
    const v = value[key];
    if (typeof v === 'string') out[key] = v;
  }
  return out;
}

function toStringArray(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string').sort(cmpStr);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).sort(cmpStr);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function classifySourceKind(specifier: string, version: string | null): BunLockSourceKind {
  const target = version ?? specifier;
  if (target.startsWith('workspace:')) return 'workspace';
  if (target.startsWith('file:')) return 'file';
  if (target.startsWith('link:')) return 'link';
  if (target.startsWith('github:')) return 'github';
  if (target.startsWith('git:') || target.startsWith('git+')) return 'git';
  if (
    target.startsWith('http:') ||
    target.startsWith('https:') ||
    /\.tgz(?:$|\?)/.test(target) ||
    /\.tar\.gz(?:$|\?)/.test(target)
  ) {
    return 'tarball';
  }
  if (version !== null && version.length > 0) return 'registry';
  return 'unknown';
}

function parsePackageSpecifier(
  key: string,
  specifier: string,
): { name: string; version: string | null } {
  if (!specifier) return { name: key, version: null };
  if (specifier.startsWith('@')) {
    const slash = specifier.indexOf('/');
    const at = slash >= 0 ? specifier.indexOf('@', slash + 1) : -1;
    if (at > 0) {
      return { name: specifier.slice(0, at), version: specifier.slice(at + 1) };
    }
    return { name: specifier, version: null };
  }
  const at = specifier.indexOf('@');
  if (at > 0) {
    return { name: specifier.slice(0, at), version: specifier.slice(at + 1) };
  }
  return { name: specifier, version: null };
}

/**
 * Parses a Bun text lockfile (`bun.lock`) via native `Bun.JSONC.parse`.
 * Throws a contextual Error on invalid JSONC or non-object root values.
 */
export function parseBunLockText(text: string): ParsedBunLock {
  let raw: unknown;
  try {
    raw = Bun.JSONC.parse(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid bun.lock JSONC: ${detail}`, { cause: err });
  }
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid bun.lock JSONC: root must be an object');
  }

  const workspaces: Record<string, BunLockWorkspaceEntry> = {};
  if (isPlainRecord(raw.workspaces)) {
    for (const key of Object.keys(raw.workspaces).sort(cmpStr)) {
      const ws = raw.workspaces[key];
      if (!isPlainRecord(ws)) continue;
      workspaces[key] = {
        name: typeof ws.name === 'string' ? ws.name : null,
        dependencies: toStringRecord(ws.dependencies),
        devDependencies: toStringRecord(ws.devDependencies),
        optionalDependencies: toStringRecord(ws.optionalDependencies),
        peerDependencies: toStringRecord(ws.peerDependencies),
      };
    }
  }

  const catalog = toStringRecord(raw.catalog);
  const catalogs: Record<string, Record<string, string>> = {};
  if (isPlainRecord(raw.catalogs)) {
    for (const catName of Object.keys(raw.catalogs).sort(cmpStr)) {
      catalogs[catName] = toStringRecord(raw.catalogs[catName]);
    }
  }

  const overrides = isPlainRecord(raw.overrides) ? { ...raw.overrides } : {};
  const patchedDependencies = toStringRecord(raw.patchedDependencies);
  const trustedDependencies = toStringArray(raw.trustedDependencies);

  const packages: BunLockPackageEntry[] = [];
  if (isPlainRecord(raw.packages)) {
    for (const key of Object.keys(raw.packages).sort(cmpStr)) {
      const tuple = raw.packages[key];
      if (!Array.isArray(tuple) || tuple.length === 0) continue;
      const specifier = typeof tuple[0] === 'string' ? tuple[0] : key;
      const registryOrPath = typeof tuple[1] === 'string' ? tuple[1] : '';
      const hasMeta = tuple.length >= 3 && isPlainRecord(tuple[2]);
      const meta = hasMeta ? (tuple[2] as Record<string, unknown>) : {};
      const integrityRaw =
        tuple.length >= 4 && typeof tuple[3] === 'string'
          ? tuple[3]
          : tuple.length === 3 && typeof tuple[2] === 'string'
            ? tuple[2]
            : null;
      const integrity = integrityRaw && integrityRaw.length > 0 ? integrityRaw : null;
      const { name, version } = parsePackageSpecifier(key, specifier);
      const os = toStringArray(meta.os);
      const cpu = toStringArray(meta.cpu);
      const sourceKind = classifySourceKind(specifier, version);
      packages.push({
        key,
        specifier,
        name,
        version,
        sourceKind,
        registryOrPath,
        integrity,
        hasIntegrity: integrity !== null && integrity.startsWith('sha512-'),
        os,
        cpu,
        isPlatformOptional: os.length > 0 || cpu.length > 0,
        dependencies: toStringRecord(meta.dependencies),
        optionalDependencies: toStringRecord(meta.optionalDependencies),
        peerDependencies: toStringRecord(meta.peerDependencies),
        bin: toStringRecord(meta.bin),
      });
    }
  }

  return {
    lockfileVersion:
      typeof raw.lockfileVersion === 'number' && Number.isFinite(raw.lockfileVersion)
        ? raw.lockfileVersion
        : null,
    configVersion:
      typeof raw.configVersion === 'number' && Number.isFinite(raw.configVersion)
        ? raw.configVersion
        : null,
    workspaces,
    catalog,
    catalogs,
    overrides,
    patchedDependencies,
    trustedDependencies,
    packages,
  };
}

function emptyBunfigPolicy(): BunfigInstallPolicy {
  return {
    present: false,
    auto: null,
    exact: null,
    linker: null,
    saveTextLockfile: null,
    hoist: null,
    globalStore: null,
    minimumReleaseAge: null,
    lockfilePrint: null,
    securityScanner: null,
  };
}

/**
 * Parses `bunfig.toml` install policies via native `Bun.TOML.parse`.
 */
export function parseBunfigInstallPolicy(text: string): BunfigInstallPolicy {
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid bunfig.toml: ${detail}`, { cause: err });
  }
  const root = isPlainRecord(raw) ? raw : {};
  const install = isPlainRecord(root.install) ? root.install : {};
  const lockfile = isPlainRecord(install.lockfile) ? install.lockfile : {};
  const security = isPlainRecord(install.security) ? install.security : {};

  return {
    present: true,
    auto: typeof install.auto === 'string' ? install.auto : null,
    exact: typeof install.exact === 'boolean' ? install.exact : null,
    linker: typeof install.linker === 'string' ? install.linker : null,
    saveTextLockfile:
      typeof install.saveTextLockfile === 'boolean' ? install.saveTextLockfile : null,
    hoist: typeof install.hoist === 'boolean' ? install.hoist : null,
    globalStore: typeof install.globalStore === 'boolean' ? install.globalStore : null,
    minimumReleaseAge:
      typeof install.minimumReleaseAge === 'number' && Number.isFinite(install.minimumReleaseAge)
        ? install.minimumReleaseAge
        : null,
    lockfilePrint: typeof lockfile.print === 'string' ? lockfile.print : null,
    securityScanner: typeof security.scanner === 'string' ? security.scanner : null,
  };
}

function normalizeWorkspacePattern(raw: string): string {
  const trimmed = raw.trim().replaceAll('\\', '/');
  return trimmed.replace(/^\.\//, '').replace(/\/+$/, '');
}

function isGlobPattern(pattern: string): boolean {
  return /[*?[{!]/.test(pattern);
}

function workspaceDeclaresAnyDeps(pkg: Record<string, unknown>): boolean {
  for (const group of DEP_GROUPS) {
    if (Object.keys(toStringRecord(pkg[group])).length > 0) return true;
  }
  return false;
}

function toWorkspaceRecord(
  relPath: string,
  pkg: Record<string, unknown>,
  isRoot: boolean,
): DiscoveredWorkspace {
  return {
    relPath,
    name: typeof pkg.name === 'string' && pkg.name.trim().length > 0 ? pkg.name.trim() : null,
    version: typeof pkg.version === 'string' ? pkg.version : null,
    private: pkg.private === true,
    isRoot,
    dependencies: toStringRecord(pkg.dependencies),
    devDependencies: toStringRecord(pkg.devDependencies),
    optionalDependencies: toStringRecord(pkg.optionalDependencies),
    peerDependencies: toStringRecord(pkg.peerDependencies),
  };
}

function readJsonFileSync(absPath: string): Record<string, unknown> | null {
  if (!existsSync(absPath)) return null;
  const text = readFileSync(absPath, 'utf8');
  const parsed: unknown = Bun.JSONC.parse(text);
  return isPlainRecord(parsed) ? parsed : null;
}

function pathMatchesAnyGlob(relPath: string, globs: readonly Bun.Glob[]): boolean {
  for (const glob of globs) {
    // eslint-disable-next-line unicorn/prefer-regexp-test -- Bun.Glob.match() is not String.prototype.match()
    if (glob.match(relPath)) return true;
  }
  return false;
}

function extractWorkspaceConfig(rootPkg: Record<string, unknown>): {
  rawPatterns: string[];
  selfContained: string[];
  topCatalog: Record<string, string>;
  wsCatalog: Record<string, string>;
  topCatalogs: Record<string, Record<string, string>>;
  wsCatalogs: Record<string, Record<string, string>>;
} {
  const wsField = rootPkg.workspaces;
  let rawPatterns: string[] = [];
  let selfContained: string[] = [];
  let wsCatalog: Record<string, string> = {};
  const wsCatalogs: Record<string, Record<string, string>> = {};

  if (Array.isArray(wsField)) {
    rawPatterns = wsField.filter((item): item is string => typeof item === 'string');
  } else if (isPlainRecord(wsField)) {
    if (Array.isArray(wsField.packages)) {
      rawPatterns = wsField.packages.filter((item): item is string => typeof item === 'string');
    }
    if (Array.isArray(wsField.selfContained)) {
      selfContained = wsField.selfContained
        .filter((item): item is string => typeof item === 'string')
        .map((s) => normalizeWorkspacePattern(s))
        .sort(cmpStr);
    }
    wsCatalog = toStringRecord(wsField.catalog);
    if (isPlainRecord(wsField.catalogs)) {
      for (const name of Object.keys(wsField.catalogs).sort(cmpStr)) {
        wsCatalogs[name] = toStringRecord(wsField.catalogs[name]);
      }
    }
  }

  const topCatalog = toStringRecord(rootPkg.catalog);
  const topCatalogs: Record<string, Record<string, string>> = {};
  if (isPlainRecord(rootPkg.catalogs)) {
    for (const name of Object.keys(rootPkg.catalogs).sort(cmpStr)) {
      topCatalogs[name] = toStringRecord(rootPkg.catalogs[name]);
    }
  }

  return { rawPatterns, selfContained, topCatalog, wsCatalog, topCatalogs, wsCatalogs };
}

/**
 * Discovers root + Bun workspace packages matching `package.json#workspaces`.
 * Respects negative `!` patterns for globs while preserving explicit literal paths,
 * matching Bun's documented workspace glob semantics.
 */
export function discoverBunWorkspacesSync(
  rootDir: string,
  rootPkg: Record<string, unknown>,
): WorkspaceDiscoveryResult {
  const { rawPatterns, selfContained } = extractWorkspaceConfig(rootPkg);
  const positivePatterns: string[] = [];
  const negativePatterns: string[] = [];
  const explicitPaths = new Set<string>();
  const matchedDirs = new Set<string>();

  for (const raw of rawPatterns) {
    if (raw.trim().startsWith('!')) {
      const neg = normalizeWorkspacePattern(raw.trim().slice(1));
      if (neg) negativePatterns.push(neg);
    } else {
      const pos = normalizeWorkspacePattern(raw);
      if (pos) positivePatterns.push(pos);
    }
  }

  const negativeGlobs = negativePatterns.map((p) => new Bun.Glob(p));

  for (const pattern of positivePatterns) {
    if (!isGlobPattern(pattern)) {
      const abs = resolve(rootDir, pattern);
      if (existsSync(join(abs, 'package.json'))) {
        const rel = toPosix(relative(rootDir, abs));
        const key = rel === '' ? '' : rel;
        explicitPaths.add(key);
        matchedDirs.add(key);
      }
      continue;
    }

    const glob = new Bun.Glob(pattern);
    for (const hit of glob.scanSync({ cwd: rootDir, onlyFiles: false })) {
      const normalized = normalizeWorkspacePattern(hit);
      if (!normalized) continue;
      if (
        normalized === 'node_modules' ||
        normalized.startsWith('node_modules/') ||
        normalized.includes('/node_modules/') ||
        normalized === '.git' ||
        normalized.startsWith('.git/')
      ) {
        continue;
      }
      const abs = resolve(rootDir, normalized);
      let isDir: boolean;
      try {
        isDir = statSync(abs).isDirectory();
      } catch {
        continue;
      }
      if (!isDir) continue;
      if (!existsSync(join(abs, 'package.json'))) continue;
      matchedDirs.add(normalized);
    }
  }

  const workspaces: DiscoveredWorkspace[] = [toWorkspaceRecord('', rootPkg, true)];
  const skippedUnnamedWorkspaces: Array<{ relPath: string; hasDependencies: boolean }> = [];

  for (const relPath of [...matchedDirs].sort(cmpStr)) {
    if (relPath === '') continue;
    if (!explicitPaths.has(relPath) && pathMatchesAnyGlob(relPath, negativeGlobs)) {
      continue;
    }
    const pkgPath = join(rootDir, relPath, 'package.json');
    let pkg: Record<string, unknown> | null;
    try {
      pkg = readJsonFileSync(pkgPath);
    } catch {
      continue;
    }
    if (!pkg) continue;
    const ws = toWorkspaceRecord(relPath, pkg, false);
    if (!ws.name) {
      skippedUnnamedWorkspaces.push({ relPath, hasDependencies: workspaceDeclaresAnyDeps(pkg) });
      continue;
    }
    workspaces.push(ws);
  }

  return {
    patterns: positivePatterns,
    negativePatterns,
    selfContained,
    workspaces,
    skippedUnnamedWorkspaces,
  };
}

function isExactVersionRange(spec: string): boolean {
  const trimmed = spec.trim();
  if (!trimmed) return true;
  for (const prefix of NON_EXACT_PROTOCOL_PREFIXES) {
    if (trimmed.startsWith(prefix)) return true;
  }
  if (trimmed === '*' || trimmed === 'latest' || trimmed === 'next' || trimmed === 'canary') {
    return false;
  }
  if (/^[~^><=]|(?:\s\|\|\s)|(?:\s-\s)/.test(trimmed)) return false;
  if (/\b(?:x|X)\b/.test(trimmed)) return false;
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(trimmed);
}

function normalizeCatalogName(spec: string): string {
  const raw = spec.slice('catalog:'.length).trim();
  if (!raw || raw === 'default') return 'default';
  return raw;
}

function extractOverrideTargetPackageName(rawKey: string): string {
  const afterParent = rawKey.includes('>') ? (rawKey.split('>').pop() ?? rawKey) : rawKey;
  const key = afterParent.trim();
  if (key.startsWith('@')) {
    const slash = key.indexOf('/');
    const at = slash >= 0 ? key.indexOf('@', slash + 1) : -1;
    return at > 0 ? key.slice(0, at) : key;
  }
  const at = key.indexOf('@');
  return at > 0 ? key.slice(0, at) : key;
}

function collectOverrideCatalogRefs(
  overrides: Record<string, unknown>,
  parentKey: string,
  out: Array<{ packageName: string; rawSpec: string }>,
): void {
  for (const key of Object.keys(overrides).sort(cmpStr)) {
    const val = overrides[key];
    const effectiveKey = key === '.' && parentKey ? parentKey : key;
    if (typeof val === 'string' && val.startsWith('catalog:')) {
      out.push({
        packageName: extractOverrideTargetPackageName(effectiveKey),
        rawSpec: val,
      });
    } else if (isPlainRecord(val)) {
      collectOverrideCatalogRefs(val, effectiveKey, out);
    }
  }
}

function getWorkspaceDepGroup(
  ws: {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    optionalDependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
  },
  group: DepGroupName,
): Record<string, string> {
  return ws[group];
}

function detectWorkspaceCycles(
  workspaces: readonly DiscoveredWorkspace[],
  resolveTarget: (ws: DiscoveredWorkspace, depName: string, spec: string) => string | null,
): string[][] {
  const adj = new Map<string, string[]>();
  for (const ws of workspaces) {
    const deps = new Set<string>();
    for (const group of DEP_GROUPS) {
      const rec = getWorkspaceDepGroup(ws, group);
      for (const [depName, spec] of Object.entries(rec)) {
        if (!spec.startsWith('workspace:')) continue;
        const target = resolveTarget(ws, depName, spec);
        if (target !== null) deps.add(target);
      }
    }
    adj.set(ws.relPath, [...deps].sort(cmpStr));
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const seen = new Set<string>();
  const cycles: string[][] = [];

  const visit = (node: string): void => {
    state.set(node, 1);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 0) {
        visit(next);
      } else if (nextState === 1) {
        const idx = stack.indexOf(next);
        const cycle = [...stack.slice(idx), next];
        const key = [...new Set(cycle)].sort(cmpStr).join('|');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle.map((p) => (p === '' ? '<root>' : p)));
        }
      }
    }
    stack.pop();
    state.set(node, 2);
  };

  for (const node of [...adj.keys()].sort(cmpStr)) {
    if ((state.get(node) ?? 0) === 0) visit(node);
  }
  return cycles;
}

function sortFindings(findings: DepAuditFinding[]): DepAuditFinding[] {
  return [...findings].sort((a, b) => {
    const sev = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sev !== 0) return sev;
    const code = cmpStr(a.code, b.code);
    if (code !== 0) return code;
    return cmpStr(a.target, b.target);
  });
}

function emptyPmSection(): BunPmAuditSection {
  return {
    executed: false,
    hash: null,
    installedPackages: [],
    installedCount: 0,
    trustedPackages: [],
    licenses: null,
    untrusted: null,
    pkgFixDryRun: null,
    frozenLockfileCheck: null,
    pruneCheck: null,
    dedupeCheck: null,
    liveAudit: null,
  };
}

function parseTreePackageLines(stdout: string): string[] {
  const packages: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /[├└]──\s+(\S+)/.exec(line);
    if (match?.[1]) packages.push(match[1]);
  }
  return [...new Set(packages)].sort(cmpStr);
}

function parseLicensesJson(stdout: string): BunPmLicenseSummary | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  const byLicense: Record<string, number> = {};
  const unknownPackages = new Set<string>();
  let totalPackages = 0;
  for (const license of Object.keys(parsed).sort(cmpStr)) {
    const entries = parsed[license];
    if (!Array.isArray(entries)) continue;
    byLicense[license] = entries.length;
    totalPackages += entries.length;
    if (license.toLowerCase() === 'unknown') {
      for (const entry of entries) {
        if (isPlainRecord(entry) && typeof entry.name === 'string') {
          unknownPackages.add(entry.name);
        }
      }
    }
  }
  return {
    byLicense,
    totalPackages,
    unknownPackages: [...unknownPackages].sort(cmpStr),
  };
}

function parseUntrustedOutput(stdout: string, stderr: string): BunPmUntrustedSummary {
  const combined = `${stdout}\n${stderr}`;
  if (/Found\s+0\s+untrusted\s+dependencies/i.test(combined)) {
    return { count: 0, packages: [], cannotTrustByName: [] };
  }
  const packages = new Set<string>();
  const cannotTrust = new Set<string>();
  let lastPkg = '';
  for (const line of combined.split(/\r?\n/)) {
    const trimmed = line.trim();
    const pkgMatch = /^\.\/node_modules\/(\S+)\s+@(\S+)/.exec(trimmed);
    if (pkgMatch?.[1]) {
      lastPkg = `${pkgMatch[1]}@${pkgMatch[2]}`;
      packages.add(lastPkg);
    }
    if (/cannot be trusted by name/i.test(trimmed) && lastPkg) {
      cannotTrust.add(lastPkg);
    }
  }
  const countMatch = /Found\s+(\d+)\s+untrusted\s+dependenc/i.exec(combined);
  const parsedCount = countMatch?.[1] ? Number(countMatch[1]) : packages.size;
  return {
    count: Number.isFinite(parsedCount) ? Math.max(parsedCount, packages.size) : packages.size,
    packages: [...packages].sort(cmpStr),
    cannotTrustByName: [...cannotTrust].sort(cmpStr),
  };
}

function defaultPmRunner(args: readonly string[], cwd: string): BunPmCommandResult {
  const proc = Bun.spawnSync([process.execPath, ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

function collectBunPmAudit(params: {
  rootDir: string;
  runner: BunPmCommandRunner;
  includeLiveAudit: boolean;
  securityScanner: string | null;
  findings: DepAuditFinding[];
}): BunPmAuditSection {
  const { rootDir, runner, includeLiveAudit, securityScanner, findings } = params;

  const hashRes = runner(['pm', 'hash'], rootDir);
  const hash = hashRes.exitCode === 0 ? hashRes.stdout.trim() || null : null;

  const lsAllRes = runner(['pm', 'ls', '--all'], rootDir);
  const installedPackages = lsAllRes.exitCode === 0 ? parseTreePackageLines(lsAllRes.stdout) : [];

  const lsTrustedRes = runner(['pm', 'ls', '--trusted'], rootDir);
  const trustedPackages =
    lsTrustedRes.exitCode === 0 ? parseTreePackageLines(lsTrustedRes.stdout) : [];

  const licRes = runner(['pm', 'licenses', '--json'], rootDir);
  const licenses = licRes.exitCode === 0 ? parseLicensesJson(licRes.stdout) : null;
  if (licenses && licenses.unknownPackages.length > 0) {
    findings.push({
      code: 'unknown-package-license',
      severity: 'warn',
      scope: 'pm',
      target: licenses.unknownPackages.join(', '),
      message: `${licenses.unknownPackages.length} package(s) reported an Unknown license: ${licenses.unknownPackages.join(', ')}`,
      recommendation: 'Verify license compatibility with `bun pm licenses --long` before shipping.',
    });
  }

  const untrustedRes = runner(['pm', 'untrusted'], rootDir);
  const untrusted = parseUntrustedOutput(untrustedRes.stdout, untrustedRes.stderr);
  if (untrusted.count > 0) {
    findings.push({
      code: 'untrusted-lifecycle-scripts',
      severity: 'warn',
      scope: 'pm',
      target: untrusted.packages.join(', ') || 'node_modules',
      message: `${untrusted.count} untrusted package(s) have blocked lifecycle scripts${untrusted.cannotTrustByName.length > 0 ? ` (${untrusted.cannotTrustByName.length} cannot be trusted by name)` : ''}`,
      recommendation:
        'Review scripts with `bun pm untrusted` and explicitly trust only audited packages.',
    });
  }

  const pkgFixRes = runner(['pm', 'pkg', 'fix', '--dry-run'], rootDir);
  const pkgFixNeedsFix = pkgFixRes.exitCode === 0 && pkgFixRes.stdout.trim().length > 0;
  const pkgFixDryRun = { ok: pkgFixRes.exitCode === 0, needsFix: pkgFixNeedsFix };
  if (pkgFixNeedsFix) {
    findings.push({
      code: 'package-json-fixable',
      severity: 'warn',
      scope: 'pm',
      target: 'package.json',
      message: '`bun pm pkg fix --dry-run` reported auto-fixable package.json issues.',
      recommendation: 'Inspect with `bun pm pkg fix --dry-run` and apply fixes intentionally.',
    });
  }

  const frozenRes = runner(['install', '--frozen-lockfile', '--dry-run', '--offline'], rootDir);
  const frozenText = `${frozenRes.stderr}\n${frozenRes.stdout}`.trim();
  let frozenLockfileCheck: BunPmFrozenCheck;
  if (frozenRes.exitCode === 0) {
    frozenLockfileCheck = { status: 'ok', detail: 'Frozen lockfile check passed offline' };
  } else if (/no cached manifest|--offline|not found in cache/i.test(frozenText)) {
    frozenLockfileCheck = {
      status: 'skipped-offline-cache',
      detail: frozenText.split(/\r?\n/)[0] ?? 'Offline manifest cache unavailable',
    };
  } else if (/lockfile|frozen/i.test(frozenText)) {
    const detail = frozenText.split(/\r?\n/)[0] ?? 'Lockfile out of sync with package.json';
    frozenLockfileCheck = { status: 'mismatch', detail };
    findings.push({
      code: 'frozen-lockfile-mismatch',
      severity: 'error',
      scope: 'lockfile',
      target: 'bun.lock',
      message: `Frozen lockfile check failed: ${detail}`,
      recommendation: 'Reconcile `package.json` and `bun.lock` with `bun install`.',
    });
  } else {
    frozenLockfileCheck = {
      status: 'error',
      detail: frozenText.split(/\r?\n/)[0] ?? `exit ${frozenRes.exitCode}`,
    };
  }

  const pruneRes = runner(['prune', '--check'], rootDir);
  const pruneText = `${pruneRes.stdout}\n${pruneRes.stderr}`.trim();
  const removablePackages: string[] = [];
  for (const line of pruneText.split(/\r?\n/)) {
    const match = /^-\s+(\S+)/.exec(line.trim());
    if (match?.[1]) removablePackages.push(match[1]);
  }
  removablePackages.sort(cmpStr);
  let pruneCheck: BunPmPruneCheck;
  if (pruneRes.exitCode === 0) {
    pruneCheck = { ok: true, removablePackages: [], detail: 'node_modules matches bun.lock' };
  } else {
    const detail =
      pruneText.split(/\r?\n/).find((l) => /can be removed|error/i.test(l)) ??
      `bun prune --check exited with code ${pruneRes.exitCode}`;
    pruneCheck = { ok: false, removablePackages, detail };
    if (removablePackages.length > 0 || /can be removed/i.test(pruneText)) {
      findings.push({
        code: 'prunable-node-modules',
        severity: 'warn',
        scope: 'pm',
        target: removablePackages.join(', ') || 'node_modules',
        message: `${removablePackages.length || 'One or more'} stale package(s) in node_modules are not in bun.lock.`,
        recommendation:
          'Run `bun prune` to remove packages in node_modules that are not in bun.lock.',
      });
    }
  }

  const dedupeRes = runner(['dedupe', '--check'], rootDir);
  const dedupeText = `${dedupeRes.stdout}\n${dedupeRes.stderr}`.trim();
  let dedupeCheck: BunPmDedupeCheck;
  if (dedupeRes.exitCode === 0) {
    dedupeCheck = { ok: true, removableCount: 0, detail: 'No duplicate versions to dedupe' };
  } else {
    const countMatch = /(\d+)\s+(?:duplicate|package)/i.exec(dedupeText);
    const removableCount = countMatch?.[1] ? Math.max(1, Number(countMatch[1])) : 1;
    const detail =
      dedupeText.split(/\r?\n/).find((l) => /duplicate|can be removed|error/i.test(l)) ??
      `bun dedupe --check exited with code ${dedupeRes.exitCode}`;
    dedupeCheck = { ok: false, removableCount, detail };
    findings.push({
      code: 'dedupable-lockfile-packages',
      severity: 'warn',
      scope: 'lockfile',
      target: 'bun.lock',
      message: `bun.lock has removable duplicate version(s): ${detail}`,
      recommendation: 'Run `bun dedupe` to consolidate duplicate versions in bun.lock.',
    });
  }

  let liveAudit: BunPmLiveAuditSummary | null = null;
  if (includeLiveAudit) {
    const auditRes = runner(['audit', '--json'], rootDir);
    const severities: Record<string, number> = {};
    let vulnerabilities = 0;
    let rawError: string | undefined;
    try {
      const parsed: unknown = JSON.parse(auditRes.stdout.trim() || '{}');
      if (isPlainRecord(parsed)) {
        if (isPlainRecord(parsed.metadata) && isPlainRecord(parsed.metadata.vulnerabilities)) {
          for (const [sev, count] of Object.entries(parsed.metadata.vulnerabilities)) {
            if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
              severities[sev] = count;
              if (sev !== 'total') vulnerabilities += count;
            }
          }
          if (typeof parsed.metadata.vulnerabilities.total === 'number') {
            vulnerabilities = parsed.metadata.vulnerabilities.total;
          }
        } else {
          for (const [pkgName, list] of Object.entries(parsed)) {
            if (!Array.isArray(list)) continue;
            for (const adv of list) {
              if (!isPlainRecord(adv)) continue;
              const sev = typeof adv.severity === 'string' ? adv.severity : 'unknown';
              severities[sev] = (severities[sev] ?? 0) + 1;
              vulnerabilities += 1;
              findings.push({
                code: 'security-advisory',
                severity: sev === 'critical' || sev === 'high' ? 'error' : 'warn',
                scope: 'pm',
                target: pkgName,
                message: `Security advisory (${sev}) on ${pkgName}${typeof adv.title === 'string' ? `: ${adv.title}` : ''}`,
                recommendation: 'Run `bun audit` and upgrade or override the affected package.',
              });
            }
          }
        }
      }
    } catch (err) {
      rawError = err instanceof Error ? err.message : String(err);
    }
    if (auditRes.exitCode !== 0 && vulnerabilities === 0 && !rawError) {
      rawError = auditRes.stderr.trim() || `bun audit exited with code ${auditRes.exitCode}`;
    }
    liveAudit = { executed: true, vulnerabilities, severities, ...(rawError ? { rawError } : {}) };
    if (vulnerabilities > 0 && !findings.some((f) => f.code === 'security-advisory')) {
      findings.push({
        code: 'security-advisory',
        severity: (severities.critical ?? 0) > 0 || (severities.high ?? 0) > 0 ? 'error' : 'warn',
        scope: 'pm',
        target: 'bun.lock',
        message: `bun audit reported ${vulnerabilities} vulnerability/ies.`,
        recommendation: 'Run `bun audit` or `bun audit fix --dry-run` to review remediations.',
      });
    }
    if (securityScanner) {
      const scanRes = runner(['pm', 'scan'], rootDir);
      if (scanRes.exitCode !== 0) {
        findings.push({
          code: 'pm-scan-failed',
          severity: 'warn',
          scope: 'pm',
          target: securityScanner,
          message: `bun pm scan exited with code ${scanRes.exitCode}.`,
          recommendation: 'Inspect security scanner output via `bun pm scan`.',
        });
      }
    }
  }

  return {
    executed: true,
    hash,
    installedPackages,
    installedCount: installedPackages.length,
    trustedPackages,
    licenses,
    untrusted,
    pkgFixDryRun,
    frozenLockfileCheck,
    pruneCheck,
    dedupeCheck,
    liveAudit,
  };
}

function resolveWorkspaceTarget(
  ws: DiscoveredWorkspace,
  depName: string,
  spec: string,
  workspacesByName: ReadonlyMap<string, DiscoveredWorkspace>,
  workspacesByPath: ReadonlyMap<string, DiscoveredWorkspace>,
  rootDir: string,
): { target: DiscoveredWorkspace | null; reason: string } {
  const payload = spec.slice('workspace:'.length);
  if (payload.startsWith('./') || payload.startsWith('../')) {
    const absTarget = resolve(join(rootDir, ws.relPath), payload);
    const relTarget = toPosix(relative(rootDir, absTarget));
    const key = relTarget === '' ? '' : relTarget;
    const found = workspacesByPath.get(key) ?? null;
    return { target: found, reason: found ? 'ok' : `no workspace at path "${payload}"` };
  }
  const aliasAt = payload.startsWith('@')
    ? payload.indexOf('@', payload.indexOf('/') + 1)
    : payload.indexOf('@');
  if (aliasAt > 0) {
    const aliasedName = payload.slice(0, aliasAt);
    const found = workspacesByName.get(aliasedName) ?? null;
    return {
      target: found,
      reason: found ? 'ok' : `no workspace named "${aliasedName}"`,
    };
  }
  const found = workspacesByName.get(depName) ?? null;
  return { target: found, reason: found ? 'ok' : `no workspace named "${depName}"` };
}

function checkDepRecordDiff(
  wsLabel: string,
  group: DepGroupName,
  declared: Record<string, string>,
  locked: Record<string, string>,
  findings: DepAuditFinding[],
): void {
  for (const [dep, spec] of Object.entries(declared)) {
    if (!(dep in locked)) {
      findings.push({
        code: 'lockfile-dep-drift',
        severity: 'error',
        scope: 'lockfile',
        target: `${wsLabel}:${group}.${dep}`,
        message: `Declared ${group}.${dep}="${spec}" in ${wsLabel} is missing from bun.lock.`,
        recommendation: 'Run `bun install` to synchronize bun.lock with package.json.',
      });
    } else if (locked[dep] !== spec) {
      findings.push({
        code: 'lockfile-dep-drift',
        severity: 'error',
        scope: 'lockfile',
        target: `${wsLabel}:${group}.${dep}`,
        message: `Declared ${group}.${dep}="${spec}" in ${wsLabel} differs from bun.lock ("${locked[dep]}").`,
        recommendation: 'Run `bun install` to synchronize bun.lock with package.json.',
      });
    }
  }
  for (const [dep, spec] of Object.entries(locked)) {
    if (!(dep in declared)) {
      findings.push({
        code: 'lockfile-extra-dep',
        severity: 'warn',
        scope: 'lockfile',
        target: `${wsLabel}:${group}.${dep}`,
        message: `bun.lock lists ${group}.${dep}="${spec}" in ${wsLabel}, which is not declared in package.json.`,
        recommendation: 'Run `bun install` to prune stale lockfile entries.',
      });
    }
  }
}

/**
 * Pure synchronous static dependency audit over `package.json`, `bunfig.toml`,
 * `.bun-version`, and `bun.lock` (`Bun.JSONC.parse`). Runs zero subprocesses and
 * performs zero network I/O.
 */
export function auditBunDependenciesStaticSync(rootDir: string): BunDependencyAuditReport {
  const absRoot = resolve(rootDir);
  const findings: DepAuditFinding[] = [];

  const bunVersionPath = join(absRoot, '.bun-version');
  const pinnedBunVersion = existsSync(bunVersionPath)
    ? readFileSync(bunVersionPath, 'utf8').trim() || null
    : null;

  const bunfigPath = join(absRoot, 'bunfig.toml');
  let bunfig = emptyBunfigPolicy();
  if (existsSync(bunfigPath)) {
    try {
      bunfig = parseBunfigInstallPolicy(readFileSync(bunfigPath, 'utf8'));
    } catch (err) {
      findings.push({
        code: 'corrupt-bunfig',
        severity: 'error',
        scope: 'bunfig',
        target: 'bunfig.toml',
        message: err instanceof Error ? err.message : String(err),
        recommendation: 'Fix TOML syntax in bunfig.toml.',
      });
    }
  }

  if (bunfig.present) {
    if (bunfig.saveTextLockfile === false) {
      findings.push({
        code: 'bunfig-install-policy',
        severity: 'warn',
        scope: 'bunfig',
        target: 'bunfig.toml:[install].saveTextLockfile',
        message:
          'saveTextLockfile is disabled; text bun.lock enables Bun.JSONC auditing and clean diffs.',
        recommendation: 'Set `saveTextLockfile = true` under `[install]` in bunfig.toml.',
      });
    }
    if (bunfig.auto !== 'disable') {
      findings.push({
        code: 'bunfig-install-policy',
        severity: 'warn',
        scope: 'bunfig',
        target: 'bunfig.toml:[install].auto',
        message: `install.auto is "${bunfig.auto ?? 'auto'}" instead of "disable".`,
        recommendation:
          'Set `auto = "disable"` under `[install]` to prevent surprise runtime installs.',
      });
    }
  }

  const rootPkgPath = join(absRoot, 'package.json');
  const rootPkg = existsSync(rootPkgPath) ? (readJsonFileSync(rootPkgPath) ?? {}) : {};
  const wsConfig = extractWorkspaceConfig(rootPkg);
  const discovery = discoverBunWorkspacesSync(absRoot, rootPkg);

  for (const skipped of discovery.skippedUnnamedWorkspaces) {
    if (skipped.hasDependencies) {
      findings.push({
        code: 'unnamed-workspace-with-deps',
        severity: 'warn',
        scope: 'workspaces',
        target: skipped.relPath,
        message: `Matched workspace package.json at "${skipped.relPath}" has no "name" field and declares dependencies; Bun skips installing it.`,
        recommendation:
          'Add a unique "name" field or exclude this directory with a negative `!` glob.',
      });
    }
  }

  const foreignLockfiles = FOREIGN_LOCKFILES.filter((name) => existsSync(join(absRoot, name)));
  for (const name of foreignLockfiles) {
    findings.push({
      code: 'legacy-or-foreign-lockfile',
      severity: 'warn',
      scope: 'lockfile',
      target: name,
      message: `Found legacy or foreign lockfile "${name}" alongside Bun project.`,
      recommendation:
        name === 'bun.lockb'
          ? 'Migrate to text `bun.lock` (`bun install --save-text-lockfile --frozen-lockfile --lockfile-only`) and remove `bun.lockb`.'
          : `Remove "${name}" after verifying \`bun.lock\` via \`bun pm migrate\`.`,
    });
  }

  const bunLockPath = join(absRoot, 'bun.lock');
  let bunLockSha256: string | null = null;
  let parsedLock: ParsedBunLock | null = null;
  let lockParseError: string | null = null;
  if (!existsSync(bunLockPath)) {
    findings.push({
      code: 'missing-bun-lock',
      severity: 'error',
      scope: 'lockfile',
      target: 'bun.lock',
      message: 'Missing text lockfile bun.lock.',
      recommendation: 'Run `bun install --lockfile-only` with `saveTextLockfile = true`.',
    });
  } else {
    const lockBytes = readFileSync(bunLockPath);
    bunLockSha256 = sha256Hex(lockBytes);
    try {
      parsedLock = parseBunLockText(new TextDecoder().decode(lockBytes));
    } catch (err) {
      lockParseError = err instanceof Error ? err.message : String(err);
      findings.push({
        code: 'corrupt-bun-lock',
        severity: 'error',
        scope: 'lockfile',
        target: 'bun.lock',
        message: lockParseError,
        recommendation: 'Regenerate `bun.lock` with `bun install --lockfile-only`.',
      });
    }
  }

  if (parsedLock && discovery.workspaces.length > 1 && parsedLock.configVersion === 0) {
    findings.push({
      code: 'bunfig-install-policy',
      severity: 'info',
      scope: 'bunfig',
      target: 'bun.lock:configVersion',
      message: 'Workspace monorepo uses legacy configVersion=0 (default hoisted linker).',
      recommendation:
        'Set `linker = "isolated"` in bunfig.toml or upgrade to configVersion=1 to prevent phantom dependencies.',
    });
  }

  // Toolchain drift: .bun-version vs Bun.version and @types/bun
  if (pinnedBunVersion) {
    if (pinnedBunVersion !== Bun.version) {
      findings.push({
        code: 'toolchain-version-drift',
        severity: 'warn',
        scope: 'toolchain',
        target: '.bun-version',
        message: `Running Bun ${Bun.version}, but .bun-version pins ${pinnedBunVersion}.`,
        recommendation: `Switch to Bun ${pinnedBunVersion} or update .bun-version intentionally.`,
      });
    }
    const rootWs = discovery.workspaces[0];
    const typesBunSpec =
      rootWs?.devDependencies['@types/bun'] ?? rootWs?.dependencies['@types/bun'];
    if (
      typesBunSpec &&
      isExactVersionRange(typesBunSpec) &&
      !typesBunSpec.startsWith('catalog:') &&
      typesBunSpec !== pinnedBunVersion
    ) {
      findings.push({
        code: 'toolchain-version-drift',
        severity: 'warn',
        scope: 'toolchain',
        target: '@types/bun',
        message: `@types/bun is pinned to ${typesBunSpec}, while .bun-version pins ${pinnedBunVersion}.`,
        recommendation: `Align @types/bun with ${pinnedBunVersion} for accurate Bun API types.`,
      });
    }
  }

  // Overrides & resolutions conflict / drift
  const hasOverrides =
    isPlainRecord(rootPkg.overrides) && Object.keys(rootPkg.overrides).length > 0;
  const hasResolutions =
    isPlainRecord(rootPkg.resolutions) && Object.keys(rootPkg.resolutions).length > 0;
  if (hasOverrides && hasResolutions) {
    findings.push({
      code: 'overrides-resolutions-conflict',
      severity: 'warn',
      scope: 'workspaces',
      target: 'package.json',
      message:
        'Root package.json defines both "overrides" and "resolutions"; Bun ignores "resolutions" when "overrides" is present.',
      recommendation:
        'Consolidate all version overrides into "overrides" and remove "resolutions".',
    });
  }
  if (
    parsedLock &&
    hasOverrides &&
    stableJson(rootPkg.overrides) !== stableJson(parsedLock.overrides)
  ) {
    findings.push({
      code: 'overrides-lockfile-drift',
      severity: 'warn',
      scope: 'lockfile',
      target: 'overrides',
      message: 'Root package.json "overrides" differs from bun.lock "overrides".',
      recommendation: 'Run `bun install` to reconcile overrides into bun.lock.',
    });
  }

  // Build merged catalog definitions and validate default collisions
  const defaultCatalog: Record<string, string> = {};
  const namedCatalogs: Record<string, Record<string, string>> = {};
  const mergeIntoDefault = (source: Record<string, string>, label: string): void => {
    for (const [pkg, range] of Object.entries(source)) {
      if (pkg in defaultCatalog && defaultCatalog[pkg] !== range) {
        findings.push({
          code: 'duplicate-default-catalog-entry',
          severity: 'error',
          scope: 'catalog',
          target: `default:${pkg}`,
          message: `Conflicting default catalog range for "${pkg}" (${defaultCatalog[pkg]} vs ${range} in ${label}).`,
          recommendation:
            'Define each package only once in either `catalog` or `catalogs.default`.',
        });
      }
      defaultCatalog[pkg] = range;
    }
  };
  mergeIntoDefault(wsConfig.topCatalog, 'catalog');
  mergeIntoDefault(wsConfig.wsCatalog, 'workspaces.catalog');

  const mergeNamedCatalogs = (
    source: Record<string, Record<string, string>>,
    label: string,
  ): void => {
    for (const [catName, entries] of Object.entries(source)) {
      if (catName === 'default') {
        for (const [pkg, range] of Object.entries(entries)) {
          if (pkg in defaultCatalog) {
            findings.push({
              code: 'duplicate-default-catalog-entry',
              severity: 'error',
              scope: 'catalog',
              target: `default:${pkg}`,
              message: `Package "${pkg}" is listed in both \`catalog\` and \`${label}.default\`, which Bun treats as an error.`,
              recommendation: `Keep "${pkg}" only in \`catalog\` or only in \`catalogs.default\`.`,
            });
          } else {
            defaultCatalog[pkg] = range;
          }
        }
        continue;
      }
      const target = (namedCatalogs[catName] ??= {});
      for (const [pkg, range] of Object.entries(entries)) {
        if (pkg in target && target[pkg] !== range) {
          findings.push({
            code: 'duplicate-default-catalog-entry',
            severity: 'error',
            scope: 'catalog',
            target: `${catName}:${pkg}`,
            message: `Conflicting range for "${pkg}" in catalog "${catName}" (${target[pkg]} vs ${range} in ${label}.${catName}).`,
            recommendation: `Define "${pkg}" once in catalog "${catName}".`,
          });
        }
        target[pkg] = range;
      }
    }
  };
  mergeNamedCatalogs(wsConfig.topCatalogs, 'catalogs');
  mergeNamedCatalogs(wsConfig.wsCatalogs, 'workspaces.catalogs');

  const lookupCatalog = (catalogName: string, packageName: string): string | null => {
    if (catalogName === 'default') return defaultCatalog[packageName] ?? null;
    return namedCatalogs[catalogName]?.[packageName] ?? null;
  };

  // Validate unpinned catalog entries under exact = true
  if (bunfig.exact === true) {
    for (const [pkg, range] of Object.entries(defaultCatalog)) {
      if (!isExactVersionRange(range)) {
        findings.push({
          code: 'unpinned-catalog-version',
          severity: 'warn',
          scope: 'catalog',
          target: `default:${pkg}`,
          message: `Catalog entry "default:${pkg}" uses non-exact range "${range}" while [install] exact = true.`,
          recommendation: `Pin "${pkg}" to an exact semver version in the catalog.`,
        });
      }
    }
    for (const [catName, entries] of Object.entries(namedCatalogs)) {
      for (const [pkg, range] of Object.entries(entries)) {
        if (!isExactVersionRange(range)) {
          findings.push({
            code: 'unpinned-catalog-version',
            severity: 'warn',
            scope: 'catalog',
            target: `${catName}:${pkg}`,
            message: `Catalog entry "${catName}:${pkg}" uses non-exact range "${range}" while [install] exact = true.`,
            recommendation: `Pin "${pkg}" to an exact semver version in catalog "${catName}".`,
          });
        }
      }
    }
  }

  // Catalog drift against bun.lock
  if (parsedLock) {
    const lockedCatalogMatch =
      stableJson(defaultCatalog) === stableJson(parsedLock.catalog) &&
      stableJson(namedCatalogs) === stableJson(parsedLock.catalogs);
    if (!lockedCatalogMatch) {
      findings.push({
        code: 'catalog-lockfile-drift',
        severity: 'error',
        scope: 'catalog',
        target: 'bun.lock:catalog',
        message: 'Catalog definitions in package.json differ from bun.lock.',
        recommendation: 'Run `bun install` to update catalog entries and resolutions in bun.lock.',
      });
    }
  }

  // Scan workspaces for catalog refs, unpinned direct deps, shared deps, and workspace: refs
  const catalogRefs: CatalogReference[] = [];
  const usedCatalogKeys = new Set<string>();
  const workspacesByName = new Map<string, DiscoveredWorkspace>();
  const workspacesByPath = new Map<string, DiscoveredWorkspace>();
  for (const ws of discovery.workspaces) {
    workspacesByPath.set(ws.relPath, ws);
    if (ws.name) workspacesByName.set(ws.name, ws);
  }

  const sharedDepTracker = new Map<string, Record<string, string>>();
  for (const ws of discovery.workspaces) {
    const wsLabel = ws.relPath === '' ? '<root>' : ws.relPath;
    for (const group of DEP_GROUPS) {
      const deps = getWorkspaceDepGroup(ws, group);
      for (const [pkg, spec] of Object.entries(deps)) {
        if (spec.startsWith('catalog:')) {
          const catalogName = normalizeCatalogName(spec);
          const resolvedRange = lookupCatalog(catalogName, pkg);
          const ok = resolvedRange !== null;
          if (ok) usedCatalogKeys.add(`${catalogName}:${pkg}`);
          catalogRefs.push({
            workspacePath: ws.relPath,
            workspaceName: ws.name ?? wsLabel,
            depGroup: group,
            packageName: pkg,
            rawSpec: spec,
            catalogName,
            resolvedRange,
            ok,
          });
          if (!ok) {
            findings.push({
              code: 'unresolved-catalog-ref',
              severity: 'error',
              scope: 'catalog',
              target: `${wsLabel}:${group}.${pkg}`,
              message: `Unresolved catalog reference "${spec}" for "${pkg}" in ${wsLabel}.`,
              recommendation:
                catalogName === 'default'
                  ? `Add "${pkg}" to root \`catalog\` in package.json.`
                  : `Add "${pkg}" to root \`catalogs.${catalogName}\` in package.json.`,
            });
          }
        } else if (spec.startsWith('workspace:')) {
          const resolvedWs = resolveWorkspaceTarget(
            ws,
            pkg,
            spec,
            workspacesByName,
            workspacesByPath,
            absRoot,
          );
          if (!resolvedWs.target) {
            findings.push({
              code: 'unresolved-workspace-ref',
              severity: 'error',
              scope: 'workspaces',
              target: `${wsLabel}:${group}.${pkg}`,
              message: `Unresolved workspace reference "${spec}" for "${pkg}" in ${wsLabel}: ${resolvedWs.reason}.`,
              recommendation:
                'Verify workspace package name/path matches root `workspaces` patterns.',
            });
          }
        } else {
          if (bunfig.exact === true && !isExactVersionRange(spec)) {
            findings.push({
              code: 'unpinned-direct-dep',
              severity: 'warn',
              scope: 'bunfig',
              target: `${wsLabel}:${group}.${pkg}`,
              message: `Direct dependency ${pkg}="${spec}" in ${wsLabel} is non-exact while [install] exact = true.`,
              recommendation: `Pin "${pkg}" to an exact semver version (or move it to a pinned catalog).`,
            });
          }
          const byWs = sharedDepTracker.get(pkg) ?? {};
          byWs[wsLabel] = spec;
          sharedDepTracker.set(pkg, byWs);
        }
      }
    }
  }

  // Root overrides catalog refs
  if (isPlainRecord(rootPkg.overrides)) {
    const overrideRefs: Array<{ packageName: string; rawSpec: string }> = [];
    collectOverrideCatalogRefs(rootPkg.overrides, '', overrideRefs);
    for (const ref of overrideRefs) {
      const catalogName = normalizeCatalogName(ref.rawSpec);
      const resolvedRange = lookupCatalog(catalogName, ref.packageName);
      const ok = resolvedRange !== null;
      if (ok) usedCatalogKeys.add(`${catalogName}:${ref.packageName}`);
      catalogRefs.push({
        workspacePath: '',
        workspaceName: discovery.workspaces[0]?.name ?? '<root>',
        depGroup: 'overrides',
        packageName: ref.packageName,
        rawSpec: ref.rawSpec,
        catalogName,
        resolvedRange,
        ok,
      });
      if (!ok) {
        findings.push({
          code: 'unresolved-catalog-ref',
          severity: 'error',
          scope: 'catalog',
          target: `<root>:overrides.${ref.packageName}`,
          message: `Override "${ref.packageName}" references missing catalog entry "${ref.rawSpec}".`,
          recommendation:
            catalogName === 'default'
              ? `Add "${ref.packageName}" to root \`catalog\`.`
              : `Add "${ref.packageName}" to root \`catalogs.${catalogName}\`.`,
        });
      }
    }
  }

  // Unused catalog entries
  const unusedEntries: Array<{ catalogName: string; packageName: string; range: string }> = [];
  for (const [pkg, range] of Object.entries(defaultCatalog)) {
    if (!usedCatalogKeys.has(`default:${pkg}`)) {
      unusedEntries.push({ catalogName: 'default', packageName: pkg, range });
      findings.push({
        code: 'unused-catalog-entry',
        severity: 'warn',
        scope: 'catalog',
        target: `default:${pkg}`,
        message: `Catalog entry "default:${pkg}" (${range}) is not referenced by any workspace or override.`,
        recommendation: 'Reference it via `"catalog:"` or remove the stale entry.',
      });
    }
  }
  for (const [catName, entries] of Object.entries(namedCatalogs)) {
    for (const [pkg, range] of Object.entries(entries)) {
      if (!usedCatalogKeys.has(`${catName}:${pkg}`)) {
        unusedEntries.push({ catalogName: catName, packageName: pkg, range });
        findings.push({
          code: 'unused-catalog-entry',
          severity: 'warn',
          scope: 'catalog',
          target: `${catName}:${pkg}`,
          message: `Catalog entry "${catName}:${pkg}" (${range}) is not referenced by any workspace or override.`,
          recommendation: `Reference it via \`"catalog:${catName}"\` or remove the stale entry.`,
        });
      }
    }
  }

  // Uncataloged shared dependencies across >= 2 workspaces
  const uncatalogedSharedDeps: Array<{
    packageName: string;
    specsByWorkspace: Record<string, string>;
    divergent: boolean;
  }> = [];
  if (discovery.workspaces.length >= 2) {
    for (const pkg of [...sharedDepTracker.keys()].sort(cmpStr)) {
      const specsByWorkspace = sharedDepTracker.get(pkg)!;
      const wsKeys = Object.keys(specsByWorkspace).sort(cmpStr);
      if (wsKeys.length < 2) continue;
      const sortedSpecs: Record<string, string> = {};
      const distinct = new Set<string>();
      for (const k of wsKeys) {
        const v = specsByWorkspace[k]!;
        sortedSpecs[k] = v;
        distinct.add(v);
      }
      const divergent = distinct.size > 1;
      uncatalogedSharedDeps.push({ packageName: pkg, specsByWorkspace: sortedSpecs, divergent });
      findings.push({
        code: 'uncataloged-shared-dep',
        severity: divergent ? 'warn' : 'info',
        scope: 'catalog',
        target: pkg,
        message: divergent
          ? `"${pkg}" has divergent versions across ${wsKeys.length} workspaces: ${wsKeys.map((k) => `${k}=${sortedSpecs[k]}`).join(', ')}.`
          : `"${pkg}" is repeated identically across ${wsKeys.length} workspaces without a catalog.`,
        recommendation: divergent
          ? `Centralize "${pkg}" in root \`catalog\` and align workspaces to \`"catalog:"\`.`
          : `Consider moving "${pkg}" into root \`catalog\` for single-source updates.`,
      });
    }
  }

  // Workspace cycles
  const cycles = detectWorkspaceCycles(discovery.workspaces, (ws, depName, spec) => {
    const resolved = resolveWorkspaceTarget(
      ws,
      depName,
      spec,
      workspacesByName,
      workspacesByPath,
      absRoot,
    );
    return resolved.target ? resolved.target.relPath : null;
  });
  for (const cycle of cycles) {
    findings.push({
      code: 'workspace-dependency-cycle',
      severity: 'error',
      scope: 'workspaces',
      target: cycle.join(' -> '),
      message: `Circular workspace dependency detected: ${cycle.join(' -> ')}.`,
      recommendation:
        'Extract shared types/helpers into a leaf workspace package to break the cycle.',
    });
  }

  // selfContained validation
  for (const entry of discovery.selfContained) {
    const exists = workspacesByPath.has(entry) || workspacesByName.has(entry);
    if (!exists) {
      findings.push({
        code: 'unknown-self-contained-workspace',
        severity: 'warn',
        scope: 'workspaces',
        target: entry,
        message: `workspaces.selfContained references unknown workspace "${entry}".`,
        recommendation: 'Use an exact workspace path or package name from `workspaces.packages`.',
      });
    }
  }
  if (discovery.selfContained.length > 0 && bunfig.linker === 'isolated') {
    findings.push({
      code: 'redundant-self-contained',
      severity: 'info',
      scope: 'workspaces',
      target: 'workspaces.selfContained',
      message:
        'workspaces.selfContained has no effect when [install] linker = "isolated" because every package already has its own dependency directory.',
      recommendation: 'Remove `selfContained` if staying on the isolated linker.',
    });
  }

  // Workspace <-> bun.lock cross-checks
  if (parsedLock) {
    for (const ws of discovery.workspaces) {
      const wsLabel = ws.relPath === '' ? '<root>' : ws.relPath;
      const lockedWs = parsedLock.workspaces[ws.relPath];
      if (!lockedWs) {
        findings.push({
          code: 'workspace-missing-from-lockfile',
          severity: 'error',
          scope: 'workspaces',
          target: wsLabel,
          message: `Workspace "${wsLabel}" (${ws.name ?? 'unnamed'}) is missing from bun.lock.`,
          recommendation: 'Run `bun install` to record this workspace in bun.lock.',
        });
        continue;
      }
      if (ws.name && lockedWs.name && ws.name !== lockedWs.name) {
        findings.push({
          code: 'workspace-name-drift',
          severity: 'warn',
          scope: 'workspaces',
          target: wsLabel,
          message: `Workspace "${wsLabel}" name is "${ws.name}" in package.json but "${lockedWs.name}" in bun.lock.`,
          recommendation: 'Run `bun install` to refresh workspace metadata in bun.lock.',
        });
      }
      for (const group of DEP_GROUPS) {
        checkDepRecordDiff(wsLabel, group, ws[group], lockedWs[group], findings);
      }
    }
    for (const lockedKey of Object.keys(parsedLock.workspaces).sort(cmpStr)) {
      if (!workspacesByPath.has(lockedKey)) {
        const label = lockedKey === '' ? '<root>' : lockedKey;
        findings.push({
          code: 'workspace-stale-in-lockfile',
          severity: 'warn',
          scope: 'workspaces',
          target: label,
          message: `bun.lock contains workspace "${label}" which is no longer matched by root package.json.`,
          recommendation: 'Run `bun install` to prune removed workspaces from bun.lock.',
        });
      }
    }
  }

  // Lockfile package integrity & duplicate versions
  const packages = parsedLock?.packages ?? [];
  let registryPackageCount = 0;
  let platformOptionalCount = 0;
  let missingIntegrityCount = 0;
  const versionsByName = new Map<string, Set<string>>();

  for (const pkg of packages) {
    if (pkg.isPlatformOptional) platformOptionalCount += 1;
    if (pkg.sourceKind === 'registry') {
      registryPackageCount += 1;
      if (!pkg.hasIntegrity) {
        missingIntegrityCount += 1;
        findings.push({
          code: 'missing-package-integrity',
          severity: 'warn',
          scope: 'lockfile',
          target: pkg.specifier,
          message: `Registry package "${pkg.specifier}" is missing a sha512 integrity hash in bun.lock.`,
          recommendation: 'Regenerate `bun.lock` with `bun install` to restore integrity metadata.',
        });
      }
    }
    if (pkg.version) {
      const set = versionsByName.get(pkg.name) ?? new Set<string>();
      set.add(pkg.version);
      versionsByName.set(pkg.name, set);
    }
  }

  const duplicatePackageNames: Array<{ name: string; versions: string[] }> = [];
  for (const name of [...versionsByName.keys()].sort(cmpStr)) {
    const versions = [...versionsByName.get(name)!].sort(cmpStr);
    if (versions.length > 1) {
      duplicatePackageNames.push({ name, versions });
      findings.push({
        code: 'duplicate-package-version',
        severity: 'info',
        scope: 'lockfile',
        target: name,
        message: `Package "${name}" resolves to ${versions.length} versions: ${versions.join(', ')}.`,
        recommendation:
          'Run `bun pm why ' + name + '` to inspect or deduplicate via overrides/catalog.',
      });
    }
  }

  // Replaceable dependencies (Bun 1.5 built-ins / repo-local helpers) + exclusive transitive impact
  const replaceableEntries = findReplaceableBunDependencies(discovery.workspaces, parsedLock);
  const uniqueRemovablePackages = new Set<string>();
  for (const entry of replaceableEntries) {
    uniqueRemovablePackages.add(entry.packageName);
    for (const transitive of entry.exclusiveTransitivePackages) {
      uniqueRemovablePackages.add(transitive);
    }
    const transitiveNote =
      entry.exclusiveTransitiveCount > 0
        ? ` (removes ${entry.totalRemovablePackages} packages incl. exclusive transitives: ${entry.exclusiveTransitivePackages.slice(0, 5).join(', ')}${entry.exclusiveTransitiveCount > 5 ? ', ...' : ''})`
        : '';
    findings.push({
      code: 'replaceable-bun-native-dep',
      severity: 'warn',
      scope: 'toolchain',
      target: `${entry.workspace}:${entry.depGroup}.${entry.packageName}`,
      message: `Dependency "${entry.packageName}" (${entry.category}) is replaceable without third-party packages${transitiveNote}.`,
      recommendation: entry.replacement,
    });
  }

  const sortedFindings = sortFindings(findings);
  const errors = sortedFindings.filter((f) => f.severity === 'error').length;
  const warnings = sortedFindings.filter((f) => f.severity === 'warn').length;
  const info = sortedFindings.filter((f) => f.severity === 'info').length;
  const totalCatalogEntries =
    Object.keys(defaultCatalog).length +
    Object.values(namedCatalogs).reduce((sum, rec) => sum + Object.keys(rec).length, 0);

  return {
    provenance: {
      rootDir: absRoot,
      bunVersion: Bun.version,
      pinnedBunVersion,
      bunLockSha256,
      parser: 'Bun.JSONC',
    },
    bunfig,
    lockfile: {
      present: parsedLock !== null || lockParseError !== null,
      parseError: lockParseError,
      lockfileVersion: parsedLock?.lockfileVersion ?? null,
      configVersion: parsedLock?.configVersion ?? null,
      packageCount: packages.length,
      registryPackageCount,
      platformOptionalCount,
      missingIntegrityCount,
      duplicatePackageNames,
      patchedCount: Object.keys(parsedLock?.patchedDependencies ?? {}).length,
      trustedDependencies: parsedLock?.trustedDependencies ?? [],
      foreignLockfiles: [...foreignLockfiles],
    },
    workspaces: {
      patterns: discovery.patterns,
      negativePatterns: discovery.negativePatterns,
      selfContained: discovery.selfContained,
      count: discovery.workspaces.length,
      discovered: discovery.workspaces.map((ws) => ({
        relPath: ws.relPath,
        name: ws.name,
        version: ws.version,
        private: ws.private,
        isRoot: ws.isRoot,
        declaredDepsCount:
          Object.keys(ws.dependencies).length +
          Object.keys(ws.devDependencies).length +
          Object.keys(ws.optionalDependencies).length +
          Object.keys(ws.peerDependencies).length,
      })),
      skippedUnnamed: discovery.skippedUnnamedWorkspaces,
      cycles,
    },
    catalogs: {
      defaultEntries: defaultCatalog,
      namedCatalogs,
      totalEntries: totalCatalogEntries,
      references: catalogRefs,
      unusedEntries,
      uncatalogedSharedDeps,
    },
    replaceable: {
      count: replaceableEntries.length,
      totalRemovablePackages: uniqueRemovablePackages.size,
      entries: replaceableEntries,
    },
    pm: emptyPmSection(),
    findings: sortedFindings,
    summary: {
      errors,
      warnings,
      info,
      totalFindings: sortedFindings.length,
      ok: errors === 0,
    },
  };
}

/**
 * Full dependency audit combining static `Bun.JSONC` / `Bun.TOML` / workspace /
 * catalog scanning with optional local `bun pm` checks (and explicit opt-in live
 * `bun audit` / `bun pm scan`).
 */
export function auditBunDependencies(
  options: BunDependencyAuditOptions = {},
): Promise<BunDependencyAuditReport> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const report = auditBunDependenciesStaticSync(rootDir);
  const includePm = options.includePm ?? true;
  if (!includePm) return Promise.resolve(report);

  const extraFindings = [...report.findings];
  const pm = collectBunPmAudit({
    rootDir,
    runner: options.pmRunner ?? defaultPmRunner,
    includeLiveAudit: options.includeLiveAudit ?? false,
    securityScanner: report.bunfig.securityScanner,
    findings: extraFindings,
  });
  const sortedFindings = sortFindings(extraFindings);
  const errors = sortedFindings.filter((f) => f.severity === 'error').length;
  const warnings = sortedFindings.filter((f) => f.severity === 'warn').length;
  const info = sortedFindings.filter((f) => f.severity === 'info').length;

  return Promise.resolve({
    ...report,
    pm,
    findings: sortedFindings,
    summary: {
      errors,
      warnings,
      info,
      totalFindings: sortedFindings.length,
      ok: errors === 0,
    },
  });
}

/** Plain-text report formatter for CLI output. */
export function formatBunDependencyAuditText(report: BunDependencyAuditReport): string {
  const lf = report.lockfile;
  const bf = report.bunfig;
  const lines = [
    `Bun Dependency Audit (parser=${report.provenance.parser}, Bun=${report.provenance.bunVersion}${report.provenance.pinnedBunVersion ? ` pinned=${report.provenance.pinnedBunVersion}` : ''})`,
    `Root: ${report.provenance.rootDir}`,
    `bunfig.toml: present=${bf.present}, exact=${bf.exact ?? 'unset'}, linker=${bf.linker ?? 'unset'}, auto=${bf.auto ?? 'unset'}, saveTextLockfile=${bf.saveTextLockfile ?? 'unset'}`,
    `bun.lock: present=${lf.present}, lockfileVersion=${lf.lockfileVersion ?? 'n/a'}, configVersion=${lf.configVersion ?? 'n/a'}, packages=${lf.packageCount} (registry=${lf.registryPackageCount}, platformOptional=${lf.platformOptionalCount}, missingIntegrity=${lf.missingIntegrityCount}, dupNames=${lf.duplicatePackageNames.length})`,
    `Workspaces: ${report.workspaces.count} (patterns=${report.workspaces.patterns.length}, skippedUnnamed=${report.workspaces.skippedUnnamed.length}, cycles=${report.workspaces.cycles.length})`,
    `Catalogs: ${report.catalogs.totalEntries} entries (default=${Object.keys(report.catalogs.defaultEntries).length}, named=${Object.keys(report.catalogs.namedCatalogs).length}, refs=${report.catalogs.references.length}, unused=${report.catalogs.unusedEntries.length}, uncatalogedShared=${report.catalogs.uncatalogedSharedDeps.length})`,
  ];
  if (report.provenance.bunLockSha256) {
    lines.push(`bun.lock sha256: ${report.provenance.bunLockSha256}`);
  }
  if (report.replaceable.count > 0) {
    lines.push(
      `Replaceable: ${report.replaceable.count} direct (${report.replaceable.totalRemovablePackages} total incl. exclusive transitives)`,
    );
  }
  if (report.pm.executed) {
    const licSummary = report.pm.licenses
      ? Object.entries(report.pm.licenses.byLicense)
          .sort((a, b) => cmpStr(a[0], b[0]))
          .map(([k, v]) => `${k}:${v}`)
          .join(', ')
      : 'n/a';
    lines.push(
      `bun pm: hash=${report.pm.hash ?? 'n/a'}, installed=${report.pm.installedCount}, trusted=${report.pm.trustedPackages.length}, untrusted=${report.pm.untrusted?.count ?? 0}, frozen=${report.pm.frozenLockfileCheck?.status ?? 'n/a'}, prune=${report.pm.pruneCheck ? (report.pm.pruneCheck.ok ? 'ok' : `removable:${report.pm.pruneCheck.removablePackages.length}`) : 'n/a'}, dedupe=${report.pm.dedupeCheck ? (report.pm.dedupeCheck.ok ? 'ok' : `removable:${report.pm.dedupeCheck.removableCount}`) : 'n/a'}`,
      `Licenses: ${licSummary}`,
    );
    if (report.pm.liveAudit?.executed) {
      lines.push(
        `Live audit: vulnerabilities=${report.pm.liveAudit.vulnerabilities}${report.pm.liveAudit.rawError ? ` (error: ${report.pm.liveAudit.rawError})` : ''}`,
      );
    }
  }
  lines.push(
    '',
    `Summary: ${report.summary.errors} error(s), ${report.summary.warnings} warning(s), ${report.summary.info} info`,
  );
  if (report.findings.length > 0) {
    lines.push('');
    for (const f of report.findings) {
      lines.push(`  [${f.severity.toUpperCase()}] ${f.code} (${f.target}) — ${f.message}`);
    }
  }
  return lines.join('\n');
}
