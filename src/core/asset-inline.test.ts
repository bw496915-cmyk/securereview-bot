import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { renderDomainBadgeImage, rgbChannels } from '../audit/domain-art.ts';
import { sha256Hex } from './artifact-provenance.ts';
import { loadImageInlineDataUri } from './asset-inline.ts';

const dir = mkdtempSync(join(tmpdir(), 'asset-inline-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('runtime ?inline image suffix loader (no bundler)', () => {
  test('loads real .webp and .png files as base64 data URIs matching source bytes exactly', async () => {
    for (const fmt of ['webp', 'png'] as const) {
      const badge = await renderDomainBadgeImage('gslive', { format: fmt, size: 64 });
      expect(badge).not.toBeNull();
      const p = join(dir, `badge.${fmt}`);
      writeFileSync(p, badge!.bytes);
      const uri = await loadImageInlineDataUri(p, fmt === 'webp' ? 'image/webp' : 'image/png');
      const b64 = uri.slice(`data:image/${fmt};base64,`.length);
      expect(sha256Hex(Buffer.from(b64, 'base64'))).toBe(sha256Hex(badge!.bytes));
    }
  });

  test('fails loudly on missing files, unsupported extensions, and unexpected MIME', async () => {
    await expect(loadImageInlineDataUri(join(dir, 'missing.webp'))).rejects.toThrow(
      'File not found',
    );
    const jsonPath = join(dir, 'x.json');
    writeFileSync(jsonPath, '{}');
    await expect(loadImageInlineDataUri(jsonPath)).rejects.toThrow(
      'Unsupported ?inline image extension',
    );
    const webpPath = join(dir, 'mismatch.webp');
    const badge = await renderDomainBadgeImage('gslive', { format: 'webp', size: 64 });
    writeFileSync(webpPath, badge!.bytes);
    await expect(loadImageInlineDataUri(webpPath, 'image/png')).rejects.toThrow('MIME mismatch');
  });
});

describe('Bun.color CSS keywords / system colors return null (strict fail-loud palette checks)', () => {
  test('currentColor, system colors, and light-dark() return null on hex and {rgb} and rgbChannels throws', () => {
    for (const kw of ['currentColor', 'ButtonText', 'CanvasText', 'light-dark(#000, #fff)']) {
      expect(Bun.color(kw, 'hex')).toBeNull();
      expect(Bun.color(kw, '{rgb}')).toBeNull();
      expect(() => rgbChannels(kw)).toThrow('Bun.color returned null');
    }
  });
});
