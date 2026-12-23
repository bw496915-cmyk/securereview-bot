import { join } from 'node:path';

/**
 * Option A browser compatibility floor for Telegram Mini Apps (iOS 15.4+ / Android Chrome 100+)
 * and desktop audit dashboards. Shared across bunfig.toml [serve.static], package.json browserslist,
 * Bun.build({ cssTarget }), --css-target CLI/AOT flags, and browser-compat.test.ts.
 */
export const BROWSER_CSS_TARGETS = [
  'chrome100',
  'edge100',
  'firefox102',
  'safari15.4',
  'ios15.4',
] as const;

export const BROWSER_CSS_TARGET_CLI = BROWSER_CSS_TARGETS.join(',');

export const BROWSERSLIST_QUERIES = [
  'chrome >= 100',
  'edge >= 100',
  'firefox >= 102',
  'safari >= 15.4',
  'ios_saf >= 15.4',
] as const;

/**
 * CSS features Bun 1.5 no longer polyfills even when targeting older browsers.
 * Checked explicitly in CI by browser-compat.test.ts.
 */
export const UNPOLYFILLABLE_CSS_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly pattern: RegExp;
}> = [
  { name: 'light-dark()', pattern: /\blight-dark\s*\(/i },
  { name: ':dir()', pattern: /:dir\s*\(/i },
];

export function findUnpolyfillableCss(css: string): string[] {
  const hits: string[] = [];
  for (const rule of UNPOLYFILLABLE_CSS_PATTERNS) {
    if (rule.pattern.test(css)) hits.push(rule.name);
  }
  return hits;
}

/**
 * Adds `-webkit-backdrop-filter` and `-webkit-user-select` ahead of unprefixed properties
 * when targeting Safari/iOS < 18 (Bun 1.5's CSS bundler lowers syntax like media query ranges,
 * nesting, and oklch() for `cssTarget`, but does not emit these `-webkit-` prefixes).
 */
export function applySafariWebkitPrefixes(css: string): string {
  // Insert -webkit-backdrop-filter before any backdrop-filter declaration not already preceded by it.
  let out = css.replace(
    /(^|[{;])(\s*)backdrop-filter\s*:\s*([^;{}]+)/gi,
    (match, sep: string, ws: string, val: string, offset: number, full: string) => {
      const lookbehind = full.slice(Math.max(0, offset - 64), offset);
      if (/-webkit-backdrop-filter\s*:/i.test(lookbehind)) return match;
      return `${sep}${ws}-webkit-backdrop-filter:${val};backdrop-filter:${val}`;
    },
  );
  // Insert -webkit-user-select before any user-select declaration not already preceded by it.
  out = out.replace(
    /(^|[{;])(\s*)user-select\s*:\s*([^;{}]+)/gi,
    (match, sep: string, ws: string, val: string, offset: number, full: string) => {
      const lookbehind = full.slice(Math.max(0, offset - 64), offset);
      if (/-webkit-user-select\s*:/i.test(lookbehind)) return match;
      return `${sep}${ws}-webkit-user-select:${val};user-select:${val}`;
    },
  );
  return out;
}

/**
 * Compiles a CSS string in memory using Bun's native CSS bundler pinned to BROWSER_CSS_TARGETS
 * for syntax lowering + minification, plus automatic Safari/iOS < 18 `-webkit-` prefixing.
 */
export async function compileCssForTargets(
  css: string,
  options: { minify?: boolean; filename?: string } = {},
): Promise<string> {
  const filename = options.filename ?? 'sheet.css';
  const entryPath = join(process.cwd(), '__virtual_css__', filename);
  const result = await Bun.build({
    entrypoints: [entryPath],
    files: { [entryPath]: css },
    target: 'browser',
    cssTarget: [...BROWSER_CSS_TARGETS],
    minify: options.minify ?? true,
  });
  if (!result.success) {
    const details = result.logs.map((l) => l.message).join('; ');
    throw new Error(`CSS compilation failed for ${filename}: ${details}`);
  }
  const artifact = result.outputs[0];
  if (!artifact) {
    throw new Error(`CSS compilation produced no output for ${filename}`);
  }
  const lowered = (await artifact.text()).trim();
  return applySafariWebkitPrefixes(lowered);
}
