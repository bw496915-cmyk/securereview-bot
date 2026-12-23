import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, watch } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { gsbuilderAdapter } from '../src/audit/domain-adapters/gsbuilder.ts';
import { gsliveAdapter } from '../src/audit/domain-adapters/gslive.ts';
import {
  detectManagerToolsErrorEnvelope,
  normalizeManagerToolsSupplement,
} from '../src/audit/manager-tools-supplement.ts';
import { parseSupplementalConfirmation } from '../src/audit/upstream-row-normalizers.ts';

/**
 * Aligned sample intake & contract reconciliation CLI (single source of truth from adapters).
 *
 * Usage:
 *   bun scripts/reconcile-sample.ts
 *   bun scripts/reconcile-sample.ts --domain=gslive --stage
 *   bun scripts/reconcile-sample.ts --domain=gsbuilder --watch
 *   bun scripts/reconcile-sample.ts --sample=<path> --json
 *
 * Safety guarantees:
 *   - Uses canonical adapter prefixes (`gslive-audit-bundle-`, `gsbuilder-audit-bundle-`, legacy `ppm-audit-bundle-`).
 *   - Refuses domain-mismatched payloads (e.g. a gsBuilder bundle passed under `--domain=gslive`).
 *   - `--stage` never overwrites an existing file inside gitignored `data/gslive/` or `data/ppm/`.
 *   - `--watch` ignores partial browser downloads (`.crdownload`, `.tmp`, `.part`).
 */

export type ReconcileDomain = 'gslive' | 'gsbuilder';

export const EXPECTED_BUNDLE_KEYS = [
  'generatedAt',
  'domain',
  'flavor',
  'source',
  'metadata',
  'events',
  'users',
  'summary',
  'openBets',
  'bettorReport',
  'eventsEv',
  'usersEv',
  'summaryEv',
  'weeklyPlayers',
  'profilesReport',
  'externalLimits',
  'vigsReport',
  'partnerPreferences',
  'systemPlayers',
  'botDelay',
  'playerRatings',
  'partnerRatingTranches',
  'groupSettings',
  'partnerConfig',
  'reportPeriods',
  'warehouseLines',
  'activityLog',
  'betLogs',
  'eventLogs',
  'priceSnapshots',
  'reportErrors',
  'bets',
] as const;

export interface DomainReconcileConfig {
  readonly intakeDir: string;
  readonly prefixes: readonly string[];
  readonly host: string;
  readonly defaultSearchDirs: readonly string[];
}

export function getDomainConfig(
  domain: ReconcileDomain,
  repoRoot = process.cwd(),
  homeDir = process.env.USERPROFILE ?? process.env.HOME ?? '',
): DomainReconcileConfig {
  const userDirs = homeDir
    ? [join(homeDir, 'Downloads'), join(homeDir, 'Desktop'), join(homeDir, 'Documents')]
    : [];
  if (domain === 'gsbuilder') {
    const intakeDir = join(repoRoot, 'data', 'ppm');
    return {
      intakeDir,
      prefixes: [
        gsbuilderAdapter.spec.bundlePrefix,
        ...gsbuilderAdapter.spec.legacyBundlePrefixes.filter((p) => p.endsWith('audit-bundle-')),
      ],
      host: gsbuilderAdapter.spec.managerToolsHost,
      defaultSearchDirs: [...userDirs, intakeDir, join(repoRoot, 'reports', 'audit', 'latest')],
    };
  }
  const intakeDir = join(repoRoot, 'data', 'gslive');
  return {
    intakeDir,
    prefixes: [gsliveAdapter.spec.bundlePrefix],
    host: gsliveAdapter.spec.managerToolsHost,
    defaultSearchDirs: [...userDirs, intakeDir, join(repoRoot, 'reports', 'audit', 'latest')],
  };
}

export function matchesDomainBundleFilename(
  filename: string,
  prefixes: readonly string[],
): boolean {
  const lower = filename.toLowerCase();
  if (
    lower.endsWith('.crdownload') ||
    lower.endsWith('.part') ||
    lower.endsWith('.tmp') ||
    !lower.endsWith('.json')
  ) {
    return false;
  }
  return prefixes.some((prefix) => lower.startsWith(prefix.toLowerCase()));
}

export function detectBundleDomain(
  payload: Record<string, unknown>,
  filename: string,
): ReconcileDomain | 'unknown' {
  const sourceRec =
    payload.source && typeof payload.source === 'object' && !Array.isArray(payload.source)
      ? (payload.source as Record<string, unknown>)
      : null;
  const domainField =
    typeof payload.domain === 'string'
      ? payload.domain.toLowerCase()
      : typeof sourceRec?.domain === 'string'
        ? sourceRec.domain.toLowerCase()
        : '';
  const flavor =
    typeof payload.flavor === 'string'
      ? payload.flavor.toLowerCase()
      : typeof sourceRec?.flavor === 'string'
        ? sourceRec.flavor.toLowerCase()
        : '';
  const origin =
    typeof payload.source === 'string'
      ? payload.source.toLowerCase()
      : typeof sourceRec?.origin === 'string'
        ? sourceRec.origin.toLowerCase()
        : '';
  const lowerFile = filename.toLowerCase();

  if (
    domainField === 'gsbuilder' ||
    flavor.includes('gsbuilder') ||
    flavor.includes('ppm') ||
    origin.includes('ppm.sportswidgets.pro') ||
    lowerFile.startsWith('gsbuilder-audit-bundle-') ||
    lowerFile.startsWith('ppm-audit-bundle-')
  ) {
    return 'gsbuilder';
  }
  if (
    domainField === 'gslive' ||
    flavor.includes('gslive') ||
    origin.includes('plive.sportswidgets.pro') ||
    lowerFile.startsWith('gslive-audit-bundle-')
  ) {
    return 'gslive';
  }
  return 'unknown';
}

export interface SampleReconciliationReport {
  readonly domain: ReconcileDomain;
  readonly detectedDomain: ReconcileDomain | 'unknown';
  readonly domainMismatch: boolean;
  readonly samplePath: string;
  readonly stagedPath: string | null;
  readonly missingTopLevelKeys: readonly string[];
  readonly extraTopLevelKeys: readonly string[];
  readonly reportErrorCount: number;
  readonly blockedEndpoints: Readonly<Record<string, string>>;
  readonly supplementSummary: ReturnType<typeof normalizeManagerToolsSupplement>['summary'];
  readonly runtimeUnknowns: {
    readonly usedEncodings: Readonly<Record<string, number>>;
    readonly commaStringMarketIds: number;
    readonly supplementalStates: Readonly<Record<string, number>>;
    readonly supplementalShapes: Readonly<Record<string, number>>;
    readonly supplementalMalformed: number;
    readonly price3Encodings: Readonly<Record<string, number>>;
    readonly wildcardSentinels: {
      readonly numericMinusOne: number;
      readonly stringMinusOne: number;
    };
  };
  readonly keyPresence: Readonly<Record<string, number>>;
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function classifyScalarEncoding(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return `string:${value}`;
  if (typeof value === 'number') return `number:${value}`;
  if (typeof value === 'boolean') return `boolean:${value}`;
  return typeof value;
}

export function reconcileSamplePayload(
  payload: Record<string, unknown>,
  samplePath: string,
  expectedDomain: ReconcileDomain,
  stagedPath: string | null = null,
): SampleReconciliationReport {
  const detectedDomain = detectBundleDomain(payload, basename(samplePath));
  const domainMismatch = detectedDomain !== 'unknown' && detectedDomain !== expectedDomain;

  const expectedSet = new Set<string>(EXPECTED_BUNDLE_KEYS);
  const actualKeys = Object.keys(payload);
  const missingTopLevelKeys = EXPECTED_BUNDLE_KEYS.filter((k) => !(k in payload));
  const extraTopLevelKeys = actualKeys.filter((k) => !expectedSet.has(k));

  const rawErrors = payload.reportErrors;
  const reportErrorCount = Array.isArray(rawErrors)
    ? rawErrors.length
    : rawErrors && typeof rawErrors === 'object'
      ? Object.keys(rawErrors).length
      : 0;

  const supplementSummary = normalizeManagerToolsSupplement(payload).summary;
  const blockedEndpoints: Record<string, string> = {};
  for (const [key, value] of Object.entries(payload)) {
    const err = detectManagerToolsErrorEnvelope(value);
    if (err) blockedEndpoints[key] = err.message || `error e=${err.code}`;
  }

  const usedEncodings = new Map<string, number>();
  const supplementalStates = new Map<string, number>();
  const supplementalShapes = new Map<string, number>();
  const price3Encodings = new Map<string, number>();
  let supplementalMalformed = 0;
  let commaStringMarketIds = 0;
  let numericMinusOne = 0;
  let stringMinusOne = 0;

  const keyPresence: Record<string, number> = {
    price1: 0,
    price2: 0,
    price3: 0,
    sID: 0,
    lID: 0,
    sId: 0,
    lId: 0,
    cId: 0,
    sportId: 0,
    leagueId: 0,
    marketId: 0,
  };

  const sentinelKeys = new Set([
    'sportId',
    'leagueId',
    'periodId',
    'marketId',
    'sID',
    'lID',
    'sId',
    'lId',
  ]);

  function walk(node: unknown): void {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const rec = node as Record<string, unknown>;
    for (const k of Object.keys(keyPresence)) {
      if (k in rec) keyPresence[k] = (keyPresence[k] ?? 0) + 1;
    }
    for (const sk of sentinelKeys) {
      if (!(sk in rec)) continue;
      const v = rec[sk];
      if (v === -1) numericMinusOne += 1;
      else if (v === '-1') stringMinusOne += 1;
    }
    if ('used' in rec) {
      bump(usedEncodings, classifyScalarEncoding(rec.used));
    }
    if ('price3' in rec) {
      bump(price3Encodings, classifyScalarEncoding(rec.price3));
    }
    if ('marketId' in rec && typeof rec.marketId === 'string' && rec.marketId.includes(',')) {
      commaStringMarketIds += 1;
    }
    if (
      'supplementalConfirmation' in rec &&
      rec.supplementalConfirmation !== null &&
      rec.supplementalConfirmation !== undefined
    ) {
      const rawSup = rec.supplementalConfirmation;
      bump(supplementalShapes, typeof rawSup);
      const parsed = parseSupplementalConfirmation(rawSup);
      if (parsed.known && parsed.state) bump(supplementalStates, parsed.state);
      else supplementalMalformed += 1;
    }
    for (const val of Object.values(rec)) walk(val);
  }

  walk(payload);

  return {
    domain: expectedDomain,
    detectedDomain,
    domainMismatch,
    samplePath,
    stagedPath,
    missingTopLevelKeys,
    extraTopLevelKeys,
    reportErrorCount,
    blockedEndpoints,
    supplementSummary,
    runtimeUnknowns: {
      usedEncodings: Object.fromEntries(usedEncodings),
      commaStringMarketIds,
      supplementalStates: Object.fromEntries(supplementalStates),
      supplementalShapes: Object.fromEntries(supplementalShapes),
      supplementalMalformed,
      price3Encodings: Object.fromEntries(price3Encodings),
      wildcardSentinels: { numericMinusOne, stringMinusOne },
    },
    keyPresence,
  };
}

export function findLatestBundlePath(
  searchDirs: readonly string[],
  prefixes: readonly string[],
): string | null {
  const candidates: Array<{ path: string; mtimeMs: number }> = [];
  for (const dir of searchDirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (!matchesDomainBundleFilename(entry, prefixes)) continue;
      const full = join(dir, entry);
      try {
        const st = statSync(full);
        if (st.isFile()) candidates.push({ path: full, mtimeMs: st.mtimeMs });
      } catch {
        // skip transient or unreadable entries
      }
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]?.path ?? null;
}

export function stageBundleSafely(sourcePath: string, intakeDir: string): string {
  mkdirSync(intakeDir, { recursive: true });
  const dest = join(intakeDir, basename(sourcePath));
  if (resolve(sourcePath) !== resolve(dest) && !existsSync(dest)) {
    copyFileSync(sourcePath, dest);
  }
  return dest;
}

export interface BaselineDiff {
  readonly warehouseSnapshotsDelta: number;
  readonly reportErrorDelta: number;
  readonly newlyObservedKeys: readonly string[];
  readonly resolvedMissingKeys: readonly string[];
}

export function computeBaselineDiff(
  previous: SampleReconciliationReport,
  current: SampleReconciliationReport,
): BaselineDiff {
  const newlyObservedKeys = Object.keys(current.keyPresence).filter(
    (k) => (current.keyPresence[k] ?? 0) > 0 && (previous.keyPresence[k] ?? 0) === 0,
  );
  const prevMissing = new Set(previous.missingTopLevelKeys);
  const currMissing = new Set(current.missingTopLevelKeys);
  const resolvedMissingKeys = [...prevMissing].filter((k) => !currMissing.has(k));
  return {
    warehouseSnapshotsDelta:
      current.supplementSummary.warehouseSnapshots - previous.supplementSummary.warehouseSnapshots,
    reportErrorDelta: current.reportErrorCount - previous.reportErrorCount,
    newlyObservedKeys,
    resolvedMissingKeys,
  };
}

export async function readJsonWithRetry(
  filePath: string,
  delaysMs: readonly number[] = [150, 300, 600, 1200],
): Promise<Record<string, unknown>> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= delaysMs.length; attempt += 1) {
    try {
      return (await Bun.file(filePath).json()) as Record<string, unknown>;
    } catch (err) {
      lastErr = err;
      const delay = delaysMs[attempt];
      if (delay === undefined) break;
      await Bun.sleep(delay);
    }
  }
  throw lastErr;
}

async function processFile(
  filePath: string,
  domain: ReconcileDomain,
  intakeDir: string,
  shouldStage: boolean,
  jsonMode: boolean,
  refreshScript?: string,
  outPath?: string,
): Promise<number> {
  const payload = await readJsonWithRetry(filePath);
  const preliminary = reconcileSamplePayload(payload, filePath, domain, null);
  if (preliminary.domainMismatch) {
    console.error(
      `Refusing domain mismatch: expected "${domain}" but detected "${preliminary.detectedDomain}" in ${filePath}`,
    );
    return 3;
  }

  const stagedPath = shouldStage ? stageBundleSafely(filePath, intakeDir) : null;
  const activePath = stagedPath ?? filePath;
  const report = stagedPath ? { ...preliminary, samplePath: filePath, stagedPath } : preliminary;

  let baselineDiff: BaselineDiff | null = null;
  if (outPath) {
    if (existsSync(outPath)) {
      try {
        const previous = (await Bun.file(outPath).json()) as SampleReconciliationReport;
        baselineDiff = computeBaselineDiff(previous, report);
      } catch {
        // ignore corrupt prior report when computing optional delta
      }
    }
    await Bun.write(outPath, JSON.stringify(report, null, 2));
  }

  if (refreshScript && existsSync(refreshScript) && domain === 'gslive') {
    const proc = Bun.spawnSync([process.execPath, refreshScript, `--sample=${activePath}`], {
      stdout: jsonMode ? 'ignore' : 'inherit',
      stderr: 'inherit',
    });
    if (proc.exitCode !== 0) return proc.exitCode ?? 1;
  }

  if (jsonMode) {
    console.log(JSON.stringify(baselineDiff ? { ...report, baselineDiff } : report, null, 2));
  } else {
    console.log(`Sample [${report.domain}] (${report.detectedDomain}): ${activePath}`);
    console.log(
      `Top-level schema: ${EXPECTED_BUNDLE_KEYS.length - report.missingTopLevelKeys.length}/${EXPECTED_BUNDLE_KEYS.length} expected keys · reportErrors=${report.reportErrorCount}`,
    );
    if (report.missingTopLevelKeys.length > 0) {
      console.log(`  missing: ${report.missingTopLevelKeys.join(', ')}`);
    }
    if (report.extraTopLevelKeys.length > 0) {
      console.log(`  extra:   ${report.extraTopLevelKeys.join(', ')}`);
    }
    if (Object.keys(report.blockedEndpoints).length > 0) {
      console.log(
        'Blocked (RBAC/error envelope):',
        JSON.stringify(report.blockedEndpoints, null, 2),
      );
    }
    if (baselineDiff) {
      console.log('Baseline diff:', JSON.stringify(baselineDiff));
    }
    console.log('\nSupplement summary:', JSON.stringify(report.supplementSummary, null, 2));
    console.log('\nRuntime unknowns:', JSON.stringify(report.runtimeUnknowns, null, 2));
    console.log('\nObserved wire key counts:', JSON.stringify(report.keyPresence, null, 2));
  }
  return 0;
}

if (import.meta.main) {
  const domainArg = process.argv.find((a) => a.startsWith('--domain='))?.slice('--domain='.length);
  const domain: ReconcileDomain = domainArg === 'gsbuilder' ? 'gsbuilder' : 'gslive';
  const shouldStage = process.argv.includes('--stage');
  const jsonMode = process.argv.includes('--json');
  const watchMode = process.argv.includes('--watch');
  const sampleArg = process.argv.find((a) => a.startsWith('--sample='))?.slice('--sample='.length);
  const refreshArg = process.argv
    .find((a) => a.startsWith('--refresh='))
    ?.slice('--refresh='.length);
  const outArg = process.argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);

  const cfg = getDomainConfig(domain);
  const outPath = outArg ? resolve(outArg) : undefined;

  if (watchMode) {
    const watchDirs = cfg.defaultSearchDirs.filter((d) => existsSync(d));
    console.log(
      `Watching [${domain}] for ${cfg.prefixes.join(' / ')}*.json in:\n  ${watchDirs.join('\n  ')}`,
    );
    const done = new Set<string>();
    const inFlight = new Set<string>();
    const watchers = watchDirs.map((dir) =>
      watch(dir, (_event, filename) => {
        if (!filename || !matchesDomainBundleFilename(filename, cfg.prefixes)) return;
        const full = join(dir, filename);
        if (done.has(full) || inFlight.has(full) || !existsSync(full)) return;
        inFlight.add(full);
        void processFile(full, domain, cfg.intakeDir, shouldStage, jsonMode, refreshArg, outPath)
          .then((code) => {
            if (code === 0 || code === 3) done.add(full);
          })
          .catch((err) => {
            console.error(`Transient read error for ${full} (will retry on next event):`, err);
          })
          .finally(() => {
            inFlight.delete(full);
          });
      }),
    );
    process.on('SIGINT', () => {
      for (const w of watchers) w.close();
      process.exit(0);
    });
  } else {
    const found = sampleArg
      ? resolve(sampleArg)
      : findLatestBundlePath(cfg.defaultSearchDirs, cfg.prefixes);
    if (!found || !existsSync(found)) {
      console.log(`No ${cfg.prefixes.join(' / ')}*.json found for domain "${domain}".`);
      console.log('Searched:', cfg.defaultSearchDirs.join(', '));
      console.log(`1. Open https://${cfg.host}/manager-tools/ in signed-in Chrome.`);
      console.log('2. Paste scripts/gslive-collect.browser.js in DevTools Console.');
      console.log('3. Run window.gsliveCollectFromHash({ partnerId: 118 }).');
      console.log(`4. Re-run with --stage to copy safely into ${cfg.intakeDir}.`);
      process.exit(2);
    }
    const code = await processFile(
      found,
      domain,
      cfg.intakeDir,
      shouldStage,
      jsonMode,
      refreshArg,
      outPath,
    );
    process.exit(code);
  }
}
