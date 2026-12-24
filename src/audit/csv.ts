import { coerceText as textOf } from '../core/coerce.ts';

function escapeCell(value: unknown): string {
  const text = textOf(value);
  if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

export function toCsv<T extends object>(columns: readonly (keyof T)[], rows: readonly T[]): string {
  const header = columns.map((column) => textOf(column)).join(',');
  const body = rows.map((row) => columns.map((column) => escapeCell(row[column])).join(','));
  return [header, ...body].join('\r\n') + '\r\n';
}
