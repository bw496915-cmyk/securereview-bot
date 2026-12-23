import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { DeterministicManifest } from '../src/core/artifact-provenance.ts';
import {
  buildArtifactTarGz,
  buildDeterministicManifest,
  buildReleaseManifest,
} from '../src/core/artifact-provenance.ts';

export async function packReleaseTarGz(
  rootDir: string,
  commit: string,
): Promise<{ archiveBytes: Uint8Array; fileName: string }> {
  const dir = join(rootDir, 'docs', 'architecture');
  const names = ['module-map.json', 'module-map.md', 'module-map.html'];
  const primary: Record<string, Uint8Array> = {};
  for (const n of names) {
    primary[n] = new Uint8Array(await Bun.file(join(dir, n)).bytes());
  }
  const manifestPath = join(dir, 'manifest.json');
  const base: DeterministicManifest = (await Bun.file(manifestPath).exists())
    ? (JSON.parse(await Bun.file(manifestPath).text()) as DeterministicManifest)
    : buildDeterministicManifest({ bunLockSha256: 'uncommitted', artifacts: primary });
  const release = buildReleaseManifest(commit, base);

  const files: Record<string, Uint8Array | string> = { ...primary };
  files['manifest.json'] = JSON.stringify(release, null, 2) + '\n';

  const archiveBytes = await buildArtifactTarGz(files);
  const cleanCommit = commit.replace(/[^a-fA-F0-9]/g, '').slice(0, 7) || 'snapshot';
  return { archiveBytes, fileName: `module-map-${cleanCommit}.tar.gz` };
}

export function resolveHeadCommit(rootDir: string, override?: string): string {
  if (override && override.trim()) return override.trim();
  const proc = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: rootDir, windowsHide: true });
  const out = proc.stdout.toString().trim();
  if (proc.exitCode !== 0 || !out)
    throw new Error('Unable to resolve git HEAD commit for release bundle');
  return out;
}

if (import.meta.main) {
  const rootDir = resolve(import.meta.dirname, '..');
  const argIdx = process.argv.indexOf('--commit');
  const commit = resolveHeadCommit(rootDir, argIdx >= 0 ? process.argv[argIdx + 1] : undefined);
  const { archiveBytes, fileName } = await packReleaseTarGz(rootDir, commit);
  await mkdir(join(rootDir, 'dist'), { recursive: true });
  const outPath = join(rootDir, 'dist', fileName);
  await Bun.write(outPath, new Response(new Uint8Array(archiveBytes)));
  console.log(`Wrote ${outPath} (${archiveBytes.length} bytes)`);
}
