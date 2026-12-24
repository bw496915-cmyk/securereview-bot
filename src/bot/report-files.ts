import { extname } from 'node:path';

import { hasInvalidRouteParamChars } from './api-guard.ts';

/** Reports at or above this size stream from disk instead of being buffered into memory. */
export const REPORT_CACHE_MAX_BYTES = 2 * 1024 * 1024;

export function isSafeRelativeReportPath(rawRel: string): boolean {
  if (!rawRel || hasInvalidRouteParamChars(rawRel)) return false;
  const parts = rawRel.replaceAll('\\', '/').split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) return false;
  }
  return true;
}

export function isWithinBaseDir(baseDir: string, target: string): boolean {
  const normBase = process.platform === 'win32' ? baseDir.toLowerCase() : baseDir;
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target;
  const prefix =
    normBase.endsWith('\\') || normBase.endsWith('/')
      ? normBase
      : normBase + (process.platform === 'win32' ? '\\' : '/');
  return normTarget.startsWith(prefix);
}

export function parseSingleByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return 'invalid';
  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (!rawStart && !rawEnd) return 'invalid';
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(totalSize - 1, Number(rawEnd)) : totalSize - 1;
  }
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start > end ||
    start >= totalSize
  ) {
    return 'invalid';
  }
  return { start, end };
}

export function mimeOf(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.csv') return 'text/csv; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.js') return 'application/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  return 'application/octet-stream';
}
