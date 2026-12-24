import { describe, expect, test } from 'bun:test';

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
      const result = checkGithubPublishToken(env);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('write:packages');
    }
  });

  test('accepts a present token without printing it', () => {
    const secret = 'ghp_example_only_not_a_real_token_1234567890';
    const result = checkGithubPublishToken({ GITHUB_TOKEN: secret });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('GITHUB_TOKEN is present');
    expect(result.message).not.toContain(secret);
  });
});
