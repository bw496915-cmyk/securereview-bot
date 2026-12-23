import {
  type BrandingContrastReport,
  type BrandingContrastViolation,
  contrastRatio,
  type DomainAdapter,
  MIN_BRAND_CONTRAST_AA,
  relativeLuminance,
  validateBrandingContrast,
} from './domain-adapters/types.ts';
import { rgbChannels } from './domain-art.ts';
import { AUDIT_DOMAIN_ADAPTER_LIST, AUDIT_DOMAIN_BRANDING } from './domains.ts';

export {
  MIN_BRAND_CONTRAST_AA,
  contrastRatio,
  relativeLuminance,
  validateBrandingContrast,
  type BrandingContrastReport,
  type BrandingContrastViolation,
};

export interface AccentPairDistance {
  readonly domainA: string;
  readonly domainB: string;
  readonly accentA: string;
  readonly accentB: string;
  readonly rgbDistance: number;
}

export interface BrandingCollisionReport {
  readonly ok: boolean;
  readonly domainCount: number;
  readonly minAccentDistance: number;
  readonly pairs: readonly AccentPairDistance[];
  readonly issues: readonly string[];
}

export const MIN_ACCENT_RGB_DISTANCE = 90;

function rgbDistance(hexA: string, hexB: string): number {
  const a = rgbChannels(hexA);
  const b = rgbChannels(hexB);
  return Math.round(Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b) * 10) / 10;
}

/**
 * Verifies that all registered domain brands are collision-free across IDs,
 * aliases, shortTags, emojis, hex accents, and perceptual RGB distance.
 */
export function auditBrandingCollisions(
  adapters: readonly DomainAdapter[] = AUDIT_DOMAIN_ADAPTER_LIST,
): BrandingCollisionReport {
  const issues: string[] = [];
  const seenIds = new Set<string>();
  const seenAliases = new Map<string, string>();
  const seenTags = new Map<string, string>();
  const seenEmojis = new Map<string, string>();
  const seenAccents = new Map<string, string>();

  for (const adapter of adapters) {
    const id = adapter.spec.id;
    if (seenIds.has(id)) issues.push(`Duplicate domain id: ${id}`);
    seenIds.add(id);

    for (const alias of [id, ...adapter.spec.aliases]) {
      const low = alias.trim().toLowerCase();
      const prev = seenAliases.get(low);
      if (prev && prev !== id) {
        issues.push(`Alias collision "${low}" shared by ${prev} and ${id}`);
      }
      seenAliases.set(low, id);
    }

    const tag = adapter.branding.shortTag.trim().toUpperCase();
    const prevTag = seenTags.get(tag);
    if (prevTag && prevTag !== id) {
      issues.push(`shortTag collision "${tag}" shared by ${prevTag} and ${id}`);
    }
    seenTags.set(tag, id);

    const emoji = adapter.spec.emoji.trim();
    const prevEmoji = seenEmojis.get(emoji);
    if (prevEmoji && prevEmoji !== id) {
      issues.push(`Emoji collision "${emoji}" shared by ${prevEmoji} and ${id}`);
    }
    seenEmojis.set(emoji, id);

    const accent = (
      Bun.color(adapter.branding.accent, 'hex') ?? adapter.branding.accent
    ).toLowerCase();
    const prevAccent = seenAccents.get(accent);
    if (prevAccent && prevAccent !== id) {
      issues.push(`Accent hex collision "${accent}" shared by ${prevAccent} and ${id}`);
    }
    seenAccents.set(accent, id);

    const contrast = validateBrandingContrast(adapter.branding);
    for (const v of contrast.violations) {
      issues.push(
        `Contrast violation for ${id} (${v.pair}: ${v.foreground} on ${v.background} is ${v.ratio}:1 < ${v.threshold}:1)`,
      );
    }
  }

  const pairs: AccentPairDistance[] = [];
  let minAccentDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < adapters.length; i += 1) {
    for (let j = i + 1; j < adapters.length; j += 1) {
      const a = adapters[i]!;
      const b = adapters[j]!;
      const dist = rgbDistance(a.branding.accent, b.branding.accent);
      if (dist < minAccentDistance) minAccentDistance = dist;
      pairs.push({
        domainA: a.spec.id,
        domainB: b.spec.id,
        accentA: a.branding.accent,
        accentB: b.branding.accent,
        rgbDistance: dist,
      });
      if (dist < MIN_ACCENT_RGB_DISTANCE) {
        issues.push(
          `Accent colors for ${a.spec.id} (${a.branding.accent}) and ${b.spec.id} (${b.branding.accent}) are too close (RGB distance ${dist} < ${MIN_ACCENT_RGB_DISTANCE})`,
        );
      }
    }
  }

  return {
    ok: issues.length === 0,
    domainCount: adapters.length,
    minAccentDistance: Number.isFinite(minAccentDistance) ? minAccentDistance : 0,
    pairs,
    issues,
  };
}

/**
 * Emits collision-free namespaced CSS custom properties (`--brand-<domain>-*`)
 * so domain palettes never collide with generic dashboard/app CSS tokens.
 */
export function buildNamespacedBrandCssVars(): string {
  const lines = [':root {'];
  for (const brand of Object.values(AUDIT_DOMAIN_BRANDING)) {
    lines.push(
      `  --brand-${brand.domain}-accent: ${brand.accent};`,
      `  --brand-${brand.domain}-surface: ${brand.surface};`,
      `  --brand-${brand.domain}-badge-bg: ${brand.badgeBg};`,
      `  --brand-${brand.domain}-badge-text: ${brand.badgeText};`,
      `  --brand-${brand.domain}-on-accent: ${brand.textOnAccent};`,
    );
  }
  lines.push('}');
  return lines.join('\n');
}
