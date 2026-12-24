import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkGithubPublishToken } from './preflight-publish.ts';

describe('publish preflight token check', () => {
  test('rejects missing, literal, interpolated, and too-short tokens', () => {
    for (const env of [
      {},
      { GITHUB_TOKEN: '' },
      { GITHUB_TOKEN: '$GITHUB_TOKEN' },
      { GITHUB_TOKEN: '${GITHUB_TOKEN}' },
      { GITHUB_TOKEN: 'short' },
      { GITHUB_TOKEN: '   ' },
    ]) {
      const result = checkGithubPublishToken(env, { npmrcPaths: [] });
      expect(result.ok).toBe(false);
      expect(result.message).toContain('write:packages');
    }
  });

  test('accepts a present token without printing it', () => {
    const secret = 'ghp_example_only_not_a_real_token_1234567890';
    const result = checkGithubPublishToken({ GITHUB_TOKEN: secret }, { npmrcPaths: [] });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('GITHUB_TOKEN is present');
    expect(result.message).not.toContain(secret);
  });

  test('accepts NPM_CONFIG_TOKEN as the registry-agnostic publish token', () => {
    const result = checkGithubPublishToken(
      { NPM_CONFIG_TOKEN: 'npm_example_only_not_a_real_token_1234567890' },
      { npmrcPaths: [] },
    );
    expect(result.ok).toBe(true);
    expect(result.message).toContain('NPM_CONFIG_TOKEN is present');
  });

  test('allows an .npmrc credential fallback without reading its contents', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sr-publish-preflight-'));
    try {
      await writeFile(join(root, '.npmrc'), '# dummy marker only\n', 'utf8');
      const result = checkGithubPublishToken(
        { USERPROFILE: root },
        { npmrcPaths: [join(root, '.npmrc')] },
      );
      expect(result.ok).toBe(true);
      expect(result.message).toContain('.npmrc exists');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('allows explicit basic-auth mode for scoped bunfig username/password credentials', () => {
    const result = checkGithubPublishToken({ PUBLISH_AUTH_MODE: 'basic' }, { npmrcPaths: [] });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('PUBLISH_AUTH_MODE=basic');
  });

  test('follows NPM_CONFIG_USERCONFIG when locating the user .npmrc', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sr-userconfig-'));
    try {
      const custom = join(root, 'custom-npmrc');
      await writeFile(custom, '# dummy marker only\n', 'utf8');
      const result = checkGithubPublishToken({ NPM_CONFIG_USERCONFIG: custom }, {});
      expect(result.ok).toBe(true);
      expect(result.message).toContain('.npmrc exists');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
