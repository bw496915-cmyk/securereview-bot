import { describe, expect, test } from 'bun:test';

import {
  coerceText,
  escapeHtmlBasic,
  escapeHtmlFull,
  isPlainRecord,
  toFiniteNumber,
} from './coerce.ts';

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

  test('coerceText matches display/CSV string coercion including circular fallback', () => {
    expect(coerceText(null)).toBe('');
    expect(coerceText(undefined)).toBe('');
    expect(coerceText('x')).toBe('x');
    expect(coerceText(12)).toBe('12');
    expect(coerceText(false)).toBe('false');
    expect(coerceText(12n)).toBe('12');
    expect(coerceText({ a: 1 })).toBe('{"a":1}');
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(coerceText(circular)).toBe('');
  });

  test('escapeHtmlFull escapes quotes and attributes while preserving coerceText semantics', () => {
    expect(escapeHtmlFull('<tag a="x">&\'')).toBe('&lt;tag a=&quot;x&quot;&gt;&amp;&#x27;');
    expect(escapeHtmlFull(null)).toBe('');
    expect(escapeHtmlFull(undefined)).toBe('');
    expect(escapeHtmlFull(42)).toBe('42');
    expect(escapeHtmlFull({ a: 1 })).toBe('{&quot;a&quot;:1}');
    expect(escapeHtmlFull('normal text')).toBe('normal text');
  });

  test('escapeHtmlBasic escapes &<> without trimming and leaves quotes unescaped', () => {
    expect(escapeHtmlBasic(' <b>&"x" </b> ')).toBe(' &lt;b&gt;&amp;"x" &lt;/b&gt; ');
    expect(escapeHtmlBasic(42)).toBe('42');
    expect(escapeHtmlBasic(true)).toBe('true');
    expect(escapeHtmlBasic({ a: 1 })).toBe('');
    expect(escapeHtmlBasic(null)).toBe('');
  });
});
