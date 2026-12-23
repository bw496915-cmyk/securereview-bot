import { Database } from 'bun:sqlite';

import { contrastRatio, MIN_BRAND_CONTRAST_AA } from './domain-adapters/types.ts';
import { AUDIT_DOMAIN_BRANDING, normalizeAuditDomain } from './domains.ts';

export interface BrandAuditSqlRow {
  domain: string;
  label: string;
  short_tag: string;
  mode: string;
  accent: string;
  surface: string;
  badge_bg: string;
  badge_text: string;
  text_on_accent: string;
  text_on_accent_ratio: number;
  badge_ratio: number;
  aa_pass: number;
}

export interface BrandAuditDbHandle {
  readonly db: Database;
  close(): void;
  [Symbol.dispose](): void;
}

/**
 * Opens an in-memory `bun:sqlite` database seeded with all registered domain brands
 * and Bun 1.5 `db.function()` UDFs for WCAG contrast and alias normalization.
 */
export function openBrandAuditDb(): BrandAuditDbHandle {
  const db = new Database(':memory:');

  db.function('contrast_ratio', (fg: unknown, bg: unknown): number => {
    if (typeof fg !== 'string' || typeof bg !== 'string') return 0;
    return Math.round(contrastRatio(fg, bg) * 100) / 100;
  });

  db.function('wcag_aa_pass', (fg: unknown, bg: unknown): number => {
    if (typeof fg !== 'string' || typeof bg !== 'string') return 0;
    return contrastRatio(fg, bg) >= MIN_BRAND_CONTRAST_AA ? 1 : 0;
  });

  db.function('normalize_domain', (input: unknown): string | null => {
    if (typeof input !== 'string') return null;
    return normalizeAuditDomain(input);
  });

  db.run(`
    CREATE TABLE domain_brands (
      domain TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      short_tag TEXT NOT NULL,
      mode TEXT NOT NULL,
      accent TEXT NOT NULL,
      surface TEXT NOT NULL,
      badge_bg TEXT NOT NULL,
      badge_text TEXT NOT NULL,
      text_on_accent TEXT NOT NULL
    )
  `);

  const insert = db.prepare(`
    INSERT INTO domain_brands (
      domain, label, short_tag, mode, accent, surface, badge_bg, badge_text, text_on_accent
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const b of Object.values(AUDIT_DOMAIN_BRANDING)) {
    insert.run(
      b.domain,
      b.label,
      b.shortTag,
      b.mode,
      b.accent,
      b.surface,
      b.badgeBg,
      b.badgeText,
      b.textOnAccent,
    );
  }

  return {
    db,
    close() {
      db.close();
    },
    [Symbol.dispose]() {
      db.close();
    },
  };
}

/**
 * Evaluates WCAG AA contrast for every registered domain brand inside SQLite
 * using the `contrast_ratio` and `wcag_aa_pass` UDFs.
 */
export function queryBrandAuditContrast(): BrandAuditSqlRow[] {
  using handle = openBrandAuditDb();
  return handle.db
    .query<BrandAuditSqlRow, []>(
      `
      SELECT
        domain,
        label,
        short_tag,
        mode,
        accent,
        surface,
        badge_bg,
        badge_text,
        text_on_accent,
        contrast_ratio(text_on_accent, accent) AS text_on_accent_ratio,
        contrast_ratio(badge_text, badge_bg) AS badge_ratio,
        CASE
          WHEN wcag_aa_pass(text_on_accent, accent) = 1
            AND wcag_aa_pass(badge_text, badge_bg) = 1
          THEN 1
          ELSE 0
        END AS aa_pass
      FROM domain_brands
      ORDER BY domain ASC
    `,
    )
    .all();
}
