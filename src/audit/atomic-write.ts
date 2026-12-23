import { rename, unlink, writeFile } from 'node:fs/promises';

let sequence = 0;

const RETRYABLE_WIN_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

/**
 * Writes a text artifact via a same-directory .tmp file followed by rename so
 * concurrent readers (HTTP report downloads, summary readers) never observe a
 * partially truncated file. Retries briefly on Windows sharing-violation locks.
 */
export async function writeTextAtomic(path: string, content: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.${sequence++}.tmp`;
  try {
    await writeFile(tmp, content, 'utf8');
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, path);
        return;
      } catch (err) {
        const code = (err as { code?: string } | null)?.code ?? '';
        if (attempt >= 8 || !RETRYABLE_WIN_CODES.has(code)) throw err;
        await Bun.sleep(Math.min(120, 15 * (attempt + 1)));
      }
    }
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}
