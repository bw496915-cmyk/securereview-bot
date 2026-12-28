import { describe, expect, test } from 'bun:test';

import {
  getDefaultPort,
  getProtocolSpec,
  isSecureProtocol,
  normalizeProtocol,
  parseCanonicalProtocol,
  parseHttpProtocol,
  parseNetworkProtocol,
  parseStorageProtocol,
  PROTOCOL_SPECS,
  requireProtocol,
  resolveHttpTransportProtocol,
  toHttpProtocol,
  toUrlProtocol,
  toWebSocketProtocol,
} from './url-protocol.ts';

describe('url-protocol canonical URL schemes and HTTP transport protocol helpers', () => {
  test('normalizes and validates RFC 3986 schemes and WHATWG URL.protocol forms', () => {
    expect(normalizeProtocol('HTTPS:')).toBe('https');
    expect(normalizeProtocol('  r2  ')).toBe('r2');
    expect(normalizeProtocol('custom+proto.v1-beta')).toBe('custom+proto.v1-beta');
    expect(toUrlProtocol('wss')).toBe('wss:');
    expect(toUrlProtocol('HTTP:')).toBe('http:');
    const r2Proto: 'r2:' = toUrlProtocol('r2');
    expect(r2Proto).toBe('r2:');

    for (const bad of ['', '   ', '1http', 'http space', 'http://evil', 'http::']) {
      expect(() => normalizeProtocol(bad)).toThrow(TypeError);
    }
  });

  test('parses protocol families from raw strings, colon forms, full URLs, and URL instances', () => {
    expect(parseCanonicalProtocol('HTTPS')).toBe('https');
    expect(parseCanonicalProtocol('ws:')).toBe('ws');
    expect(parseCanonicalProtocol('s3://sportsdesk-ops-reports/a.json')).toBe('s3');
    expect(parseCanonicalProtocol(new URL('file:///tmp/x.json'))).toBe('file');
    expect(parseCanonicalProtocol('ftp://example.com')).toBeNull();
    expect(parseCanonicalProtocol(null)).toBeNull();

    expect(parseHttpProtocol('https://example.com')).toBe('https');
    expect(parseHttpProtocol('http:')).toBe('http');
    expect(parseHttpProtocol('wss://example.com')).toBeNull();

    expect(parseNetworkProtocol('wss://example.com/ws')).toBe('wss');
    expect(parseNetworkProtocol('r2://bucket/key')).toBeNull();

    expect(parseStorageProtocol('r2://bucket/key')).toBe('r2');
    expect(parseStorageProtocol('s3')).toBe('s3');
    expect(parseStorageProtocol('https://example.com')).toBeNull();

    expect(requireProtocol('https://example.com', ['https'], 'endpoint')).toBe('https');
    expect(() => requireProtocol('http://example.com', ['https'], 'endpoint')).toThrow(
      /Invalid endpoint: expected https: protocol/,
    );
    expect(() => requireProtocol('ftp://example.com', ['http', 'https'], 'bridge')).toThrow(
      /http: or https:/,
    );
  });

  test('exposes static ProtocolSpec metadata, default ports, TLS flags, and HTTP/WS conversions', () => {
    expect(PROTOCOL_SPECS.https).toEqual({
      name: 'https',
      urlProtocol: 'https:',
      family: 'http',
      secure: true,
      defaultPort: 443,
      hasAuthority: true,
    });
    expect(getProtocolSpec('r2')).toEqual({
      name: 'r2',
      urlProtocol: 'r2:',
      family: 'storage',
      secure: false,
      defaultPort: null,
      hasAuthority: true,
    });
    expect(getDefaultPort('http')).toBe(80);
    expect(getDefaultPort('https')).toBe(443);
    expect(getDefaultPort('ws')).toBe(80);
    expect(getDefaultPort('wss')).toBe(443);

    expect(isSecureProtocol('https')).toBe(true);
    expect(isSecureProtocol('wss://example.com')).toBe(true);
    expect(isSecureProtocol('http://example.com')).toBe(false);
    expect(isSecureProtocol('r2://bucket/key')).toBe(false);

    expect(toWebSocketProtocol('http')).toBe('ws');
    expect(toWebSocketProtocol('https')).toBe('wss');
    expect(toHttpProtocol('ws')).toBe('http');
    expect(toHttpProtocol('wss')).toBe('https');
  });

  test('resolves Bun.serve HTTP transport protocols fail-closed', () => {
    expect(resolveHttpTransportProtocol({})).toEqual({
      protocol: 'http',
      urlProtocol: 'http:',
      wsProtocol: 'ws',
      transport: 'http/1.1',
      secure: false,
    });
    expect(resolveHttpTransportProtocol({ tls: true, http2: true })).toEqual({
      protocol: 'https',
      urlProtocol: 'https:',
      wsProtocol: 'wss',
      transport: 'h2',
      secure: true,
    });
    expect(resolveHttpTransportProtocol({ tls: true, http3: true })).toEqual({
      protocol: 'https',
      urlProtocol: 'https:',
      wsProtocol: 'wss',
      transport: 'h3',
      secure: true,
    });
    expect(() => resolveHttpTransportProtocol({ http3: true })).toThrow(
      'Bun.serve HTTP/3 requires tls options',
    );
    expect(() => resolveHttpTransportProtocol({ unix: '/tmp/app.sock', http2: true })).toThrow(
      'Bun.serve Unix domain sockets cannot be combined with tls, http2, or http3 options',
    );
  });
});
