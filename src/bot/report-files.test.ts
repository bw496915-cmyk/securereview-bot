import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import {
  isSafeRelativeReportPath,
  isWithinBaseDir,
  mimeOf,
  parseSingleByteRange,
} from './report-files.ts';

describe('report file helper seam', () => {
  test('isSafeRelativeReportPath rejects dotfiles, traversal, empty segments and invalid chars', () => {
    expect(isSafeRelativeReportPath('gsbuilder-dossiers/index.html')).toBe(true);
    expect(isSafeRelativeReportPath('dossiers/TOWN111.html')).toBe(true);
    expect(isSafeRelativeReportPath('../secret.txt')).toBe(false);
    expect(isSafeRelativeReportPath('dossiers/../secret.txt')).toBe(false);
    expect(isSafeRelativeReportPath('.env')).toBe(false);
    expect(isSafeRelativeReportPath('dossiers//index.html')).toBe(false);
    expect(isSafeRelativeReportPath('')).toBe(false);
    expect(isSafeRelativeReportPath('dossiers/\u0000.html')).toBe(false);
  });

  test('isWithinBaseDir uses a directory boundary rather than a raw prefix', () => {
    const base = join(process.cwd(), 'reports');
    expect(isWithinBaseDir(base, join(base, 'gsbuilder-dossiers', 'index.html'))).toBe(true);
    expect(isWithinBaseDir(base, base + '2')).toBe(false);
    expect(isWithinBaseDir(base, join(process.cwd(), 'reports-other', 'index.html'))).toBe(false);
  });

  test('parseSingleByteRange handles closed, open-ended, suffix and invalid ranges', () => {
    expect(parseSingleByteRange('bytes=0-14', 100)).toEqual({ start: 0, end: 14 });
    expect(parseSingleByteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseSingleByteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseSingleByteRange('bytes=0-999', 100)).toEqual({ start: 0, end: 99 });
    expect(parseSingleByteRange('bytes=10-5', 100)).toBe('invalid');
    expect(parseSingleByteRange('bytes=-', 100)).toBe('invalid');
    expect(parseSingleByteRange('items=0-1', 100)).toBe('invalid');
    expect(parseSingleByteRange('bytes=100-', 100)).toBe('invalid');
  });

  test('mimeOf maps supported report extensions', () => {
    expect(mimeOf('index.html')).toBe('text/html; charset=utf-8');
    expect(mimeOf('scores.csv')).toBe('text/csv; charset=utf-8');
    expect(mimeOf('summary.json')).toBe('application/json; charset=utf-8');
    expect(mimeOf('badge.png')).toBe('image/png');
    expect(mimeOf('unknown.bin')).toBe('application/octet-stream');
  });
});
