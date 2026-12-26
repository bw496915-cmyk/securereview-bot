export type CsvRecord = Record<string, string>;

export function parseCsvRecords(text: string): CsvRecord[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  if (rows.length < 2) return [];
  const header = rows[0]!.map((h) => h.replace(/^\uFEFF/, '').trim());
  const out: CsvRecord[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const cols = rows[r]!;
    const obj: CsvRecord = {};
    for (let c = 0; c < header.length; c += 1) {
      obj[header[c]!] = cols[c] ?? '';
    }
    out.push(obj);
  }
  return out;
}
