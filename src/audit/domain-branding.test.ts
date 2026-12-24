import { describe, expect, test } from 'bun:test';

import {
  buildScaffoldBranding,
  newDomainHelpText,
  parseArgs,
  scaffoldDomain,
} from '../../scripts/new-domain.ts';
import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import { summarizeTextDrift } from '../core/diff-summary.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import { auditBrandingCollisions, validateBrandingContrast } from './branding-audit.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  AUDIT_DOMAIN_BRANDING,
  AUDIT_DOMAIN_SVG,
  getDomainBranding,
  isHexColor,
  renderDomainIcon,
  resolveDomainBranding,
} from './domains.ts';

describe('typed domain branding', () => {
  test('every adapter exposes valid hex branding, distinct accents, and resolved CSS tokens', () => {
    const accents = new Set<string>();
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      const b = adapter.branding;
      for (const hex of [b.accent, b.surface, b.badgeBg, b.badgeText, b.textOnAccent]) {
        expect(isHexColor(hex)).toBe(true);
      }
      expect(b.shortTag.length).toBeGreaterThan(0);
      expect(b.tagline.length).toBeGreaterThan(5);
      accents.add(b.accent);

      const resolved = AUDIT_DOMAIN_BRANDING[adapter.spec.id];
      expect(resolved).toBeDefined();
      expect(resolved.emoji).toBe(adapter.spec.emoji);
      expect(resolved.chipLabel).toBe(adapter.miniApp.chipLabel);
      expect(resolved.cssGradient).toContain(b.accent);
      expect(b.iconSvg).toContain('<svg ');
      expect(AUDIT_DOMAIN_SVG[adapter.spec.id]).toBe(b.iconSvg);
      expect(renderDomainIcon(adapter.spec.id, 16)).toContain('width="16" height="16"');
    }
    expect(accents.size).toBe(AUDIT_DOMAIN_ADAPTER_LIST.length);
    expect(isHexColor('red')).toBe(false);
    expect(isHexColor('#fff')).toBe(false);
  });

  test('getDomainBranding resolves aliases and rejects unknown domains', () => {
    expect(getDomainBranding('ppm')?.domain).toBe('gsbuilder');
    expect(getDomainBranding('f402')?.shortTag).toBe('F402');
    expect(getDomainBranding('plive')?.accent).toBe('#22c55e');
    expect(getDomainBranding('not-a-domain')).toBeNull();
  });

  test('scaffold --accent builds derived palettes, validates hex, and emits typed branding', () => {
    expect(buildScaffoldBranding('gsPoker', '#FF8800').accent).toBe('#ff8800');
    expect(buildScaffoldBranding('gsPoker', '#FFFF00').textOnAccent).toBe('#0b1220');
    expect(buildScaffoldBranding('gsPoker', '#1e3a8a').textOnAccent).toBe('#ffffff');
    expect(() => buildScaffoldBranding('gsPoker', 'purple')).toThrow('--accent');
    expect(parseArgs(['gspoker', '--accent', '#112233']).accent).toBe('#112233');
    expect(newDomainHelpText()).toContain('--accent');

    const res = scaffoldDomain({ id: 'gspoker', accent: '#112233', dryRun: true });
    const adapterFile = res.files.find((f) => f.path.endsWith('gspoker.ts'));
    expect(adapterFile?.content).toContain('branding: {');
    expect(adapterFile?.content).toContain("accent: '#112233'");
    expect(adapterFile?.content).toContain('iconSvg:');
    expect(adapterFile?.content).toContain("satisfies DomainAdapter<'gspoker'>");
  });

  test('/api/domains and Mini App HTML expose and consume typed branding', async () => {
    const store = await loadTestStore();
    const handler = createMiniAppFetchHandler({
      allowUnauthenticated: true,
      getStore: () => store,
      getWatchlist: () => [],
      addWatch: (id) => Promise.resolve([id]),
      removeWatch: () => Promise.resolve([]),
      runAuditAndReload: () => Promise.resolve(),
    });

    const res = await handler(new Request('http://localhost/api/domains'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      domains: Array<{ id: string; branding?: { accent: string; shortTag: string } }>;
    };
    expect(body.domains.length).toBeGreaterThanOrEqual(3);
    for (const d of body.domains) {
      expect(d.branding).toBeDefined();
      expect(isHexColor(d.branding!.accent)).toBe(true);
      expect(d.branding!.shortTag.length).toBeGreaterThan(0);
    }

    const htmlRes = await handler(new Request('http://localhost/'));
    const html = await htmlRes.text();
    expect(html).toContain('safeHex');
    expect(html).toContain('d.branding');
  });

  test('WCAG AA contrast validation enforces >= 4.5:1 on all adapters and rejects low-contrast palettes', () => {
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      const report = validateBrandingContrast(adapter.branding);
      expect(report.ok).toBe(true);
      expect(report.textOnAccentRatio).toBeGreaterThanOrEqual(4.5);
      expect(report.badgeRatio).toBeGreaterThanOrEqual(4.5);
      expect(report.violations).toEqual([]);
    }
    expect(auditBrandingCollisions().ok).toBe(true);

    // Low-contrast palette fails validation and throws in resolveDomainBranding
    const badAdapter = {
      ...AUDIT_DOMAIN_ADAPTER_LIST[0]!,
      branding: {
        ...AUDIT_DOMAIN_ADAPTER_LIST[0]!.branding,
        accent: '#a855f7' as const,
        textOnAccent: '#ffffff' as const,
      },
    };
    const badReport = validateBrandingContrast(badAdapter.branding);
    expect(badReport.ok).toBe(false);
    expect(badReport.violations[0]?.pair).toBe('textOnAccent/accent');
    expect(() => resolveDomainBranding(badAdapter)).toThrow('WCAG AA contrast');

    // Non-dark mode throws at boot until data-domain markup prerequisite lands
    for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
      expect(adapter.branding.mode).toBe('dark');
    }
    for (const mode of ['light', 'both'] as const) {
      const nonDarkAdapter = {
        ...AUDIT_DOMAIN_ADAPTER_LIST[0]!,
        branding: {
          ...AUDIT_DOMAIN_ADAPTER_LIST[0]!.branding,
          mode: mode as unknown as (typeof AUDIT_DOMAIN_ADAPTER_LIST)[0]['branding']['mode'],
        },
      };
      expect(() => resolveDomainBranding(nonDarkAdapter)).toThrow('data-domain on .domain-card');
    }

    // Scaffolded palettes always satisfy WCAG AA across dark, mid, and light accents
    for (const hex of ['#112233', '#3b82f6', '#a855f7', '#ff8800', '#ffff00']) {
      const derived = buildScaffoldBranding('TestDomain', hex);
      expect(validateBrandingContrast(derived).ok).toBe(true);
    }
  });

  test('palette snapshot pins exact hex tokens for all registered domains', () => {
    const snapshot = Object.fromEntries(
      AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => {
        const b = adapter.branding;
        return [
          adapter.spec.id,
          {
            accent: b.accent,
            surface: b.surface,
            badgeBg: b.badgeBg,
            badgeText: b.badgeText,
            textOnAccent: b.textOnAccent,
          },
        ];
      }),
    );
    const expected = {
      gslive: {
        accent: '#22c55e',
        surface: '#0b2a1c',
        badgeBg: '#14532d',
        badgeText: '#bbf7d0',
        textOnAccent: '#052e16',
      },
      gsbuilder: {
        accent: '#a855f7',
        surface: '#1b0d30',
        badgeBg: '#3b0764',
        badgeText: '#e9d5ff',
        textOnAccent: '#090214',
      },
      fantasy402: {
        accent: '#3b82f6',
        surface: '#0a1d38',
        badgeBg: '#1e3a8a',
        badgeText: '#bfdbfe',
        textOnAccent: '#041126',
      },
    };
    const actualJson = JSON.stringify(snapshot, null, 2);
    const expectedJson = JSON.stringify(expected, null, 2);
    if (actualJson !== expectedJson) {
      throw new Error(
        'Domain branding palette snapshot mismatch:\n' +
          summarizeTextDrift('palette-snapshot.json', expectedJson, actualJson, 30),
      );
    }
  });
});
