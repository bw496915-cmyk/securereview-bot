import { describe, expect, test } from 'bun:test';

import {
  assertBindHostAllowed,
  buildServerAddress,
  buildServerUrl,
  buildServerUrlPattern,
  buildWebSocketUrl,
  formatUrlHostname,
  isIpLiteralHostname,
  isLoopbackHostname,
  isLoopbackIpAddress,
  normalizeAllowedOrigin,
  normalizeHostname,
  parsePort,
  parseServerAddress,
  resolveBunServePort,
  resolvePort,
  resolveServerBindConfig,
  serverAddressFromBunServer,
  toAsciiHostname,
  toNodeHttpOptions,
  toUnicodeHostname,
} from './server-address.ts';

describe('server-address canonical protocol, hostname, port, and bind helpers', () => {
  test('normalizes hostnames, brackets IPv6, and rejects embedded ports or invalid chars', () => {
    expect(normalizeHostname('  127.0.0.1  ')).toBe('127.0.0.1');
    expect(normalizeHostname('[::1]')).toBe('::1');
    expect(normalizeHostname('ACCT.R2.CloudflareStorage.COM')).toBe(
      'acct.r2.cloudflarestorage.com',
    );
    expect(formatUrlHostname('::1')).toBe('[::1]');
    expect(formatUrlHostname('127.0.0.1')).toBe('127.0.0.1');
    expect(isIpLiteralHostname('127.0.0.1')).toBe(true);
    expect(isIpLiteralHostname('[::1]')).toBe(true);
    expect(isIpLiteralHostname('localhost')).toBe(false);

    expect(() => normalizeHostname('')).toThrow(TypeError);
    expect(() => normalizeHostname('127.0.0.1:8787')).toThrow(/port/i);
    expect(() => normalizeHostname('host/path')).toThrow(TypeError);
    expect(() => normalizeHostname('[::1')).toThrow(TypeError);
  });

  test('separates pure IP loopback checks from hostname loopback checks', () => {
    expect(isLoopbackIpAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackIpAddress('127.255.0.5')).toBe(true);
    expect(isLoopbackIpAddress('::1')).toBe(true);
    expect(isLoopbackIpAddress('[::1]')).toBe(true);
    expect(isLoopbackIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackIpAddress('::ffff:7f00:1')).toBe(true);
    expect(isLoopbackIpAddress('localhost')).toBe(false);
    expect(isLoopbackIpAddress('127.999.0.1')).toBe(false);
    expect(isLoopbackIpAddress('0.0.0.0')).toBe(false);

    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('LOCALHOST.')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('0.0.0.0')).toBe(false);
    expect(isLoopbackHostname('192.168.1.10')).toBe(false);
  });

  test('parses ports strictly and honors Bun.serve port precedence', () => {
    expect(parsePort('8787')).toBe(8787);
    expect(parsePort('0')).toBeNull();
    expect(parsePort('0', { allowZero: true })).toBe(0);
    expect(parsePort('65536')).toBeNull();
    expect(parsePort('8787abc')).toBeNull();
    expect(parsePort('  ')).toBeNull();
    expect(resolvePort('9001', 8787)).toBe(9001);
    expect(resolvePort(0, 8787)).toBe(8787);

    expect(resolveBunServePort(undefined, {})).toBe(3000);
    expect(resolveBunServePort(undefined, { BUN_PORT: '4001', PORT: '4002' })).toBe(4001);
    expect(resolveBunServePort(undefined, { PORT: '4002', NODE_PORT: '4003' })).toBe(4002);
    expect(resolveBunServePort(undefined, { NODE_PORT: '4003' })).toBe(4003);
    expect(resolveBunServePort(0, { BUN_PORT: '4001' })).toBe(0);
  });

  test('builds, parses, and combines ServerAddress properties cleanly for IPv4, IPv6, and default ports', () => {
    const v4 = buildServerAddress({ protocol: 'http', hostname: '127.0.0.1', port: 8787 });
    expect(v4).toEqual({
      protocol: 'http',
      urlProtocol: 'http:',
      wsProtocol: 'ws',
      isSecure: false,
      hostname: '127.0.0.1',
      urlHostname: '127.0.0.1',
      port: 8787,
      explicitPort: 8787,
      host: '127.0.0.1:8787',
      origin: 'http://127.0.0.1:8787',
      isLoopback: true,
      isIpLiteral: true,
      isIpv6: false,
    });

    const v6 = buildServerAddress({ protocol: 'https', hostname: '::1', port: 8443 });
    expect(v6).toEqual({
      protocol: 'https',
      urlProtocol: 'https:',
      wsProtocol: 'wss',
      isSecure: true,
      hostname: '::1',
      urlHostname: '[::1]',
      port: 8443,
      explicitPort: 8443,
      host: '[::1]:8443',
      origin: 'https://[::1]:8443',
      isLoopback: true,
      isIpLiteral: true,
      isIpv6: true,
    });

    const defaultHttps = parseServerAddress('https://acct.r2.cloudflarestorage.com:443/b/k');
    expect(defaultHttps).toEqual({
      protocol: 'https',
      urlProtocol: 'https:',
      wsProtocol: 'wss',
      isSecure: true,
      hostname: 'acct.r2.cloudflarestorage.com',
      urlHostname: 'acct.r2.cloudflarestorage.com',
      port: 443,
      explicitPort: null,
      host: 'acct.r2.cloudflarestorage.com',
      origin: 'https://acct.r2.cloudflarestorage.com',
      isLoopback: false,
      isIpLiteral: false,
      isIpv6: false,
    });

    expect(parseServerAddress('ftp://example.com/file')).toBeNull();
    expect(buildServerUrl(v6, 'mcp', { v: 1, skip: null }).href).toBe('https://[::1]:8443/mcp?v=1');
    expect(buildWebSocketUrl(v4, 'ws', { token: 'abc' }).href).toBe(
      'ws://127.0.0.1:8787/ws?token=abc',
    );
    expect(buildWebSocketUrl(v6, '/ws').href).toBe('wss://[::1]:8443/ws');
    expect(normalizeAllowedOrigin('https://app.example.com/path?x=1')).toBe(
      'https://app.example.com',
    );
    expect(normalizeAllowedOrigin('*')).toBeNull();
    expect(normalizeAllowedOrigin('ftp://app.example.com')).toBeNull();
  });

  test('resolves bind configs fail-closed and extracts live ServerAddress from Bun.serve', async () => {
    expect(() => assertBindHostAllowed('0.0.0.0', false, 'test server')).toThrow(/non-loopback/i);
    expect(() => assertBindHostAllowed('0.0.0.0', true, 'test server')).not.toThrow();

    const ephemeral = resolveServerBindConfig({
      hostname: '::1',
      port: 0,
      defaultPort: 8791,
      allowZeroPort: true,
      label: 'test server',
    });
    expect(ephemeral).toMatchObject({
      protocol: 'http',
      hostname: '::1',
      port: 0,
      isLoopback: true,
      address: null,
    });

    const srv = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response('ok'),
    });
    try {
      const addr = serverAddressFromBunServer(srv);
      expect(addr.protocol).toBe('http');
      expect(addr.hostname).toBe('127.0.0.1');
      expect(addr.port).toBe(srv.port ?? 0);
      expect(addr.isLoopback).toBe(true);
      expect(addr.origin).toBe(srv.url.origin);
    } finally {
      await srv.stop(true);
    }

    const v6 = buildServerAddress({ protocol: 'https', hostname: '::1', port: 8443 });
    const pat = buildServerUrlPattern(v6, { pathname: '/api/:id', search: '' });
    expect(pat.exec('https://[::1]:8443/api/42')?.pathname.groups.id).toBe('42');
    expect(pat.test('https://u:p@[::1]:8443/api/42')).toBe(false);
    expect(pat.test('https://[::1]:9000/api/42')).toBe(false);
    expect(pat.test('https://[::1]:8443/api/42?q=1')).toBe(false);

    expect(toAsciiHostname('bücher.example')).toBe('xn--bcher-kva.example');
    expect(toUnicodeHostname('xn--bcher-kva.example')).toBe('bücher.example');
    expect(toNodeHttpOptions(v6, '/api/42', { k: 'v' }).path).toBe('/api/42?k=v');
  });
});
