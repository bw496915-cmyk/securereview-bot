import { join, resolve } from 'node:path';

import {
  CUSTOMER_AUDIT_SUMMARY_FILENAME,
  type CustomerAuditSummary,
  LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME,
} from '../audit/customer-audit.ts';
import { buildDataCompletenessAudit } from '../audit/data-completeness.ts';
import { buildDataInventory, type DataInventoryReport } from '../audit/data-inventory.ts';
import type { AuditBotStore } from '../bot/store.ts';
import { resolveAuditPaths } from '../core/audit-paths.ts';
import {
  getManagerToolsAuthStatusAsync,
  type ManagerToolsAuthStatus,
} from '../mcp/manager-tools-session.ts';
import type { McpEnv } from '../mcp/types.ts';
import { optBool, optInt, optNum } from './shared.ts';

export interface DataInventorySessionSummary {
  readonly domain: ManagerToolsAuthStatus['domain'];
  readonly channel: ManagerToolsAuthStatus['channel'];
  readonly host: ManagerToolsAuthStatus['host'];
  readonly status: ManagerToolsAuthStatus['status'];
  readonly authMode: ManagerToolsAuthStatus['authMode'];
  readonly hasCredentials: boolean;
  readonly hasStoredSession: boolean;
  readonly partner: string | null;
  readonly hasPermissions: boolean;
  readonly permissionCount: number | null;
  readonly hasLineSetObfuscated: boolean;
  readonly marketsFilterBySportSports: number | null;
  readonly sessionUpdatedAt: string | null;
}

export interface DataInventoryToolResult extends DataInventoryReport {
  readonly sessions: DataInventorySessionSummary[] | null;
}

export interface DataInventoryQueryOptions {
  readonly mcpEnv?: McpEnv;
  readonly rootDir?: string;
  readonly dataDir?: string;
  readonly gsLiveDir?: string;
  readonly ppmDir?: string;
  readonly gsBuilderDir?: string;
  readonly r2Dir?: string;
  readonly reportsDir?: string;
  readonly nowMs?: number;
}

function summarizeSessionStatus(status: ManagerToolsAuthStatus): DataInventorySessionSummary {
  return {
    domain: status.domain,
    channel: status.channel,
    host: status.host,
    status: status.status,
    authMode: status.authMode,
    hasCredentials: status.hasCredentials,
    hasStoredSession: status.hasStoredSession,
    partner: status.partner,
    hasPermissions: status.hasPermissions,
    permissionCount: status.permissionCount,
    hasLineSetObfuscated: status.hasLineSetObfuscated,
    marketsFilterBySportSports: status.marketsFilterBySportSports,
    sessionUpdatedAt: status.sessionUpdatedAt,
  };
}

export type DataInventoryStoreSlice = Pick<
  AuditBotStore,
  | 'outDir'
  | 'runSummary'
  | 'ppmSummary'
  | 'betlogSummary'
  | 'fantasy402Summary'
  | 'crossDomainSummary'
  | 'customerAuditSummary'
  | 'profilingSummary'
>;

async function readJsonSummaryIfExists<T>(path: string): Promise<T | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  try {
    return (await file.json()) as T;
  } catch {
    return null;
  }
}

export async function loadDataInventoryStoreSlice(
  outDir: string,
): Promise<DataInventoryStoreSlice> {
  const readCustomerSummary = async (): Promise<CustomerAuditSummary | null> => {
    const canonical = await readJsonSummaryIfExists<CustomerAuditSummary>(
      join(outDir, CUSTOMER_AUDIT_SUMMARY_FILENAME),
    );
    if (canonical !== null) return canonical;
    return readJsonSummaryIfExists<CustomerAuditSummary>(
      join(outDir, LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME),
    );
  };
  const [
    runSummary,
    ppmSummary,
    betlogSummary,
    fantasy402Summary,
    crossDomainSummary,
    customerAuditSummary,
    profilingSummary,
  ] = await Promise.all([
    readJsonSummaryIfExists<Record<string, unknown>>(join(outDir, 'run_summary.json')),
    readJsonSummaryIfExists<Record<string, unknown>>(join(outDir, 'ppm_summary.json')),
    readJsonSummaryIfExists<Record<string, unknown>>(join(outDir, 'betlog_meta_summary.json')),
    readJsonSummaryIfExists<Record<string, unknown>>(join(outDir, 'fantasy402_summary.json')),
    readJsonSummaryIfExists<AuditBotStore['crossDomainSummary']>(
      join(outDir, 'cross_domain_audit.json'),
    ),
    readCustomerSummary(),
    readJsonSummaryIfExists<Record<string, unknown>>(join(outDir, 'profiling_summary.json')),
  ]);
  return {
    outDir,
    runSummary: runSummary ?? {},
    ppmSummary: ppmSummary ?? {},
    betlogSummary: betlogSummary ?? {},
    fantasy402Summary: fantasy402Summary ?? {},
    crossDomainSummary,
    customerAuditSummary,
    profilingSummary,
  };
}

/**
 * Read-only MCP/CLI/API query for intake directory inventory, report snapshot freshness,
 * optional Buckeye platform rollup, and Manager Tools session readiness (no secrets).
 */
export async function queryDataInventory(
  store: DataInventoryStoreSlice,
  input: Record<string, unknown> = {},
  options: DataInventoryQueryOptions = {},
): Promise<DataInventoryToolResult> {
  const includeRollup = optBool(input, 'includeRollup', true);
  const includeSessions = optBool(input, 'includeSessions', true);
  const staleAfterHours = optNum(input, 'staleAfterHours', 0.1, 720, 24) ?? 24;
  const maxDepth = optInt(input, 'maxDepth', 1, 8, 4);

  const rootDir = options.rootDir ? resolve(options.rootDir) : resolve(process.cwd());
  const reportsDir = options.reportsDir
    ? resolve(options.reportsDir)
    : store.outDir
      ? resolve(store.outDir)
      : undefined;
  const runSummary =
    store.runSummary && Object.keys(store.runSummary).length > 0 ? store.runSummary : null;
  const env = options.mcpEnv ?? process.env;
  const resolvedPaths = resolveAuditPaths({
    rootDir,
    env,
    flags: {
      gsLiveDir: options.gsLiveDir,
      ppmDir: options.ppmDir,
      gsBuilderDir: options.gsBuilderDir,
      r2Dir: options.r2Dir,
      reportsDir: options.reportsDir,
    },
  });
  const runSummaryDataDir =
    runSummary && typeof runSummary.dataDir === 'string' && runSummary.dataDir.trim()
      ? runSummary.dataDir.trim()
      : '';
  const gsLiveDir =
    options.gsLiveDir ??
    (resolvedPaths.sources.gsLive === 'env' || resolvedPaths.sources.gsLive === 'legacy-env'
      ? resolvedPaths.gsLiveDir
      : runSummaryDataDir ||
        (options.dataDir !== undefined
          ? undefined
          : resolvedPaths.sources.gsLive === 'legacy-dir'
            ? resolvedPaths.gsLiveDir
            : undefined));
  const runSummaryPpmDir =
    runSummary && typeof runSummary.ppmDir === 'string' && runSummary.ppmDir.trim()
      ? runSummary.ppmDir.trim()
      : '';
  const ppmDir =
    options.ppmDir ??
    options.gsBuilderDir ??
    (resolvedPaths.sources.ppm === 'env' || resolvedPaths.sources.ppm === 'legacy-env'
      ? resolvedPaths.ppmDir
      : runSummaryPpmDir ||
        (options.dataDir !== undefined
          ? undefined
          : resolvedPaths.sources.ppm === 'legacy-dir'
            ? resolvedPaths.ppmDir
            : undefined));

  const r2Dir =
    options.r2Dir ?? (resolvedPaths.sources.r2 === 'env' ? resolvedPaths.r2Dir : undefined);

  const { report, sessionStatuses } = await Promise.allKeyed({
    report: buildDataInventory({
      rootDir,
      dataDir: options.dataDir,
      gsLiveDir,
      ppmDir,
      r2Dir,
      reportsDir,
      nowMs: options.nowMs,
      staleAfterSec: Math.round(staleAfterHours * 3600),
      maxDepth,
      includeRollup,
      runSummary,
    }),
    sessionStatuses: includeSessions
      ? Promise.allKeyed({
          gslive: getManagerToolsAuthStatusAsync('gslive', env),
          gsbuilder: getManagerToolsAuthStatusAsync('gsbuilder', env),
        }).then(({ gslive, gsbuilder }) => [gslive, gsbuilder])
      : Promise.resolve(null),
  });

  const enrichedDataCompleteness =
    includeRollup && runSummary
      ? buildDataCompletenessAudit({
          runSummary,
          ppmSummary: store.ppmSummary,
          betlogSummary: store.betlogSummary,
          fantasy402Summary: store.fantasy402Summary,
          crossDomainSummary: store.crossDomainSummary,
          customerAuditSummary: store.customerAuditSummary,
          profilingSummary: store.profilingSummary,
          nowIso: options.nowMs !== undefined ? new Date(options.nowMs).toISOString() : undefined,
        })
      : null;

  return {
    ...report,
    dataCompleteness: enrichedDataCompleteness ?? report.dataCompleteness,
    sessions: sessionStatuses ? sessionStatuses.map(summarizeSessionStatus) : null,
  };
}
