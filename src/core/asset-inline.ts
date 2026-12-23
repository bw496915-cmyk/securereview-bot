import { existsSync } from 'node:fs';
import { extname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type InlineImageMime = 'image/webp' | 'image/png' | 'image/jpeg';

const MIME_BY_EXT: Record<string, InlineImageMime> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

/**
 * Runtime `?inline` suffix loader (Bun 1.5): `await import(fileURL + '?inline')` returns a base64
 * `data:image/...;base64,...` URL string for `.webp` / `.png` / `.jpeg` — no bundler needed and no
 * base64 helper required. Verified on Bun 1.5 that `Bun.build` REJECTS `?inline` (bundler-only builds
 * should use `buildInlineBrandAssetMap`'s `base64` loader instead).
 *
 * Bun's module cache memoizes dynamic imports per specifier URL, so prefer this for immutable or
 * small bounded asset sets (e.g. domain badges). Fails loudly (never falls back) on missing files,
 * unsupported extensions, or unexpected returned format.
 */
export async function loadImageInlineDataUri(
  absPath: string,
  expectedMime?: InlineImageMime,
): Promise<string> {
  const p = isAbsolute(absPath) ? absPath : resolve(absPath);
  const ext = extname(p).toLowerCase();
  const inferredMime = MIME_BY_EXT[ext];
  if (!inferredMime) {
    throw new Error(`Unsupported ?inline image extension "${ext}" for ${p}`);
  }
  if (!existsSync(p)) {
    throw new Error(`File not found for ?inline image import: ${p}`);
  }
  const spec = pathToFileURL(p).href + '?inline';
  const mod = (await import(spec)) as { default: unknown };
  const value = mod.default;
  if (
    typeof value !== 'string' ||
    !value.startsWith('data:image/') ||
    !value.includes(';base64,')
  ) {
    throw new Error(`?inline import did not return a base64 image data URI for ${p}`);
  }
  const mime = expectedMime ?? inferredMime;
  const prefix = `data:${mime};base64,`;
  if (!value.startsWith(prefix)) {
    throw new Error(
      `Inline image MIME mismatch for ${p}: expected ${mime}, got ${value.slice(0, 40)}`,
    );
  }
  return value;
}
