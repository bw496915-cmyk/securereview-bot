import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { convertBadgeImageFile, type BadgeImageFormat } from '../src/audit/domain-art.ts';
import { AUDIT_DOMAIN_BRANDING } from '../src/audit/domains.ts';
import { renderAppIconImage, renderDomainBadgeImage } from '../src/audit/domain-art.ts';

export interface ExportBrandAssetsOptions {
  outDir: string;
  sizes?: readonly number[];
  formats?: readonly BadgeImageFormat[];
  quality?: number;
  domains?: readonly string[];
}

export interface ExportedBrandAsset {
  file: string;
  domain: string;
  size: number;
  format: BadgeImageFormat;
  bytes: number;
  width: number;
  height: number;
}

function validateSizes(sizes: readonly number[]): number[] {
  if (sizes.length === 0) throw new Error('sizes must be non-empty');
  return sizes.map((s) => {
    if (!Number.isInteger(s) || s < 16 || s > 1024) {
      throw new Error(`Invalid badge size ${s} — expected integer between 16 and 1024`);
    }
    return s;
  });
}

/** Exports domain badges + master icon via native Bun.file().image().resize().webp/png/jpeg().write(). */
export async function exportBrandAssets(
  options: ExportBrandAssetsOptions,
): Promise<ExportedBrandAsset[]> {
  const sizes = validateSizes(options.sizes ?? [64, 256]);
  const formats: readonly BadgeImageFormat[] = options.formats?.length ? options.formats : ['webp'];
  const knownDomains = Object.keys(AUDIT_DOMAIN_BRANDING);
  const domains = options.domains ?? [...knownDomains, 'icon'];
  for (const d of domains) {
    if (d !== 'icon' && !knownDomains.includes(d)) {
      throw new Error(`Unknown brand domain "${d}" (available: icon, ${knownDomains.join(', ')})`);
    }
  }

  await mkdir(options.outDir, { recursive: true });
  const scratchDir = await mkdtemp(join(tmpdir(), 'brand-export-src-'));
  const results: ExportedBrandAsset[] = [];
  try {
    // Render high-res master PNGs once per target into scratch, then native file->image resize/encode chains.
    const iconBase = await renderAppIconImage({ format: 'png', size: 512 });
    const iconPngPath = join(scratchDir, 'icon-source.png');
    await Bun.write(iconPngPath, new Response(new Uint8Array(iconBase.bytes)));

    const jobs: Array<Promise<ExportedBrandAsset>> = [];
    for (const domain of domains) {
      let srcPng = iconPngPath;
      if (domain !== 'icon') {
        const rendered = await renderDomainBadgeImage(domain, { format: 'png', size: 512 });
        if (!rendered) throw new Error(`Badge render failed for domain ${domain}`);
        srcPng = join(scratchDir, `${domain}-source.png`);
        await Bun.write(srcPng, new Response(new Uint8Array(rendered.bytes)));
      }
      for (const size of sizes) {
        for (const format of formats) {
          if (!['webp', 'png', 'jpeg'].includes(format)) {
            throw new Error(`Unsupported export format "${format}"`);
          }
          const ext = format === 'jpeg' ? 'jpg' : format;
          const outPath = join(options.outDir, `${domain}-${size}.${ext}`);
          jobs.push(
            convertBadgeImageFile(srcPng, outPath, size, format, options.quality ?? 90).then(
              (info) => ({
                file: outPath,
                domain,
                size: info.width,
                format,
                bytes: info.bytes,
                width: info.width,
                height: info.height,
              }),
            ),
          );
        }
      }
    }
    const settled = await Promise.all(jobs);
    results.push(...settled.sort((a, b) => a.file.localeCompare(b.file)));
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
  return results;
}

export function parseBrandExportArgs(argv: readonly string[]): ExportBrandAssetsOptions {
  let outDir = resolve(import.meta.dirname, '..', 'dist', 'brand-assets');
  let sizes: number[] | undefined;
  let formats: BadgeImageFormat[] | undefined;
  let domains: string[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--out-dir' && next) {
      outDir = resolve(next);
      i++;
    } else if (arg === '--sizes' && next) {
      sizes = next
        .split(',')
        .filter(Boolean)
        .map((s) => Number(s.trim()));
      i++;
    } else if (arg === '--formats' && next) {
      formats = next
        .split(',')
        .map((f) => f.trim() as BadgeImageFormat)
        .filter(Boolean);
      i++;
    } else if (arg === '--domains' && next) {
      domains = next
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean);
      i++;
    } else {
      throw new Error(`Unknown argument "${arg}" (use --out-dir, --sizes, --formats, --domains)`);
    }
  }
  const base = { outDir };
  return {
    ...base,
    ...(sizes ? { sizes } : {}),
    ...(formats ? { formats } : {}),
    ...(domains ? { domains } : {}),
  };
}

if (import.meta.main) {
  const opts = parseBrandExportArgs(process.argv.slice(2));
  const assets = await exportBrandAssets(opts);
  console.log(
    `Exported ${assets.length} brand assets to ${opts.outDir} (${assets.reduce((s, a) => s + a.bytes, 0)} total bytes)`,
  );
  for (const a of assets) {
    console.log(
      `  ${a.domain}-${a.size}.${a.format === 'jpeg' ? 'jpg' : a.format}: ${a.width}x${a.height} ${a.bytes} B`,
    );
  }
}
