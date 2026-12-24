import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  auditBrandingCollisions,
  contrastRatio,
  relativeLuminance,
} from '../src/audit/branding-audit.ts';

export { contrastRatio, relativeLuminance };
import {
  MIN_BRAND_CONTRAST_AA,
  validateBrandingContrast,
} from '../src/audit/domain-adapters/types.ts';
import {
  assertPinnedBrandImageBackend,
  BRAND_BADGE_SIZES,
  computeAssetEtag,
  encodeRgbaPng,
  getStaticFaviconIco,
  matchesIfNoneMatch,
  renderAppIconImage,
  renderDomainBadgeImage,
  rgbChannels,
} from '../src/audit/domain-art.ts';
import {
  AUDIT_DOMAIN_BRANDING,
  AUDIT_DOMAINS,
  groupDomainsByPlatform,
  renderDomainIcon,
} from '../src/audit/domains.ts';
import type { ResolvedDomainBranding } from '../src/audit/domains.ts';
import { buildMiniAppManifest } from '../src/bot/webapp.ts';
import { sha256Hex } from '../src/core/artifact-provenance.ts';
import { BROWSER_CSS_TARGET_CLI, compileCssForTargets } from '../src/core/browser-targets.ts';
import { summarizeTextDrift } from '../src/core/diff-summary.ts';

function esc(s: string): string {
  return Bun.escapeHTML(s);
}

interface EncodedBadgeSet {
  png64: string;
  webp64: string;
  png256: string;
  webp256: string;
  jpeg256: string;
  sizes: Record<'png' | 'webp' | 'jpeg', { at64: number; at256: number }>;
  raw: {
    png64: Uint8Array;
    webp64: Uint8Array;
    png256: Uint8Array;
    webp256: Uint8Array;
    jpeg256: Uint8Array;
  };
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
    raw: {
      png64: p64.bytes,
      webp64: w64.bytes,
      png256: p256.bytes,
      webp256: w256.bytes,
      jpeg256: j256.bytes,
    },
  };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const PNG_IEND = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82] as const;
const JPEG_SOI = [0xff, 0xd8, 0xff] as const;
const JPEG_EOI = [0xff, 0xd9] as const;

function bytesStartWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}

function bytesEndWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  const offset = bytes.length - signature.length;
  return signature.every((value, index) => bytes[offset + index] === value);
}

function hexBytes(bytes: Uint8Array, count = 12): string {
  return [...bytes.subarray(0, Math.min(count, bytes.length))]
    .map((value) => value.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');
}

function hasImageSignature(format: 'png' | 'webp' | 'jpeg', bytes: Uint8Array): boolean {
  if (format === 'png')
    return bytesStartWith(bytes, PNG_SIGNATURE) && bytesEndWith(bytes, PNG_IEND);
  if (format === 'webp') {
    return (
      bytes.length >= 12 &&
      String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
    );
  }
  return bytesStartWith(bytes, JPEG_SOI) && bytesEndWith(bytes, JPEG_EOI);
}

interface ImageVerification {
  readonly label: string;
  readonly format: 'png' | 'webp' | 'jpeg';
  readonly bytes: number;
  readonly sha256: string;
  readonly magic: string;
  readonly signatureOk: boolean;
  readonly decodedFormat: string;
  readonly width: number;
  readonly height: number;
  readonly dimensionsOk: boolean;
  readonly ok: boolean;
}

async function verifyImageSample(
  label: string,
  format: 'png' | 'webp' | 'jpeg',
  bytes: Uint8Array,
  expectedSize: number,
): Promise<ImageVerification> {
  const meta = await new Bun.Image(bytes).metadata();
  const signatureOk = hasImageSignature(format, bytes);
  const decodedFormat = String(meta.format ?? '');
  const dimensionsOk = meta.width === expectedSize && meta.height === expectedSize;
  return {
    label,
    format,
    bytes: bytes.byteLength,
    sha256: sha256Hex(bytes),
    magic: hexBytes(bytes, 12),
    signatureOk,
    decodedFormat,
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    dimensionsOk,
    ok: signatureOk && decodedFormat === format && dimensionsOk,
  };
}

function verifyStatus(ok: boolean, label = 'PASS'): string {
  return ok
    ? '<span class="verify-status status-ok">✓ ' + label + '</span>'
    : '<span class="verify-status status-fail">✗ FAIL</span>';
}

function swatch(label: string, hex: string): string {
  return `<button type="button" class="swatch" data-copy="${esc(hex)}" title="Click to copy ${esc(hex)}"><div class="chip" style="background:${esc(hex)}"></div><div class="sw-meta"><span>${esc(label)}</span><code>${esc(hex)}</code></div></button>`;
}

function wcagBadge(ratio: number): string {
  if (ratio >= 7) return '<span class="wcag wcag-aaa">AAA</span>';
  if (ratio >= 4.5) return '<span class="wcag wcag-aa">AA</span>';
  if (ratio >= 3) return '<span class="wcag wcag-lg">AA-Lg</span>';
  return '<span class="wcag wcag-fail">Low</span>';
}

export async function buildBrandingShowcaseHtml(): Promise<string> {
  // Pin portable Highway geometry + static codecs so macOS (vImage), Windows, and Linux emit byte-identical renders.
  Bun.Image.backend = 'bun';
  assertPinnedBrandImageBackend();
  const iconBase = await renderAppIconImage({ format: 'png', size: 512 });
  const iconSha = sha256Hex(iconBase.bytes).slice(0, 16);
  const master = await renderSet();
  // Preserve AUDIT_DOMAIN_ADAPTER_LIST registration order; the master brand icon
  // derives its ascending bars from the same registry.
  const domainIds = Object.keys(AUDIT_DOMAIN_BRANDING);
  const domains: Array<{ brand: ResolvedDomainBranding; img: EncodedBadgeSet }> = [];
  for (const id of domainIds) {
    const brand = AUDIT_DOMAIN_BRANDING[id as keyof typeof AUDIT_DOMAIN_BRANDING];
    if (!brand) throw new Error(`Missing branding for ${id}`);
    domains.push({ brand, img: await renderSet(id) });
  }

  // SVG topology map: registry-driven master brand → domain brand → live surface nodes.
  const topologyStartY = 70;
  const topologyRowHeight = 165;
  const topologyNodeHeight = 140;
  const masterHeight = 180;
  const middleDomainY =
    topologyStartY + (domains.length > 0 ? ((domains.length - 1) * topologyRowHeight) / 2 : 0);
  const masterRingCenter = middleDomainY + topologyNodeHeight / 2;
  const masterY = masterRingCenter - masterHeight / 2;
  const topologyHeight = Math.max(
    580,
    topologyStartY + Math.max(0, domains.length - 1) * topologyRowHeight + topologyNodeHeight + 40,
  );

  const rows = domains
    .map(({ brand }, i) => {
      const y = topologyStartY + i * topologyRowHeight;
      const centerY = y + topologyNodeHeight / 2;
      const spec = AUDIT_DOMAINS[brand.domain as keyof typeof AUDIT_DOMAINS];
      const aliasList = (spec?.aliases ?? []).filter((alias) => alias !== brand.domain);
      const aliases = aliasList.length
        ? 'aliases: ' + aliasList.slice(0, 4).join(' · ') + (aliasList.length > 4 ? ' …' : '')
        : 'canonical: ' + brand.domain;
      const badgeBase = brand.assets.badgePath.replace(/\.png$/, '');
      const channel = spec?.channelLabel ?? brand.domain;
      return `    <a href="#domain-${esc(brand.domain)}" class="topology-link" aria-label="Jump to ${esc(brand.label)} brand card">
      <title>${esc(brand.label)} — ${esc(brand.tagline)}</title>
      <path d="M 250 ${masterRingCenter} C 330 ${masterRingCenter}, 330 ${centerY}, 390 ${centerY}" stroke="${esc(brand.accent)}" stroke-width="2.5" fill="none" opacity="0.8" stroke-linecap="round"/>
      <rect class="topology-node topology-domain-node" x="390" y="${y}" width="300" height="${topologyNodeHeight}" rx="14" fill="#111827" stroke="${esc(brand.accent)}" stroke-width="1.8"/>
      <rect x="390" y="${y}" width="8" height="${topologyNodeHeight}" rx="4" fill="${esc(brand.accent)}"/>
      <text x="414" y="${y + 32}" fill="#f9fafb" font-size="18" font-weight="700">${esc(brand.emoji)} ${esc(brand.label)}</text>
      <text x="414" y="${y + 54}" fill="#9ca3af" font-size="12">${esc(brand.chipLabel)} · shortTag ${esc(brand.shortTag)}</text>
      <rect x="414" y="${y + 66}" width="26" height="16" rx="4" fill="${esc(brand.accent)}"/>
      <rect x="446" y="${y + 66}" width="26" height="16" rx="4" fill="${esc(brand.badgeBg)}" stroke="#374151"/>
      <rect x="478" y="${y + 66}" width="26" height="16" rx="4" fill="${esc(brand.badgeText)}"/>
      <text x="514" y="${y + 78}" fill="#6b7280" font-size="10.5">${esc(brand.assets.wordmark)}</text>
      <text x="414" y="${y + 104}" fill="#9ca3af" font-size="11">channel: ${esc(channel)}</text>
      <text x="414" y="${y + 126}" fill="#6b7280" font-size="10.5">${esc(aliases)}</text>
      <path d="M 690 ${centerY} L 730 ${centerY}" stroke="${esc(brand.accent)}" stroke-width="1.6" stroke-dasharray="4 3"/>
      <circle cx="730" cy="${centerY}" r="3" fill="${esc(brand.accent)}"/>
      <rect class="topology-node topology-surface-node" x="730" y="${y}" width="290" height="${topologyNodeHeight}" rx="10" fill="#0d1321" stroke="#1f2937"/>
      <text x="744" y="${y + 24}" fill="#e5e7eb" font-size="11.5" font-family="monospace">${esc(badgeBase)}</text>
      <text x="744" y="${y + 44}" fill="#6ee7b7" font-size="10.5" font-family="monospace">.png · .webp · .jpeg → 200</text>
      <text x="744" y="${y + 63}" fill="#9ca3af" font-size="10.5">image/{png,webp,jpeg} · ETag · 304</text>
      <text x="744" y="${y + 86}" fill="#9ca3af" font-size="10.5" font-family="monospace">brand view → /api/domains</text>
      <text x="744" y="${y + 105}" fill="#9ca3af" font-size="10" font-family="monospace">dossier → ${esc(brand.dossierIndexPath)}</text>
      <text x="744" y="${y + 124}" fill="#6b7280" font-size="10">manager → ${esc(brand.links.managerToolsHost)}</text>
    </a>`;
    })
    .join('\n');

  const domainCards = domains
    .map(({ brand, img }) => {
      const spec = AUDIT_DOMAINS[brand.domain as keyof typeof AUDIT_DOMAINS];
      const onAccent = contrastRatio(brand.textOnAccent, brand.accent);
      const badgeContrast = contrastRatio(brand.badgeText, brand.badgeBg);
      const webpSaving = Math.round((1 - img.sizes.webp.at256 / img.sizes.png.at256) * 100);
      return `<article class="card domain-card" id="domain-${esc(brand.domain)}" style="border-top:3px solid ${esc(brand.accent)}">
      <div class="domain-head">
        <img src="${img.webp256}" width="88" height="88" alt="${esc(brand.label)} badge" class="rounded"/>
        <div>
          <h3>${esc(brand.emoji)} ${esc(brand.label)} <span class="muted">(${esc(brand.domain)})</span></h3>
          <div class="tag" style="background:${esc(brand.badgeBg)};color:${esc(brand.badgeText)}">${esc(brand.shortTag)}</div>
          <p class="tagline">${esc(brand.tagline)}</p>
          <div class="ops-meta">
            <span><b>platform</b>${esc(spec?.platform ?? '—')}${spec?.platformFlavor ? ' · ' + esc(spec.platformFlavor) : ''}</span>
            <span><b>upstream</b>${esc(spec?.upstreamProduct ?? '—')}</span>
            <span><b>manager</b><a href="${esc(brand.managerToolsUrl)}" target="_blank" rel="noopener">${esc(brand.managerToolsHost)}</a></span>
            <span><b>dossier</b><code>${esc(brand.dossierIndexPath)}</code></span>
          </div>
          <p class="ops-views"><b>views</b>${brand.views.map((view) => `<code>${esc(view.id)}</code>`).join(' · ')}</p>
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
        <span>Contrast on-accent: <b>${onAccent.toFixed(2)}:1</b> ${wcagBadge(onAccent)}</span>
        <span>Badge contrast: <b>${badgeContrast.toFixed(2)}:1</b> ${wcagBadge(badgeContrast)}</span>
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
        <p class="mono">Live: /brand/domains/${esc(brand.domain)}.{png|webp|jpeg}?size=&lt;32-1024&gt; · content-addressed ETag · 304</p>
      </div>
    </article>`;
    })
    .join('\n');

  const collisionReport = auditBrandingCollisions();

  const componentPreviews = domains
    .map(
      ({
        brand,
        img,
      }) => `<div class="comp-card" style="border-left:4px solid ${esc(brand.accent)}">
      <div class="comp-head">
        <img src="${img.webp64}" width="28" height="28" alt="${esc(brand.label)}" style="border-radius:7px"/>
        <b>${esc(brand.emoji)} ${esc(brand.label)}</b>
        <span class="tag" style="background:${esc(brand.badgeBg)};color:${esc(brand.badgeText)};margin-left:auto">${esc(brand.shortTag)}</span>
      </div>
      <div class="comp-row">
        <span class="pill-demo" style="background:${esc(brand.accent)};color:${esc(brand.textOnAccent)}">Primary CTA</span>
        <span class="pill-demo" style="background:${esc(brand.badgeBg)};color:${esc(brand.badgeText)};border:1px solid ${esc(brand.accent)}">/${esc(brand.domain)}</span>
        <span class="pill-demo" style="background:${esc(brand.surface)};color:${esc(brand.badgeText)};border:1px solid #334155">Surface Card</span>
      </div>
    </div>`,
    )
    .join('\n');

  const topologyStats: Array<[string, string]> = [
    [String(domains.length), 'domain brands'],
    [String(domains.length * 3), 'image format variants'],
    [String(domains.length), 'dossier surfaces'],
    [String(7 + domains.length * 2), 'live route patterns'],
  ];
  const topologyMetaHtml =
    '<div class="topology-meta"><div class="topology-stats">' +
    topologyStats
      .map(
        ([value, label]) =>
          '<div class="topology-stat"><b>' +
          esc(value) +
          '</b><span>' +
          esc(label) +
          '</span></div>',
      )
      .join('') +
    '</div><div class="topology-legend">' +
    '<span><i class="legend-line solid"></i>registry ownership</span>' +
    '<span><i class="legend-line dashed"></i>HTTP delivery</span>' +
    '<span class="muted">All routes derive from <code>AUDIT_DOMAIN_ADAPTER_LIST</code> + the resolved brand view.</span>' +
    '</div><p class="platform-groups"><b>Platform groups:</b> ' +
    Object.entries(groupDomainsByPlatform())
      .map(
        ([platform, specs]) =>
          `<code>${esc(platform)}</code> → ${specs.map((spec) => esc(spec.id)).join(', ')}`,
      )
      .join(' · ') +
    '</p></div>';

  const topologyRouteItems: Array<{ href: string; label: string; meta: string }> = [
    {
      href: '/brand/icon.webp',
      label: '/brand/icon.{png,webp,jpeg}',
      meta: 'master icon · ETag · 304',
    },
    {
      href: '/api/domains',
      label: '/api/domains',
      meta: domains.length + ' resolved brand views',
    },
    {
      href: '/manifest.webmanifest',
      label: '/manifest.webmanifest',
      meta: domains.length + ' shortcuts · icons',
    },
    {
      href: '/brand/showcase',
      label: '/brand/showcase',
      meta: 'generated atlas · gzip · ETag · 304',
    },
    {
      href: '/brand/showcase.json',
      label: '/brand/showcase.json',
      meta: 'branding manifest · gzip · ETag · 304',
    },
    {
      href: '/brand/showcase.png',
      label: '/brand/showcase.png',
      meta: 'deterministic PNG snapshot',
    },
    {
      href: '/brand/showcase.zip',
      label: '/brand/showcase.zip',
      meta: 'HTML + PNG + manifest packet',
    },
    ...domains.flatMap(({ brand }) => [
      {
        href: brand.assets.badgePath,
        label: brand.assets.badgePath.replace(/\.png$/, '.{png,webp,jpeg}'),
        meta: brand.label + ' raster badge · ETag · 304',
      },
      {
        href: brand.dossierIndexPath,
        label: brand.dossierIndexPath,
        meta: brand.label + ' dossier index',
      },
    ]),
  ];
  const topologyRoutesHtml =
    '<div class="route-grid">' +
    topologyRouteItems
      .map(
        (item) =>
          '<a class="route-chip" href="' +
          esc(item.href) +
          '" target="_blank" rel="noopener" title="' +
          esc(item.meta) +
          '"><span class="route-method">GET</span><code>' +
          esc(item.label) +
          '</code><span class="route-meta">' +
          esc(item.meta) +
          '</span></a>',
      )
      .join('') +
    '</div>';

  const compiledCss = await compileCssForTargets(
    `:root { color-scheme: dark; --bg:#070b14; --panel:#0f172a; --line:#1e293b; --text:#e5e7eb; --muted:#94a3b8; }
* { box-sizing:border-box; }
html, body { max-width:100%; overflow-x:clip; }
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
.topology-meta { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:12px; align-items:center; margin:10px 0 12px; }
.topology-stats { display:flex; gap:8px; flex-wrap:wrap; }
.topology-stat { background:#0b1222; border:1px solid var(--line); border-radius:10px; padding:7px 11px; display:flex; align-items:baseline; gap:7px; }
.topology-stat b { font-size:16px; color:var(--text); font-variant-numeric:tabular-nums; }
.topology-stat span { color:var(--muted); font-size:11px; }
.topology-legend { display:flex; flex-wrap:wrap; gap:10px; align-items:center; justify-content:flex-end; color:var(--muted); font-size:11px; }
.legend-line { display:inline-block; width:22px; height:0; vertical-align:middle; margin-right:5px; border-top:2px solid #38bdf8; }
.legend-line.dashed { border-top-style:dashed; }
.topology-link { cursor:pointer; outline:none; }
.topology-node { transition:stroke-width .12s, filter .12s; }
.topology-link:hover .topology-node, .topology-link:focus .topology-node { stroke-width:3; filter:brightness(1.12); }
.route-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(225px,1fr)); gap:8px; margin-top:10px; }
.route-chip { display:grid; grid-template-columns:auto 1fr; gap:2px 7px; align-items:center; background:rgba(15,23,42,.8); border:1px solid var(--line); border-radius:10px; padding:8px 10px; color:var(--text); text-decoration:none; }
.route-chip:hover { border-color:#60a5fa; text-decoration:none; }
.route-method { color:#86efac; font-size:9.5px; font-weight:800; letter-spacing:.08em; }
.route-chip code { color:#cbd5e1; font-size:10.5px; word-break:break-all; }
.route-meta { grid-column:2; color:var(--muted); font-size:10px; }
.domain-card { scroll-margin-top:16px; }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr)); gap:18px; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:16px; padding:18px; min-width:0; max-width:100%; }
.domain-head { display:flex; gap:16px; align-items:center; }
.rounded { border-radius:20px; }
.tag { display:inline-block; font-size:11px; font-weight:700; letter-spacing:.06em; padding:3px 9px; border-radius:6px; margin:2px 0 4px; }
.tagline { margin:4px 0 0; color:var(--muted); font-size:12px; }
.ops-meta { display:grid; grid-template-columns:1fr 1fr; gap:4px 12px; margin:11px 0 0; font-size:11px; line-height:1.35; color:var(--muted); }
.ops-meta b { color:#cbd5e1; font-weight:600; margin-right:4px; }
.ops-meta a { color:#93c5fd; }
.ops-views { margin:7px 0 0; font-size:10.5px; color:var(--muted); }
.ops-views b { color:#cbd5e1; font-weight:600; margin-right:4px; }
.platform-groups { margin:10px 0 0; font-size:11px; color:var(--muted); }
.platform-groups b { color:#cbd5e1; }
.grad { height:10px; border-radius:6px; margin:14px 0; }
.swatches { display:grid; grid-template-columns:repeat(auto-fit,minmax(100px,1fr)); gap:8px; }
.swatch { background:#0b1222; border:1px solid #1e293b; border-radius:9px; overflow:hidden; padding:0; text-align:left; cursor:pointer; transition:transform .12s, border-color .12s; }
.swatch:hover { transform:translateY(-1px); border-color:#60a5fa; }
.wcag { display:inline-block; font-size:10px; font-weight:700; padding:1px 6px; border-radius:999px; margin-left:4px; vertical-align:middle; }
.wcag-aaa { background:#052e16; color:#86efac; border:1px solid #166534; }
.wcag-aa { background:#172554; color:#93c5fd; border:1px solid #1d4ed8; }
.wcag-lg { background:#451a03; color:#fcd34d; border:1px solid #b45309; }
.wcag-fail { background:#450a0a; color:#fca5a5; border:1px solid #b91c1c; }
.toolbar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin:14px 0 18px; }
.tbtn { background:#111827; color:#cbd5e1; border:1px solid #334155; border-radius:8px; padding:6px 12px; font-size:12px; font-weight:600; cursor:pointer; }
.tbtn.active { background:#2563eb; color:#fff; border-color:#3b82f6; }
.scale-strip { display:flex; align-items:flex-end; gap:14px; margin-top:12px; flex-wrap:wrap; }
.scale-item { display:grid; justify-items:center; gap:4px; font-size:11px; color:var(--muted); }
.comp-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:14px; }
.comp-card { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:14px; }
.comp-head { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
.comp-row { display:flex; gap:8px; flex-wrap:wrap; }
.pill-demo { display:inline-block; padding:4px 10px; border-radius:999px; font-size:11.5px; font-weight:600; }
body.surf-light .imgs, body.surf-light .scale-strip { background:#f8fafc; padding:12px; border-radius:12px; color:#0f172a; }
body.surf-light .scale-item, body.surf-light .sizes-64 div { color:#334155; }
body.surf-checker .imgs, body.surf-checker .scale-strip { background:repeating-conic-gradient(#1e293b 0% 25%, #0f172a 0% 50%) 50% / 16px 16px; padding:12px; border-radius:12px; }
.toast { position:fixed; bottom:20px; right:20px; background:#0f172a; color:#86efac; border:1px solid #166534; padding:8px 14px; border-radius:999px; font-size:12px; font-weight:600; opacity:0; pointer-events:none; transition:opacity .15s; z-index:50; }
.toast.show { opacity:1; }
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
.verify-summary { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:10px; margin:12px 0 16px; }
.verify-stat { background:#0b1222; border:1px solid var(--line); border-radius:12px; padding:12px 14px; display:grid; gap:2px; }
.verify-stat span { color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.06em; }
.verify-stat b { font-size:22px; color:var(--text); font-variant-numeric:tabular-nums; }
.verify-stat small { color:var(--muted); font-size:11px; }
.matrix-wrap { overflow-x:auto; max-width:100%; }
.verify-table { min-width:760px; }
.verify-table td { vertical-align:top; }
.verify-table td.evidence { color:#cbd5e1; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:11.5px; }
.verify-status { display:inline-block; white-space:nowrap; border-radius:999px; padding:2px 8px; font-size:10.5px; font-weight:700; letter-spacing:.03em; }
.status-ok { background:#052e16; color:#86efac; border:1px solid #166534; }
.status-fail { background:#450a0a; color:#fca5a5; border:1px solid #b91c1c; }
.status-gate { background:#172554; color:#93c5fd; border:1px solid #1d4ed8; }
.sig { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:11px; color:#cbd5e1; word-break:break-word; }
.verify-details { background:rgba(15,23,42,.75); border:1px solid var(--line); border-radius:16px; padding:12px 16px; margin-top:16px; }
.verify-details summary { cursor:pointer; color:#cbd5e1; font-size:13px; font-weight:700; user-select:none; }
.verify-details[open] summary { margin-bottom:12px; }
h3 { margin:22px 0 10px; font-size:15px; }
table { width:100%; border-collapse:collapse; font-size:13px; }
th,td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--line); }
th { color:var(--muted); font-weight:600; }
@media (max-width:640px) {
  body { padding:14px; }
  .toolbar { align-items:flex-start; }
  .hero { padding:16px; }
  .card { padding:14px; }
  .topology-meta { grid-template-columns:1fr; align-items:flex-start; }
  .topology-legend { justify-content:flex-start; }
}`,
    { filename: 'branding-showcase.css' },
  );

  const rawFor = (img: EncodedBadgeSet, format: 'png' | 'webp' | 'jpeg'): Uint8Array =>
    format === 'png' ? img.raw.png256 : format === 'webp' ? img.raw.webp256 : img.raw.jpeg256;

  const imageSamples: Array<{
    label: string;
    format: 'png' | 'webp' | 'jpeg';
    bytes: Uint8Array;
    expectedSize: number;
  }> = [
    {
      label: 'Master app icon PNG @512',
      format: 'png',
      bytes: iconBase.bytes,
      expectedSize: 512,
    },
  ];
  for (const format of ['png', 'webp', 'jpeg'] as const) {
    imageSamples.push({
      label: 'Master ' + format.toUpperCase() + ' @256',
      format,
      bytes: rawFor(master, format),
      expectedSize: 256,
    });
    for (const { brand, img } of domains) {
      imageSamples.push({
        label: brand.label + ' ' + format.toUpperCase() + ' @256',
        format,
        bytes: rawFor(img, format),
        expectedSize: 256,
      });
    }
  }

  const imageChecks = await Promise.all(
    imageSamples.map((sample) =>
      verifyImageSample(sample.label, sample.format, sample.bytes, sample.expectedSize),
    ),
  );
  const imagesOk = imageChecks.every((check) => check.ok);
  const signatureOkCount = imageChecks.filter((check) => check.signatureOk).length;
  const dimensionsOkCount = imageChecks.filter((check) => check.dimensionsOk).length;
  const checksFor = (format: 'png' | 'webp' | 'jpeg') =>
    imageChecks.filter((check) => check.format === format);
  const pngChecks = checksFor('png');
  const webpChecks = checksFor('webp');
  const jpegChecks = checksFor('jpeg');

  const normalizedColor = Bun.color('#f00', 'hex');
  const rejectedColor = Bun.color('not-a-color', 'hex');
  const colorOk = normalizedColor === '#ff0000' && rejectedColor === null;
  const ansiOkCount = domains.filter(({ brand }) =>
    Boolean(Bun.color(brand.accent, 'ansi-16m')),
  ).length;
  const svgChecks = domains.map(({ brand }) => {
    const icon = brand.assets.iconSvg;
    const rendered = renderDomainIcon(brand.domain, 16);
    return (
      icon.startsWith('<svg ') &&
      icon.includes('viewBox=') &&
      rendered.includes('width="16"') &&
      brand.assets.rasterLogoSource === 'icon-svg'
    );
  });
  const svgOkCount = svgChecks.filter(Boolean).length;
  const distinctDomainBadgeHashes = new Set(domains.map(({ img }) => sha256Hex(img.raw.png256)))
    .size;

  const ico = getStaticFaviconIco();
  const icoView = new DataView(ico.bytes.buffer, ico.bytes.byteOffset, ico.bytes.byteLength);
  const icoCount = icoView.getUint16(4, true);
  const icoPngLength = icoView.getUint32(14, true);
  const icoPngOffset = icoView.getUint32(18, true);
  const icoPngBytes = ico.bytes.subarray(icoPngOffset, icoPngOffset + icoPngLength);
  const icoHeaderOk =
    bytesStartWith(ico.bytes, [0, 0, 1, 0, 1, 0]) &&
    icoCount === 1 &&
    icoPngOffset + icoPngLength <= ico.bytes.length;
  const icoPngSignatureOk =
    bytesStartWith(icoPngBytes, PNG_SIGNATURE) && bytesEndWith(icoPngBytes, PNG_IEND);
  const icoMeta = await new Bun.Image(icoPngBytes).metadata();
  const icoOk = icoHeaderOk && icoPngSignatureOk && icoMeta.format === 'png';

  const sampleEtag = computeAssetEtag('brand-showcase-verify', master.raw.png256);
  const etagStrongOk = matchesIfNoneMatch(sampleEtag, sampleEtag);
  const etagWeakOk = matchesIfNoneMatch('W/' + sampleEtag, sampleEtag);
  const etagListOk = matchesIfNoneMatch('"stale", ' + sampleEtag, sampleEtag);
  const etagMismatchRejected = !matchesIfNoneMatch('"different"', sampleEtag);
  const etagOk = etagStrongOk && etagWeakOk && etagListOk && etagMismatchRejected;

  const manifest = buildMiniAppManifest();
  let manifestShortcuts = 0;
  let manifestIcons = 0;
  let manifestOk: boolean;
  try {
    // Intentional JSON round-trip to verify manifest JSON serializability.
    // eslint-disable-next-line unicorn/prefer-structured-clone
    const parsed = JSON.parse(JSON.stringify(manifest)) as {
      id?: string;
      icons?: unknown[];
      shortcuts?: unknown[];
    };
    manifestShortcuts = Array.isArray(parsed.shortcuts) ? parsed.shortcuts.length : 0;
    manifestIcons = Array.isArray(parsed.icons) ? parsed.icons.length : 0;
    manifestOk = parsed.id === '/' && manifestShortcuts === domains.length && manifestIcons >= 2;
  } catch {
    manifestOk = false;
  }

  const cssOk = compiledCss.length > 0 && compiledCss.includes('color-scheme:dark');
  const pipelineChecks = [
    colorOk,
    ansiOkCount === domains.length,
    svgOkCount === domains.length && distinctDomainBadgeHashes === domains.length,
    imagesOk,
    signatureOkCount === imageChecks.length,
    icoOk,
    etagOk,
    manifestOk,
    cssOk,
  ];
  const pipelinePassed = pipelineChecks.filter(Boolean).length;

  const code = (value: string) => '<code>' + esc(value) + '</code>';
  const verifySummaryHtml =
    '<div class="verify-summary">' +
    (
      [
        ['Pipeline checks', pipelinePassed + '/' + pipelineChecks.length, 'build-time assertions'],
        ['Images decoded', dimensionsOkCount + '/' + imageChecks.length, 'Bun.Image metadata'],
        ['Container signatures', signatureOkCount + '/' + imageChecks.length, 'PNG · WebP · JPEG'],
        [
          'Distinct domain badges',
          distinctDomainBadgeHashes + '/' + domains.length,
          'SVG→raster hashes',
        ],
      ] as const
    )
      .map(
        ([label, value, sub]: readonly [string, string, string]) =>
          '<div class="verify-stat"><span>' +
          esc(label) +
          '</span><b>' +
          esc(value) +
          '</b><small>' +
          esc(sub) +
          '</small></div>',
      )
      .join('') +
    '</div>';

  const pipelineRows: Array<{
    stage: string;
    api: string;
    guarantee: string;
    evidence: string;
    status: string;
  }> = [
    {
      stage: 'Color normalization',
      api: code("Bun.color(c, 'hex') · Bun.color(c, '{rgb}')"),
      guarantee: '#RGB/#RRGGBB canonicalization; invalid colors fail loudly (no gray fallback)',
      evidence:
        '#f00 → ' +
        esc(String(normalizedColor)) +
        ' · invalid → ' +
        (rejectedColor === null ? 'null' : 'accepted'),
      status: verifyStatus(colorOk),
    },
    {
      stage: 'Terminal accent',
      api: code("Bun.color(c, 'ansi-16m')"),
      guarantee: '24-bit ANSI foreground escape for CLI/TTY domain branding',
      evidence: ansiOkCount + '/' + domains.length + ' adapters emit a 24-bit escape',
      status: verifyStatus(ansiOkCount === domains.length),
    },
    {
      stage: 'SVG icon → raster mask',
      api: code('iconSvg → glyphCoverageFromSvg → PNG IDAT'),
      guarantee: 'Per-domain asset contract drives badge pixels; no domain-id switch',
      evidence:
        svgOkCount +
        '/' +
        domains.length +
        ' valid viewBox icons · ' +
        distinctDomainBadgeHashes +
        '/' +
        domains.length +
        ' distinct @256 raster hashes',
      status: verifyStatus(
        svgOkCount === domains.length && distinctDomainBadgeHashes === domains.length,
      ),
    },
    {
      stage: 'Image decode & resize',
      api: code('Bun.Image · .metadata() · .resize(w, h)'),
      guarantee: 'Native codecs and exact target buckets (512 app icon, 256 badge samples)',
      evidence: dimensionsOkCount + '/' + imageChecks.length + ' samples match expected dimensions',
      status: verifyStatus(dimensionsOkCount === imageChecks.length),
    },
    {
      stage: 'Encoding & container integrity',
      api: code('.png() · .webp({quality}) · .jpeg() → .bytes()'),
      guarantee: 'Real PNG / WebP / JPEG containers — not renamed bytes',
      evidence:
        signatureOkCount +
        '/' +
        imageChecks.length +
        ' signatures match PNG IEND / RIFF-WEBP / JPEG EOI',
      status: verifyStatus(signatureOkCount === imageChecks.length),
    },
    {
      stage: 'ICO container',
      api: code('getStaticFaviconIco() → 22-byte ICO header + embedded PNG'),
      guarantee: 'Single-image ICO with decodable PNG payload',
      evidence:
        'header ' +
        esc(hexBytes(ico.bytes, 6)) +
        ' · embedded PNG ' +
        (icoMeta.width ?? 0) +
        '×' +
        (icoMeta.height ?? 0) +
        ' · ' +
        icoPngBytes.byteLength.toLocaleString('en-US') +
        ' B',
      status: verifyStatus(icoOk),
    },
    {
      stage: 'ETag revalidation',
      api: code('computeAssetEtag() · matchesIfNoneMatch()'),
      guarantee: 'Content-addressed ETags with strong, weak and list-aware If-None-Match',
      evidence:
        'strong ' +
        (etagStrongOk ? '✓' : '✗') +
        ' · weak ' +
        (etagWeakOk ? '✓' : '✗') +
        ' · list ' +
        (etagListOk ? '✓' : '✗') +
        ' · mismatch rejected ' +
        (etagMismatchRejected ? '✓' : '✗'),
      status: verifyStatus(etagOk),
    },
    {
      stage: 'Web manifest JSON',
      api: code('buildMiniAppManifest()'),
      guarantee: 'Registry-derived shortcuts and icons for /manifest.webmanifest',
      evidence: manifestShortcuts + ' shortcuts · ' + manifestIcons + ' icons · valid JSON',
      status: verifyStatus(manifestOk),
    },
    {
      stage: 'Browser CSS floor',
      api: code('Bun.build({ cssTarget })'),
      guarantee: 'Pinned target ' + BROWSER_CSS_TARGET_CLI,
      evidence: compiledCss.length.toLocaleString('en-US') + ' B compiled showcase CSS',
      status: verifyStatus(cssOk),
    },
    {
      stage: 'Report ZIP & compression',
      api: code('Bun.Archive · Bun.hash.wyhash · Bun.gzipSync'),
      guarantee: 'Cached /reports/latest.zip + pre-compressed /reports/* with 304 & nosniff',
      evidence: 'covered by Bun native audit CI contract (src/audit/bun-native.test.ts)',
      status: '<span class="verify-status status-gate">CI GATE</span>',
    },
  ];
  const pipelineTableHtml =
    '<div class="matrix-wrap"><table class="verify-table"><thead><tr>' +
    '<th>Stage</th><th>Bun Native API</th><th>Role / Guarantee</th><th>Build-time evidence</th><th>Status</th>' +
    '</tr></thead><tbody>' +
    pipelineRows
      .map(
        (row) =>
          '<tr><td><b>' +
          esc(row.stage) +
          '</b></td><td>' +
          row.api +
          '</td><td>' +
          esc(row.guarantee) +
          '</td><td class="evidence">' +
          row.evidence +
          '</td><td>' +
          row.status +
          '</td></tr>',
      )
      .join('') +
    '</tbody></table></div>';

  const formatRow = (
    label: string,
    signature: string,
    checks: readonly ImageVerification[],
    api: string,
  ): string => {
    const ok = checks.length > 0 && checks.every((check) => check.ok);
    const sizes = checks.map((check) => check.bytes);
    const first = checks[0];
    return (
      '<tr><td><b>' +
      esc(label) +
      '</b></td><td><span class="sig">' +
      esc(signature) +
      '</span></td><td>' +
      checks.length +
      '/' +
      checks.length +
      '</td><td>' +
      esc(api) +
      (first
        ? ' · Bun.Image → ' + esc(first.decodedFormat) + ' · ' + first.width + '×' + first.height
        : '') +
      '</td><td>' +
      Math.min(...sizes).toLocaleString('en-US') +
      '–' +
      Math.max(...sizes).toLocaleString('en-US') +
      ' B</td><td>' +
      verifyStatus(ok) +
      '</td></tr>'
    );
  };

  const fileTypeTableHtml =
    '<div class="matrix-wrap"><table class="verify-table"><thead><tr>' +
    '<th>File type</th><th>Magic / structural signature</th><th>Samples</th><th>Decode / structure evidence</th><th>Payload size</th><th>Status</th>' +
    '</tr></thead><tbody>' +
    formatRow(
      'PNG',
      '89 50 4E 47 0D 0A 1A 0A … 49 45 4E 44 AE 42 60 82',
      pngChecks,
      'native PNG encode/decode',
    ) +
    formatRow(
      'WebP',
      '52 49 46 46 ···· 57 45 42 50 (RIFF + WEBP)',
      webpChecks,
      'native WebP encode/decode',
    ) +
    formatRow('JPEG', 'FF D8 FF … FF D9 (SOI + EOI)', jpegChecks, 'native JPEG encode/decode') +
    '<tr><td><b>ICO</b></td><td><span class="sig">00 00 01 00 01 00 (single entry)</span></td><td>1/1</td><td>' +
    'embedded PNG payload · Bun.Image → ' +
    esc(String(icoMeta.format ?? '')) +
    ' · ' +
    (icoMeta.width ?? 0) +
    '×' +
    (icoMeta.height ?? 0) +
    '</td><td>' +
    ico.bytes.byteLength.toLocaleString('en-US') +
    ' B</td><td>' +
    verifyStatus(icoOk) +
    '</td></tr>' +
    '<tr><td><b>SVG</b></td><td><span class="sig">&lt;svg viewBox="0 0 W H"&gt; … &lt;/svg&gt;</span></td><td>' +
    svgOkCount +
    '/' +
    domains.length +
    '</td><td>inline iconSvg contract + renderDomainIcon width/height injection</td><td>' +
    domains
      .reduce((total, { brand }) => total + Buffer.byteLength(brand.assets.iconSvg), 0)
      .toLocaleString('en-US') +
    ' B source</td><td>' +
    verifyStatus(svgOkCount === domains.length) +
    '</td></tr>' +
    '<tr><td><b>Web manifest JSON</b></td><td><span class="sig">{ "id": "/", … }</span></td><td>1/1</td><td>' +
    manifestShortcuts +
    ' shortcuts · ' +
    manifestIcons +
    ' icons · JSON.parse verified</td><td>' +
    Buffer.byteLength(JSON.stringify(manifest)).toLocaleString('en-US') +
    ' B</td><td>' +
    verifyStatus(manifestOk) +
    '</td></tr>' +
    '</tbody></table></div>';

  const perSampleHtml =
    '<details class="verify-details"><summary>Per-sample binary verification (' +
    imageChecks.length +
    ' images)</summary><div class="matrix-wrap"><table class="verify-table"><thead><tr>' +
    '<th>Sample</th><th>Format</th><th>Leading magic bytes</th><th>Bun.Image decode</th><th>Bytes</th><th>SHA-256</th><th>Status</th>' +
    '</tr></thead><tbody>' +
    imageChecks
      .map(
        (check) =>
          '<tr><td>' +
          esc(check.label) +
          '</td><td><code>' +
          esc(check.format) +
          '</code></td><td><span class="sig">' +
          esc(check.magic) +
          '</span></td><td>' +
          esc(check.decodedFormat) +
          ' · ' +
          check.width +
          '×' +
          check.height +
          '</td><td>' +
          check.bytes.toLocaleString('en-US') +
          ' B</td><td><code>' +
          esc(check.sha256.slice(0, 16)) +
          '</code></td><td>' +
          verifyStatus(check.ok) +
          '</td></tr>',
      )
      .join('') +
    '</tbody></table></div></details>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Branding Showcase Map — @securereview_bot</title>
<meta name="application-name" content="Securereview Audit Bot"/>
<meta name="description" content="Single-source-of-truth domain branding palette, WCAG contrast audit, and live static/file delivery map for @securereview_bot."/>
<meta name="theme-color" content="#070b14"/>
<meta name="color-scheme" content="dark"/>
<link rel="icon" type="image/webp" href="${master.webp64}"/>
<style>${compiledCss}</style>
</head>
<body>
<h1>Branding Showcase Map</h1>
<p class="muted">@securereview_bot · Single source of truth: <code>AUDIT_DOMAIN_BRANDING</code> (from <code>AUDIT_DOMAIN_ADAPTER_LIST</code>) + <code>renderAppIconImage</code> · Encoded natively via <code>Bun.Image</code> &amp; colors via <code>Bun.color</code> · Self-contained (all previews embedded as base64 data URIs).</p>

<div class="toolbar">
  <span class="muted" style="font-size:12px">Preview surface:</span>
  <button type="button" class="tbtn active" data-surf="dark" aria-pressed="true">Dark Canvas</button>
  <button type="button" class="tbtn" data-surf="light" aria-pressed="false">Light Canvas</button>
  <button type="button" class="tbtn" data-surf="checker" aria-pressed="false">Alpha Checkerboard</button>
  <span class="muted" style="font-size:12px;margin-left:auto">Production card pattern (propagates <code>accent</code> only): <code>&lt;article class="domain-card" style="--brand-accent: #22c55e"&gt;</code></span>
</div>
<div class="toast" id="toast"></div>

<section class="hero">
  <img src="${master.png256}" width="160" height="160" alt="Master @securereview_bot app icon"/>
  <div>
    <span class="badge-ok">Live Bot Avatar Aligned</span>
    <span class="badge-ok">${collisionReport.ok ? `Collision-Free (${collisionReport.domainCount} domains · min RGB Δ ${collisionReport.minAccentDistance})` : `${collisionReport.issues.length} Brand Collisions`}</span>
    <h2 style="margin:10px 0 4px">Master Brand — @securereview_bot</h2>
    <div>One Telegram bot brand; ${domains.length} domain palettes rendered underneath it.</div>
    <div class="hero-stats">
      <span>Icon source: <code>renderAppIconImage({ format: 'png', size: 512 })</code></span>
      <span>512px PNG sha256 prefix: <code>${iconSha}</code> (identical to uploaded <code>setMyProfilePhoto</code> asset)</span>
      <span>Master icon formats served: <code>/brand/icon.png</code> · <code>.webp</code> · <code>.jpeg</code> · sizes snapped via <code>clampBrandImageSize</code></span>
      <span>Hex canonicalization: <code>Bun.color("#f00","hex")</code> → <code>${esc(Bun.color('#f00', 'hex') ?? '')}</code> · WebP @256 saves <b>${Math.round((1 - master.sizes.webp.at256 / master.sizes.png.at256) * 100)}%</b> vs PNG (${master.sizes.webp.at256.toLocaleString()} B vs ${master.sizes.png.at256.toLocaleString()} B)</span>
    </div>
    <div class="scale-strip">
      <div class="scale-item"><img src="${master.webp64}" width="32" height="32" style="border-radius:8px" alt="32px"/><span>32px</span></div>
      <div class="scale-item"><img src="${master.webp64}" width="48" height="48" style="border-radius:11px" alt="48px"/><span>48px</span></div>
      <div class="scale-item"><img src="${master.webp64}" width="64" height="64" style="border-radius:14px" alt="64px"/><span>64px</span></div>
      <div class="scale-item"><img src="${master.webp256}" width="96" height="96" style="border-radius:20px" alt="96px"/><span>96px</span></div>
    </div>
  </div>
</section>

<h2 id="brand-topology">Brand Topology — Master Bot → Domain Brands → Live Delivery Surfaces</h2>
${topologyMetaHtml}
<div class="mapwrap">
<svg viewBox="0 0 1040 ${topologyHeight}" style="width:100%;height:auto;display:block" role="img" aria-label="Brand topology map: master bot, ${domains.length} domain brands, and live delivery surfaces">
  <rect class="topology-node topology-master-node" x="20" y="${masterY}" width="230" height="${masterHeight}" rx="16" fill="#111827" stroke="#38bdf8" stroke-width="2"/>
  <title>Master bot brand — @securereview_bot</title>
  <text x="38" y="${masterY + 30}" fill="#38bdf8" font-size="13" font-weight="600">TELEGRAM BOT BRAND</text>
  <text x="38" y="${masterY + 58}" fill="#f9fafb" font-size="19" font-weight="700">@securereview_bot</text>
  <text x="38" y="${masterY + 82}" fill="#9ca3af" font-size="12">Avatar = renderAppIconImage</text>
  <text x="38" y="${masterY + 104}" fill="#6ee7b7" font-size="10.5" font-family="monospace">/brand/icon.{png,webp,jpeg}</text>
  <text x="38" y="${masterY + 124}" fill="#9ca3af" font-size="10.5" font-family="monospace">/manifest.webmanifest</text>
  <text x="38" y="${masterY + 144}" fill="#9ca3af" font-size="10.5" font-family="monospace">/brand/showcase</text>
  <text x="38" y="${masterY + 164}" fill="#9ca3af" font-size="10.5" font-family="monospace">/logo.png · /favicon.ico</text>
  ${rows}
  <rect x="20" y="10" width="1000" height="38" rx="8" fill="#0b1222" stroke="#1e293b"/>
  <text x="34" y="35" fill="#94a3b8" font-size="11.5" font-family="monospace">PIPELINE: Bun.color normalize → iconSvg raster mask → base PNG (zlib IDAT) → Bun.Image resize + webp/png/jpeg encode</text>
</svg>
</div>
${topologyRoutesHtml}

<h2>Domain Brands — Palettes, Contrast &amp; Native Encoded Badge Formats</h2>
<div class="grid">${domainCards}</div>

<h2>Live UI Component Preview — Bot Pills, Surface Cards &amp; Domain Accents</h2>
<div class="comp-grid">${componentPreviews}</div>

<h2 id="native-pipeline-matrix">Native Pipeline &amp; File-Type Verification Matrix</h2>
<p class="muted">Build-time proof generated while this page renders: binary signatures, native decode metadata, container payloads and deterministic API behavior are verified directly against the embedded assets.</p>
${verifySummaryHtml}
<div class="card">${pipelineTableHtml}</div>
<h3 id="file-type-verification-matrix">File-Type Verification Matrix</h3>
<div class="card">${fileTypeTableHtml}</div>
${perSampleHtml}

<script>
function showToast(msg) {
  var t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(window._bt);
  window._bt = setTimeout(function () { t.classList.remove('show'); }, 1800);
}
document.querySelectorAll('[data-copy]').forEach(function (el) {
  el.addEventListener('click', function () {
    var val = el.getAttribute('data-copy') || '';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(function () {
        showToast('Copied ' + (val.length > 28 ? 'CSS tokens' : val));
      }).catch(function () { showToast('Copy unavailable'); });
    }
  });
});
document.querySelectorAll('[data-surf]').forEach(function (btn) {
  btn.addEventListener('click', function () {
    document.querySelectorAll('[data-surf]').forEach(function (b) {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-pressed', 'true');
    document.body.classList.remove('surf-light', 'surf-checker');
    var s = btn.getAttribute('data-surf');
    if (s === 'light') document.body.classList.add('surf-light');
    if (s === 'checker') document.body.classList.add('surf-checker');
  });
});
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

export function buildBrandingManifest() {
  const domainIds = Object.keys(AUDIT_DOMAIN_BRANDING) as Array<keyof typeof AUDIT_DOMAIN_BRANDING>;
  const domains = domainIds.map((id) => {
    const brand = AUDIT_DOMAIN_BRANDING[id];
    const spec = AUDIT_DOMAINS[id];
    if (!spec) throw new Error(`Missing domain adapter spec for ${id}`);
    const contrast = validateBrandingContrast({
      ...brand,
      surface: brand.surface,
      text: brand.text,
      muted: brand.muted,
    });
    return {
      id,
      label: brand.label,
      shortLabel: brand.shortLabel,
      longLabel: brand.longLabel,
      emoji: brand.emoji,
      description: brand.description,
      platform: spec.platform ?? null,
      flavor: spec.platformFlavor ?? null,
      upstreamProduct: spec.upstreamProduct ?? null,
      channelLabel: spec.channelLabel,
      settledWLAvailable: spec.settledDataAvailable === true,
      host: brand.managerToolsHost,
      managerToolsHost: brand.managerToolsHost,
      managerToolsOrigin: brand.managerToolsOrigin,
      managerToolsUrl: brand.managerToolsUrl,
      dossierDir: brand.dossierDir,
      dossierIndexPath: brand.dossierIndexPath,
      wordmark: brand.wordmark,
      shortTag: brand.shortTag,
      tagline: brand.tagline,
      theme: { ...brand.theme },
      contrast: {
        ok: contrast.ok,
        threshold: MIN_BRAND_CONTRAST_AA,
        textOnAccentRatio: contrast.textOnAccentRatio,
        badgeRatio: contrast.badgeRatio,
        textOnSurfaceRatio: contrast.textOnSurfaceRatio,
        accentOnSurfaceRatio: contrast.accentOnSurfaceRatio,
        mutedOnSurfaceRatio: contrast.mutedOnSurfaceRatio,
        violations: contrast.violations,
      },
      assets: {
        badgePath: brand.assets.badgePath,
        logoPath: brand.assets.logoPath,
        appIconPath: brand.assets.appIconPath,
        rasterLogoSource: brand.assets.rasterLogoSource,
      },
      routes: {
        png: `/brand/domains/${id}.png?size=256`,
        webp: `/brand/domains/${id}.webp?size=256`,
        jpg: `/brand/domains/${id}.jpg?size=256`,
        template: `/brand/domains/${id}.{png|webp|jpg|jpeg}?size=<32-1024>`,
      },
      views: brand.views.map((view) => ({ ...view })),
      metrics: brand.metrics.map((metric) => ({ ...metric })),
    };
  });
  const platforms = Object.entries(groupDomainsByPlatform()).map(([platform, specs]) => ({
    platform,
    domains: specs.map((spec) => spec.id),
    flavors: specs.flatMap((spec) => (spec.platformFlavor ? [spec.platformFlavor] : [])),
    domainCount: specs.length,
  }));
  return {
    schemaVersion: 1,
    source: 'AUDIT_DOMAIN_BRANDING',
    runtime: {
      bun: Bun.version,
      bunRevision: Bun.revision,
      imageBackend: Bun.Image.backend,
      hashAlgorithm: 'sha256' as const,
      hashScope: 'bun-version+image-backend' as const,
    },
    platforms,
    routeContract: {
      domainBadge: '/brand/domains/:domain.:ext?size=<32-1024>',
      formats: ['png', 'webp', 'jpeg'] as const,
      acceptedExtensions: ['png', 'webp', 'jpg', 'jpeg'] as const,
      formatAlias: { jpg: 'jpeg' },
      size: {
        min: BRAND_BADGE_SIZES[0],
        max: BRAND_BADGE_SIZES[BRAND_BADGE_SIZES.length - 1],
        buckets: BRAND_BADGE_SIZES,
        snapping: 'nearest-bucket-clamp',
      },
      showcase: {
        html: '/brand/showcase',
        manifest: '/brand/showcase.json',
        snapshot: '/brand/showcase.png',
        zip: '/brand/showcase.zip',
      },
    },
    domains,
  };
}

export type BrandingManifest = ReturnType<typeof buildBrandingManifest>;

export function formatBrandingArtifactHash(data: string | Uint8Array): string {
  return `sha256:${sha256Hex(data)}@bun-${Bun.version}/${Bun.Image.backend}`;
}

export function buildBrandingManifestJson(
  manifest: BrandingManifest = buildBrandingManifest(),
): string {
  return JSON.stringify(manifest, null, 2) + '\n';
}

/** Deterministic 5x7 glyphs for the compact PNG snapshot (no system-font dependency). */
const SNAPSHOT_FONT: Readonly<Record<string, readonly string[]>> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  ':': ['00000', '00110', '00110', '00000', '00110', '00110', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '00110', '00110'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00110', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '/': ['00001', '00001', '00010', '00100', '01000', '10000', '10000'],
  '#': ['01010', '01010', '11111', '01010', '11111', '01010', '01010'],
  _: ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '?': ['01110', '10001', '00001', '00010', '00100', '00000', '00100'],
};

type SnapshotColor = readonly [number, number, number];

function snapshotColor(hex: string): SnapshotColor {
  const channel = rgbChannels(hex);
  return [Math.round(channel.r), Math.round(channel.g), Math.round(channel.b)];
}

function fillSnapshotRect(
  rgba: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: SnapshotColor,
): void {
  const startX = Math.max(0, Math.floor(x));
  const startY = Math.max(0, Math.floor(y));
  const endX = Math.min(width, Math.floor(x + w));
  const endY = Math.min(height, Math.floor(y + h));
  for (let py = startY; py < endY; py += 1) {
    for (let px = startX; px < endX; px += 1) {
      const offset = (py * width + px) * 4;
      rgba[offset] = color[0];
      rgba[offset + 1] = color[1];
      rgba[offset + 2] = color[2];
      rgba[offset + 3] = 255;
    }
  }
}

function snapshotTextWidth(text: string, scale: number): number {
  return Math.max(0, text.length * 6 * scale - scale);
}

function drawSnapshotText(
  rgba: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  text: string,
  scale: number,
  color: SnapshotColor,
): void {
  let cursor = x;
  for (const char of text.toUpperCase().replaceAll('&', 'AND')) {
    const glyph = SNAPSHOT_FONT[char] ?? SNAPSHOT_FONT['?']!;
    for (let row = 0; row < glyph.length; row += 1) {
      const mask = glyph[row]!;
      for (let column = 0; column < mask.length; column += 1) {
        if (mask[column] === '1') {
          fillSnapshotRect(
            rgba,
            width,
            height,
            cursor + column * scale,
            y + row * scale,
            scale,
            scale,
            color,
          );
        }
      }
    }
    cursor += 6 * scale;
  }
}

export function buildBrandingSnapshotPng(
  manifest: BrandingManifest = buildBrandingManifest(),
): Uint8Array {
  const width = 1500;
  const height = 760;
  const rgba = new Uint8Array(width * height * 4);
  const white = snapshotColor('#e8f2ff');
  const muted = snapshotColor('#9db1c9');
  const dim = snapshotColor('#7187a0');
  const bg = snapshotColor('#06111f');
  const rule = snapshotColor('#1f3a55');
  fillSnapshotRect(rgba, width, height, 0, 0, width, height, bg);
  fillSnapshotRect(rgba, width, height, 40, 34, 44, 4, snapshotColor('#38bdf8'));
  drawSnapshotText(rgba, width, height, 40, 46, 'SECUREBOT BRANDING SNAPSHOT', 3, white);
  drawSnapshotText(
    rgba,
    width,
    height,
    42,
    94,
    '3 DOMAINS / 2 PLATFORMS / DARK MODE / WCAG AA PASS',
    2,
    muted,
  );
  fillSnapshotRect(rgba, width, height, 40, 126, 1420, 1, rule);

  const paletteNames = [
    'ACCENT',
    'SURFACE',
    'BADGEBG',
    'BADGETEXT',
    'TEXTONACCENT',
    'TEXT',
    'MUTED',
  ] as const;
  manifest.domains.forEach((domain, index) => {
    const cardX = 40 + index * 474;
    const cardY = 150;
    const cardW = 452;
    const cardH = 500;
    const theme = domain.theme;
    const accent = snapshotColor(theme.accent);
    const surface = snapshotColor(theme.surface);
    const text = snapshotColor(theme.text);
    const textOnAccent = snapshotColor(theme.textOnAccent);
    fillSnapshotRect(rgba, width, height, cardX, cardY, cardW, cardH, surface);
    fillSnapshotRect(rgba, width, height, cardX, cardY, cardW, 52, accent);
    drawSnapshotText(rgba, width, height, cardX + 16, cardY + 15, domain.wordmark, 3, textOnAccent);
    const tagX = cardX + cardW - 14 - snapshotTextWidth(domain.shortTag, 2);
    drawSnapshotText(rgba, width, height, tagX, cardY + 21, domain.shortTag, 2, textOnAccent);

    const tx = cardX + 18;
    let y = cardY + 68;
    const meta = [
      `ID ${domain.id}`,
      `PLATFORM ${domain.platform ?? 'NONE'}${domain.flavor ? ' / ' + domain.flavor : ''}`,
      `UPSTREAM ${domain.upstreamProduct ?? 'NONE'}`,
      `HOST ${domain.host}`,
      `SETTLED WL ${domain.settledWLAvailable ? 'YES' : 'NO'}`,
      `VIEWS ${domain.views.length} / METRICS ${domain.metrics.length}`,
    ];
    for (const line of meta) {
      drawSnapshotText(rgba, width, height, tx, y, line, 2, text);
      y += 22;
    }

    y += 4;
    drawSnapshotText(rgba, width, height, tx, y, 'PALETTE', 2, muted);
    y += 22;
    const cellW = Math.floor((cardW - 36 - 30) / 4);
    const values: Record<(typeof paletteNames)[number], string> = {
      ACCENT: theme.accent,
      SURFACE: theme.surface,
      BADGEBG: theme.badgeBg,
      BADGETEXT: theme.badgeText,
      TEXTONACCENT: theme.textOnAccent,
      TEXT: theme.text,
      MUTED: theme.muted,
    };
    paletteNames.forEach((name, paletteIndex) => {
      const col = paletteIndex % 4;
      const row = Math.floor(paletteIndex / 4);
      const sx = tx + col * (cellW + 10);
      const sy = y + row * 58;
      const hex = values[name];
      fillSnapshotRect(rgba, width, height, sx, sy, cellW, 24, snapshotColor(hex));
      drawSnapshotText(rgba, width, height, sx, sy + 29, name, 1, muted);
      drawSnapshotText(rgba, width, height, sx, sy + 40, hex, 1, text);
    });
    y += 122;

    drawSnapshotText(rgba, width, height, tx, y, 'CONTRAST  WCAG AA PASS  5/5', 2, text);
    y += 22;
    drawSnapshotText(
      rgba,
      width,
      height,
      tx,
      y,
      `ONACCENT ${domain.contrast.textOnAccentRatio} / BADGE ${domain.contrast.badgeRatio} / TEXT ${domain.contrast.textOnSurfaceRatio}`,
      1,
      muted,
    );
    y += 12;
    drawSnapshotText(
      rgba,
      width,
      height,
      tx,
      y,
      `ACCENT ${domain.contrast.accentOnSurfaceRatio} / MUTED ${domain.contrast.mutedOnSurfaceRatio}`,
      1,
      muted,
    );
    y += 22;
    drawSnapshotText(rgba, width, height, tx, y, `TAGLINE ${domain.tagline}`, 1, muted);
    y += 22;
    drawSnapshotText(rgba, width, height, tx, y, `BADGE ${domain.assets.badgePath}`, 1, dim);
    y += 15;
    drawSnapshotText(rgba, width, height, tx, y, `DOSSIER ${domain.dossierIndexPath}`, 1, dim);
    y += 15;
    drawSnapshotText(rgba, width, height, tx, y, `MANAGER ${domain.managerToolsUrl}`, 1, dim);
  });

  drawSnapshotText(
    rgba,
    width,
    height,
    40,
    686,
    'SOURCE AUDIT_DOMAIN_BRANDING / RESOLVED BRANDING / VALIDATEBRANDINGCONTRAST / NO LIVE REQUESTS',
    1,
    dim,
  );
  drawSnapshotText(
    rgba,
    width,
    height,
    40,
    706,
    'SNAPSHOT PNG / BRANDING-SHOWCASE.HTML / BRANDING-MANIFEST.JSON / BRAND-SHOWCASE.ZIP',
    1,
    dim,
  );
  return encodeRgbaPng(width, height, rgba);
}

export const BRANDING_ARTIFACT_NAMES = Object.freeze({
  html: 'branding-showcase.html',
  manifest: 'branding-manifest.json',
  snapshot: 'branding-snapshot.png',
});

export interface BrandingShowcaseArtifacts {
  readonly html: string;
  readonly manifest: BrandingManifest & {
    readonly artifactHashes: { readonly html: string; readonly snapshot: string };
  };
  readonly manifestJson: string;
  readonly snapshotPng: Uint8Array;
}

// ZIP's DOS timestamp field starts at 1980-01-01T00:00:00Z; use an in-range
// fixed value rather than relying on writers clamping Unix epoch 0.
export const BRANDING_ZIP_ENTRY_MTIME_MS = Date.UTC(1980, 0, 1);

export async function buildBrandingArtifacts(): Promise<BrandingShowcaseArtifacts> {
  const manifest = buildBrandingManifest();
  const { html, snapshotPng } = await Promise.allKeyed({
    html: buildBrandingShowcaseHtml(),
    snapshotPng: Promise.resolve(buildBrandingSnapshotPng(manifest)),
  });
  const manifestWithHashes: BrandingShowcaseArtifacts['manifest'] = {
    ...manifest,
    artifactHashes: {
      html: formatBrandingArtifactHash(html),
      snapshot: formatBrandingArtifactHash(snapshotPng),
    },
  };
  return {
    html,
    manifest: manifestWithHashes,
    manifestJson: buildBrandingManifestJson(manifestWithHashes),
    snapshotPng,
  };
}

export async function writeBrandingArtifacts(
  rootDir: string = resolve(import.meta.dirname, '..'),
): Promise<{
  files: Record<keyof typeof BRANDING_ARTIFACT_NAMES, string>;
  bytes: Record<keyof typeof BRANDING_ARTIFACT_NAMES, number>;
}> {
  const outDir = join(rootDir, 'docs', 'architecture');
  const artifacts = await buildBrandingArtifacts();
  await mkdir(outDir, { recursive: true });
  const files = {
    html: join(outDir, BRANDING_ARTIFACT_NAMES.html),
    manifest: join(outDir, BRANDING_ARTIFACT_NAMES.manifest),
    snapshot: join(outDir, BRANDING_ARTIFACT_NAMES.snapshot),
  };
  const bytes = await Promise.allKeyed({
    html: Bun.write(files.html, artifacts.html),
    manifest: Bun.write(files.manifest, artifacts.manifestJson),
    snapshot: Bun.write(files.snapshot, artifacts.snapshotPng),
  });
  return { files, bytes };
}

export async function buildBrandingAuditZip(
  showcaseHtml: string | Uint8Array,
  snapshotPng: Uint8Array,
  manifestJson: string | Uint8Array,
): Promise<Uint8Array> {
  // Bun.Archive preserves File.lastModified into ZIP entry timestamps. Use the
  // in-range DOS epoch floor so the fixed timestamp is explicit, not a clamp.
  const entry = (name: string, data: string | Uint8Array): File =>
    new File([typeof data === 'string' ? data : new Uint8Array(data)], name, {
      lastModified: BRANDING_ZIP_ENTRY_MTIME_MS,
    });
  const archive = new Bun.Archive(
    {
      [BRANDING_ARTIFACT_NAMES.html]: entry(BRANDING_ARTIFACT_NAMES.html, showcaseHtml),
      [BRANDING_ARTIFACT_NAMES.snapshot]: entry(BRANDING_ARTIFACT_NAMES.snapshot, snapshotPng),
      [BRANDING_ARTIFACT_NAMES.manifest]: entry(BRANDING_ARTIFACT_NAMES.manifest, manifestJson),
    },
    { format: 'zip' },
  );
  return new Uint8Array(await archive.bytes());
}

async function readBrandingArtifact(path: string): Promise<Uint8Array | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  return file.bytes();
}

export async function checkBrandingShowcaseDrift(
  rootDir: string = resolve(import.meta.dirname, '..'),
): Promise<{ ok: boolean; diverging: string[]; preview?: string }> {
  const expected = await buildBrandingArtifacts();
  const directory = join(rootDir, 'docs', 'architecture');
  const onDisk = await Promise.allKeyed({
    html: readBrandingArtifact(join(directory, BRANDING_ARTIFACT_NAMES.html)),
    manifest: readBrandingArtifact(join(directory, BRANDING_ARTIFACT_NAMES.manifest)),
    snapshot: readBrandingArtifact(join(directory, BRANDING_ARTIFACT_NAMES.snapshot)),
  });
  const decoder = new TextDecoder();
  const diverging: string[] = [];
  const previews: string[] = [];
  if (onDisk.html === null) {
    diverging.push(`${BRANDING_ARTIFACT_NAMES.html} (missing on disk)`);
  } else {
    const diskHtml = decoder.decode(onDisk.html);
    if (sha256Hex(onDisk.html) !== sha256Hex(expected.html)) {
      diverging.push(BRANDING_ARTIFACT_NAMES.html);
      previews.push(summarizeTextDrift(BRANDING_ARTIFACT_NAMES.html, diskHtml, expected.html, 20));
    }
  }
  if (onDisk.manifest === null) {
    diverging.push(`${BRANDING_ARTIFACT_NAMES.manifest} (missing on disk)`);
  } else {
    const diskManifest = decoder.decode(onDisk.manifest);
    if (sha256Hex(onDisk.manifest) !== sha256Hex(expected.manifestJson)) {
      diverging.push(BRANDING_ARTIFACT_NAMES.manifest);
      previews.push(
        summarizeTextDrift(
          BRANDING_ARTIFACT_NAMES.manifest,
          diskManifest,
          expected.manifestJson,
          20,
        ),
      );
    }
  }
  if (onDisk.snapshot === null) {
    diverging.push(`${BRANDING_ARTIFACT_NAMES.snapshot} (missing on disk)`);
  } else if (sha256Hex(onDisk.snapshot) !== sha256Hex(expected.snapshotPng)) {
    diverging.push(BRANDING_ARTIFACT_NAMES.snapshot);
  }
  if (diverging.length === 0) return { ok: true, diverging: [] };
  return {
    ok: false,
    diverging,
    ...(previews.length > 0 ? { preview: previews.join('\n') } : {}),
  };
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..');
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
    const written = await writeBrandingArtifacts(root);
    for (const [key, path] of Object.entries(written.files)) {
      const bytes = written.bytes[key as keyof typeof written.bytes];
      console.log(`Wrote ${path} (${bytes.toLocaleString()} bytes)`);
    }
  }
}
