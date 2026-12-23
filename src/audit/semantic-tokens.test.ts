import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import {
  BROWSER_CSS_TARGETS,
  compileCssForTargets,
  findUnpolyfillableCss,
} from '../core/browser-targets.ts';
import { DASHBOARD_COMPILED_CSS } from '../core/compiled-css.generated.ts';
import { summarizeTextDrift } from '../core/diff-summary.ts';
import { contrastRatio, MIN_BRAND_CONTRAST_AA } from './branding-audit.ts';
import { renderPullInManifestBox, renderThemeToggle } from './html.ts';

const SEMANTIC_STATES = ['success', 'warn', 'danger', 'info', 'muted'] as const;
type SemanticState = (typeof SEMANTIC_STATES)[number];

interface StateTokenTriple {
  readonly fg: string;
  readonly bg: string;
  readonly border: string;
}

const DARK_BASE_TOKENS = {
  '--bg': '#0d1015',
  '--surface': '#141820',
  '--surface-2': '#1a202b',
  '--border': '#252c3a',
  '--text': '#e9edf5',
  '--muted': '#8f9bb0',
  '--accent': '#60a5fa',
  '--pos': '#34d399',
  '--neg': '#f87171',
  '--warn': '#fbbf24',
  '--watch': '#a78bfa',
} as const;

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
  '--surface-2': '#f1f5f9',
  '--border': '#e2e8f0',
  '--text': '#0f172a',
  '--muted': '#475569',
  '--accent': '#1d4ed8',
  '--pos': '#15803d',
  '--neg': '#b91c1c',
  '--warn': '#92400e',
  '--watch': '#6d28d9',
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

function assertSnapshotSync(
  label: string,
  expected: Record<string, string>,
  actual: Record<string, string>,
): void {
  const expectedJson = JSON.stringify(expected, null, 2);
  const actualJson = JSON.stringify(actual, null, 2);
  if (expectedJson !== actualJson) {
    throw new Error(
      `${label} mismatch:\n` + summarizeTextDrift(`${label}.json`, expectedJson, actualJson, 40),
    );
  }
}

describe('dashboard semantic state tokens, light mode, and Bun v1.5 CSS contracts', () => {
  const cssPath = resolve(import.meta.dirname, 'styles/dashboard.css');

  test('dashboard.css defines canonical dark/light tokens via Bun.color with zero dead vars', async () => {
    const css = await Bun.file(cssPath).text();
    const darkDecls = parseDeclarations(extractBlock(css, ':root'));
    const lightDecls = parseDeclarations(extractBlock(css, ":root[data-theme='light']"));

    expect(darkDecls.get('color-scheme')).toBe('dark');
    expect(lightDecls.get('color-scheme')).toBe('light');

    // --brand-accent must remain untouched (injected per domain card, never overridden at :root)
    expect(darkDecls.has('--brand-accent')).toBe(false);
    expect(lightDecls.has('--brand-accent')).toBe(false);

    const expectedDark: Record<string, string> = { ...DARK_BASE_TOKENS };
    const expectedLight: Record<string, string> = { ...LIGHT_BASE_TOKENS };
    for (const state of SEMANTIC_STATES) {
      for (const role of ['fg', 'bg', 'border'] as const) {
        expectedDark[`--${state}-${role}`] = DARK_TOKENS[state][role];
        expectedLight[`--${state}-${role}`] = LIGHT_TOKENS[state][role];
      }
    }

    const actualDark: Record<string, string> = {};
    const actualLight: Record<string, string> = {};
    for (const key of Object.keys(expectedDark)) {
      const d = darkDecls.get(key) ?? '';
      const l = lightDecls.get(key) ?? '';
      // Bun 1.5 Bun.color() strictly rejects CSS keywords, system colors, and light-dark()
      expect(Bun.color(d, 'hex')).toBe(d);
      expect(Bun.color(l, 'hex')).toBe(l);
      actualDark[key] = d;
      actualLight[key] = l;
    }

    // Native Bun.diff preview on any token drift
    assertSnapshotSync('dark-tokens', expectedDark, actualDark);
    assertSnapshotSync('light-tokens', expectedLight, actualLight);

    for (const state of SEMANTIC_STATES) {
      for (const role of ['fg', 'bg', 'border'] as const) {
        expect(css).toContain(`var(--${state}-${role})`);
      }
      expect(css).toMatch(new RegExp(`\\[data-state=['"]${state}['"]\\]`));
    }

    expect(css).toContain('.state-pill[data-state]');
    expect(css).toContain('.badge[data-state]');
    expect(css).toContain('.theme-toggle');
  });

  test.each(SEMANTIC_STATES)(
    'semantic state "%s" satisfies WCAG 2.1 AA contrast (>= 4.5:1) in dark and light modes',
    (state) => {
      expect(contrastRatio(DARK_TOKENS[state].fg, DARK_TOKENS[state].bg)).toBeGreaterThanOrEqual(
        MIN_BRAND_CONTRAST_AA,
      );
      expect(contrastRatio(LIGHT_TOKENS[state].fg, LIGHT_TOKENS[state].bg)).toBeGreaterThanOrEqual(
        MIN_BRAND_CONTRAST_AA,
      );
    },
  );

  test('base surface, muted, accent, status, button, and watch pairs pass WCAG 2.1 AA in both modes', () => {
    const pairs: ReadonlyArray<readonly [string, string, string]> = [
      ['dark --text/--bg', DARK_BASE_TOKENS['--text'], DARK_BASE_TOKENS['--bg']],
      ['dark --text/--surface', DARK_BASE_TOKENS['--text'], DARK_BASE_TOKENS['--surface']],
      ['dark --text/--surface-2', DARK_BASE_TOKENS['--text'], DARK_BASE_TOKENS['--surface-2']],
      ['dark --muted/--bg', DARK_BASE_TOKENS['--muted'], DARK_BASE_TOKENS['--bg']],
      ['dark --muted/--surface', DARK_BASE_TOKENS['--muted'], DARK_BASE_TOKENS['--surface']],
      ['dark --muted/--surface-2', DARK_BASE_TOKENS['--muted'], DARK_BASE_TOKENS['--surface-2']],
      ['dark --accent/--surface', DARK_BASE_TOKENS['--accent'], DARK_BASE_TOKENS['--surface']],
      ['dark --pos/--surface', DARK_BASE_TOKENS['--pos'], DARK_BASE_TOKENS['--surface']],
      ['dark --neg/--surface', DARK_BASE_TOKENS['--neg'], DARK_BASE_TOKENS['--surface']],
      ['dark --warn/--surface', DARK_BASE_TOKENS['--warn'], DARK_BASE_TOKENS['--surface']],
      ['dark --watch/--surface', DARK_BASE_TOKENS['--watch'], DARK_BASE_TOKENS['--surface']],
      ['light --text/--bg', LIGHT_BASE_TOKENS['--text'], LIGHT_BASE_TOKENS['--bg']],
      ['light --text/--surface', LIGHT_BASE_TOKENS['--text'], LIGHT_BASE_TOKENS['--surface']],
      ['light --text/--surface-2', LIGHT_BASE_TOKENS['--text'], LIGHT_BASE_TOKENS['--surface-2']],
      ['light --muted/--bg', LIGHT_BASE_TOKENS['--muted'], LIGHT_BASE_TOKENS['--bg']],
      ['light --muted/--surface', LIGHT_BASE_TOKENS['--muted'], LIGHT_BASE_TOKENS['--surface']],
      ['light --muted/--surface-2', LIGHT_BASE_TOKENS['--muted'], LIGHT_BASE_TOKENS['--surface-2']],
      ['light --accent/--bg', LIGHT_BASE_TOKENS['--accent'], LIGHT_BASE_TOKENS['--bg']],
      ['light --accent/--surface', LIGHT_BASE_TOKENS['--accent'], LIGHT_BASE_TOKENS['--surface']],
      ['light --pos/--surface', LIGHT_BASE_TOKENS['--pos'], LIGHT_BASE_TOKENS['--surface']],
      ['light --neg/--surface', LIGHT_BASE_TOKENS['--neg'], LIGHT_BASE_TOKENS['--surface']],
      ['light --warn/--surface', LIGHT_BASE_TOKENS['--warn'], LIGHT_BASE_TOKENS['--surface']],
      ['light --watch/--surface', LIGHT_BASE_TOKENS['--watch'], LIGHT_BASE_TOKENS['--surface']],
      ['light btn-primary', '#ffffff', LIGHT_BASE_TOKENS['--accent']],
      ['light btn-primary:hover', '#ffffff', '#1e40af'],
      ['light badge-watch', '#6b21a8', '#f3e8ff'],
    ];

    for (const [label, fg, bg] of pairs) {
      const ratio = contrastRatio(fg, bg);
      expect(ratio, `${label} (${fg} on ${bg}) = ${ratio}:1`).toBeGreaterThanOrEqual(
        MIN_BRAND_CONTRAST_AA,
      );
    }
  });

  test('dashboard.css compiles deterministically with Bun.build under Option A cssTarget floor', async () => {
    const rawCss = await Bun.file(cssPath).text();
    expect(findUnpolyfillableCss(rawCss)).toEqual([]);
    expect(BROWSER_CSS_TARGETS.length).toBeGreaterThan(0);

    const buildA = await compileCssForTargets(rawCss, {
      minify: true,
      filename: 'dashboard.css',
    });
    const buildB = await compileCssForTargets(rawCss, {
      minify: true,
      filename: 'dashboard.css',
    });
    expect(Bun.hash.wyhash(buildA)).toBe(Bun.hash.wyhash(buildB));
    expect(buildA).toBe(DASHBOARD_COMPILED_CSS);

    // Light mode must keep domain cards readable without touching --brand-accent
    expect(DASHBOARD_COMPILED_CSS).toContain('.state-pill[data-state]');
    expect(DASHBOARD_COMPILED_CSS).toContain('.theme-toggle');
    expect(DASHBOARD_COMPILED_CSS).toMatch(/\[data-theme=["']?light["']?\]/);
    expect(DASHBOARD_COMPILED_CSS).toMatch(/\[data-theme=["']?light["']?\]\s+\.domain-card/);
  });

  test('manifest box and theme toggle emit accessible live data-state/theme hooks', () => {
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

    const toggleHtml = renderThemeToggle();
    expect(toggleHtml).toContain('data-theme-toggle');
    expect(toggleHtml).toContain('aria-label="Toggle color theme"');
    expect(toggleHtml).toContain('aria-pressed="false"');
  });
});
