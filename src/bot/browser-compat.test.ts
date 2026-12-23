import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { renderCompiledCssModule, GENERATED_CSS_REL_PATH } from '../../scripts/build-css.ts';
import {
  BROWSER_CSS_TARGETS,
  BROWSER_CSS_TARGET_CLI,
  BROWSERSLIST_QUERIES,
  applySafariWebkitPrefixes,
  compileCssForTargets,
  findUnpolyfillableCss,
} from '../core/browser-targets.ts';
import {
  DASHBOARD_COMPILED_CSS,
  MINIAPP_COMPILED_CSS,
  PPM_DOSSIER_COMPILED_CSS,
} from '../core/compiled-css.generated.ts';
import { buildMiniAppHtml } from './miniapp-html.ts';

const PROJECT_ROOT = resolve(import.meta.dirname, '..', '..');

function extractStyleBlocks(html: string): string[] {
  const blocks: string[] = [];
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const css = (match[1] ?? '').trim();
    if (css) blocks.push(css);
  }
  return blocks;
}

function extractInlineScriptBlocks(html: string): string[] {
  const blocks: string[] = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const code = (match[1] ?? '').trim();
    if (code) blocks.push(code);
  }
  return blocks;
}

function extractTemplateConst(source: string, constName: string): string {
  const re = new RegExp(`const\\s+${constName}\\s*=\\s*\`([\\s\\S]*?)\`;`);
  const match = re.exec(source);
  if (!match?.[1]) throw new Error(`Could not locate template literal const ${constName}`);
  return match[1].replaceAll('\\\\', '\\').trim();
}

/**
 * ES2023+ browser JS features unsupported on Option A floor (Safari 15.4 / iOS 15.4 / Chrome 100 / Firefox 102).
 */
const UNSUPPORTED_OPTION_A_JS_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly pattern: RegExp;
}> = [
  {
    name: 'Object.groupBy / Map.groupBy (Chrome 117 / Safari 17.4)',
    pattern: /\b(?:Object|Map)\.groupBy\s*\(/,
  },
  {
    name: 'Array.prototype.toSorted/toReversed/toSpliced/with (Chrome 110 / Safari 16)',
    pattern: /\.\s*(?:toSorted|toReversed|toSpliced|with)\s*\(/,
  },
  {
    name: 'Array.prototype.findLast/findLastIndex (Firefox 104)',
    pattern: /\.\s*(?:findLast|findLastIndex)\s*\(/,
  },
  {
    name: 'Set.prototype set methods (Chrome 122 / Safari 17)',
    pattern:
      /\.\s*(?:union|intersection|difference|symmetricDifference|isSubsetOf|isSupersetOf|isDisjointFrom)\s*\(/,
  },
  {
    name: 'Promise.withResolvers (Chrome 119 / Safari 17.4)',
    pattern: /\bPromise\.withResolvers\s*\(/,
  },
  {
    name: 'RegExp /v unicodeSets flag (Chrome 112 / Safari 17)',
    pattern: /new\s+RegExp\s*\([^)]*,\s*['"][dgimsuy]*v[dgimsuy]*['"]\s*\)/,
  },
  {
    name: 'Explicit Resource Management `using` in inline browser script',
    pattern: /(?:^|[;\n{]\s*)using\s+[A-Za-z_$]/,
  },
];

describe('Option A browser compatibility contract (chrome100,edge100,firefox102,safari15.4,ios15.4)', () => {
  test('pins identical Option A targets in bunfig.toml, package.json browserslist, and build/compile scripts', async () => {
    const bunfig = await Bun.file(resolve(PROJECT_ROOT, 'bunfig.toml')).text();
    expect(bunfig).toContain('[serve.static]');
    for (const target of BROWSER_CSS_TARGETS) {
      expect(bunfig).toContain(`"${target}"`);
    }

    const pkg = (await Bun.file(resolve(PROJECT_ROOT, 'package.json')).json()) as {
      browserslist?: string[];
      scripts?: Record<string, string>;
    };
    expect(pkg.browserslist).toEqual([...BROWSERSLIST_QUERIES]);

    // Bundled/compiled server scripts must pass --css-target explicitly because bunfig.toml [serve.static] is ignored.
    for (const scriptName of [
      'build:audit',
      'build:dev',
      'compile',
      'compile:bytecode',
      'compile:shared',
    ]) {
      expect(pkg.scripts?.[scriptName]).toContain(`--css-target ${BROWSER_CSS_TARGET_CLI}`);
    }

    const buildScript = await Bun.file(resolve(PROJECT_ROOT, 'scripts', 'build.ts')).text();
    expect(buildScript).toContain('cssTarget: [...BROWSER_CSS_TARGETS]');
  });

  test('compiled-css.generated.ts is in sync with Bun.build({ cssTarget }) and has automatic Safari prefixes', async () => {
    const generated = await Bun.file(resolve(PROJECT_ROOT, GENERATED_CSS_REL_PATH)).text();
    const expected = await renderCompiledCssModule(PROJECT_ROOT);
    expect(generated).toBe(expected);

    for (const sheet of [MINIAPP_COMPILED_CSS, DASHBOARD_COMPILED_CSS, PPM_DOSSIER_COMPILED_CSS]) {
      expect(sheet).toContain('-webkit-backdrop-filter:blur(');
      expect(sheet).toContain('backdrop-filter:blur(');
    }
    expect(DASHBOARD_COMPILED_CSS).toContain('-webkit-user-select:none');
    expect(PPM_DOSSIER_COMPILED_CSS).toContain('-webkit-user-select:none');
  });

  test('lowers modern CSS syntax (media query ranges) for Option A targets and flags un-polyfillable features', async () => {
    const sample =
      '.panel{backdrop-filter:blur(8px);user-select:none}@media (width >= 640px){.panel{display:grid}}';
    const compiled = await compileCssForTargets(sample, { filename: 'probe.css' });
    expect(compiled).toContain('-webkit-backdrop-filter:blur(8px)');
    expect(compiled).toContain('-webkit-user-select:none');
    // Safari 15.4 / Chrome 100 do not support media query range syntax — Bun must lower it to min-width.
    expect(compiled).toContain('min-width:640px');
    expect(compiled).not.toContain('width>=');

    // Bun 1.5 no longer polyfills light-dark() or :dir() even with older cssTarget values.
    expect(findUnpolyfillableCss('body{color:light-dark(#111,#eee)}')).toEqual(['light-dark()']);
    expect(findUnpolyfillableCss('p:dir(rtl){text-align:right}')).toEqual([':dir()']);
    expect(findUnpolyfillableCss(sample)).toEqual([]);
  });

  test('all HTML surfaces pass Bun CSS parsing, contain zero light-dark()/:dir(), and have zero unprefixed inline <style> drift', async () => {
    const statusHtml = await Bun.file(
      resolve(PROJECT_ROOT, 'src', 'bot', 'status-page.html'),
    ).text();
    const showcaseHtml = await Bun.file(
      resolve(PROJECT_ROOT, 'docs', 'architecture', 'branding-showcase.html'),
    ).text();

    const surfaces: Array<{ name: string; styles: string[] }> = [
      { name: 'miniapp-html.ts', styles: extractStyleBlocks(buildMiniAppHtml()) },
      { name: 'status-page.html', styles: extractStyleBlocks(statusHtml) },
      { name: 'dashboard.css (html.ts)', styles: [DASHBOARD_COMPILED_CSS] },
      { name: 'ppm-dossier.css (ppm-html.ts)', styles: [PPM_DOSSIER_COMPILED_CSS] },
      { name: 'branding-showcase.html', styles: extractStyleBlocks(showcaseHtml) },
    ];

    for (const surface of surfaces) {
      expect(surface.styles.length).toBeGreaterThan(0);
      for (const [idx, css] of surface.styles.entries()) {
        // 1. Fail on un-polyfillable Bun 1.5 CSS features
        expect(findUnpolyfillableCss(css)).toEqual([]);

        // 2. Fail on CSS parse errors under Option A targets
        const compiled = await compileCssForTargets(css, {
          filename: `${surface.name.replace(/[^a-z0-9]/gi, '_')}_${idx}.css`,
        });
        expect(compiled.length).toBeGreaterThan(0);

        // 3. Fail on unprefixed inline <style> drift (e.g., backdrop-filter without -webkit-backdrop-filter)
        const withPrefixes = applySafariWebkitPrefixes(css);
        expect(css).toBe(withPrefixes);
      }
    }
  });

  test('inline browser <script> blocks across all 5 surfaces parse cleanly and avoid Option-A-unsupported JS APIs', async () => {
    const [showcaseHtml, statusScript, dashboardSrc, ppmHtmlSrc] = await Promise.all([
      Bun.file(resolve(PROJECT_ROOT, 'docs', 'architecture', 'branding-showcase.html')).text(),
      Bun.file(resolve(PROJECT_ROOT, 'src', 'bot', 'status-page.ts')).text(),
      Bun.file(resolve(PROJECT_ROOT, 'src', 'audit', 'html.ts')).text(),
      Bun.file(resolve(PROJECT_ROOT, 'src', 'audit', 'ppm-html.ts')).text(),
    ]);
    const transpiler = new Bun.Transpiler({ loader: 'ts' });

    const scriptSurfaces: Array<{ name: string; scripts: string[] }> = [
      { name: 'miniapp-html.ts', scripts: extractInlineScriptBlocks(buildMiniAppHtml()) },
      { name: 'html.ts (SHARED_JS)', scripts: [extractTemplateConst(dashboardSrc, 'SHARED_JS')] },
      { name: 'ppm-html.ts (PPM_JS)', scripts: [extractTemplateConst(ppmHtmlSrc, 'PPM_JS')] },
      { name: 'branding-showcase.html', scripts: extractInlineScriptBlocks(showcaseHtml) },
      { name: 'status-page.ts', scripts: [statusScript] },
    ];

    for (const surface of scriptSurfaces) {
      expect(surface.scripts.length).toBeGreaterThan(0);
      for (const code of surface.scripts) {
        // Must parse & transpile with zero syntax errors
        const out = transpiler.transformSync(code);
        expect(out.length).toBeGreaterThan(0);

        for (const rule of UNSUPPORTED_OPTION_A_JS_PATTERNS) {
          expect(rule.pattern.test(code), `${surface.name} uses ${rule.name}`).toBe(false);
        }
      }
    }
  });

  test('status-page.html bundles cleanly through Bun.build({ cssTarget }) and attaches runtime brand links', async () => {
    const build = await Bun.build({
      entrypoints: [resolve(PROJECT_ROOT, 'src', 'bot', 'status-page.html')],
      target: 'browser',
      cssTarget: [...BROWSER_CSS_TARGETS],
      minify: true,
    });
    expect(build.success).toBe(true);
    expect(build.outputs.length).toBeGreaterThanOrEqual(2);

    const jsOutputs = await Promise.all(
      build.outputs.filter((o) => o.path.endsWith('.js')).map((o) => o.text()),
    );
    const bundledJs = jsOutputs.join('\n');
    expect(bundledJs).toContain('/brand/icon.png?size=64');
    expect(bundledJs).toContain('/favicon.ico');
    expect(bundledJs).toContain('/apple-touch-icon.png');
    expect(bundledJs).toContain('/manifest.webmanifest');
  });
});
