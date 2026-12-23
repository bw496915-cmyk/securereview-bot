import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

import type { BadgeImageFormat } from '../src/audit/domain-art.ts';
import { sha256Hex } from '../src/core/artifact-provenance.ts';
import { exportBrandAssets } from './export-brand-assets.ts';

/**
 * Uses Bun's `file` loader by passing exported image files directly as Bun.build entrypoints.
 * Bun emits content-addressed files via `naming.asset` and resolves each default export according
 * to `publicPath`. Wrapper `.js` entry modules are removed after reading their resolved export string,
 * leaving clean hashed assets plus a portable `manifest.json` (relative fileName, resolved urlPath).
 */

export interface BrandAssetBundleManifest {
  schemaVersion: 1;
  loader: 'file';
  publicPath: string;
  assetNaming: string;
  assets: Record<
    string,
    {
      fileName: string;
      /** Bundler-resolved import string (e.g. ./brand/... or https://cdn.example.com/brand/...). */
      urlPath: string;
      bytes: number;
      sha256: string;
    }
  >;
}

/** Extracts the default-exported path/URL string literal from Bun's file-loader entry module. */
export function extractFileLoaderExport(js: string): string {
  const m = /=\s*("(?:[^"\\]|\\.)*")\s*;/.exec(js);
  if (!m?.[1]) {
    throw new Error('Could not locate asset path string literal in file-loader output module');
  }
  return JSON.parse(m[1]) as string;
}

export interface BundleBrandAssetsOptions {
  outDir: string;
  /** Public prefix passed to Bun.build publicPath — '' for local relative, 'https://cdn.example.com/' for CDN. */
  publicPath?: string;
  /** naming.asset pattern — must contain [hash] so filenames are content-addressed. */
  assetNaming?: string;
  format?: BadgeImageFormat;
  size?: number;
  domains?: readonly string[];
}

export async function bundleBrandAssets(
  options: BundleBrandAssetsOptions,
): Promise<BrandAssetBundleManifest> {
  const publicPath = options.publicPath ?? '';
  const assetNaming = options.assetNaming ?? 'brand/[name]-[hash].[ext]';
  if (!assetNaming.includes('[hash]')) {
    throw new Error('assetNaming must include [hash] for content-addressed brand assets');
  }
  const format = options.format ?? 'webp';
  const size = options.size ?? 256;

  await mkdir(options.outDir, { recursive: true });
  const scratch = await mkdtemp(join(tmpdir(), 'brand-bundle-src-'));
  const emittedJsPaths: string[] = [];
  try {
    const exported = await exportBrandAssets({
      outDir: scratch,
      sizes: [size],
      formats: [format],
      ...(options.domains ? { domains: options.domains } : {}),
    });
    if (exported.length === 0) throw new Error('No source brand badges exported to bundle');

    const unsorted: Array<[string, BrandAssetBundleManifest['assets'][string]]> = [];
    for (const exp of exported) {
      // One entrypoint per build -> exactly one `asset` output and one wrapper `entry-point` module.
      const build = await Bun.build({
        entrypoints: [exp.file],
        target: 'bun',
        outdir: options.outDir,
        naming: { asset: assetNaming },
        publicPath,
      });
      if (!build.success) {
        throw new AggregateError(
          build.logs,
          'Bun.build file-loader bundle failed for brand assets',
        );
      }
      const assets = build.outputs.filter((o) => o.kind === 'asset');
      const wrappers = build.outputs.filter((o) => o.kind === 'entry-point');
      for (const w of wrappers) emittedJsPaths.push(w.path);
      if (assets.length !== 1 || wrappers.length !== 1) {
        throw new Error(
          `Expected 1 asset and 1 wrapper module for ${exp.domain}, got ${assets.length}/${wrappers.length}`,
        );
      }
      const assetArt = assets[0]!;
      const u8 = await Bun.file(assetArt.path).bytes();
      const urlPath = extractFileLoaderExport(await wrappers[0]!.text());
      const logicalKey = `${exp.domain}.${format}`;
      unsorted.push([
        logicalKey,
        {
          fileName: relative(options.outDir, assetArt.path).replace(/\\/g, '/'),
          urlPath,
          bytes: u8.byteLength,
          sha256: sha256Hex(u8),
        },
      ]);
    }

    unsorted.sort(([a], [b]) => a.localeCompare(b));
    const manifest: BrandAssetBundleManifest = {
      schemaVersion: 1,
      loader: 'file',
      publicPath,
      assetNaming,
      assets: Object.fromEntries(unsorted),
    };
    await Bun.write(
      join(options.outDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
    );
    return manifest;
  } finally {
    for (const jsPath of emittedJsPaths) {
      await rm(jsPath, { force: true }).catch(() => undefined);
    }
    await rm(scratch, { recursive: true, force: true });
  }
}

export function parseBrandBundleArgs(argv: readonly string[]): BundleBrandAssetsOptions {
  const root = resolve(import.meta.dirname, '..');
  let outDir = join(root, 'dist', 'brand-bundle');
  let publicPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--out-dir' && next) {
      outDir = resolve(next);
      i++;
    } else if (arg === '--public-path' && next !== undefined) {
      publicPath = next;
      i++;
    } else {
      throw new Error(`Unknown argument "${arg}" (use --out-dir, --public-path)`);
    }
  }
  return { outDir, ...(publicPath !== undefined ? { publicPath } : {}) };
}

if (import.meta.main) {
  const opts = parseBrandBundleArgs(process.argv.slice(2));
  const manifest = await bundleBrandAssets(opts);
  console.log(
    `Bundled ${Object.keys(manifest.assets).length} file-loader brand assets (publicPath=${JSON.stringify(manifest.publicPath)}) -> ${opts.outDir}`,
  );
  for (const [key, entry] of Object.entries(manifest.assets)) {
    console.log(`  ${key}: ${entry.urlPath} (${entry.bytes} B)`);
  }
}

/**
 * Uses Bun 1.5's native `base64` loader inside an in-memory Bun.build (no outdir -> writes nothing on disk)
 * to inline badges as browser-safe `data:image/...;base64,...` strings.
 * Note: Bun 1.5's `dataurl` loader produced NON-base64 `data:image/webp,<raw bytes>` strings on binary WebP
 * in our probe, which browsers won't render cleanly — `base64` loader output is pure base64 and round-trip verified.
 */
export async function buildInlineBrandAssetMap(
  options: {
    format?: BadgeImageFormat;
    size?: number;
    domains?: readonly string[];
  } = {},
): Promise<Record<string, string>> {
  const format = options.format ?? 'webp';
  const size = options.size ?? 64;
  const mime = format === 'webp' ? 'image/webp' : format === 'png' ? 'image/png' : 'image/jpeg';
  const scratch = await mkdtemp(join(tmpdir(), 'brand-inline-'));
  try {
    const exported = await exportBrandAssets({
      outDir: scratch,
      sizes: [size],
      formats: [format],
      ...(options.domains ? { domains: options.domains } : {}),
    });
    const lines: string[] = [];
    const keys: string[] = [];
    for (let i = 0; i < exported.length; i++) {
      const rel = './' + exported[i]!.file.split(/[\\/]/).pop()!.replace(/'/g, '');
      lines.push(`import a${i} from ${JSON.stringify(rel)} with { type: "base64" };`);
      keys.push(`${exported[i]!.domain}.${format}`);
    }
    lines.push(
      'export default { ' + keys.map((k, i) => `${JSON.stringify(k)}: a${i}`).join(', ') + ' };',
    );
    const entryPath = join(scratch, 'inline-entry.ts');
    await Bun.write(entryPath, lines.join('\n') + '\n');

    const build = await Bun.build({
      entrypoints: [entryPath],
      target: 'bun',
    });
    if (!build.success) throw new AggregateError(build.logs, 'Inline base64 Bun.build failed');
    const ep = build.outputs.find((o) => o.kind === 'entry-point');
    if (!ep) throw new Error('Inline build produced no entry-point output');
    const js = await ep.text();
    const dataUriJs = 'data:text/javascript;base64,' + Buffer.from(js, 'utf8').toString('base64');
    const mod = (await import(dataUriJs)) as { default: Record<string, string> };
    const rawMap = mod.default;

    const out: Record<string, string> = {};
    for (let i = 0; i < exported.length; i++) {
      const key = keys[i]!;
      const b64 = rawMap[key];
      if (typeof b64 !== 'string' || b64.length === 0) {
        throw new Error(`Missing base64 export for ${key}`);
      }
      const sourceBytes = await Bun.file(exported[i]!.file).bytes();
      const decoded = Buffer.from(b64, 'base64');
      if (sha256Hex(decoded) !== sha256Hex(sourceBytes)) {
        throw new Error(`Base64 round-trip hash mismatch for ${key}`);
      }
      out[key] = `data:${mime};base64,${b64}`;
    }
    return out;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
