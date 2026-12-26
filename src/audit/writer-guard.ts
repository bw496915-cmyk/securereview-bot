import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { isPlainRecord } from '../core/coerce.ts';
import { writeTextAtomic } from './atomic-write.ts';

/** Bump whenever output CSV/JSON schemas change in a way older writers must not overwrite. */
export const AUDIT_OUTPUT_SCHEMA_VERSION = 3;

export const WRITER_GUARD_FILENAME = '.writer-guard.json';

export interface WriterBuildStamp {
  readonly build_id: string;
  readonly build_ts_ms: number;
  readonly schema_version: number;
}

export interface WriterGuardSidecar extends WriterBuildStamp {
  readonly written_at: string;
  readonly writer: string;
  readonly pid: number;
}

export class StaleWriterError extends Error {
  readonly outDir: string;
  readonly writer: string;
  readonly onDisk: WriterGuardSidecar;
  readonly current: WriterBuildStamp;

  constructor(
    outDir: string,
    writer: string,
    onDisk: WriterGuardSidecar,
    current: WriterBuildStamp,
  ) {
    super(
      `Refusing stale write to ${outDir} from ${writer}: on-disk build ${onDisk.build_id} ` +
        `(schema v${onDisk.schema_version}, written ${onDisk.written_at}) is newer than writer build ` +
        `${current.build_id} (schema v${current.schema_version}).`,
    );
    this.name = 'StaleWriterError';
    this.outDir = outDir;
    this.writer = writer;
    this.onDisk = onDisk;
    this.current = current;
  }
}

function currentModuleDir(): string {
  const meta = import.meta as { dir?: string; dirname?: string; url?: string };
  return (
    meta.dir ?? meta.dirname ?? (meta.url ? dirname(Bun.fileURLToPath(meta.url)) : process.cwd())
  );
}

function readGitShortSha(): string {
  try {
    const repoRoot = resolve(currentModuleDir(), '..', '..');
    const headPath = join(repoRoot, '.git', 'HEAD');
    const head = readFileSync(headPath, 'utf8').trim();
    if (/^[0-9a-f]{7,40}$/i.test(head)) return head.slice(0, 7);
    const refMatch = /^ref:\s+(.+)$/.exec(head);
    if (!refMatch?.[1]) return 'unknown';
    const refPath = join(repoRoot, '.git', refMatch[1].trim());
    const sha = readFileSync(refPath, 'utf8').trim();
    return /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7) : 'unknown';
  } catch {
    return 'unknown';
  }
}

function computeProcessBuildTsMs(): number {
  const envRaw = process.env.AUDIT_WRITER_BUILD_TS_MS;
  if (envRaw !== undefined && envRaw.trim() !== '') {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
  }
  const moduleDir = currentModuleDir();
  const inVirtualFs = /^B:\\~BUN/i.test(moduleDir) || moduleDir.startsWith('/$bunfs');
  if (inVirtualFs) {
    try {
      return Math.trunc(statSync(process.execPath).mtimeMs);
    } catch {
      return Date.now();
    }
  }
  const coreFiles = [
    'report.ts',
    'customer-audit.ts',
    'betlog-meta.ts',
    'load.ts',
    'writer-guard.ts',
  ];
  let maxMtime = 0;
  for (const name of coreFiles) {
    try {
      const mtime = statSync(join(moduleDir, name)).mtimeMs;
      if (Number.isFinite(mtime) && mtime > maxMtime) maxMtime = mtime;
    } catch {
      // Ignore missing file during isolated bundling.
    }
  }
  return maxMtime > 0 ? Math.trunc(maxMtime) : Date.now();
}

function computeProcessWriterStamp(): WriterBuildStamp {
  const buildTsMs = computeProcessBuildTsMs();
  const envBuildId = process.env.AUDIT_WRITER_BUILD_ID?.trim();
  const shortSha = readGitShortSha();
  const buildId =
    envBuildId && envBuildId.length > 0
      ? envBuildId
      : `v${AUDIT_OUTPUT_SCHEMA_VERSION}:${shortSha}:${buildTsMs}`;
  return Object.freeze({
    build_id: buildId,
    build_ts_ms: buildTsMs,
    schema_version: AUDIT_OUTPUT_SCHEMA_VERSION,
  });
}

const PROCESS_WRITER_STAMP: WriterBuildStamp = computeProcessWriterStamp();

export function getProcessWriterStamp(): WriterBuildStamp {
  return PROCESS_WRITER_STAMP;
}

export function isStaleWriter(onDisk: WriterGuardSidecar, current: WriterBuildStamp): boolean {
  if (onDisk.schema_version > current.schema_version) return true;
  if (onDisk.schema_version < current.schema_version) return false;
  return onDisk.build_ts_ms > current.build_ts_ms;
}

function parseSidecar(raw: unknown): WriterGuardSidecar | null {
  if (!isPlainRecord(raw)) return null;
  const buildId = typeof raw.build_id === 'string' ? raw.build_id : '';
  const buildTsMs =
    typeof raw.build_ts_ms === 'number' && Number.isFinite(raw.build_ts_ms)
      ? raw.build_ts_ms
      : Number.NaN;
  const schemaVersion =
    typeof raw.schema_version === 'number' && Number.isInteger(raw.schema_version)
      ? raw.schema_version
      : Number.NaN;
  const writtenAt = typeof raw.written_at === 'string' ? raw.written_at : '';
  const writer = typeof raw.writer === 'string' ? raw.writer : '';
  const pid = typeof raw.pid === 'number' && Number.isInteger(raw.pid) ? raw.pid : 0;
  if (!buildId || !Number.isFinite(buildTsMs) || !Number.isInteger(schemaVersion)) return null;
  return {
    build_id: buildId,
    build_ts_ms: buildTsMs,
    schema_version: schemaVersion,
    written_at: writtenAt,
    writer,
    pid,
  };
}

export async function readWriterGuard(outDir: string): Promise<WriterGuardSidecar | null> {
  try {
    const file = Bun.file(join(outDir, WRITER_GUARD_FILENAME));
    if (!(await file.exists())) return null;
    const raw: unknown = await file.json();
    return raw === null ? null : parseSidecar(raw);
  } catch {
    return null;
  }
}

export async function assertFreshWriter(
  outDir: string,
  writer: string,
  stamp: WriterBuildStamp = PROCESS_WRITER_STAMP,
): Promise<void> {
  const onDisk = await readWriterGuard(outDir);
  if (onDisk && isStaleWriter(onDisk, stamp)) {
    throw new StaleWriterError(outDir, writer, onDisk, stamp);
  }
}

export async function recordWriterGuard(
  outDir: string,
  writer: string,
  stamp: WriterBuildStamp = PROCESS_WRITER_STAMP,
  nowIso: string = new Date().toISOString(),
): Promise<WriterGuardSidecar> {
  const sidecar: WriterGuardSidecar = {
    build_id: stamp.build_id,
    build_ts_ms: stamp.build_ts_ms,
    schema_version: stamp.schema_version,
    written_at: nowIso,
    writer,
    pid: process.pid,
  };
  await writeTextAtomic(
    join(outDir, WRITER_GUARD_FILENAME),
    JSON.stringify(sidecar, null, 2) + '\n',
  );
  return sidecar;
}
