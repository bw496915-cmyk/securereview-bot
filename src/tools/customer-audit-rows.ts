import { join } from 'node:path';

import {
  CUSTOMER_AUDIT_SUMMARY_FILENAME,
  type CustomerAuditSummary,
  LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME,
} from '../audit/customer-audit.ts';
import { type CsvRecord, parseCsvRecords } from '../core/csv.ts';

export const CUSTOMER_AUDIT_REQUIRED_COLUMNS = ['customerId', 'tier', 'auditScore'] as const;

export interface CustomerAuditStoreSlice {
  loadedAt: string;
  customerAuditRows: CsvRecord[];
  customerAuditSummary: CustomerAuditSummary | null;
}

export interface ReadCustomerAuditRowsOptions {
  includeSummary?: boolean;
  now?: () => number;
}

export function assertCustomerAuditColumns(rows: readonly CsvRecord[], sourcePath?: string): void {
  if (rows.length === 0) return;
  const first = rows[0]!;
  const missing = CUSTOMER_AUDIT_REQUIRED_COLUMNS.filter(
    (col) => !Object.prototype.hasOwnProperty.call(first, col),
  );
  if (missing.length > 0) {
    const label = sourcePath ? ` (${sourcePath})` : '';
    throw new Error(
      `customer_audit.csv schema mismatch${label}: missing required column(s): ${missing.join(', ')}`,
    );
  }
}

async function readJsonIfExists<T>(path: string): Promise<T | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  try {
    return (await file.json()) as T;
  } catch {
    return null;
  }
}

export async function readCustomerAuditRows(
  outDir: string,
  options: ReadCustomerAuditRowsOptions = {},
): Promise<CustomerAuditStoreSlice> {
  const includeSummary = options.includeSummary ?? true;
  const csvPath = join(outDir, 'customer_audit.csv');
  const csvFile = Bun.file(csvPath);
  const summaryPromise = includeSummary
    ? (async (): Promise<CustomerAuditSummary | null> => {
        const canonical = await readJsonIfExists<CustomerAuditSummary>(
          join(outDir, CUSTOMER_AUDIT_SUMMARY_FILENAME),
        );
        if (canonical !== null) return canonical;
        return readJsonIfExists<CustomerAuditSummary>(
          join(outDir, LEGACY_CUSTOMER_AUDIT_SUMMARY_FILENAME),
        );
      })()
    : Promise.resolve(null);

  const [customerAuditRows, customerAuditSummary] = await Promise.all([
    csvFile.exists().then(async (ok) => {
      if (!ok) return [];
      const rows = parseCsvRecords(await csvFile.text());
      assertCustomerAuditColumns(rows, csvPath);
      return rows;
    }),
    summaryPromise,
  ]);

  const nowMs = options.now ? options.now() : Date.now();
  return {
    loadedAt: new Date(nowMs).toISOString(),
    customerAuditRows,
    customerAuditSummary,
  };
}
