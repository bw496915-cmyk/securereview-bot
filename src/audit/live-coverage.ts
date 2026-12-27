import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { loadCustomerAuditCaches, resolveR2CacheFile } from './customer-audit.ts';
import {
  buildFantasy402Report,
  type Fantasy402Bundle,
  loadFantasy402Bundle,
} from './fantasy402.ts';
import { loadInput } from './load.ts';
import { loadPpmLegs } from './ppm.ts';
import { readCachedHarvest, resolveHarvestCacheFile } from './profiling-data.ts';
import {
  buildSourceCoverage,
  type ProfileFillCoverage,
  type SourceCoverageReport,
} from './source-coverage.ts';

export interface LiveSourceCoverageOptions {
  dataDir?: string;
  ppmDir?: string;
  fantasy402Dir?: string;
  r2Dir?: string;
  outDir: string;
  reportWindow?: { from?: string | null; to?: string | null };
  nowMs?: number;
  env?: Readonly<Record<string, string | undefined>>;
  /** Preserve the stored profile-fill section when audit rows are not recomputed live. */
  profileFallback?: ProfileFillCoverage;
}

async function fileMtimeIso(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.mtime.toISOString() : null;
  } catch {
    return null;
  }
}

async function fantasy402BundleMtimeIso(dir: string | undefined): Promise<string | null> {
  if (!dir) return null;
  const liveBundle = await fileMtimeIso(join(dir, 'live-bundle.json'));
  if (liveBundle) return liveBundle;
  const files = await readdir(dir).catch(() => [] as string[]);
  const bundles = files
    .filter((name) => /^(?:fantasy402|f402)-bundle-.*\.json$/i.test(name))
    .sort((a, b) => a.localeCompare(b));
  for (let i = bundles.length - 1; i >= 0; i -= 1) {
    const mtime = await fileMtimeIso(join(dir, bundles[i]!));
    if (mtime) return mtime;
  }
  return null;
}

function parseInsertedAtMs(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const ms = Date.parse(text.replace(' ', 'T'));
  return Number.isFinite(ms) ? ms : null;
}

async function safe<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch {
    return fallback;
  }
}

function fantasy402Coverage(bundle: Fantasy402Bundle | null): {
  asOf: string;
  source: string;
  windowFrom: string | null;
  windowTo: string | null;
} {
  const report = buildFantasy402Report(bundle, {
    gslivePlayers: new Map(),
    gsbuilderPlayers: new Map(),
    gsliveAgents: new Set(),
    gsbuilderAgents: new Set(),
  });
  let fromMs: number | null = null;
  let toMs: number | null = null;
  for (const wager of report.wagers) {
    const ms = parseInsertedAtMs(wager.insertedAt);
    if (ms === null) continue;
    if (fromMs === null || ms < fromMs) fromMs = ms;
    if (toMs === null || ms > toMs) toMs = ms;
  }
  return {
    asOf: report.summary.asOf,
    source: report.summary.source,
    windowFrom: fromMs !== null ? new Date(fromMs).toISOString() : null,
    windowTo: toMs !== null ? new Date(toMs).toISOString() : null,
  };
}

/**
 * Recompute source coverage from the currently staged local inputs instead of
 * trusting `run_summary.sourceCoverage`. Local-only: never fetches upstream.
 */
export async function computeLiveSourceCoverage(
  options: LiveSourceCoverageOptions,
): Promise<SourceCoverageReport> {
  const r2PrimaryDir = options.r2Dir ?? options.fantasy402Dir;
  const r2FallbackDir = options.r2Dir ? options.fantasy402Dir : undefined;
  const harvestPrimaryDir = options.r2Dir ?? options.outDir;
  const harvestFallbackDir = options.r2Dir ? options.outDir : undefined;

  const [loaded, ppmLoaded, customerAuditCaches, harvest, fantasy402Bundle] = await Promise.all([
    options.dataDir ? safe(loadInput(options.dataDir), null) : Promise.resolve(null),
    options.ppmDir
      ? safe(loadPpmLegs(options.ppmDir, { logger: () => {} }), null)
      : Promise.resolve(null),
    r2PrimaryDir || r2FallbackDir
      ? safe(loadCustomerAuditCaches(r2PrimaryDir, r2FallbackDir), {
          customerPatterns: null,
          wagersByState: null,
        })
      : Promise.resolve({ customerPatterns: null, wagersByState: null }),
    safe(readCachedHarvest(harvestPrimaryDir, harvestFallbackDir), null),
    options.fantasy402Dir
      ? safe(loadFantasy402Bundle(options.fantasy402Dir), null)
      : Promise.resolve(null),
  ]);

  const [cpPath, harvestResolved, f402Mtime, wbsPath] = await Promise.all([
    resolveR2CacheFile(r2PrimaryDir, r2FallbackDir, 'customer-patterns.json'),
    resolveHarvestCacheFile(harvestPrimaryDir, harvestFallbackDir),
    fantasy402BundleMtimeIso(options.fantasy402Dir),
    resolveR2CacheFile(r2PrimaryDir, r2FallbackDir, 'wagers-by-state.json'),
  ]);
  const [cpMtime, profilesMtime, wbsMtime] = await Promise.all([
    cpPath ? fileMtimeIso(cpPath) : null,
    harvestResolved ? fileMtimeIso(harvestResolved.path) : null,
    wbsPath ? fileMtimeIso(wbsPath) : null,
  ]);

  const wbsWindowRaw =
    customerAuditCaches.wagersByState?.window &&
    typeof customerAuditCaches.wagersByState.window === 'object'
      ? (customerAuditCaches.wagersByState.window as Record<string, unknown>)
      : null;
  const wbsWindowFrom =
    typeof wbsWindowRaw?.observedStart === 'string'
      ? wbsWindowRaw.observedStart
      : typeof wbsWindowRaw?.from === 'string'
        ? wbsWindowRaw.from
        : null;
  const wbsWindowTo =
    typeof wbsWindowRaw?.observedEnd === 'string'
      ? wbsWindowRaw.observedEnd
      : typeof wbsWindowRaw?.to === 'string'
        ? wbsWindowRaw.to
        : null;

  let f402: ReturnType<typeof fantasy402Coverage> | null = null;
  if (options.fantasy402Dir) {
    try {
      f402 = fantasy402Coverage(fantasy402Bundle);
    } catch {
      f402 = { asOf: '', source: '', windowFrom: null, windowTo: null };
    }
  }
  const gsArtifactMtime =
    loaded !== null
      ? loaded.betFileStats.reduce<string | null>(
          (latest, file) =>
            latest === null || file.modifiedAt > latest ? file.modifiedAt : latest,
          null,
        )
      : null;

  return buildSourceCoverage({
    nowMs: options.nowMs,
    env: options.env,
    reportWindow: options.reportWindow,
    profileFallback: options.profileFallback,
    gsLive: loaded
      ? {
          logTimes: loaded.rawBets.map((bet) => bet.logTime),
          priceSnapshots: loaded.priceSnapshots.length,
          eventLogs: Object.keys(loaded.eventLogs).length,
          betLogs: Object.keys(loaded.betLogs).length,
          activityLogs: loaded.activityLog.length,
          systemPlayers: loaded.systemPlayers.length,
          collectorBundles: loaded.files.bundles.length,
          artifactMtime: gsArtifactMtime,
        }
      : null,
    gsBuilder: {
      betTimes: ppmLoaded?.legs.map((leg) => leg.betTime) ?? [],
      artifactMtime: ppmLoaded?.artifactMtime ?? null,
    },
    customerPatterns: customerAuditCaches.customerPatterns
      ? {
          generatedAt: customerAuditCaches.customerPatterns.generatedAt,
          windowDays: customerAuditCaches.customerPatterns.windowDays,
          artifactMtime: cpMtime,
        }
      : null,
    customerProfiles: harvest
      ? {
          generatedAt: harvest.generatedAt,
          rows: harvest.rows,
          artifactMtime: profilesMtime,
        }
      : null,
    fantasy402: f402
      ? {
          asOf: f402.asOf,
          source: f402.source,
          artifactMtime: f402Mtime,
          windowFrom: f402.windowFrom,
          windowTo: f402.windowTo,
        }
      : null,
    wagersByState: customerAuditCaches.wagersByState
      ? {
          capturedAt:
            typeof customerAuditCaches.wagersByState.capturedAt === 'string'
              ? customerAuditCaches.wagersByState.capturedAt
              : null,
          artifactMtime: wbsMtime,
          windowFrom: wbsWindowFrom,
          windowTo: wbsWindowTo,
        }
      : null,
    harvestRows: harvest?.rows ?? [],
    auditRows: [],
  });
}
