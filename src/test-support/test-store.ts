import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AuditBotStore, loadAuditBotStore } from '../bot/store.ts';

export const LATEST_DIR = join(process.cwd(), 'reports', 'audit', 'latest');
export const HAS_AUDIT_SNAPSHOT = existsSync(join(LATEST_DIR, 'run_summary.json'));

let emptyStorePromise: Promise<AuditBotStore> | null = null;
let fixtureStorePromise: Promise<AuditBotStore> | null = null;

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

/**
 * Loads the local materialized snapshot when available, otherwise a minimal
 * synthetic fixture (player TOWN111 + /reports/gsbuilder-dossiers/index.html)
 * so HTTP router / auth / Range tests pass on clean CI checkouts without reports/.
 */
export function loadMiniAppFixtureStore(): Promise<AuditBotStore> {
  if (HAS_AUDIT_SNAPSHOT) return loadTestStore();
  if (!fixtureStorePromise) {
    fixtureStorePromise = (async () => {
      const dir = await mkdtemp(join(tmpdir(), 'audit-miniapp-fixture-'));
      await mkdir(join(dir, 'gsbuilder-dossiers'), { recursive: true });
      await writeFile(join(dir, 'run_summary.json'), JSON.stringify({ tickets: 1 }));
      await writeFile(
        join(dir, 'player_scores.csv'),
        'playerId,totalBets,netProfit\nTOWN111,10,125.50\n',
      );
      await Bun.write(
        join(dir, 'index.html'),
        '<!doctype html><html><body><section id="gsbuilder">Audit Dashboard</section></body></html>\n',
      );
      await writeFile(
        join(dir, 'gsbuilder-dossiers', 'index.html'),
        '<!doctype html><html><body><h1>gsBuilder (PPM) Matching-Play Lead/Lag</h1></body></html>\n',
      );
      return loadAuditBotStore(dir);
    })();
  }
  return fixtureStorePromise.then((base) => ({ ...base }));
}
