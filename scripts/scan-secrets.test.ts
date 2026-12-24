import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isForbiddenTrackedPath, scanEntries, scanRepository, scanText } from './scan-secrets.ts';

/** Build token-shaped fixtures at runtime so the scanner never sees literals in this file. */
const githubToken = 'ghp_' + 'A'.repeat(36);
const genericSecret = 'api_key=' + 'Z'.repeat(40);
const privateKey = '-----BEGIN ' + 'RSA ' + 'PRIVATE KEY-----';

describe('secret scan rules', () => {
  test('detects token shapes with line numbers and redacted previews', () => {
    const text = ['const ok = 1;', '', 'const token = "' + githubToken + '";'].join('\n');
    const findings = scanText('fixture.ts', text);
    const finding = findings.find((item) => item.rule === 'github-token');
    expect(finding).toBeDefined();
    expect(finding!.line).toBe(3);
    expect(finding!.preview).not.toContain(githubToken);
    expect(finding!.preview.startsWith('ghp_')).toBe(true);
    expect(finding!.preview).toContain('chars');
  });

  test('detects private keys and generic secret assignments, but not short fixture keys', () => {
    expect(scanText('fixture.pem', privateKey).some((f) => f.rule === 'private-key-block')).toBe(
      true,
    );
    expect(
      scanText('fixture.ts', genericSecret).some((f) => f.rule === 'generic-secret-assignment'),
    ).toBe(true);
    expect(
      scanText('fixture.ts', "apiKey: 'guard-secret-123'").some(
        (f) => f.rule === 'generic-secret-assignment',
      ),
    ).toBe(false);
    expect(scanEntries([{ path: 'clean.ts', text: 'const x = 1;' }])).toEqual([]);
  });

  test('flags forbidden tracked dotenv paths except .env.example', () => {
    expect(isForbiddenTrackedPath('.env')).toBe(true);
    expect(isForbiddenTrackedPath('config/.env.production')).toBe(true);
    expect(isForbiddenTrackedPath('.env.example')).toBe(false);
    expect(
      scanText('.env', 'TELEGRAM_BOT_TOKEN=placeholder').some((f) => f.rule === 'tracked-dotenv'),
    ).toBe(true);
    expect(scanText('.env.example', 'TELEGRAM_BOT_TOKEN=123456789:REPLACE_WITH_TOKEN').length).toBe(
      0,
    );
  });

  test('staged scan reads the index blob, not a later working-tree edit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'securebot-secret-scan-'));
    try {
      const stagedToken = 'ghp_' + 'B'.repeat(36);
      await writeFile(join(dir, 'fixture.ts'), 'const token = "' + stagedToken + '";\n');
      execFileSync('git', ['init', '-q'], { cwd: dir, windowsHide: true });
      execFileSync('git', ['add', 'fixture.ts'], { cwd: dir, windowsHide: true });
      // Remove the token from the working tree WITHOUT re-staging.
      await writeFile(join(dir, 'fixture.ts'), 'const token = "";\n');

      expect(scanRepository(dir, false).findings.some((f) => f.rule === 'github-token')).toBe(
        false,
      );
      expect(scanRepository(dir, true).findings.some((f) => f.rule === 'github-token')).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
