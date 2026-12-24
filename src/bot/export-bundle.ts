import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { AuditBotStore } from './store.ts';

export const BUNDLE_CANDIDATE_FILES: readonly string[] = [
  'index.html',
  'run_summary.json',
  'domains_summary.json',
  'profiling_summary.json',
  'player_profiles.csv',
  'slice_breakdowns.csv',
  'player_scores.csv',
  'customer_audit.csv',
  'customer-audit-summary.json',
  'customer_brand_ratings.csv',
  'brand_coverage.json',
  'brand_candidates.csv',
  'winner_breakdowns.csv',
  'winner_breakdowns_summary.json',
  'cross_domain_audit.json',
  'fantasy402_summary.json',
  'data_quality_issues.csv',
  'pricing_exceptions.csv',
];

export interface AuditExportBundle {
  readonly bytes: Uint8Array;
  readonly included: string[];
  readonly missing: string[];
}

export async function buildAuditExportBundle(store: AuditBotStore): Promise<AuditExportBundle> {
  const entries: Record<string, ReturnType<typeof Bun.file>> = {};
  const included: string[] = [];
  const missing: string[] = [];

  for (const rel of BUNDLE_CANDIDATE_FILES) {
    const canonical = join(store.outDir, rel);
    const legacy =
      rel === 'customer-audit-summary.json'
        ? join(store.outDir, 'customer_audit_summary.json')
        : null;
    const full = !existsSync(canonical) && legacy && existsSync(legacy) ? legacy : canonical;
    if (!existsSync(full)) {
      missing.push(rel);
      continue;
    }
    // Pass Bun.file() handles directly so Bun.Archive streams them on its worker threads.
    entries[rel] = Bun.file(full);
    included.push(rel);
  }

  const archive = new Bun.Archive(entries, { format: 'zip' });
  const raw = await archive.bytes();
  return { bytes: new Uint8Array(raw), included, missing };
}

export async function writeAuditExportBundleZip(
  store: AuditBotStore,
  destPath: string,
): Promise<{ zipPath: string; included: string[]; byteSize: number }> {
  const bundle = await buildAuditExportBundle(store);
  // Stream the zip bytes to disk through Bun native streaming writer.
  await Bun.write(destPath, new Response(new Uint8Array(bundle.bytes)));
  return { zipPath: destPath, included: bundle.included, byteSize: bundle.bytes.length };
}
