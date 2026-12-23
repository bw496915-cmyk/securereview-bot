import { describe, expect, test } from 'bun:test';

import { buildBrandAvatarForm, publishBrandAvatar } from './publish-brand-avatar.ts';

describe('publishBrandAvatar multipart form & dry-run', () => {
  test('builds InputProfilePhoto attach reference with PNG blob', () => {
    const png = new Uint8Array(4096).fill(1);
    const form = buildBrandAvatarForm(png);
    const photo = form.get('photo');
    expect(typeof photo).toBe('string');
    const parsed = JSON.parse(photo as string) as { type: string; photo: string };
    expect(parsed.type).toBe('static');
    expect(parsed.photo).toBe('attach://icon');
    const icon = form.get('icon');
    expect(icon instanceof Blob).toBe(true);
    expect((icon as Blob).size).toBe(4096);
  });

  test('dry run writes local PNG and skips Telegram upload', async () => {
    const res = await publishBrandAvatar({ dryRun: true });
    expect(res.ok).toBe(true);
    expect(res.dryRun).toBe(true);
    expect(Bun.file(res.localPath).size).toBeGreaterThan(1000);
  });
});
