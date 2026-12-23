import { describe, expect, test } from 'bun:test';

import {
  type BrandAuditChangeEvent,
  openBrandAuditDb,
  queryBrandAuditContrast,
  queryBrandAuditSummary,
} from './brand-sql.ts';

describe('bun:sqlite domain brand UDF query layer', () => {
  test('queryBrandAuditContrast evaluates all registered domains via SQLite UDFs', () => {
    const rows = queryBrandAuditContrast();
    expect(rows.map((r) => r.domain)).toEqual(['fantasy402', 'gsbuilder', 'gslive']);
    for (const row of rows) {
      expect(row.mode).toBe('dark');
      expect(row.aa_pass).toBe(1);
      expect(row.text_on_accent_ratio).toBeGreaterThanOrEqual(4.5);
      expect(row.badge_ratio).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('normalize_domain and wcag_aa_pass UDFs work in ad-hoc SQL queries', () => {
    using handle = openBrandAuditDb();
    const resolved = handle.db
      .query<{ id: string | null }, [string]>('SELECT normalize_domain(?) AS id')
      .get('ppm');
    expect(resolved?.id).toBe('gsbuilder');

    const failLegacy = handle.db
      .query<{ ok: number; ratio: number }, [string, string, string, string]>(
        'SELECT wcag_aa_pass(?, ?) AS ok, contrast_ratio(?, ?) AS ratio',
      )
      .get('#ffffff', '#a855f7', '#ffffff', '#a855f7');
    expect(failLegacy?.ok).toBe(0);
    expect(failLegacy?.ratio).toBeLessThan(4.5);

    const passFixed = handle.db
      .query<{ ok: number; ratio: number }, [string, string, string, string]>(
        'SELECT wcag_aa_pass(?, ?) AS ok, contrast_ratio(?, ?) AS ratio',
      )
      .get('#090214', '#a855f7', '#090214', '#a855f7');
    expect(passFixed?.ok).toBe(1);
    expect(passFixed?.ratio).toBeGreaterThanOrEqual(4.5);
  });

  test('min_contrast aggregate and onInsert/onUpdate/onDelete change hooks work end-to-end', () => {
    const summary = queryBrandAuditSummary();
    expect(summary.domainCount).toBe(3);
    expect(summary.passCount).toBe(3);
    expect(summary.minTextOnAccentRatio).toBe(5.13);
    expect(summary.minBadgeRatio).toBe(7.29);

    const events: BrandAuditChangeEvent[] = [];
    using handle = openBrandAuditDb({ onChange: (ev) => events.push(ev) });
    handle.db.run(
      `INSERT INTO domain_brands (
        domain, label, short_tag, mode, accent, surface, badge_bg, badge_text, text_on_accent
      ) VALUES ('gspoker', 'gsPoker', 'POKER', 'dark', '#f97316', '#2c1406', '#7c2d12', '#ffedd5', '#1a0a02')`,
    );
    handle.db.run(`UPDATE domain_brands SET short_tag = 'PKR' WHERE domain = 'gspoker'`);
    handle.db.run(`DELETE FROM domain_brands WHERE domain = 'gspoker'`);

    expect(events.map((e) => e.op)).toEqual(['insert', 'update', 'delete']);
    expect(events.every((e) => e.table === 'domain_brands')).toBe(true);
  });
});
