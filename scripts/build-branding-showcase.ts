import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AUDIT_DOMAIN_BRANDING } from '../src/audit/domains.ts';
import type { ResolvedDomainBranding } from '../src/audit/domains.ts';
import { renderAppIconImage, renderDomainBadgeImage } from '../src/audit/domain-art.ts';
import { sha256Hex } from '../src/core/artifact-provenance.ts';
import { summarizeTextDrift } from '../src/core/diff-summary.ts';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** WCAG relative luminance from linearized sRGB channels. */
export function relativeLuminance(hex: string): number {
  const c = Bun.color(hex, '{rgb}');
  if (!c) throw new Error(`Invalid color hex: ${hex}`);
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** WCAG contrast ratio in range [1, 21]. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

interface EncodedBadgeSet {
  png64: string;
  webp64: string;
  png256: string;
  webp256: string;
  jpeg256: string;
  sizes: Record<'png' | 'webp' | 'jpeg', { at64: number; at256: number }>;
}

async function renderSet(domain?: string): Promise<EncodedBadgeSet> {
  const get = (fmt: 'png' | 'webp' | 'jpeg', size: number) =>
    domain
      ? renderDomainBadgeImage(domain, { format: fmt, size })
      : renderAppIconImage({ format: fmt, size });
  const [p64, w64, p256, w256, j256] = await Promise.all([
    get('png', 64),
    get('webp', 64),
    get('png', 256),
    get('webp', 256),
    get('jpeg', 256),
  ]);
  if (!p64 || !w64 || !p256 || !w256 || !j256) {
    throw new Error('Badge render returned null for known brand target: ' + (domain ?? 'icon'));
  }
  const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
  return {
    png64: `data:image/png;base64,${b64(p64.bytes)}`,
    webp64: `data:image/webp;base64,${b64(w64.bytes)}`,
    png256: `data:image/png;base64,${b64(p256.bytes)}`,
    webp256: `data:image/webp;base64,${b64(w256.bytes)}`,
    jpeg256: `data:image/jpeg;base64,${b64(j256.bytes)}`,
    sizes: {
      png: { at64: p64.bytes.length, at256: p256.bytes.length },
      webp: { at64: w64.bytes.length, at256: w256.bytes.length },
      jpeg: { at64: 0, at256: j256.bytes.length },
    },
  };
}

function swatch(label: string, hex: string): string {
  return `<div class="swatch"><div class="chip" style="background:${esc(hex)}"></div><div class="sw-meta"><span>${esc(label)}</span><code>${esc(hex)}</code></div></div>`;
}

export async function buildBrandingShowcaseHtml(): Promise<string> {
  // Pin portable Highway geometry + static codecs so macOS (vImage), Windows, and Linux emit byte-identical renders.
  Bun.Image.backend = 'bun';
  const iconBase = await renderAppIconImage({ format: 'png', size: 512 });
  const iconSha = sha256Hex(iconBase.bytes).slice(0, 16);
  const master = await renderSet();
  // Preserve AUDIT_DOMAIN_ADAPTER_LIST registration order (gslive, gsbuilder, fantasy402) —
  // matches the green, purple, blue bars in the master brand icon.
  const domainIds = Object.keys(AUDIT_DOMAIN_BRANDING);
  const domains: Array<{ brand: ResolvedDomainBranding; img: EncodedBadgeSet }> = [];
  for (const id of domainIds) {
    const brand = AUDIT_DOMAIN_BRANDING[id as keyof typeof AUDIT_DOMAIN_BRANDING];
    if (!brand) throw new Error(`Missing branding for ${id}`);
    domains.push({ brand, img: await renderSet(id) });
  }

  // SVG topology map: master brand node -> 3 domain brand nodes -> live surface endpoints.
  const rows = domains
    .map(({ brand }, i) => {
      const y = 70 + i * 165;
      const aliases =
        brand.domain === 'gsbuilder'
          ? 'aliases: ppm · prematch · gs-builder'
          : brand.domain === 'fantasy402'
            ? 'alias: f402'
            : 'canonical: gslive';
      return `
    <path d="M 250 260 C 330 260, 330 ${y + 62}, 400 ${y + 62}" stroke="${esc(brand.accent)}" stroke-width="2.5" fill="none" opacity="0.75"/>
    <rect x="400" y="${y}" width="290" height="126" rx="14" fill="#111827" stroke="${esc(brand.accent)}" stroke-width="1.8"/>
    <rect x="400" y="${y}" width="8" height="126" rx="4" fill="${esc(brand.accent)}"/>
    <text x="424" y="${y + 34}" fill="#f9fafb" font-size="18" font-weight="700">${esc(brand.emoji)} ${esc(brand.label)}</text>
    <text x="424" y="${y + 56}" fill="#9ca3af" font-size="12">${esc(brand.chipLabel)} · shortTag ${esc(brand.shortTag)}</text>
    <rect x="424" y="${y + 68}" width="26" height="16" rx="4" fill="${esc(brand.accent)}"/>
    <rect x="456" y="${y + 68}" width="26" height="16" rx="4" fill="${esc(brand.badgeBg)}" stroke="#374151"/>
    <rect x="488" y="${y + 68}" width="26" height="16" rx="4" fill="${esc(brand.badgeText)}"/>
    <text x="424" y="${y + 106}" fill="#6b7280" font-size="11">${esc(aliases)}</text>
    <path d="M 690 ${y + 62} L 760 ${y + 62}" stroke="${esc(brand.accent)}" stroke-width="1.6" stroke-dasharray="4 3"/>
    <rect x="760" y="${y + 14}" width="250" height="96" rx="10" fill="#0d1321" stroke="#1f2937"/>
    <text x="774" y="${y + 38}" fill="#e5e7eb" font-size="12" font-family="monospace">/brand/domains/${esc(brand.domain)}</text>
    <text x="774" y="${y + 58}" fill="#6ee7b7" font-size="11" font-family="monospace">.{png | webp | jpeg} → 200</text>
    <text x="774" y="${y + 78}" fill="#9ca3af" font-size="11">image/{png,webp,jpeg} + ETag</text>`;
    })
    .join('\n');

  const domainCards = domains
    .map(({ brand, img }) => {
      const onAccent = contrastRatio(brand.textOnAccent, brand.accent);
      const badgeContrast = contrastRatio(brand.badgeText, brand.badgeBg);
      const webpSaving = Math.round((1 - img.sizes.webp.at256 / img.sizes.png.at256) * 100);
      return `<article class="card domain-card" style="border-top:3px solid ${esc(brand.accent)}">
      <div class="domain-head">
        <img src="${img.webp256}" width="88" height="88" alt="${esc(brand.label)} badge" class="rounded"/>
        <div>
          <h3>${esc(brand.emoji)} ${esc(brand.label)} <span class="muted">(${esc(brand.domain)})</span></h3>
          <div class="tag" style="background:${esc(brand.badgeBg)};color:${esc(brand.badgeText)}">${esc(brand.shortTag)}</div>
          <p class="tagline">${esc(brand.tagline)}</p>
        </div>
      </div>
      <div class="grad" style="background:${esc(brand.cssGradient)}"></div>
      <div class="swatches">
        ${swatch('accent', brand.accent)}
        ${swatch('surface', brand.surface)}
        ${swatch('badgeBg', brand.badgeBg)}
        ${swatch('badgeText', brand.badgeText)}
        ${swatch('textOnAccent', brand.textOnAccent)}
      </div>
      <div class="metrics">
        <span>Contrast on-accent: <b>${onAccent.toFixed(2)}:1</b></span>
        <span>Badge contrast: <b>${badgeContrast.toFixed(2)}:1</b></span>
        <span>WebP vs PNG @256: <b>${webpSaving}% smaller</b> (${img.sizes.webp.at256.toLocaleString()} B vs ${img.sizes.png.at256.toLocaleString()} B)</span>
      </div>
      <div class="format-preview" data-brand="${esc(brand.domain)}">
        <div class="btn-row">
          <button class="fbtn active" data-fmt="webp">WebP (${img.sizes.webp.at256} B)</button>
          <button class="fbtn" data-fmt="png">PNG (${img.sizes.png.at256} B)</button>
          <button class="fbtn" data-fmt="jpeg">JPEG (${img.sizes.jpeg.at256} B)</button>
        </div>
        <div class="imgs">
          <img class="view" width="128" height="128" src="${img.webp256}" data-webp="${img.webp256}" data-png="${img.png256}" data-jpeg="${img.jpeg256}" alt="format preview"/>
          <div class="sizes-64">
            <div><img src="${img.webp64}" width="64" height="64" alt="64px webp"/><span>WebP 64px · ${img.sizes.webp.at64} B</span></div>
            <div><img src="${img.png64}" width="64" height="64" alt="64px png"/><span>PNG 64px · ${img.sizes.png.at64} B</span></div>
          </div>
        </div>
        <p class="mono">Live: /brand/domains/${esc(brand.domain)}.webp | .png | .jpeg · ETag "brand-${esc(brand.domain)}-&lt;fmt&gt;-&lt;size&gt;-90-v1"</p>
      </div>
    </article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Branding Showcase Map — @securereview_bot</title>
<link rel="icon" type="image/webp" href="${master.webp64}"/>
<style>
:root { color-scheme: dark; --bg:#070b14; --panel:#0f172a; --line:#1e293b; --text:#e5e7eb; --muted:#94a3b8; }
* { box-sizing:border-box; }
body { margin:0; background:radial-gradient(1200px 600px at 20% -10%, #142036 0%, var(--bg) 60%); color:var(--text); font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; padding:28px; }
h1 { margin:0 0 6px; font-size:28px; letter-spacing:-0.02em; }
h2 { margin:26px 0 12px; font-size:18px; }
h3 { margin:0 0 6px; font-size:18px; }
code,.mono { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:12px; }
.muted { color:var(--muted); font-weight:400; font-size:14px; }
.hero { background:linear-gradient(135deg, rgba(34,197,94,.10), rgba(168,85,247,.10), rgba(59,130,246,.10)); border:1px solid var(--line); border-radius:18px; padding:22px; display:flex; gap:26px; align-items:center; flex-wrap:wrap; }
.hero img { border-radius:26px; box-shadow:0 12px 40px rgba(0,0,0,.45); }
.hero-stats { display:grid; gap:6px; margin-top:10px; color:var(--muted); font-size:13px; }
.badge-ok { display:inline-block; background:#052e16; color:#86efac; border:1px solid #166534; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:600; margin-right:6px; }
.mapwrap { background:rgba(15,23,42,.8); border:1px solid var(--line); border-radius:16px; padding:14px; overflow-x:auto; }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(360px,1fr)); gap:18px; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:16px; padding:18px; }
.domain-head { display:flex; gap:16px; align-items:center; }
.rounded { border-radius:20px; }
.tag { display:inline-block; font-size:11px; font-weight:700; letter-spacing:.06em; padding:3px 9px; border-radius:6px; margin:2px 0 4px; }
.tagline { margin:4px 0 0; color:var(--muted); font-size:12px; }
.grad { height:10px; border-radius:6px; margin:14px 0; }
.swatches { display:grid; grid-template-columns:repeat(auto-fit,minmax(100px,1fr)); gap:8px; }
.swatch { background:#0b1222; border:1px solid #1e293b; border-radius:9px; overflow:hidden; }
.chip { height:34px; }
.sw-meta { padding:5px 7px; display:grid; font-size:11px; color:var(--muted); }
.sw-meta code { color:var(--text); font-size:11px; }
.metrics { display:grid; gap:4px; margin:12px 0; font-size:12px; color:var(--muted); }
.btn-row { display:flex; gap:8px; margin:8px 0; }
.fbtn { background:#1e293b; color:#cbd5e1; border:1px solid #334155; border-radius:8px; padding:5px 10px; font-size:12px; cursor:pointer; }
.fbtn.active { background:#2563eb; color:#fff; border-color:#3b82f6; }
.imgs { display:flex; align-items:center; gap:24px; margin:8px 0; }
.sizes-64 { display:flex; gap:16px; }
.sizes-64 div { display:grid; justify-items:center; gap:4px; font-size:11px; color:var(--muted); }
.mono { color:var(--muted); word-break:break-all; }
table { width:100%; border-collapse:collapse; font-size:13px; }
th,td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--line); }
th { color:var(--muted); font-weight:600; }
</style>
</head>
<body>
<h1>Branding Showcase Map</h1>
<p class="muted">@securereview_bot · Single source of truth: <code>AUDIT_DOMAIN_BRANDING</code> (from <code>AUDIT_DOMAIN_ADAPTER_LIST</code>) + <code>renderAppIconImage</code> · Encoded natively via <code>Bun.Image</code> &amp; colors via <code>Bun.color</code> · Self-contained (all previews embedded as base64 data URIs).</p>

<section class="hero">
  <img src="${master.png256}" width="160" height="160" alt="Master @securereview_bot app icon"/>
  <div>
    <span class="badge-ok">Live Bot Avatar Aligned</span>
    <h2 style="margin:10px 0 4px">Master Brand — @securereview_bot</h2>
    <div>One Telegram bot brand; 3 domain palettes rendered underneath it.</div>
    <div class="hero-stats">
      <span>Icon source: <code>renderAppIconImage({ format: 'png', size: 512 })</code></span>
      <span>512px PNG sha256 prefix: <code>${iconSha}</code> (identical to uploaded <code>setMyProfilePhoto</code> asset)</span>
      <span>Master icon formats served: <code>/brand/icon.png</code> · <code>.webp</code> · <code>.jpeg</code> · sizes snapped via <code>clampBrandImageSize</code></span>
      <span>Hex canonicalization: <code>Bun.color("#f00","hex")</code> → <code>${esc(Bun.color('#f00', 'hex') ?? '')}</code> · WebP @256 saves <b>${Math.round((1 - master.sizes.webp.at256 / master.sizes.png.at256) * 100)}%</b> vs PNG (${master.sizes.webp.at256.toLocaleString()} B vs ${master.sizes.png.at256.toLocaleString()} B)</span>
    </div>
  </div>
</section>

<h2>Brand Topology — Master Bot → Domain Brands → Live Delivery Surfaces</h2>
<div class="mapwrap">
<svg viewBox="0 0 1040 580" style="width:100%;height:auto;display:block" role="img" aria-label="Brand topology map">
  <rect x="20" y="185" width="230" height="150" rx="16" fill="#111827" stroke="#38bdf8" stroke-width="2"/>
  <text x="38" y="222" fill="#38bdf8" font-size="13" font-weight="600">TELEGRAM BOT BRAND</text>
  <text x="38" y="252" fill="#f9fafb" font-size="19" font-weight="700">@securereview_bot</text>
  <text x="38" y="276" fill="#9ca3af" font-size="12">Avatar = renderAppIconImage</text>
  <text x="38" y="296" fill="#9ca3af" font-size="12">Bot copy: BOT_DESCRIPTION</text>
  <text x="38" y="320" fill="#6ee7b7" font-size="11">/brand/icon.{png,webp,jpeg}</text>
  ${rows}
  <rect x="20" y="10" width="990" height="38" rx="8" fill="#0b1222" stroke="#1e293b"/>
  <text x="34" y="35" fill="#94a3b8" font-size="12" font-family="monospace">COLOR ENGINE: Bun.color(hex, 'hex') normalize → DomainBranding palette → procedural badge base PNG (zlib IDAT) → native Bun.Image resize + webp/png/jpeg encode</text>
</svg>
</div>

<h2>Domain Brands — Palettes, Contrast &amp; Native Encoded Badge Formats</h2>
<div class="grid">${domainCards}</div>

<h2>Native Pipeline &amp; File-Type Verification Matrix</h2>
<div class="card">
<table>
<thead><tr><th>Stage</th><th>Bun Native API</th><th>Role / Guarantee</th></tr></thead>
<tbody>
<tr><td>Color normalization</td><td><code>Bun.color(c, 'hex')</code>, <code>Bun.color(c, '{rgb}')</code></td><td>#RGB/#RRGGBB canonicalization; invalid color fails loudly (no gray fallback)</td></tr>
<tr><td>Terminal accent</td><td><code>Bun.color(c, 'ansi-16m')</code></td><td>24-bit ANSI domain color for CLI/TTY branding</td></tr>
<tr><td>Image decode &amp; resize</td><td><code>Bun.Image</code>, <code>Bun.file(p).image()</code>, <code>.resize(w,h)</code></td><td>lanczos3 resampling; native codecs</td></tr>
<tr><td>Encoding &amp; file write</td><td><code>.webp({quality})</code> / <code>.png()</code> / <code>.jpeg()</code> → <code>.bytes()</code> or <code>.write(path)</code></td><td>Real WebP/PNG/JPEG containers — verified by RIFF/WEBP magic + decoded <code>metadata().format</code> &amp; dimensions</td></tr>
<tr><td>HTTP caching</td><td><code>ETag</code>, <code>If-None-Match</code>, <code>Cache-Control</code></td><td>ETags keyed by domain + format + snapped size + quality; 200 image/* verified live for all 3 domains</td></tr>
</tbody>
</table>
</div>

<script>
document.querySelectorAll('.format-preview').forEach(function (box) {
  var view = box.querySelector('.view');
  box.querySelectorAll('.fbtn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      box.querySelectorAll('.fbtn').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
      var fmt = btn.getAttribute('data-fmt');
      view.src = view.getAttribute('data-' + fmt);
    });
  });
});
</script>
</body>
</html>\n`;
}

export async function checkBrandingShowcaseDrift(
  rootDir: string = resolve(import.meta.dirname, '..'),
): Promise<{ ok: boolean; diverging: string[]; preview?: string }> {
  const expected = new TextEncoder().encode(await buildBrandingShowcaseHtml());
  const path = join(rootDir, 'docs', 'architecture', 'branding-showcase.html');
  if (!(await Bun.file(path).exists())) {
    return { ok: false, diverging: ['branding-showcase.html (missing on disk)'] };
  }
  const onDisk = await Bun.file(path).bytes();
  const match = sha256Hex(onDisk) === sha256Hex(expected);
  if (match) return { ok: true, diverging: [] };
  const decoder = new TextDecoder();
  return {
    ok: false,
    diverging: ['branding-showcase.html'],
    preview: summarizeTextDrift(
      'branding-showcase.html',
      decoder.decode(onDisk),
      decoder.decode(expected),
      20,
    ),
  };
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..');
  const outDir = join(root, 'docs', 'architecture');
  const outPath = join(outDir, 'branding-showcase.html');
  if (process.argv.includes('--check')) {
    const drift = await checkBrandingShowcaseDrift(root);
    if (!drift.ok) {
      console.error(
        'Artifact drift detected (run bun run brand:map): ' + drift.diverging.join(', '),
      );
      if (drift.preview) console.error(drift.preview);
      process.exit(1);
    }
    console.log('Brand showcase drift check PASS: in-memory hash matches disk (mtimes untouched).');
  } else {
    await mkdir(outDir, { recursive: true });
    const html = await buildBrandingShowcaseHtml();
    await Bun.write(outPath, html);
    console.log(
      `Wrote ${outPath} (${Buffer.byteLength(html).toLocaleString()} bytes, self-contained)`,
    );
  }
}
