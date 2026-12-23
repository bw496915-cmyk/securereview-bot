import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import {
  BROWSER_CSS_TARGETS,
  compileCssForTargets,
  findUnpolyfillableCss,
} from '../core/browser-targets.ts';
import {
  DASHBOARD_COMPILED_CSS,
  MINIAPP_COMPILED_CSS,
  PPM_DOSSIER_COMPILED_CSS,
} from '../core/compiled-css.generated.ts';
import { summarizeTextDrift } from '../core/diff-summary.ts';
import { contrastRatio, MIN_BRAND_CONTRAST_AA } from './branding-audit.ts';
import { renderPullInManifestBox } from './html.ts';
import {
  buildThemeToggleJs,
  DARK_BASE_TOKENS,
  DARK_SEMANTIC_TOKENS,
  LIGHT_BASE_TOKENS,
  LIGHT_SEMANTIC_TOKENS,
  renderThemeBootScript,
  renderThemeToggle,
  SEMANTIC_STATES,
} from './theme-tokens.ts';

const THEME_SHEETS = [
  {
    name: 'dashboard.css',
    relPath: 'styles/dashboard.css',
    compiled: DASHBOARD_COMPILED_CSS,
    extraSelectors: ['.domain-card', '.coverage-badge.is-ready', '.coverage-badge.is-empty'],
  },
  {
    name: 'ppm-dossier.css',
    relPath: 'styles/ppm-dossier.css',
    compiled: PPM_DOSSIER_COMPILED_CSS,
    extraSelectors: ['.spot-cta', '.pill[data-state]'],
  },
  {
    name: 'miniapp.css',
    relPath: '../bot/styles/miniapp.css',
    compiled: MINIAPP_COMPILED_CSS,
    extraSelectors: ['.hdr', '.live-pill.on', '.fresh-banner.ok'],
  },
] as const;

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

describe('shared semantic state tokens, light mode, and Bun v1.5 CSS contracts', () => {
  test.each(THEME_SHEETS)(
    '$name stays in sync with theme-tokens.ts via Bun.color with zero dead vars',
    async ({ name, relPath }) => {
      const css = await Bun.file(resolve(import.meta.dirname, relPath)).text();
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
          expectedDark[`--${state}-${role}`] = DARK_SEMANTIC_TOKENS[state][role];
          expectedLight[`--${state}-${role}`] = LIGHT_SEMANTIC_TOKENS[state][role];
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
      assertSnapshotSync(`${name}-dark-tokens`, expectedDark, actualDark);
      assertSnapshotSync(`${name}-light-tokens`, expectedLight, actualLight);

      for (const state of SEMANTIC_STATES) {
        for (const role of ['fg', 'bg', 'border'] as const) {
          expect(css).toContain(`var(--${state}-${role})`);
        }
        expect(css).toMatch(new RegExp(`\\[data-state=['"]${state}['"]\\]`));
      }

      expect(css).toContain('.state-pill[data-state]');
      expect(css).toContain('.badge[data-state]');
      expect(css).toContain('.theme-toggle');
    },
  );

  test.each(SEMANTIC_STATES)(
    'semantic state "%s" satisfies WCAG 2.1 AA contrast (>= 4.5:1) in dark and light modes',
    (state) => {
      expect(
        contrastRatio(DARK_SEMANTIC_TOKENS[state].fg, DARK_SEMANTIC_TOKENS[state].bg),
      ).toBeGreaterThanOrEqual(MIN_BRAND_CONTRAST_AA);
      expect(
        contrastRatio(LIGHT_SEMANTIC_TOKENS[state].fg, LIGHT_SEMANTIC_TOKENS[state].bg),
      ).toBeGreaterThanOrEqual(MIN_BRAND_CONTRAST_AA);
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

  test.each(THEME_SHEETS)(
    '$name compiles deterministically with Bun.build under Option A cssTarget floor',
    async ({ name, relPath, compiled, extraSelectors }) => {
      const rawCss = await Bun.file(resolve(import.meta.dirname, relPath)).text();
      expect(findUnpolyfillableCss(rawCss)).toEqual([]);
      expect(BROWSER_CSS_TARGETS.length).toBeGreaterThan(0);

      const buildA = await compileCssForTargets(rawCss, { minify: true, filename: name });
      const buildB = await compileCssForTargets(rawCss, { minify: true, filename: name });
      expect(Bun.hash.wyhash(buildA)).toBe(Bun.hash.wyhash(buildB));
      expect(buildA).toBe(compiled);

      expect(compiled).toContain('.state-pill[data-state]');
      expect(compiled).toContain('.theme-toggle');
      expect(compiled).toMatch(/\[data-theme=["']?light["']?\]/);
      for (const sel of extraSelectors) {
        expect(compiled).toContain(sel);
      }
    },
  );

  test('shared theme helpers and live HTML consumers stay properly wired', () => {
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

    const bootScript = renderThemeBootScript();
    expect(bootScript).toContain("localStorage.getItem('audit-theme')");
    expect(bootScript).toContain('document.documentElement.dataset.theme=t');

    const toggleJs = buildThemeToggleJs();
    expect(toggleJs).toContain('data-theme-toggle');
    expect(toggleJs).toContain("addEventListener('storage'");
    // Validate shared browser JS parses cleanly with Bun 1.5 Bun.Transpiler
    const transpiler = new Bun.Transpiler({ loader: 'js' });
    expect(() => transpiler.transformSync(`(()=>{\n${toggleJs}\n})();`)).not.toThrow();
    expect(() =>
      transpiler.transformSync(bootScript.replace(/^<script>|<\/script>$/g, '')),
    ).not.toThrow();
  });
});
