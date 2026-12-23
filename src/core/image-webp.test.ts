import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_MAX_IMAGE_PIXELS,
  DEFAULT_PROXY_MAX_PIXELS,
  fetchImageAsWebp,
  fetchImageWebpProxyResponse,
  validateRemoteImageUrl,
} from './image-webp.ts';
import { renderAppIconImage } from '../audit/domain-art.ts';

function mockFetchReturning(body: Uint8Array, status = 200, headers: Record<string, string> = {}) {
  const calls: Array<{ url: unknown; init?: RequestInit }> = [];
  const fn = ((input: unknown, init?: RequestInit) => {
    calls.push({ url: input, init });
    return Promise.resolve(new Response(Buffer.from(body), { status, headers }));
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('fetchImageAsWebp (Bun.Image fetch -> Uint8Array -> webp)', () => {
  test('validateRemoteImageUrl enforces https default, rejects credentials/private/loopback/metadata hosts', () => {
    expect(validateRemoteImageUrl('https://cdn.example.com/logo.png')).toBe(
      'https://cdn.example.com/logo.png',
    );
    expect(validateRemoteImageUrl('http://cdn.example.com/a.png', true)).toBe(
      'http://cdn.example.com/a.png',
    );
    expect(validateRemoteImageUrl('http://127.0.0.1:8787/brand/icon.png', true, true)).toBe(
      'http://127.0.0.1:8787/brand/icon.png',
    );
    for (const bad of [
      'http://cdn.example.com/a.png', // plain http default rejected
      'ftp://cdn.example.com/a.png',
      'https://user:pass@cdn.example.com/a.png',
      'http://127.0.0.1/x.png',
      'http://localhost/x.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/a.png',
      'http://10.0.0.4/a.png',
      'http://172.20.1.2/a.png',
      'https://[::1]/a.png',
      'https://printer.local/a.png',
      'not a url',
    ]) {
      expect(() => validateRemoteImageUrl(bad)).toThrow();
    }
    // Private host also blocked even over HTTPS unless explicitly opted in
    expect(() => validateRemoteImageUrl('https://10.1.2.3/a.png')).toThrow('blocked');
  });

  test('fetchImageAsWebp transcodes fetched bytes to verified WebP via Bun.Image with redirect:error & timeout signal', async () => {
    expect(DEFAULT_MAX_IMAGE_PIXELS).toBe(4096 * 4096);
    const icon = (await renderAppIconImage({ format: 'png', size: 256 })).bytes;
    const mock = mockFetchReturning(icon, 200, { 'content-type': 'image/png' });
    const r = await fetchImageAsWebp('https://cdn.example.com/icon.png', {
      width: 64,
      height: 64,
      fetchImpl: mock.fn,
    });
    expect(r.contentType).toBe('image/webp');
    expect(r.width).toBe(64);
    expect(r.height).toBe(64);
    expect(r.webpBytes).toBe(r.webp.byteLength);
    expect(Buffer.from(r.webp).subarray(0, 4).toString()).toBe('RIFF');
    expect(Buffer.from(r.webp).subarray(8, 12).toString()).toBe('WEBP');
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]?.init?.redirect).toBe('error');
    expect(mock.calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);

    // Unresized default path uses exact new Bun.Image(bytes).webp().bytes() behavior
    const r2 = await fetchImageAsWebp('https://cdn.example.com/icon.png', { fetchImpl: mock.fn });
    expect(r2.width).toBe(256);
    expect(r2.height).toBe(256);
  });

  test('rejects private hosts before invoking fetch and fails loudly on HTTP errors or size/pixel caps', async () => {
    const icon = (await renderAppIconImage({ format: 'png', size: 128 })).bytes;
    const mock = mockFetchReturning(icon);
    await expect(
      fetchImageAsWebp('http://169.254.169.254/iam', { allowHttp: true, fetchImpl: mock.fn }),
    ).rejects.toThrow('blocked');
    expect(mock.calls).toHaveLength(0); // never fetched blocked host

    await expect(
      fetchImageAsWebp('https://cdn.example.com/a.png', {
        fetchImpl: mockFetchReturning(icon, 502).fn,
      }),
    ).rejects.toThrow('HTTP 502');

    // Content-Length pre-check
    await expect(
      fetchImageAsWebp('https://cdn.example.com/a.png', {
        maxBytes: 500,
        fetchImpl: mockFetchReturning(icon, 200, { 'content-length': '99999' }).fn,
      }),
    ).rejects.toThrow('exceeds maxBytes');

    // Post-buffer cap (chunked responses without content-length)
    await expect(
      fetchImageAsWebp('https://cdn.example.com/a.png', {
        maxBytes: 500,
        fetchImpl: mockFetchReturning(icon).fn,
      }),
    ).rejects.toThrow('exceeds maxBytes');

    // Bun.Image maxPixels decompression-bomb guard (128x128 = 16384 px > 1000)
    await expect(
      fetchImageAsWebp('https://cdn.example.com/big.png', {
        maxPixels: 1000,
        fetchImpl: mockFetchReturning(icon).fn,
      }),
    ).rejects.toThrow('maxPixels');

    // Non-image payload fails loudly from Bun.Image decoder
    await expect(
      fetchImageAsWebp('https://cdn.example.com/not-img.png', {
        fetchImpl: mockFetchReturning(new TextEncoder().encode('plain text, not image')).fn,
      }),
    ).rejects.toThrow();
  });
});

describe('fetchImageWebpProxyResponse (Bun.Image .blob() proxy Response)', () => {
  test('defaults constants match snippet bounds', () => {
    expect(DEFAULT_PROXY_MAX_PIXELS).toBe(2048 * 2048);
  });

  test('returns 200 with Content-Type inherited from webpBlob.type, nosniff, and max-age=3600', async () => {
    const icon = (await renderAppIconImage({ format: 'png', size: 256 })).bytes;
    const mock = mockFetchReturning(icon, 200, { 'content-type': 'image/png' });
    const res = await fetchImageWebpProxyResponse('https://cdn.example.com/i.png', {
      fetchImpl: mock.fn,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
    const outBytes = new Uint8Array(await res.arrayBuffer());
    const meta = await new Bun.Image(outBytes).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(256);
    expect(mock.calls[0]?.init?.redirect).toBe('error');
  });

  test('upstream non-OK returns 502 and cancels upstream body stream', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('upstream body'));
      },
      cancel() {
        cancelled = true;
      },
    });
    const mock = mockFetchReturning(new Uint8Array(), 404);
    const customFetch = ((input: unknown, init?: RequestInit) => {
      mock.calls.push({ url: input, init });
      return Promise.resolve(new Response(stream, { status: 404 }));
    }) as unknown as typeof fetch;
    const res = await fetchImageWebpProxyResponse('https://cdn.example.com/missing.png', {
      fetchImpl: customFetch,
    });
    expect(res.status).toBe(502);
    expect(await res.text()).toBe('Upstream error: 404');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(cancelled).toBe(true);
  });

  test('guards return clean 400 / 413 / 422 responses instead of unhandled throws', async () => {
    const icon = (await renderAppIconImage({ format: 'png', size: 256 })).bytes;
    const zeroFetch = mockFetchReturning(icon);
    const blocked = await fetchImageWebpProxyResponse('http://127.0.0.1:8787/internal', {
      allowHttp: true,
      fetchImpl: zeroFetch.fn,
    });
    expect(blocked.status).toBe(400);
    expect(zeroFetch.calls).toHaveLength(0);

    const tooLong = await fetchImageWebpProxyResponse('https://cdn.example.com/big.png', {
      maxBytes: 100,
      fetchImpl: mockFetchReturning(icon, 200, { 'content-length': '5000' }).fn,
    });
    expect(tooLong.status).toBe(413);

    const tooPixels = await fetchImageWebpProxyResponse('https://cdn.example.com/big.png', {
      maxPixels: 1000,
      fetchImpl: mockFetchReturning(icon).fn,
    });
    expect(tooPixels.status).toBe(422);

    const garbage = await fetchImageWebpProxyResponse('https://cdn.example.com/garbage.png', {
      fetchImpl: mockFetchReturning(new TextEncoder().encode('not an image')).fn,
    });
    expect(garbage.status).toBe(422);
  });
});
