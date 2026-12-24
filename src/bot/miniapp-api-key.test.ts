import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadOrCreateMiniAppApiKey } from './miniapp-api-key.ts';

const KEY_A = 'a'.repeat(48);
const KEY_B = 'b'.repeat(48);

async function tempKeyPath(): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'securebot-key-'));
  return { dir, path: join(dir, 'nested', 'miniapp-api-key.txt') };
}

describe('Mini App API key provisioning', () => {
  test('creates a random key in an owner-only directory with an owner-only file', async () => {
    const { dir, path } = await tempKeyPath();
    try {
      const key = await loadOrCreateMiniAppApiKey(path, { generate: () => KEY_A });
      expect(key).toBe(KEY_A);
      expect((await readFile(path, 'utf8')).trim()).toBe(KEY_A);
      if (process.platform !== 'win32') {
        expect((await stat(path)).mode & 0o777).toBe(0o600);
        expect((await stat(join(dir, 'nested'))).mode & 0o777).toBe(0o700);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('reuses a valid existing key and tightens a loose file mode', async () => {
    const { dir, path } = await tempKeyPath();
    try {
      const key = await loadOrCreateMiniAppApiKey(path, { generate: () => KEY_B });
      expect(key).toBe(KEY_B);
      if (process.platform !== 'win32') await chmod(path, 0o644);
      const reused = await loadOrCreateMiniAppApiKey(path, {
        generate: () => {
          throw new Error('generator must not run for a valid existing key');
        },
      });
      expect(reused).toBe(KEY_B);
      if (process.platform !== 'win32') {
        expect((await stat(path)).mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('replaces a too-short persisted key and prefers a concurrently written key', async () => {
    const { dir, path } = await tempKeyPath();
    try {
      await loadOrCreateMiniAppApiKey(path, { generate: () => KEY_A });
      await writeFile(path, 'too-short\n');
      const regenerated = await loadOrCreateMiniAppApiKey(path, { generate: () => KEY_B });
      expect(regenerated).toBe(KEY_B);
      expect((await readFile(path, 'utf8')).trim()).toBe(KEY_B);

      const racedPath = join(dir, 'raced', 'key.txt');
      const raced = await loadOrCreateMiniAppApiKey(racedPath, {
        generate: () => {
          // Simulate another process creating the key between our read and write.
          writeFileSync(racedPath, KEY_B + '\n');
          return KEY_A;
        },
      });
      expect(raced).toBe(KEY_B);
      expect((await readFile(racedPath, 'utf8')).trim()).toBe(KEY_B);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
