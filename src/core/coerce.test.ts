import { describe, expect, test } from 'bun:test';

import { escapeHtmlBasic, isPlainRecord, toFiniteNumber } from './coerce.ts';

describe('shared coercion helpers (exact consolidated semantics)', () => {
  test('toFiniteNumber matches Number(v ?? 0) with non-finite -> 0', () => {
    expect(toFiniteNumber('12.5')).toBe(12.5);
    expect(toFiniteNumber(null)).toBe(0);
    expect(toFiniteNumber(undefined)).toBe(0);
    expect(toFiniteNumber('')).toBe(0);
    expect(toFiniteNumber('abc')).toBe(0);
    expect(toFiniteNumber(Number.POSITIVE_INFINITY)).toBe(0);
    expect(toFiniteNumber(true)).toBe(1);
  });

  test('isPlainRecord excludes null and arrays and accepts objects', () => {
    expect(isPlainRecord({ a: 1 })).toBe(true);
    expect(isPlainRecord(null)).toBe(false);
    expect(isPlainRecord([1, 2])).toBe(false);
    expect(isPlainRecord('str')).toBe(false);
    expect(isPlainRecord(undefined)).toBe(false);
  });

  test('escapeHtmlBasic escapes &<> without trimming and leaves quotes unescaped', () => {
    expect(escapeHtmlBasic(' <b>&"x" </b> ')).toBe(' &lt;b&gt;&amp;"x" &lt;/b&gt; ');
    expect(escapeHtmlBasic(42)).toBe('42');
    expect(escapeHtmlBasic(true)).toBe('true');
    expect(escapeHtmlBasic({ a: 1 })).toBe('');
    expect(escapeHtmlBasic(null)).toBe('');
  });
});
