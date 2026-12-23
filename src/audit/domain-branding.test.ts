import { describe, expect, test } from 'bun:test';

import {
  buildScaffoldBranding,
  newDomainHelpText,
  parseArgs,
  scaffoldDomain,
} from '../../scripts/new-domain.ts';
import { createMiniAppFetchHandler } from '../bot/webapp.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import {
  AUDIT_DOMAIN_ADAPTER_LIST,
  AUDIT_DOMAIN_BRANDING,
  AUDIT_DOMAIN_SVG,
  getDomainBranding,
  isHexColor,
  renderDomainIcon,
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
      expect(resolved.cssVars['--domain-accent']).toBe(b.accent);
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
});
