import {
  buildCustomerAuditReport,
  fetchCustomerAuditCachesFromMcp,
  loadCustomerAuditCaches,
  saveCustomerAuditCaches,
  writeCustomerAuditOutputs,
  type CustomerAuditReport,
} from '../audit/customer-audit.ts';
import { fetchCustomerProfilesHarvest } from '../audit/profiling-engine.ts';
import { writeCachedHarvest } from '../audit/profiling-data.ts';
import type { McpEnv } from '../mcp/types.ts';
import {
  applyCustomerAuditReport,
  applyProfilingHarvestCache,
  buildCustomerAuditFromStore,
  type AuditBotStore,
} from './store.ts';

export async function refreshCustomerAuditFromMcp(
  store: AuditBotStore,
  cacheDir: string,
  outDir: string,
  options: { env?: McpEnv; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<CustomerAuditReport> {
  const { customerPatterns, wagersByState } = await fetchCustomerAuditCachesFromMcp(options);
  await saveCustomerAuditCaches(cacheDir, customerPatterns, wagersByState);
  const report = buildCustomerAuditFromStore(store, customerPatterns, wagersByState);
  applyCustomerAuditReport(store, report);
  await writeCustomerAuditOutputs(outDir, report);
  try {
    const harvested = await fetchCustomerProfilesHarvest({
      env: options.env,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    });
    const harvestFile: Parameters<typeof writeCachedHarvest>[1] = {
      fetchedAt: new Date().toISOString(),
      generatedAt: harvested.generatedAt,
      sourceKey: 'customer-profiles/latest.json',
      rows: harvested.rows,
    };
    await writeCachedHarvest(outDir, harvestFile);
    applyProfilingHarvestCache(store, harvestFile);
  } catch {
    // Optional R2 key; customer-patterns + local profiling dataset continue cleanly when absent.
  }
  return report;
}

export async function rebuildCustomerAuditFromCache(
  store: AuditBotStore,
  cacheDir: string,
  outDir: string,
): Promise<CustomerAuditReport> {
  const { customerPatterns, wagersByState } = await loadCustomerAuditCaches(cacheDir);
  const report = buildCustomerAuditFromStore(store, customerPatterns, wagersByState);
  applyCustomerAuditReport(store, report);
  await writeCustomerAuditOutputs(outDir, report);
  return report;
}

export function rebuildCustomerAuditSyncFromCache(
  store: AuditBotStore,
  customerPatterns: Parameters<typeof buildCustomerAuditReport>[0]['customerPatterns'],
  wagersByState: Parameters<typeof buildCustomerAuditReport>[0]['wagersByState'],
): CustomerAuditReport {
  const report = buildCustomerAuditFromStore(store, customerPatterns, wagersByState);
  applyCustomerAuditReport(store, report);
  return report;
}
