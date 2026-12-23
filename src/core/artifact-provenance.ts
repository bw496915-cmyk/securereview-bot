import { CryptoHasher } from 'bun';

export interface ArtifactProvenanceInfo {
  readonly runtime: { readonly bun: string; readonly revision: string };
  readonly bunLockSha256: string;
}

export interface DeterministicManifest {
  readonly schemaVersion: 1;
  readonly runtime: { readonly bun: string; readonly revision: string };
  readonly bunLockSha256: string;
  readonly artifacts: Record<string, string>;
}

export interface ReleaseManifest extends DeterministicManifest {
  readonly commit: string;
  readonly generatedAt: string;
}

export function sha256Hex(data: Uint8Array | string): string {
  return new CryptoHasher('sha256').update(data).digest('hex');
}

export async function sha256FileBytes(absPath: string): Promise<string> {
  const bytes = await Bun.file(absPath).bytes();
  return sha256Hex(bytes);
}

export async function computeBunLockSha256(bunLockAbsPath: string): Promise<string> {
  return sha256FileBytes(bunLockAbsPath);
}

/** Deterministic manifest — safe to commit because artifact bytes are hashed externally and no timestamp is stored. */
export function buildDeterministicManifest(params: {
  bunLockSha256: string;
  artifacts: Readonly<Record<string, Uint8Array>>;
}): DeterministicManifest {
  const artifacts: Record<string, string> = {};
  for (const key of Object.keys(params.artifacts).sort()) {
    artifacts[key] = sha256Hex(params.artifacts[key]!);
  }
  return {
    schemaVersion: 1,
    runtime: { bun: Bun.version, revision: Bun.revision },
    bunLockSha256: params.bunLockSha256,
    artifacts,
  };
}

/** Release manifest with wall-clock timestamp and commit — used inside release archives only (never committed). */
export function buildReleaseManifest(
  commit: string,
  base: DeterministicManifest,
  nowIso: string = new Date().toISOString(),
): ReleaseManifest {
  return { ...base, commit, generatedAt: nowIso };
}

/** Packs files into a single .tar.gz buffer using native multi-threaded Bun.Archive (gzip). */
export async function buildArtifactTarGz(
  files: Readonly<Record<string, Uint8Array | string>>,
): Promise<Uint8Array> {
  const archive = new Bun.Archive(files, { compress: 'gzip' });
  return new Uint8Array(await archive.bytes());
}
