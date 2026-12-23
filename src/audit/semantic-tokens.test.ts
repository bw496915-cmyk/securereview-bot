import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { DASHBOARD_COMPILED_CSS } from '../core/compiled-css.generated.ts';
import { contrastRatio, MIN_BRAND_CONTRAST_AA } from './branding-audit.ts';
import { renderPullInManifestBox } from './html.ts';

const SEMANTIC_STATES = ['success', 'warn', 'danger', 'info', 'muted'] as const;
type SemanticState = (typeof SEMANTIC_STATES)[number];

interface StateTokenTriple {
  readonly fg: string;
  readonly bg: string;
  readonly border: string;
}

const DARK_TOKENS: Record<SemanticState, StateTokenTriple> = {
  success: { fg: '#bbf7d0', bg: '#14532d', border: '#22c55e' },
  warn: { fg: '#fef08a', bg: '#422006', border: '#f59e0b' },
  danger: { fg: '#fecaca', bg: '#7f1d1d', border: '#ef4444' },
  info: { fg: '#bfdbfe', bg: '#1e3a8a', border: '#3b82f6' },
  muted: { fg: '#cbd5e1', bg: '#1e293b', border: '#475569' },
};

const LIGHT_BASE_TOKENS = {
  '--bg': '#f8fafc',
  '--surface': '#ffffff',
  '--text': '#0f172a',
  '--border': '#e2e8f0',
} as const;

const LIGHT_TOKENS: Record<SemanticState, StateTokenTriple> = {
  success: { fg: '#166534', bg: '#dcfce7', border: '#16a34a' },
  warn: { fg: '#854d0e', bg: '#fef9c3', border: '#ca8a04' },
  danger: { fg: '#991b1b', bg: '#fee2e2', border: '#dc2626' },
  info: { fg: '#1e40af', bg: '#dbeafe', border: '#2563eb' },
  muted: { fg: '#475569', bg: '#f1f5f9', border: '#cbd5e1' },
};

function extractBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`CSS block not found for selector: ${selector}`);
  return match[1]!;
}

function parseDeclarations(block: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const raw of block.split(';')) {
    const colon = raw.indexOf(':');
    if (colon === -1) continue;
    const key = raw.slice(0, colon).trim().toLowerCase();
    const val = raw
      .slice(colon + 1)
      .trim()
      .toLowerCase();
    if (key) map.set(key, val);
  }
  return map;
}

describe('dashboard semantic state tokens and light mode', () => {
  const cssPath = resolve(import.meta.dirname, 'styles/dashboard.css');

  test('dashboard.css defines dark (:root) and light (:root[data-theme="light"]) tokens in sync', async () => {
    const css = await Bun.file(cssPath).text();
    const darkDecls = parseDeclarations(extractBlock(css, ':root'));
    const lightDecls = parseDeclarations(extractBlock(css, ":root[data-theme='light']"));

    expect(darkDecls.get('color-scheme')).toBe('dark');
    expect(lightDecls.get('color-scheme')).toBe('light');

    // --brand-accent must remain untouched (injected per domain card, never overridden at :root)
    expect(darkDecls.has('--brand-accent')).toBe(false);
    expect(lightDecls.has('--brand-accent')).toBe(false);

    for (const [token, hex] of Object.entries(LIGHT_BASE_TOKENS)) {
      expect(lightDecls.get(token)).toBe(hex);
    }

    for (const state of SEMANTIC_STATES) {
      for (const role of ['fg', 'bg', 'border'] as const) {
        const varName = `--${state}-${role}`;
        expect(darkDecls.get(varName)).toBe(DARK_TOKENS[state][role]);
        expect(lightDecls.get(varName)).toBe(LIGHT_TOKENS[state][role]);
        // Every semantic token must have at least one live var() consumer (no dead vars)
        expect(css).toContain(`var(${varName})`);
      }
      expect(css).toMatch(new RegExp(`\\[data-state=['"]${state}['"]\\]`));
    }

    expect(css).toContain('.state-pill[data-state]');
  });

  test('all 5 semantic states satisfy WCAG 2.1 AA contrast (>= 4.5:1) in dark and light modes', () => {
    for (const state of SEMANTIC_STATES) {
      const darkRatio = contrastRatio(DARK_TOKENS[state].fg, DARK_TOKENS[state].bg);
      const lightRatio = contrastRatio(LIGHT_TOKENS[state].fg, LIGHT_TOKENS[state].bg);
      expect(darkRatio).toBeGreaterThanOrEqual(MIN_BRAND_CONTRAST_AA);
      expect(lightRatio).toBeGreaterThanOrEqual(MIN_BRAND_CONTRAST_AA);
    }

    expect(
      contrastRatio(LIGHT_BASE_TOKENS['--text'], LIGHT_BASE_TOKENS['--bg']),
    ).toBeGreaterThanOrEqual(MIN_BRAND_CONTRAST_AA);
    expect(
      contrastRatio(LIGHT_BASE_TOKENS['--text'], LIGHT_BASE_TOKENS['--surface']),
    ).toBeGreaterThanOrEqual(MIN_BRAND_CONTRAST_AA);
  });

  test('compiled CSS and manifest box wire live data-state consumers', () => {
    expect(DASHBOARD_COMPILED_CSS).toContain('.state-pill[data-state]');
    expect(DASHBOARD_COMPILED_CSS).toMatch(/\[data-theme=["']?light["']?\]/);

    const emptyHtml = renderPullInManifestBox({
      bundles: 0,
      betLogs: 0,
      activityLogs: 0,
      fromIso: '2026-12-13T05:00:00Z',
      toIso: '2026-12-21T04:59:59Z',
      targetedSnippet: 'target',
      fullSnippet: 'full',
    });
    expect(emptyHtml).toContain('data-state="warn"');

    const readyHtml = renderPullInManifestBox({
      bundles: 1,
      betLogs: 1,
      activityLogs: 0,
      fromIso: '2026-12-13T05:00:00Z',
      toIso: '2026-12-21T04:59:59Z',
      targetedSnippet: 'target',
      fullSnippet: 'full',
    });
    expect(readyHtml).toContain('data-state="success"');
  });
});
