import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildBrandingShowcaseHtml,
  checkBrandingShowcaseDrift,
  contrastRatio,
  relativeLuminance,
} from './build-branding-showcase.ts';

describe('branding showcase map generator', () => {
  test('WCAG relative luminance and contrast ratio are mathematically sound', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 6);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#22c55e', '#22c55e')).toBeCloseTo(1, 8);
  });

  test('showcase HTML is deterministic and fully self-contained with real domain palettes', async () => {
    const h1 = await buildBrandingShowcaseHtml();
    const h2 = await buildBrandingShowcaseHtml();
    expect(h1).toBe(h2);
    for (const hex of ['#22c55e', '#a855f7', '#3b82f6']) expect(h1).toContain(hex);
    expect(h1).toContain('@securereview_bot');
    expect(h1).toContain('data:image/webp;base64,');
    expect(h1).toContain('data:image/png;base64,');
    expect(h1).not.toMatch(/<img[^>]+src="https?:/);
    // Path hygiene: no local home paths or username leaked into artifact or generator copy
    expect(h1).not.toMatch(/bobby|C:\\Users|C:\/Users|\/Users\//i);
    const selfSrc = await Bun.file(
      resolve(import.meta.dirname, 'build-branding-showcase.ts'),
    ).text();
    expect(selfSrc).not.toMatch(/bobby|C:\\Users|C:\/Users/i);
    // Generated showcase on disk must pass zero-drift check after brand:map
    expect(await checkBrandingShowcaseDrift()).toEqual({ ok: true, diverging: [] });
  });
});

describe('brand showcase drift failure preview (Bun.diff)', () => {
  test('includes unified-style preview text only on mismatch, never on clean match', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'bshow-drift-'));
    try {
      mkdirSync(join(tmp, 'docs', 'architecture'), { recursive: true });
      const html = await buildBrandingShowcaseHtml();
      writeFileSync(
        join(tmp, 'docs', 'architecture', 'branding-showcase.html'),
        html.replace('<h1>Branding Showcase Map</h1>', '<h1>Old Stale Title</h1>'),
      );
      const drift = await checkBrandingShowcaseDrift(tmp);
      expect(drift.ok).toBe(false);
      expect(drift.preview).toBeTruthy();
      expect(drift.preview).toContain('Old Stale Title');
      expect(drift.preview).toContain('Branding Showcase Map');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
