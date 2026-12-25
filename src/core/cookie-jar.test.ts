import { describe, expect, test } from 'bun:test';

import {
  createSafeCookie,
  extractActiveSetCookies,
  extractSetCookieHeader,
  formatCookiePair,
  formatRawCookiePair,
  hasCookieName,
  isCookieDomainMatch,
  isDeletedCookieValue,
  listCookieNames,
  mergeCookieHeader,
  parseCookieHeaderPairs,
  parseSetCookie,
  readUniqueCookieFromMap,
  readUniqueCookieHeader,
  readUniqueRequestCookie,
  replaceSetCookieHeader,
  upsertRequestCookieHeader,
} from './cookie-jar.ts';

describe('cookie-jar (Bun 1.5 Bun.Cookie / Bun.CookieMap)', () => {
  test('isDeletedCookieValue treats blank and deleted case-insensitively', () => {
    expect(isDeletedCookieValue('')).toBe(true);
    expect(isDeletedCookieValue('   ')).toBe(true);
    expect(isDeletedCookieValue('deleted')).toBe(true);
    expect(isDeletedCookieValue(' DELETED ')).toBe(true);
    expect(isDeletedCookieValue('abc')).toBe(false);
  });

  test('createSafeCookie omits Domain when unset or blank', () => {
    const omitted = createSafeCookie({ name: 'miniapp_session', value: 'v', path: '/' });
    expect(omitted.serialize()).not.toContain('Domain=');
    const blank = createSafeCookie({ name: 'miniapp_session', value: 'v', domain: '   ' });
    expect(blank.serialize()).not.toContain('Domain=');
    const scoped = createSafeCookie({
      name: 'GSID',
      value: 'v',
      domain: '.sportswidgets.pro',
      path: '/',
    });
    expect(scoped.serialize()).toContain('Domain=.sportswidgets.pro');
  });

  test('parseSetCookie trims whitespace, keeps raw wire tokens, and rejects malformed headers', () => {
    const trimmed = parseSetCookie('  theme=dark; Path=/; SameSite=Lax  ');
    expect(trimmed?.name).toBe('theme');
    expect(trimmed?.value).toBe('dark');

    const base64 = parseSetCookie('GSID=abc==; Path=/; HttpOnly; Secure');
    expect(base64?.value).toBe('abc==');
    expect(base64?.httpOnly).toBe(true);
    expect(base64?.secure).toBe(true);

    const encoded = parseSetCookie('GSID=abc%2Fdef%3D; Path=/');
    expect(encoded?.value).toBe('abc%2Fdef%3D');
    expect(encoded?.toString()).toBe('GSID=abc%2Fdef%3D; Path=/; SameSite=Lax');

    expect(parseSetCookie('')).toBeNull();
    expect(parseSetCookie('broken-no-equals')).toBeNull();
    expect(parseSetCookie('=noname; Path=/')).toBeNull();
    expect(parseSetCookie('a=1\r\nEvil: yes')).toBeNull();
  });

  test('isCookieDomainMatch enforces RFC 6265 domain matching and IP/TLD guards', () => {
    expect(isCookieDomainMatch(null, 'plive.sportswidgets.pro')).toBe(true);
    expect(isCookieDomainMatch(undefined, 'plive.sportswidgets.pro')).toBe(true);
    expect(isCookieDomainMatch('plive.sportswidgets.pro', undefined)).toBe(true);
    expect(isCookieDomainMatch('plive.sportswidgets.pro', 'plive.sportswidgets.pro')).toBe(true);
    expect(isCookieDomainMatch('plive.sportswidgets.pro', 'PLIVE.SPORTSWIDGETS.PRO:443')).toBe(
      true,
    );
    expect(isCookieDomainMatch('.sportswidgets.pro', 'plive.sportswidgets.pro')).toBe(true);
    expect(isCookieDomainMatch('.sportswidgets.pro', 'sportswidgets.pro')).toBe(true);
    expect(isCookieDomainMatch('evil.example.com', 'plive.sportswidgets.pro')).toBe(false);
    expect(isCookieDomainMatch('notsportswidgets.pro', 'plive.sportswidgets.pro')).toBe(false);
    expect(isCookieDomainMatch('pro', 'plive.sportswidgets.pro')).toBe(false);
    expect(isCookieDomainMatch('.1', '127.0.0.1')).toBe(false);
    expect(isCookieDomainMatch('127.0.0.1', '127.0.0.1:3000')).toBe(true);
    expect(isCookieDomainMatch('::1', '[::1]:3000')).toBe(true);
    expect(isCookieDomainMatch('.example.com', '[2001:db8::1]:443')).toBe(false);
  });

  test('extractActiveSetCookies and extractSetCookieHeader enforce expiry, domain, deleted, and dedupe', () => {
    const headers = new Headers();
    headers.append('set-cookie', 'GSID=first; Path=/');
    headers.append('set-cookie', 'gsid=second%2Ftoken==; Domain=.sportswidgets.pro; Path=/');
    headers.append('set-cookie', 'dropMaxZero=x; Max-Age=0; Expires=Wed, 21 Oct 2037 07:28:00 GMT');
    headers.append('set-cookie', 'dropMaxNeg=x; Max-Age=-1; Path=/');
    headers.append('set-cookie', 'dropExpires=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/');
    headers.append(
      'set-cookie',
      'keepMaxWins=ok; Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    );
    headers.append('set-cookie', 'dropEmpty=; Path=/');
    headers.append('set-cookie', 'dropDeleted=deleted; Path=/');
    headers.append('set-cookie', 'dropCrossDomain=nope; Domain=evil.example.com; Path=/');
    headers.append('set-cookie', 'broken-no-equals');

    const active = extractActiveSetCookies(headers, { requestHost: 'plive.sportswidgets.pro' });
    expect(active.map((c) => `${c.name}=${c.value}`)).toEqual([
      'gsid=second%2Ftoken==',
      'keepMaxWins=ok',
    ]);
    expect(extractSetCookieHeader(headers, { requestHost: 'plive.sportswidgets.pro' })).toBe(
      'gsid=second%2Ftoken==; keepMaxWins=ok',
    );
    expect(
      extractActiveSetCookies(headers, { includeExpired: true, includeDeleted: true }).length,
    ).toBeGreaterThan(active.length);
  });

  test('parseCookieHeaderPairs and mergeCookieHeader preserve wire values and case-insensitive overlay', () => {
    const parsed = parseCookieHeaderPairs(
      'GSID=tok%2F1==; theme=dark; drop=deleted; empty=; bad-segment',
    );
    expect([...parsed.keys()]).toEqual(['gsid', 'theme']);
    expect(parsed.get('gsid')?.value).toBe('tok%2F1==');

    expect(mergeCookieHeader('GSID=old; theme=dark', 'gsid=new%3D%3D; pref=compact')).toBe(
      'gsid=new%3D%3D; theme=dark; pref=compact',
    );
    expect(mergeCookieHeader('drop=deleted', '')).toBeUndefined();
  });

  test('formatCookiePair and formatRawCookiePair handle encoded vs opaque values safely', () => {
    const safe = createSafeCookie({ name: 'miniapp_session', value: 'a;b=c d/e', path: '/' });
    expect(formatCookiePair(safe)).toBe('miniapp_session=a%3Bb%3Dc%20d%2Fe');

    expect(formatRawCookiePair('GSID', 'tok%2F1==')).toBe('GSID=tok%2F1==');
    expect(formatRawCookiePair('GSID', 'deleted')).toBeNull();
    expect(formatRawCookiePair('GSID', 'a; b=c')).toBeNull();
    expect(formatRawCookiePair('GSID', 'a\r\nb')).toBeNull();
    expect(formatRawCookiePair('', 'abc')).toBeNull();
  });

  test('upsertRequestCookieHeader strips duplicates of target while keeping unrelated raw cookies', () => {
    const session = createSafeCookie({ name: 'miniapp_session', value: 's;1', path: '/' });
    const updated = upsertRequestCookieHeader(
      'miniapp_session=old1; raw=a%2Fb==; miniapp_session=old2; broken',
      session,
    );
    expect(updated).toBe('raw=a%2Fb==; miniapp_session=s%3B1');
  });

  test('readUniqueCookieFromMap, readUniqueCookieHeader, and readUniqueRequestCookie fail closed on duplicates', () => {
    const uniqueMap = new Bun.CookieMap('miniapp_session=ok; other=1');
    expect(readUniqueCookieFromMap(uniqueMap, 'miniapp_session')).toBe('ok');

    const dupMap = new Bun.CookieMap('miniapp_session=one; miniapp_session=two');
    expect(readUniqueCookieFromMap(dupMap, 'miniapp_session')).toBe('');

    expect(readUniqueCookieHeader(null, 'miniapp_session')).toBe('');
    expect(readUniqueCookieHeader('miniapp_session=%E0%A4%A', 'miniapp_session')).toBe('\uFFFD%A');
    expect(
      readUniqueCookieHeader('miniapp_session=a; other=1; miniapp_session=b', 'miniapp_session'),
    ).toBe('');

    const req = new Request('http://127.0.0.1/', {
      headers: { cookie: 'miniapp_session=hdr-ok' },
    });
    expect(readUniqueRequestCookie(req, 'miniapp_session')).toBe('hdr-ok');
  });

  test('replaceSetCookieHeader replaces only matching cookie name and preserves unrelated headers', () => {
    const headers = new Headers();
    headers.append('set-cookie', 'other=keep; Path=/');
    headers.append('set-cookie', 'miniapp_session=old-1; Path=/; HttpOnly');
    headers.append('set-cookie', 'miniapp_session=old-2; Path=/; HttpOnly');

    replaceSetCookieHeader(
      headers,
      createSafeCookie({
        name: 'miniapp_session',
        value: 'fresh',
        path: '/',
        httpOnly: true,
        sameSite: 'strict',
        maxAge: 60,
      }),
    );

    expect(headers.getSetCookie()).toEqual([
      'other=keep; Path=/',
      'miniapp_session=fresh; Path=/; Max-Age=60; HttpOnly; SameSite=Strict',
    ]);
  });

  test('listCookieNames and hasCookieName expose sorted names only and match case-insensitively', () => {
    const header = 'theme=dark; GSID=secret-value; alpha=1';
    const names = listCookieNames(header);
    expect(names).toEqual(['GSID', 'alpha', 'theme']);
    expect(names.join(',')).not.toContain('secret-value');
    expect(hasCookieName(header, 'gsid')).toBe(true);
    expect(hasCookieName(header, 'missing')).toBe(false);
  });
});
