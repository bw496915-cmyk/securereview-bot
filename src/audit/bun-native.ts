import { normalize, resolve, sep } from 'node:path';

import { diff } from 'bun';

import { buildRangeBlobResponse, toStandaloneArrayBuffer } from '../core/http-blob.ts';

export const DEFAULT_BUNDLE_FILES: readonly string[] = [
  'index.html',
  'run_summary.json',
  'profiling_summary.json',
  'winning_player_anomalies.csv',
  'trader_action_queue.csv',
  'slice_breakdowns.csv',
  'player_profiles.csv',
  'data_quality_issues.csv',
];

function safeBundleTarget(
  baseDir: string,
  name: string,
): { safeName: string; fullPath: string } | null {
  const trimmed = name.trim().replace(/^[/\\]+/, '');
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\0')) return null;
  const fullPath = resolve(baseDir, normalize(trimmed));
  if (!fullPath.startsWith(baseDir + sep)) return null;
  return { safeName: trimmed.replaceAll('\\', '/'), fullPath };
}

/**
 * Packages key audit artifacts in `outDir` into a multi-threaded zip archive
 * using Bun v1.5.0's native `Bun.Archive`. Safely skips missing optional files
 * and rejects any path-traversal entries.
 */
export async function buildAuditZipBundle(
  outDir: string,
  files: readonly string[] = DEFAULT_BUNDLE_FILES,
): Promise<{ bytes: Uint8Array; includedFiles: string[] }> {
  const baseDir = resolve(outDir);
  const entries: Record<string, ReturnType<typeof Bun.file>> = {};
  const includedFiles: string[] = [];
  const resolvedFiles = await Promise.all(
    files.map(async (name) => {
      const resolved = safeBundleTarget(baseDir, name);
      if (!resolved) return null;
      const file = Bun.file(resolved.fullPath);
      return (await file.exists()) ? { safeName: resolved.safeName, file } : null;
    }),
  );
  for (const item of resolvedFiles) {
    if (!item) continue;
    entries[item.safeName] = item.file;
    includedFiles.push(item.safeName);
  }
  const archive = new Bun.Archive(entries, { format: 'zip' });
  const bytes = await archive.bytes();
  return { bytes, includedFiles };
}

/**
 * Computes a native unified regression diff between two audit summary JSON strings
 * using Bun v1.5.0's `diff.createPatch`.
 */
export function diffAuditRuns(
  prevJson: string,
  nextJson: string,
  labels: { oldFileName?: string; newFileName?: string } = {},
): string {
  return diff.createPatch(prevJson, nextJson, {
    oldFileName: labels.oldFileName ?? 'previous/run_summary.json',
    newFileName: labels.newFileName ?? 'latest/run_summary.json',
  });
}

interface CachedZipEntry {
  fingerprint: string;
  etag: string;
  blob: Blob;
  includedFiles: string[];
}

/**
 * Caches the built ZIP bundle keyed on the `(mtimeMs, size)` fingerprint of
 * all present bundle files, serving `304 Not Modified` on matching `If-None-Match`.
 */
export function createCachedAuditZipResponder(files: readonly string[] = DEFAULT_BUNDLE_FILES) {
  let cached: CachedZipEntry | null = null;

  return async function serveAuditZip(req: Request, outDir: string): Promise<Response> {
    const baseDir = resolve(outDir);
    const fpParts = (
      await Promise.all(
        files.map(async (name) => {
          const resolved = safeBundleTarget(baseDir, name);
          if (!resolved) return null;
          const file = Bun.file(resolved.fullPath);
          const info = (await file.exists()) ? await file.stat() : null;
          return info ? `${resolved.safeName}:${info.mtimeMs}:${info.size}` : null;
        }),
      )
    ).filter((part): part is string => part !== null);
    const fingerprint = `${baseDir}|${fpParts.join('|')}`;

    if (!cached || cached.fingerprint !== fingerprint) {
      const { bytes, includedFiles } = await buildAuditZipBundle(baseDir, files);
      const etag = `"audit-zip-${Bun.hash.wyhash(bytes).toString(16)}"`;
      const blob = new Blob([toStandaloneArrayBuffer(bytes)], { type: 'application/zip' });
      cached = { fingerprint, etag, blob, includedFiles };
    }

    const baseHeaders: Record<string, string> = {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="audit-bundle.zip"',
      'x-content-type-options': 'nosniff',
      'x-bundle-files': String(cached.includedFiles.length),
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-cache',
      etag: cached.etag,
    };

    const ifNoneMatch = req.headers.get('if-none-match')?.trim();
    if (ifNoneMatch && (ifNoneMatch === cached.etag || ifNoneMatch === '*')) {
      return new Response(null, { status: 304, headers: baseHeaders });
    }

    return buildRangeBlobResponse(req, cached.blob, {
      contentType: 'application/zip',
      etag: cached.etag,
      headers: baseHeaders,
    });
  };
}
