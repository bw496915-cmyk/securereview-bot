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

export { parseSingleByteRange } from '../core/http-blob.ts';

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
