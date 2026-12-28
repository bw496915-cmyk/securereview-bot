import { describe, expect, test } from 'bun:test';

import {
  assertBindHostAllowed,
  buildServerAddress,
  buildServerUrl,
  buildServerUrlPattern,
  buildWebSocketUrl,
  canonicalizeClientIp,
  classifyHostnameNetworkScope,
  classifyIpAddress,
  extractForwardedClientIp,
  formatUrlHostname,
  isBlockedEgressHost,
  isIpLiteralHostname,
  isLoopbackHostname,
  isLoopbackIpAddress,
  isPrivateOrSpecialIpAddress,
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
    expect(isLoopbackIpAddress('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isLoopbackIpAddress('0:0:0:0:0:ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackIpAddress('localhost')).toBe(false);
    expect(isLoopbackIpAddress('127.999.0.1')).toBe(false);
    expect(isLoopbackIpAddress('0.0.0.0')).toBe(false);

    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('LOCALHOST.')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('0:0:0:0:0:0:0:1')).toBe(true);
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
      networkScope: 'loopback',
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
      networkScope: 'loopback',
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
      networkScope: 'public',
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

    expect(
      buildServerAddress({ protocol: 'https', hostname: 'bücher.example', port: 8443 }),
    ).toMatchObject({
      hostname: 'xn--bcher-kva.example',
      urlHostname: 'xn--bcher-kva.example',
      origin: 'https://xn--bcher-kva.example:8443',
      isLoopback: false,
      isIpLiteral: false,
      isIpv6: false,
    });
    expect(
      buildServerAddress({ protocol: 'http', hostname: '0:0:0:0:0:0:0:1', port: 8791 }),
    ).toMatchObject({
      hostname: '::1',
      urlHostname: '[::1]',
      origin: 'http://[::1]:8791',
      isLoopback: true,
      isIpLiteral: true,
      isIpv6: true,
    });
    expect(
      buildServerAddress({ protocol: 'https', hostname: '::ffff:127.0.0.1', port: 8443 }),
    ).toMatchObject({
      hostname: '::ffff:7f00:1',
      urlHostname: '[::ffff:7f00:1]',
      isLoopback: true,
      isIpLiteral: true,
      isIpv6: true,
    });
    expect(buildServerAddress({ protocol: 'http', hostname: '127.1', port: 8080 })).toMatchObject({
      hostname: '127.0.0.1',
      urlHostname: '127.0.0.1',
      origin: 'http://127.0.0.1:8080',
      isLoopback: true,
      isIpLiteral: true,
      isIpv6: false,
      networkScope: 'loopback',
    });
  });

  test('classifies RFC 6890 scopes, cloud metadata, obfuscated IPv4, tunnels, and zone IDs', () => {
    expect(() => normalizeHostname('fe80::1%eth0')).toThrow(TypeError);
    expect(() => normalizeHostname('::1%25lo0')).toThrow(TypeError);

    expect(classifyIpAddress('10.0.0.1')).toMatchObject({
      scope: 'lan_private',
      isGloballyReachable: false,
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('100.64.0.1')).toMatchObject({
      scope: 'cgnat',
      isGloballyReachable: false,
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('169.254.10.20')).toMatchObject({
      scope: 'link_local',
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('169.254.169.254')).toMatchObject({
      scope: 'cloud_metadata',
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('169.254.170.2')?.scope).toBe('cloud_metadata');
    expect(classifyIpAddress('100.100.100.200')?.scope).toBe('cloud_metadata');
    expect(classifyIpAddress('fd00:ec2::254')).toMatchObject({
      scope: 'cloud_metadata',
      family: 6,
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('198.18.0.1')).toMatchObject({
      scope: 'benchmarking',
      isGloballyReachable: false,
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('2001:2::1')).toMatchObject({
      scope: 'benchmarking',
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('192.0.0.1')?.scope).toBe('reserved');
    expect(classifyIpAddress('192.88.99.1')?.scope).toBe('reserved');
    expect(classifyIpAddress('100::1')?.scope).toBe('reserved');
    expect(classifyIpAddress('2001:10::1')?.scope).toBe('reserved');
    expect(classifyIpAddress('203.0.113.5')).toMatchObject({
      scope: 'documentation',
      isGloballyReachable: false,
      isBlockedForEgress: false,
    });
    expect(isPrivateOrSpecialIpAddress('203.0.113.5')).toBe(false);
    expect(isPrivateOrSpecialIpAddress('203.0.113.5', { blockDocumentation: true })).toBe(true);
    expect(classifyIpAddress('2001:db8::1')).toMatchObject({
      scope: 'documentation',
      isGloballyReachable: false,
      isBlockedForEgress: false,
    });

    // Obfuscated IPv4 literals
    expect(classifyIpAddress('0177.0.0.1')).toMatchObject({
      canonical: '127.0.0.1',
      scope: 'loopback',
    });
    expect(classifyIpAddress('0x7f000001')).toMatchObject({
      canonical: '127.0.0.1',
      scope: 'loopback',
    });
    expect(classifyIpAddress('2130706433')).toMatchObject({
      canonical: '127.0.0.1',
      scope: 'loopback',
    });
    expect(classifyIpAddress('2852039166')).toMatchObject({
      canonical: '169.254.169.254',
      scope: 'cloud_metadata',
    });
    expect(classifyIpAddress('10.1')).toMatchObject({
      canonical: '10.0.0.1',
      scope: 'lan_private',
    });

    // Embedded-IPv4 IPv6 tunnels
    expect(classifyIpAddress('::ffff:0:127.0.0.1')).toMatchObject({
      scope: 'loopback',
      embeddedFormat: 'ipv4_translated',
      embeddedIpv4: '127.0.0.1',
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('64:ff9b::169.254.169.254')).toMatchObject({
      scope: 'cloud_metadata',
      embeddedFormat: 'nat64_well_known',
      embeddedIpv4: '169.254.169.254',
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('64:ff9b:1::10.0.0.1')).toMatchObject({
      scope: 'lan_private',
      embeddedFormat: 'nat64_local',
      embeddedIpv4: '10.0.0.1',
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('2002:a9fe:a9fe::1')).toMatchObject({
      scope: 'cloud_metadata',
      embeddedFormat: '6to4',
      embeddedIpv4: '169.254.169.254',
      isBlockedForEgress: true,
    });
    // Teredo XOR 0xffff: 0x5601 ^ 0xffff = 0xa9fe => 169.254.169.254
    expect(classifyIpAddress('2001:0:4136:e378:8000:63bf:5601:5601')).toMatchObject({
      scope: 'cloud_metadata',
      embeddedFormat: 'teredo',
      embeddedIpv4: '169.254.169.254',
      isBlockedForEgress: true,
    });
    // Teredo XOR 0xffff: 0x80ff ^ 0xffff = 0x7f00, 0xfffe ^ 0xffff = 0x0001 => 127.0.0.1
    expect(classifyIpAddress('2001:0:4136:e378:8000:63bf:80ff:fffe')).toMatchObject({
      scope: 'loopback',
      embeddedFormat: 'teredo',
      embeddedIpv4: '127.0.0.1',
      isBlockedForEgress: true,
    });

    // Trust check fails closed for tunneled or zone-scoped loopback addresses
    expect(isLoopbackIpAddress('2001:0:4136:e378:8000:63bf:80ff:fffe')).toBe(false);
    expect(isLoopbackIpAddress('64:ff9b::127.0.0.1')).toBe(false);
    expect(isLoopbackIpAddress('::ffff:0:127.0.0.1')).toBe(false);
    expect(isLoopbackIpAddress('::1%lo0')).toBe(false);
    expect(isPrivateOrSpecialIpAddress('::1%lo0')).toBe(true);
    expect(classifyIpAddress('fe80::1%eth0')).toMatchObject({
      scope: 'link_local',
      zoneId: 'eth0',
      isBlockedForEgress: true,
    });
    expect(classifyIpAddress('fe80::1%25eth0')?.zoneId).toBe('eth0');

    // Hostname scope & trailing-dot normalization
    expect(classifyHostnameNetworkScope('localhost.')).toBe('loopback');
    expect(classifyHostnameNetworkScope('app.localhost.')).toBe('loopback');
    expect(classifyHostnameNetworkScope('metadata.google.internal.')).toBe('cloud_metadata');
    expect(classifyHostnameNetworkScope('metadata.goog')).toBe('cloud_metadata');
    expect(classifyHostnameNetworkScope('router.home.arpa.')).toBe('lan_private');
    expect(classifyHostnameNetworkScope('svc.corp.internal')).toBe('internal_domain');
    expect(classifyHostnameNetworkScope('cdn.example.com')).toBe('public');
    expect(isBlockedEgressHost('metadata.google.internal.')).toBe(true);
    expect(isBlockedEgressHost('localhost.')).toBe(true);
    expect(isBlockedEgressHost('cdn.example.com')).toBe(false);

    // Client IP canonicalization and proxy header extraction
    expect(canonicalizeClientIp('::ffff:198.51.100.10')).toBe('198.51.100.10');
    expect(canonicalizeClientIp('2001:0db8:0000::0001')).toBe('2001:db8::1');
    expect(canonicalizeClientIp('not-an-ip')).toBeNull();
    expect(extractForwardedClientIp('1.1.1.1, 198.51.100.50', { strategy: 'rightmost' })).toBe(
      '198.51.100.50',
    );
    expect(extractForwardedClientIp('1.1.1.1, 198.51.100.50', { strategy: 'leftmost' })).toBe(
      '1.1.1.1',
    );
    expect(
      extractForwardedClientIp('garbage, ::ffff:198.51.100.50', { strategy: 'rightmost' }),
    ).toBe('198.51.100.50');
    expect(extractForwardedClientIp('evil\r\ninjection', { singleValue: true })).toBeNull();
  });
});
