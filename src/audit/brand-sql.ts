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
  text: string;
  muted: string;
  text_on_accent_ratio: number;
  badge_ratio: number;
  text_on_surface_ratio: number;
  accent_on_surface_ratio: number;
  muted_on_surface_ratio: number;
  aa_pass: number;
}

export interface BrandAuditChangeEvent {
  op: 'insert' | 'update' | 'delete';
  table: string;
  rowid: number | bigint;
}

export interface BrandAuditSummaryRow {
  domainCount: number;
  passCount: number;
  minTextOnAccentRatio: number | null;
  minBadgeRatio: number | null;
  minTextOnSurfaceRatio: number | null;
  minAccentOnSurfaceRatio: number | null;
  minMutedOnSurfaceRatio: number | null;
}

export interface BrandAuditDbHandle {
  readonly db: Database;
  close(): void;
  [Symbol.dispose](): void;
}

/**
 * Opens an in-memory `bun:sqlite` database seeded with all registered domain brands,
 * Bun 1.5 `db.function()` UDFs for WCAG contrast and alias normalization,
 * a `min_contrast` `db.aggregate()` reducer, and optional row-mutation hooks
 * (`onInsert` / `onUpdate` / `onDelete`) attached after initial seeding.
 */
export function openBrandAuditDb(
  options: { onChange?: (event: BrandAuditChangeEvent) => void } = {},
): BrandAuditDbHandle {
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

  db.aggregate('min_contrast', {
    start: () => Number.POSITIVE_INFINITY,
    step: (acc: number, value: unknown): number => {
      const n =
        typeof value === 'number' && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
      return n < acc ? n : acc;
    },
    result: (acc: number): number | null => (Number.isFinite(acc) ? acc : null),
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
      text_on_accent TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '#e9edf5',
      muted TEXT NOT NULL DEFAULT '#8f9bb0'
    )
  `);

  const insert = db.prepare(`
    INSERT INTO domain_brands (
      domain, label, short_tag, mode, accent, surface, badge_bg, badge_text, text_on_accent, text, muted
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      b.text,
      b.muted,
    );
  }

  if (options.onChange) {
    const emit = options.onChange;
    db.onInsert = (_db, table, rowid) => emit({ op: 'insert', table, rowid });
    db.onUpdate = (_db, table, rowid) => emit({ op: 'update', table, rowid });
    db.onDelete = (_db, table, rowid) => emit({ op: 'delete', table, rowid });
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
        text,
        muted,
        contrast_ratio(text_on_accent, accent) AS text_on_accent_ratio,
        contrast_ratio(badge_text, badge_bg) AS badge_ratio,
        contrast_ratio(text, surface) AS text_on_surface_ratio,
        contrast_ratio(accent, surface) AS accent_on_surface_ratio,
        contrast_ratio(muted, surface) AS muted_on_surface_ratio,
        CASE
          WHEN wcag_aa_pass(text_on_accent, accent) = 1
            AND wcag_aa_pass(badge_text, badge_bg) = 1
            AND wcag_aa_pass(text, surface) = 1
            AND wcag_aa_pass(accent, surface) = 1
            AND wcag_aa_pass(muted, surface) = 1
          THEN 1
          ELSE 0
        END AS aa_pass
      FROM domain_brands
      ORDER BY domain ASC
    `,
    )
    .all();
}

/**
 * Computes fleet-wide domain brand contrast summary inside SQLite using the
 * `min_contrast()` `db.aggregate()` and `wcag_aa_pass()` UDFs.
 */
export function queryBrandAuditSummary(): BrandAuditSummaryRow {
  using handle = openBrandAuditDb();
  const row = handle.db
    .query<BrandAuditSummaryRow, []>(
      `
      SELECT
        COUNT(*) AS domainCount,
        SUM(
          CASE
            WHEN wcag_aa_pass(text_on_accent, accent) = 1
              AND wcag_aa_pass(badge_text, badge_bg) = 1
              AND wcag_aa_pass(text, surface) = 1
              AND wcag_aa_pass(accent, surface) = 1
              AND wcag_aa_pass(muted, surface) = 1
            THEN 1
            ELSE 0
          END
        ) AS passCount,
        min_contrast(contrast_ratio(text_on_accent, accent)) AS minTextOnAccentRatio,
        min_contrast(contrast_ratio(badge_text, badge_bg)) AS minBadgeRatio,
        min_contrast(contrast_ratio(text, surface)) AS minTextOnSurfaceRatio,
        min_contrast(contrast_ratio(accent, surface)) AS minAccentOnSurfaceRatio,
        min_contrast(contrast_ratio(muted, surface)) AS minMutedOnSurfaceRatio
      FROM domain_brands
    `,
    )
    .get();
  return (
    row ?? {
      domainCount: 0,
      passCount: 0,
      minTextOnAccentRatio: null,
      minBadgeRatio: null,
      minTextOnSurfaceRatio: null,
      minAccentOnSurfaceRatio: null,
      minMutedOnSurfaceRatio: null,
    }
  );
}
