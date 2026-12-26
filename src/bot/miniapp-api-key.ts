import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Minimum accepted persisted Mini App API key length (32+ hex chars generated). */
export const MINIAPP_API_KEY_MIN_LENGTH = 24;

const MINIAPP_KEY_DIR_MODE = 0o700;
const MINIAPP_KEY_FILE_MODE = 0o600;

function generateMiniAppApiKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface LoadOrCreateMiniAppApiKeyOptions {
  /** Injectable generator for deterministic tests. */
  generate?: () => string;
  /** Injectable chmod for tests. */
  chmodFn?: typeof chmod;
  /** Platform override for tests (owner-only mode bits are POSIX-only). */
  platform?: NodeJS.Platform;
}

async function enforceMode(
  path: string,
  mode: number,
  chmodFn: typeof chmod,
  platform: NodeJS.Platform,
): Promise<void> {
  if (platform === 'win32') return;
  await chmodFn(path, mode);
}

/**
 * Loads the persisted Mini App API key, generating a random key when it is
 * missing or too short. The key file and its parent directory are tightened to
 * owner-only mode (0600 / 0700) on POSIX so a generated credential is never
 * group- or world-readable. Never logs the key.
 */
export async function loadOrCreateMiniAppApiKey(
  path: string,
  options: LoadOrCreateMiniAppApiKeyOptions = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const chmodFn = options.chmodFn ?? chmod;

  let existing = '';
  try {
    existing = (await readFile(path, 'utf8')).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (existing.length >= MINIAPP_API_KEY_MIN_LENGTH) {
    await enforceMode(path, MINIAPP_KEY_FILE_MODE, chmodFn, platform);
    return existing;
  }

  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: MINIAPP_KEY_DIR_MODE });
  await enforceMode(dir, MINIAPP_KEY_DIR_MODE, chmodFn, platform);

  const generated = options.generate?.() ?? generateMiniAppApiKey();
  if (generated.length < MINIAPP_API_KEY_MIN_LENGTH) {
    throw new Error('Generated Mini App API key is shorter than the minimum length');
  }
  try {
    await writeFile(path, generated + '\n', { flag: 'wx', mode: MINIAPP_KEY_FILE_MODE });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // Another process created the file concurrently; prefer its valid key.
    const raced = (await readFile(path, 'utf8')).trim();
    if (raced.length >= MINIAPP_API_KEY_MIN_LENGTH) {
      await enforceMode(path, MINIAPP_KEY_FILE_MODE, chmodFn, platform);
      return raced;
    }
    // A stale, too-short file: replace it in place rather than creating a new path.
    await writeFile(path, generated + '\n', { mode: MINIAPP_KEY_FILE_MODE });
  }
  await enforceMode(path, MINIAPP_KEY_FILE_MODE, chmodFn, platform);
  return generated;
}
