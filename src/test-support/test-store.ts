import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AuditBotStore, loadAuditBotStore } from '../bot/store.ts';

export const LATEST_DIR = join(process.cwd(), 'reports', 'audit', 'latest');
export const HAS_AUDIT_SNAPSHOT = existsSync(join(LATEST_DIR, 'run_summary.json'));

let emptyStorePromise: Promise<AuditBotStore> | null = null;

/**
 * Loads the local materialized snapshot when available, otherwise a shared empty
 * store in a temp directory so unit/integration tests also run on clean CI clones.
 */
let baseSnapshotPromise: Promise<AuditBotStore> | null = null;

export function loadTestStore(): Promise<AuditBotStore> {
  if (HAS_AUDIT_SNAPSHOT) {
    if (!baseSnapshotPromise) baseSnapshotPromise = loadAuditBotStore(LATEST_DIR);
    // Shallow copy per caller: tests reassign top-level fields (outDir, maps, etc.).
    return baseSnapshotPromise.then((base) => ({ ...base }));
  }
  if (!emptyStorePromise) {
    emptyStorePromise = mkdtemp(join(tmpdir(), 'audit-test-store-')).then((dir) =>
      loadAuditBotStore(dir),
    );
  }
  return emptyStorePromise.then((base) => ({ ...base }));
}
