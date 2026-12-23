import { resolve } from 'node:path';

import { casObjectKey, publishTarGzCas } from '../src/core/r2-cas-publish.ts';
import { packReleaseTarGz, resolveHeadCommit } from './pack-module-map.ts';

async function main(): Promise<void> {
  const rootDir = resolve(import.meta.dirname, '..');
  const args = process.argv.slice(2);
  const idxCommit = args.indexOf('--commit');
  const idxMatch = args.indexOf('--if-match');
  const commit = resolveHeadCommit(rootDir, idxCommit >= 0 ? args[idxCommit + 1] : undefined);
  const ifMatch = idxMatch >= 0 ? args[idxMatch + 1] : undefined;

  const { archiveBytes } = await packReleaseTarGz(rootDir, commit);
  const key = casObjectKey(commit, new Date().toISOString());
  const result = await publishTarGzCas({
    key,
    body: archiveBytes,
    ...(ifMatch ? { ifMatch } : {}),
  });
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  await main();
}
