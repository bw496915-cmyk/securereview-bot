import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildRangeBlobResponse,
  hasBlobMagic,
  ifRangeAllowsPartial,
  isBinaryBlob,
  parseSingleByteRange,
  readBlobHead,
  readBlobSliceArrayBuffer,
  readBlobSliceBytes,
  readBlobTail,
  readBoundedRequestArrayBuffer,
  readBoundedRequestBlob,
  readBoundedRequestBytes,
  readBoundedRequestJson,
  readBoundedRequestText,
  sliceBlob,
  sliceBlobRange,
  toStandaloneArrayBuffer,
} from './http-blob.ts';

describe('http-blob canonical Blob, BunFile.slice, Range, and bounded Request helpers', () => {
  test('parseSingleByteRange handles closed, open, suffix, clamped, 0-byte, and invalid ranges', () => {
    expect(parseSingleByteRange('bytes=0-14', 100)).toEqual({ start: 0, end: 14 });
    expect(parseSingleByteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseSingleByteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseSingleByteRange('bytes=-999', 100)).toEqual({ start: 0, end: 99 });
    expect(parseSingleByteRange('bytes=0-999', 100)).toEqual({ start: 0, end: 99 });
    expect(parseSingleByteRange('bytes=0-0', 0)).toBe('invalid');
    expect(parseSingleByteRange('bytes=0-', 0)).toBe('invalid');
    expect(parseSingleByteRange('bytes=-5', 0)).toBe('invalid');
    expect(parseSingleByteRange('bytes=10-5', 100)).toBe('invalid');
    expect(parseSingleByteRange('bytes=0-1, 2-3', 100)).toBe('invalid');
    expect(parseSingleByteRange('bytes=-', 100)).toBe('invalid');
    expect(parseSingleByteRange('bytes=-0', 100)).toBe('invalid');
    expect(parseSingleByteRange('items=0-1', 100)).toBe('invalid');
    expect(parseSingleByteRange('bytes=100-', 100)).toBe('invalid');
  });

  test('ifRangeAllowsPartial enforces strong ETags and exact Last-Modified HTTP-dates', () => {
    const etag = '"abc123"';
    const lastMod = new Date(Date.UTC(2026, 11, 27, 12, 0, 0)).toUTCString();
    expect(ifRangeAllowsPartial(etag, etag, lastMod)).toBe(true);
    expect(ifRangeAllowsPartial(`W/${etag}`, etag, lastMod)).toBe(false);
    expect(ifRangeAllowsPartial('"other"', etag, lastMod)).toBe(false);
    expect(ifRangeAllowsPartial('', etag, lastMod)).toBe(false);
    expect(ifRangeAllowsPartial(lastMod, etag, lastMod)).toBe(true);
    expect(
      ifRangeAllowsPartial(new Date(Date.UTC(2026, 11, 26)).toUTCString(), etag, lastMod),
    ).toBe(false);
    expect(ifRangeAllowsPartial(lastMod, etag)).toBe(false);
  });

  test('slice, head, tail, magic, and binary sniffing work identically on Blob and Bun.file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'http-blob-test-'));
    try {
      const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x61, 0x62, 0x63, 0x00, 0x78, 0x79]);
      const memBlob = new Blob([toStandaloneArrayBuffer(payload)], { type: 'application/zip' });
      const filePath = join(dir, 'sample.zip');
      await Bun.write(filePath, payload);
      const diskFile = Bun.file(filePath);

      // Subarray view copies to a standalone ArrayBuffer; full view is zero-copy.
      const fullAb = toStandaloneArrayBuffer(payload);
      expect(fullAb).toBe(payload.buffer);
      const subView = payload.subarray(2, 6);
      const subAb = toStandaloneArrayBuffer(subView);
      expect(subAb.byteLength).toBe(4);
      expect(new Uint8Array(subAb)).toEqual(new Uint8Array([0x03, 0x04, 0x61, 0x62]));

      for (const source of [memBlob, diskFile] as const) {
        const sliced = sliceBlob(source, 4, 7, 'text/plain');
        expect(sliced.size).toBe(3);
        expect(sliced.type).toContain('text/plain');
        expect(await sliced.text()).toBe('abc');

        const rangeBlob = sliceBlobRange(source, { start: 4, end: 6 });
        expect(rangeBlob.size).toBe(3);
        expect(await rangeBlob.text()).toBe('abc');

        expect(await readBlobSliceBytes(source, 0, 0)).toEqual(new Uint8Array(0));
        expect(await readBlobSliceBytes(source, 0, 999)).toEqual(payload);
        expect(new Uint8Array(await readBlobSliceArrayBuffer(source, 2, 5))).toEqual(
          new Uint8Array([0x03, 0x04, 0x61]),
        );

        expect(await readBlobHead(source, 4)).toEqual(new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
        expect(await readBlobHead(source, 0)).toEqual(new Uint8Array(0));
        expect(await readBlobTail(source, 2)).toEqual(new Uint8Array([0x78, 0x79]));
        expect(await readBlobTail(source, 0)).toEqual(new Uint8Array(0));
        expect(await hasBlobMagic(source, [0x50, 0x4b, 0x03, 0x04])).toBe(true);
        expect(await hasBlobMagic(source, [0x1f, 0x8b])).toBe(false);
        expect(await hasBlobMagic(source, [])).toBe(true);
        expect(await isBinaryBlob(source)).toBe(true);
        expect(await isBinaryBlob(source, 4)).toBe(false);
      }

      const emptyBlob = new Blob([]);
      expect(await readBlobTail(emptyBlob, 4)).toEqual(new Uint8Array(0));
      expect(await hasBlobMagic(emptyBlob, [0x50])).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('bounded Request readers enforce Content-Length and mid-stream byte caps across Bytes/ArrayBuffer/Blob/Text/JSON', async () => {
    await expect(readBoundedRequestBytes(new Request('http://x.test'), -1)).rejects.toThrow(
      RangeError,
    );

    // Empty body
    expect(await readBoundedRequestBytes(new Request('http://x.test'), 16)).toEqual(
      new Uint8Array(0),
    );
    expect(
      await readBoundedRequestJson(new Request('http://x.test', { method: 'POST' }), 16),
    ).toEqual({
      ok: false,
      reason: 'empty',
      status: 400,
      error: 'Empty JSON body',
    });

    // Sliced Blob body -> ArrayBuffer / Blob / Text
    const baseBlob = new Blob(['__hello-world__'], { type: 'text/plain' });
    const reqFromSlice = new Request('http://x.test', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: baseBlob.slice(2, 13),
    });
    const outAb = await readBoundedRequestArrayBuffer(reqFromSlice, 32);
    expect(outAb).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(outAb!)).toBe('hello-world');

    const reqBlob = new Request('http://x.test', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: '0123456789',
    });
    const slicedReqBlob = await readBoundedRequestBlob(reqBlob, 32, { start: 2, end: 6 });
    expect(slicedReqBlob).not.toBeNull();
    expect(slicedReqBlob?.type).toBe('application/octet-stream');
    expect(await slicedReqBlob?.text()).toBe('2345');

    // Multi-chunk stream merged accurately
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('ab'));
        controller.enqueue(new TextEncoder().encode('cd'));
        controller.enqueue(new TextEncoder().encode('ef'));
        controller.close();
      },
    });
    expect(
      await readBoundedRequestText(
        new Request('http://x.test', { method: 'POST', body: stream }),
        6,
      ),
    ).toBe('abcdef');

    // Over-limit Content-Length fast reject
    const fastReject = new Request('http://x.test', {
      method: 'POST',
      headers: { 'content-length': '100' },
      body: 'tiny',
    });
    expect(await readBoundedRequestText(fastReject, 10)).toBeNull();

    // Under-reported Content-Length rejected mid-stream
    let cancelled = false;
    const lyingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(8));
      },
      cancel() {
        cancelled = true;
      },
    });
    const liedReq = new Request('http://x.test', {
      method: 'POST',
      headers: { 'content-length': '4' },
      body: lyingStream,
    });
    const jsonTooLarge = await readBoundedRequestJson(liedReq, 10);
    expect(jsonTooLarge).toEqual({
      ok: false,
      reason: 'too_large',
      status: 413,
      error: 'Payload Too Large (max 10 bytes)',
    });
    expect(cancelled).toBe(true);

    // Valid & invalid JSON
    expect(
      await readBoundedRequestJson<{ ok: boolean }>(
        new Request('http://x.test', { method: 'POST', body: '{"ok":true}' }),
        64,
      ),
    ).toEqual({ ok: true, value: { ok: true } });
    expect(
      await readBoundedRequestJson(
        new Request('http://x.test', { method: 'POST', body: '{bad' }),
        64,
      ),
    ).toEqual({
      ok: false,
      reason: 'invalid_json',
      status: 400,
      error: 'Invalid JSON body',
    });
  });

  test('buildRangeBlobResponse handles 200, gzipBlob, 206, 416, 0-byte 416, HEAD, and If-Range on Blob and Bun.file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'http-range-resp-'));
    try {
      const text = '0123456789abcdef';
      const memBlob = new Blob([text], { type: 'text/plain; charset=utf-8' });
      const gzipBlob = new Blob([toStandaloneArrayBuffer(Bun.gzipSync(text))], {
        type: 'text/plain; charset=utf-8',
      });
      const filePath = join(dir, 'data.txt');
      await Bun.write(filePath, text);
      const diskFile = Bun.file(filePath);
      const etag = '"doc-v1"';
      const lastModified = new Date(Date.UTC(2026, 11, 27, 0, 0, 0)).toUTCString();

      for (const source of [memBlob, diskFile] as const) {
        const totalSize = source.size;

        const full = buildRangeBlobResponse(new Request('http://x.test/data.txt'), source, {
          contentType: 'text/plain; charset=utf-8',
          etag,
          lastModified,
          gzipBlob,
        });
        expect(full.status).toBe(200);
        expect(full.headers.get('accept-ranges')).toBe('bytes');
        expect(full.headers.get('content-length')).toBe(String(totalSize));
        expect(await full.text()).toBe(text);

        const gz = buildRangeBlobResponse(
          new Request('http://x.test/data.txt', { headers: { 'accept-encoding': 'gzip' } }),
          source,
          { contentType: 'text/plain; charset=utf-8', gzipBlob },
        );
        expect(gz.status).toBe(200);
        expect(gz.headers.get('content-encoding')).toBe('gzip');
        expect(
          new TextDecoder().decode(Bun.gunzipSync(toStandaloneArrayBuffer(await gz.bytes()))),
        ).toBe(text);

        const partial = buildRangeBlobResponse(
          new Request('http://x.test/data.txt', {
            headers: { range: 'bytes=2-5', 'if-range': etag },
          }),
          source,
          { contentType: 'text/plain; charset=utf-8', etag, lastModified },
        );
        expect(partial.status).toBe(206);
        expect(partial.headers.get('content-range')).toBe(`bytes 2-5/${totalSize}`);
        expect(partial.headers.get('content-length')).toBe('4');
        expect(await partial.text()).toBe('2345');

        const datePartial = buildRangeBlobResponse(
          new Request('http://x.test/data.txt', {
            headers: { range: 'bytes=0-3', 'if-range': lastModified },
          }),
          source,
          { contentType: 'text/plain; charset=utf-8', etag, lastModified },
        );
        expect(datePartial.status).toBe(206);
        expect(await datePartial.text()).toBe('0123');

        for (const badIfRange of [`W/${etag}`, '"stale"']) {
          const fallback = buildRangeBlobResponse(
            new Request('http://x.test/data.txt', {
              headers: { range: 'bytes=2-5', 'if-range': badIfRange },
            }),
            source,
            { contentType: 'text/plain; charset=utf-8', etag, lastModified },
          );
          expect(fallback.status).toBe(200);
          expect(await fallback.text()).toBe(text);
        }

        const headPartial = buildRangeBlobResponse(
          new Request('http://x.test/data.txt', {
            method: 'HEAD',
            headers: { range: 'bytes=0-3' },
          }),
          source,
          { contentType: 'text/plain; charset=utf-8' },
        );
        expect(headPartial.status).toBe(206);
        expect(headPartial.headers.get('content-length')).toBe('4');
        expect((await headPartial.arrayBuffer()).byteLength).toBe(0);

        const oob = buildRangeBlobResponse(
          new Request('http://x.test/data.txt', { headers: { range: 'bytes=999-' } }),
          source,
          { contentType: 'text/plain; charset=utf-8' },
        );
        expect(oob.status).toBe(416);
        expect(oob.headers.get('content-range')).toBe(`bytes */${totalSize}`);
      }

      const empty416 = buildRangeBlobResponse(
        new Request('http://x.test/empty', { headers: { range: 'bytes=0-0' } }),
        new Blob([]),
      );
      expect(empty416.status).toBe(416);
      expect(empty416.headers.get('content-range')).toBe('bytes */0');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
