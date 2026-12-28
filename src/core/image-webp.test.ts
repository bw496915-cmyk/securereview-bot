import { describe, expect, test } from 'bun:test';

import { renderAppIconImage } from '../audit/domain-art.ts';
import {
  buildPinnedFetchRequest,
  DEFAULT_MAX_IMAGE_PIXELS,
  DEFAULT_PROXY_MAX_PIXELS,
  fetchImageAsWebp,
  fetchImageWebpProxyResponse,
  validateRemoteImageUrl,
} from './image-webp.ts';
import { isPrivateOrSpecialIpAddress } from './server-address.ts';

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

  test('returns 200 with explicit Content-Type image/webp, nosniff, and max-age=3600', async () => {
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

describe('SSRF defense-in-depth: allowedHosts allowlist and DNS resolved-IP pre-check', () => {
  test('isPrivateOrSpecialIpAddress covers exact CIDR boundaries and IPv4-mapped IPv6', () => {
    for (const priv of [
      '127.0.0.1',
      '127.99.1.2',
      '10.255.255.255',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.0.1',
      '100.64.0.1',
      '100.127.255.255',
      '0.1.2.3',
      '0.0.0.0',
      '0.255.255.255',
      '192.168.255.255',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      '0:0:0:0:0:ffff:127.0.0.1',
      'fd12:3456::1',
      'fc00::1',
      'fe80::1',
      'fe90::1',
      'febf::1',
      'fec0::1',
    ])
      expect(isPrivateOrSpecialIpAddress(priv)).toBe(true);

    for (const pub of [
      '8.8.8.8',
      '93.184.216.34',
      '172.32.0.1',
      '172.15.255.255',
      '100.128.0.1',
      '192.169.0.1',
      '::ffff:8.8.8.8',
      '203.0.113.5',
      '198.51.100.7',
      '169.253.0.1',
      '2001:4860:4860::8888',
    ])
      expect(isPrivateOrSpecialIpAddress(pub)).toBe(false);
  });

  test('allowedHosts enforces exact/parent-domain suffix matching and blocks lookalike domains pre-fetch', async () => {
    const icon = (await renderAppIconImage({ format: 'png', size: 64 })).bytes;
    const mock = mockFetchReturning(icon);
    // Allowed exact + subdomain of example.com
    const ok = await fetchImageWebpProxyResponse('https://cdn.example.com/a.png', {
      allowedHosts: ['example.com'],
      fetchImpl: mock.fn,
    });
    expect(ok.status).toBe(200);
    expect(mock.calls).toHaveLength(1);

    for (const badHost of ['notexample.com', 'evil.example.com.attacker.io', 'other.org']) {
      const res = await fetchImageWebpProxyResponse('https://' + badHost + '/a.png', {
        allowedHosts: ['example.com'],
        fetchImpl: mock.fn,
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('allowedHosts');
    }
    // Empty allowlist denies everything
    expect(
      (
        await fetchImageWebpProxyResponse('https://example.com/a.png', {
          allowedHosts: [],
          fetchImpl: mock.fn,
        })
      ).status,
    ).toBe(400);
    expect(mock.calls).toHaveLength(1); // still only the one allowed fetch above

    // Also enforced on fetchImageAsWebp
    await expect(
      fetchImageAsWebp('https://other.org/x.png', {
        allowedHosts: ['example.com'],
        fetchImpl: mock.fn,
      }),
    ).rejects.toThrow('allowedHosts');
  });

  test('DNS resolved-IP pre-check rejects domains resolving to private IPs (even mixed with public) before fetch', async () => {
    const icon = (await renderAppIconImage({ format: 'png', size: 64 })).bytes;
    const mock = mockFetchReturning(icon);

    const rebinding = await fetchImageWebpProxyResponse('https://evil.example.com/img.png', {
      fetchImpl: mock.fn,
      resolveAddresses: () => Promise.resolve(['93.184.216.34', '127.0.0.1']), // mixed round-robin -> blocked by ANY private IP
    });
    expect(rebinding.status).toBe(400);
    expect(await rebinding.text()).toContain('127.0.0.1');
    expect(mock.calls).toHaveLength(0);

    // Metadata IP via IPv4-mapped IPv6 from resolver
    const metaRebind = await fetchImageWebpProxyResponse('https://meta.example.com/img.png', {
      fetchImpl: mock.fn,
      resolveAddresses: () => Promise.resolve(['::ffff:169.254.169.254']),
    });
    expect(metaRebind.status).toBe(400);
    expect(mock.calls).toHaveLength(0);

    // Public resolution passes through to fetch
    const cleanDns = await fetchImageWebpProxyResponse('https://cdn.example.com/img.png', {
      fetchImpl: mock.fn,
      resolveAddresses: () => Promise.resolve(['93.184.216.34']),
    });
    expect(cleanDns.status).toBe(200);
    expect(mock.calls).toHaveLength(1);

    // DNS failure fails loudly with cause preserved (fetchImageAsWebp path)
    const boom = new Error('ENOTFOUND synthetic');
    try {
      await fetchImageAsWebp('https://nx.example.com/x.png', {
        fetchImpl: mock.fn,
        resolveAddresses: () => Promise.reject(boom),
      });
      throw new Error('expected rejection');
    } catch (e) {
      expect(e).toBeInstanceOf(Error);
      expect((e as Error).cause).toBe(boom);
    }
  });

  test('pins the validated IP on the outbound request and preserves Host + TLS SNI (DNS rebinding / TOCTOU)', async () => {
    const icon = (await renderAppIconImage({ format: 'png', size: 64 })).bytes;
    const mock = mockFetchReturning(icon);
    let lookups = 0;
    const res = await fetchImageWebpProxyResponse('https://cdn.example.com:8443/icon.png', {
      fetchImpl: mock.fn,
      resolveAddresses: () => {
        lookups += 1;
        // A hostile 0s-TTL resolver would return loopback on the second lookup;
        // the pinned request must never perform that second lookup.
        return Promise.resolve(lookups === 1 ? ['93.184.216.34'] : ['127.0.0.1']);
      },
    });
    expect(res.status).toBe(200);
    expect(lookups).toBe(1);
    expect(mock.calls).toHaveLength(1);
    const calledUrl = new URL(String(mock.calls[0]?.url));
    expect(calledUrl.hostname).toBe('93.184.216.34');
    expect(calledUrl.port).toBe('8443');
    const init = mock.calls[0]?.init as RequestInit & {
      tls?: { serverName?: string };
      proxy?: false;
    };
    expect((init.headers as Record<string, string>).Host).toBe('cdn.example.com:8443');
    expect(init.tls?.serverName).toBe('cdn.example.com');
    expect(init.proxy).toBe(false);
    expect(init.redirect).toBe('error');
  });

  test('blocks trailing-dot metadata/localhost, obfuscated IPv4, Teredo/NAT64-local/benchmarking, and disables proxy on pinned HTTP', () => {
    for (const blockedUrl of [
      'https://localhost./a.png',
      'https://metadata.google.internal./computeMetadata/v1/',
      'https://metadata.goog/computeMetadata/v1/',
      'https://printer.local./a.png',
      'https://nas.home.arpa/a.png',
      'https://[fd00:ec2::254]/latest/meta-data/',
      'https://[2001:0:4136:e378:8000:63bf:5601:5601]/imds',
      'https://[64:ff9b:1::10.0.0.1]/a.png',
      'https://[::ffff:0:127.0.0.1]/a.png',
      'https://198.18.0.1/bench.png',
      'https://0177.0.0.1/a.png',
      'https://2852039166/latest/meta-data/',
    ]) {
      expect(() => validateRemoteImageUrl(blockedUrl)).toThrow('blocked');
    }

    for (const specialIp of [
      '0177.0.0.1',
      '0x7f000001',
      '2852039166',
      '198.18.0.1',
      '192.0.0.1',
      '192.88.99.1',
      'fd00:ec2::254',
      '2001:0:4136:e378:8000:63bf:5601:5601',
      '64:ff9b:1::10.0.0.1',
      '::ffff:0:127.0.0.1',
      '2001:2::1',
      '100::1',
      'fe80::1%eth0',
    ]) {
      expect(isPrivateOrSpecialIpAddress(specialIp)).toBe(true);
    }

    // Pinned HTTP request must also set proxy: false so HTTP_PROXY cannot hijack pinned fetches.
    const pinnedHttp = buildPinnedFetchRequest(
      new URL('http://cdn.example.com/icon.png'),
      { address: '93.184.216.34', family: 4, hostname: 'cdn.example.com' },
      {},
    );
    expect(pinnedHttp.url).toBe('http://93.184.216.34/icon.png');
    expect(pinnedHttp.headers.Host).toBe('cdn.example.com');
    expect(pinnedHttp.proxy).toBe(false);
    expect(pinnedHttp.tls).toBeUndefined();
  });
});
