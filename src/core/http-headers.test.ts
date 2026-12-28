import { describe, expect, test } from 'bun:test';

import {
  applyHeaders,
  buildBearerAuthHeaders,
  buildCfAccessHeaders,
  buildCorsHeaders,
  buildR2CasHeaders,
  buildR2MetadataHeaders,
  buildSecurityHeaders,
  extractBearerTokenFromHeaders,
  hasCfAccessAuthHeaders,
  headersToRecord,
  mergeHeaders,
  redactHeaders,
} from './http-headers.ts';

describe('http-headers Bun native Headers builders, serializers, and redactors', () => {
  test('merges, applies, serializes via Headers.prototype.toJSON, and redacts sensitive headers', () => {
    const merged = mergeHeaders(
      { 'X-One': '1', 'Content-Type': 'text/plain' },
      new Headers({ 'content-type': 'application/json', Authorization: 'Bearer secret-token' }),
    );
    expect(headersToRecord(merged)).toEqual({
      'x-one': '1',
      'content-type': 'application/json',
      authorization: 'Bearer secret-token',
    });

    const target = new Headers({ 'x-a': '1' });
    applyHeaders(target, { 'x-a': '2', 'x-b': '3' });
    expect(headersToRecord(target)).toEqual({ 'x-a': '2', 'x-b': '3' });

    const redacted = redactHeaders({
      Authorization: 'Bearer abc',
      'X-API-Key': 'k1',
      'CF-Access-Client-Secret': 'sec',
      'X-Telegram-Bot-Api-Secret-Token': 'tg-secret',
      'X-Amz-Signature': 'sig-deadbeef',
      'X-Gsid': 'mt-gsid-token',
      'X-Gs-Session': 'mt-session-token',
      'X-Pfeed': 'mt-pfeed-token',
      'X-Csrf-Token': 'csrf-token',
      'Proxy-Authenticate': 'Basic realm="proxy"',
      'X-Amz-Meta-Write-Id': 'write-123',
      'Content-Type': 'application/gzip',
    });
    expect(redacted).toEqual({
      authorization: 'REDACTED',
      'x-api-key': 'REDACTED',
      'cf-access-client-secret': 'REDACTED',
      'x-telegram-bot-api-secret-token': 'REDACTED',
      'x-amz-signature': 'REDACTED',
      'x-gsid': 'REDACTED',
      'x-gs-session': 'REDACTED',
      'x-pfeed': 'REDACTED',
      'x-csrf-token': 'REDACTED',
      'proxy-authenticate': 'REDACTED',
      'x-amz-meta-write-id': 'write-123',
      'content-type': 'application/gzip',
    });
  });

  test('builds strict non-wildcard CORS and security headers', () => {
    const noOrigin = buildCorsHeaders({
      methods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'X-API-Key'],
      maxAgeSec: 86400,
    });
    expect(noOrigin.get('access-control-allow-origin')).toBeNull();
    expect(headersToRecord(noOrigin)).toEqual({
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'Content-Type, X-API-Key',
      'access-control-max-age': '86400',
    });

    const wildcardBlocked = buildCorsHeaders({ allowedOrigin: '*' });
    expect(wildcardBlocked.get('access-control-allow-origin')).toBeNull();
    expect(
      buildCorsHeaders({ allowedOrigin: 'null' }).get('access-control-allow-origin'),
    ).toBeNull();
    expect(
      buildCorsHeaders({ allowedOrigin: 'NULL' }).get('access-control-allow-origin'),
    ).toBeNull();
    expect(() => buildCorsHeaders({ allowedOrigin: 'https://a.test\r\nX-Bad: 1' })).toThrow(
      TypeError,
    );
    expect(() => buildCorsHeaders({ methods: ['GET\r\nX-Bad: 1'] })).toThrow(TypeError);
    expect(() => buildCorsHeaders({ allowHeaders: ['Content-Type\r\nX-Bad: 1'] })).toThrow(
      TypeError,
    );

    const staticAllowed = buildCorsHeaders({ allowedOrigin: 'https://app.example.com' });
    expect(staticAllowed.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(staticAllowed.get('vary')).toBe('Origin');

    const secMiss = buildSecurityHeaders({
      allowedOrigin: 'https://app.example.com',
      requestOrigin: 'https://evil.example.com',
      methods: ['POST'],
    });
    expect(secMiss.get('cache-control')).toBe('no-store');
    expect(secMiss.get('x-frame-options')).toBe('DENY');
    expect(secMiss.get('access-control-allow-origin')).toBeNull();

    const secHit = buildSecurityHeaders({
      allowedOrigin: 'https://app.example.com',
      requestOrigin: 'https://app.example.com',
      methods: ['POST', 'OPTIONS'],
    });
    expect(secHit.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(secHit.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    expect(
      buildSecurityHeaders({ allowedOrigin: 'null', requestOrigin: 'null' }).get(
        'access-control-allow-origin',
      ),
    ).toBeNull();
    expect(
      buildSecurityHeaders({ allowedOrigin: 'NULL', requestOrigin: 'NULL' }).get(
        'access-control-allow-origin',
      ),
    ).toBeNull();
    expect(() => buildSecurityHeaders({ cacheControl: 'no-store\r\nX-Bad: 1' })).toThrow(TypeError);
  });

  test('builds and inspects Bearer and Cloudflare Access auth headers', () => {
    const bearer = buildBearerAuthHeaders('token-xyz');
    expect(extractBearerTokenFromHeaders(bearer)).toBe('token-xyz');
    expect(extractBearerTokenFromHeaders(new Headers({ authorization: 'Basic abc' }))).toBeNull();
    expect(() => buildBearerAuthHeaders('bad\r\nheader')).toThrow(TypeError);

    const cf = buildCfAccessHeaders({ clientId: 'id-1', clientSecret: 'sec-1' });
    expect(hasCfAccessAuthHeaders(cf)).toBe(true);
    expect(hasCfAccessAuthHeaders(new Headers({ 'cf-access-jwt-assertion': 'jwt' }))).toBe(true);
    expect(hasCfAccessAuthHeaders(new Headers({ 'cf-access-client-id': 'only-id' }))).toBe(false);
    expect(headersToRecord(buildCfAccessHeaders({ clientId: 'only-id' }))).toEqual({});
  });

  test('builds validated R2 metadata and CAS Headers', () => {
    const meta = buildR2MetadataHeaders({
      Commit: 'abcdef',
      skip: undefined,
      'build-num': 42,
    });
    expect(headersToRecord(meta)).toEqual({
      'x-amz-meta-commit': 'abcdef',
      'x-amz-meta-build-num': '42',
    });
    expect(() => buildR2MetadataHeaders({ 'bad header!': '1' })).toThrow(TypeError);
    expect(() => buildR2MetadataHeaders({ ok: 'line1\r\nInjected: 1' })).toThrow(TypeError);

    const cas = buildR2CasHeaders({
      ifNoneMatch: true,
      writeId: 'write-1',
      cacheControl: 'public, max-age=31536000, immutable',
      metadata: { commit: 'abc123' },
    });
    expect(headersToRecord(cas)).toEqual({
      'content-type': 'application/gzip',
      'if-none-match': '*',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-amz-meta-commit': 'abc123',
      'x-amz-meta-write-id': 'write-1',
    });
    expect(() => buildR2CasHeaders({ ifNoneMatch: true, ifMatch: '"e"', writeId: 'w' })).toThrow(
      /either/i,
    );
    expect(() => buildR2CasHeaders({ ifNoneMatch: true, writeId: '   ' })).toThrow(/non-empty/i);
    expect(() =>
      buildR2CasHeaders({
        ifNoneMatch: true,
        writeId: 'w',
        contentType: 'application/gzip\r\nX-Bad: 1',
      }),
    ).toThrow(TypeError);
    expect(() => buildR2CasHeaders({ ifMatch: '"e"\r\nX-Bad: 1', writeId: 'w' })).toThrow(
      TypeError,
    );
  });
});
