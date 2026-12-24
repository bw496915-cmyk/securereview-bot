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
    const fakeToken = ['ghp', 'example', 'only', 'not', 'a', 'real', 'token', '1234567890'].join(
      '_',
    );
    const result = checkGithubPublishToken({ GITHUB_TOKEN: fakeToken }, { npmrcPaths: [] });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('GITHUB_TOKEN is present');
    expect(result.message).not.toContain(fakeToken);
  });

  test('accepts NPM_CONFIG_TOKEN as the registry-agnostic publish token', () => {
    const fakeNpmToken = ['npm', 'example', 'only', 'not', 'a', 'real', 'token', '1234567890'].join(
      '_',
    );
    const result = checkGithubPublishToken({ NPM_CONFIG_TOKEN: fakeNpmToken }, { npmrcPaths: [] });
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
