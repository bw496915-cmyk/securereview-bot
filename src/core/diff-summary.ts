import { diff } from 'bun';

/**
 * Compact, deterministic diff preview using native Bun 1.5 `Bun.diff.lines` (jsdiff-shaped output).
 * Used by our zero-drift `--check` gates so failures show *what* changed rather than only *which* file.
 * Lines are individually truncated (e.g. long base64/data-URI strings never flood terminal output).
 */
export function summarizeTextDrift(
  fileName: string,
  beforeText: string,
  afterText: string,
  maxLines = 24,
  maxLineWidth = 120,
): string {
  if (beforeText === afterText) return `${fileName}: no text differences`;
  const parts = diff.lines(beforeText, afterText);
  const out: string[] = [`${fileName} drift preview (- on disk, + expected in-memory):`];
  const changedLines: string[] = [];

  for (const part of parts) {
    if (!part.added && !part.removed) continue;
    const sign = part.added ? '+ ' : '- ';
    const rawLines = part.value.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    for (const line of rawLines) {
      const trimmedLine =
        line.length > maxLineWidth ? line.slice(0, Math.max(0, maxLineWidth - 1)) + '…' : line;
      changedLines.push(sign + trimmedLine);
    }
  }

  for (const l of changedLines.slice(0, maxLines)) out.push('  ' + l);
  const remaining = changedLines.length - maxLines;
  if (remaining > 0) out.push(`  … (+${remaining} more changed lines)`);
  return out.join('\n');
}
