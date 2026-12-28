import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { URLPattern as NodeURLPattern } from 'node:url';

import { R2_SEARCH_PATTERNS, R2_URL_PATTERNS } from './r2-url.ts';
import {
  buildExactQueryPattern,
  buildQueryParamPattern,
  createStrictUrlPattern,
  escapeUrlPatternText,
  inspectUrlPattern,
  readQueryParamAll,
  REMOTE_URL_PATTERNS,
} from './remote-url.ts';
import { ROUTE_PATTERNS } from './route-contracts.ts';
import {
  buildServerAddress,
  buildServerUrlPattern,
  toAsciiHostname,
  toNodeHttpOptions,
  toUnicodeHostname,
} from './server-address.ts';

function stripCommentsPreservingStrings(source: string): string {
  // Remove block comments and line comments outside quoted strings (so `https://` stays intact).
  let out = '';
  let i = 0;
  let quote: '"' | "'" | '`' | null = null;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function findUppercaseProtocolPatternOffenders(rawSource: string, relPath: string): string[] {
  const offenders: string[] = [];
  const callRe = /(?:new\s+URLPattern|createStrictUrlPattern)\(\s*\{([\s\S]*?)\}/gu;
  const badProtoRe = /\bprotocol\s*:\s*['"`](?:[^'"`]*[A-Z][^'"`]*|[^'"`]*:)['"`]/u;
  const stripped = stripCommentsPreservingStrings(rawSource);
  for (const match of stripped.matchAll(callRe)) {
    const body = match[1] ?? '';
    // Ignore named pattern syntax like ':scheme(r2|s3)' which starts with ':'.
    const protoMatch = /\bprotocol\s*:\s*['"`]([^'"`]*)['"`]/u.exec(body);
    if (!protoMatch) continue;
    const val = protoMatch[1] ?? '';
    if (val.startsWith(':') && val.includes('(')) continue;
    if (badProtoRe.test(body)) {
      offenders.push(`${relPath}: protocol=${JSON.stringify(val)}`);
    }
  }
  return offenders;
}

function findSearchStringPatternOffenders(rawSource: string, relPath: string): string[] {
  const offenders: string[] = [];
  const strPatternRe = /new\s+URLPattern\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*)\1/gu;
  const rawLines = rawSource.split(/\r?\n/);
  const stripped = stripCommentsPreservingStrings(rawSource);
  for (const match of stripped.matchAll(strPatternRe)) {
    const literal = match[2] ?? '';
    if (!literal.includes('?')) continue;
    const startIdx = match.index ?? 0;
    const endIdx = startIdx + match[0].length;
    const startLineIdx = stripped.slice(0, startIdx).split('\n').length - 1;
    const endLineIdx = stripped.slice(0, endIdx).split('\n').length - 1;
    const hasExemption = rawLines
      .slice(startLineIdx, endLineIdx + 1)
      .some((line) => line.includes('urlpattern-allow-string-form'));
    if (hasExemption) continue;
    offenders.push(`${relPath}:${String(startLineIdx + 1)}: ${literal}`);
  }
  return offenders;
}

describe('Bun v1.5.0 node:url URLPattern init, components, and search contracts', () => {
  test('globalThis.URLPattern is strictly identical to node:url URLPattern', () => {
    expect(globalThis.URLPattern).toBe(NodeURLPattern);
    const protoProps = Object.getOwnPropertyNames(URLPattern.prototype);
    for (const prop of [
      'protocol',
      'username',
      'password',
      'hostname',
      'port',
      'pathname',
      'search',
      'hash',
      'hasRegExpGroups',
      'test',
      'exec',
    ]) {
      expect(protoProps).toContain(prop);
    }
  });

  test('createStrictUrlPattern normalizes literal protocol, defaults empty creds, and rejects explicit cred wildcards', () => {
    const normalized = createStrictUrlPattern({
      protocol: 'HTTPS:',
      hostname: 'x.test',
      port: '443',
      pathname: '/api/:id',
    });
    expect(inspectUrlPattern(normalized)).toMatchObject({
      protocol: 'https',
      username: '',
      password: '',
      hostname: 'x.test',
      port: '',
      pathname: '/api/:id',
      allowsCredentials: false,
      allowsAnyPort: false,
    });

    const protoWild = createStrictUrlPattern({ protocol: '*', pathname: '/health' });
    expect(protoWild.protocol).toBe('*');
    expect(inspectUrlPattern(protoWild).allowsCredentials).toBe(false);

    const schemeGroup = createStrictUrlPattern({
      protocol: ':scheme(r2|s3)',
      hostname: ':bucket',
    });
    expect(schemeGroup.protocol).toBe(':scheme(r2|s3)');
    expect(inspectUrlPattern(schemeGroup).allowsCredentials).toBe(false);

    for (const badInit of [
      { username: '*', pathname: '/a' },
      { password: '*', pathname: '/a' },
      { username: 'alice', pathname: '/a' },
      { password: 'secret', pathname: '/a' },
    ] as const) {
      expect(() => createStrictUrlPattern(badInit)).toThrow(TypeError);
    }

    expect(() => createStrictUrlPattern({ protocol: 'http://', hostname: 'x.test' })).toThrow(
      /without ":\/\/"/,
    );
    for (const badProto of ['https://', 'HTTP://', 'http::', 'https:443'] as const) {
      expect(() => createStrictUrlPattern({ protocol: badProto, hostname: 'x.test' })).toThrow(
        TypeError,
      );
    }

    const fromBaseWithCreds = createStrictUrlPattern({
      baseURL: 'https://u:p@x.test:8443/v1/a',
      pathname: '/v1/:id',
    });
    expect(fromBaseWithCreds.username).toBe('');
    expect(fromBaseWithCreds.password).toBe('');
    expect(fromBaseWithCreds.test('https://u:p@x.test:8443/v1/1')).toBe(false);
    expect(fromBaseWithCreds.test('https://x.test:8443/v1/1')).toBe(true);

    const v6Loopback = createStrictUrlPattern({
      protocol: 'http',
      hostname: '[::1]',
      port: '8791',
      pathname: '/mcp',
    });
    expect(v6Loopback.test('http://[::1]:8791/mcp')).toBe(true);
    const v6Expanded = createStrictUrlPattern({
      protocol: 'http',
      hostname: '[0:0:0:0:0:0:0:1]',
      port: '8791',
      pathname: '/mcp',
    });
    expect(v6Expanded.test('http://[::1]:8791/mcp')).toBe(true);
    const v6Doc = createStrictUrlPattern({
      protocol: 'https',
      hostname: '[2001:db8::1]',
      pathname: '/health',
    });
    expect(v6Doc.test('https://[2001:db8::1]/health')).toBe(true);
  });

  test.skipIf(Bun.version !== '1.5.0')(
    'pins Bun v1.5.0 raw URLPattern HTTPS: + 443 default-port quirk',
    () => {
      expect(new URLPattern({ protocol: 'HTTPS:', hostname: 'x.test', port: '443' }).port).toBe(
        '443',
      );
      expect(new URLPattern({ protocol: 'https', hostname: 'x.test', port: '443' }).port).toBe('');
    },
  );

  test('omitted components default to "*" without baseURL, and cascade top-down with baseURL', () => {
    const empty = inspectUrlPattern(new URLPattern({}));
    expect(empty).toMatchObject({
      protocol: '*',
      username: '*',
      password: '*',
      hostname: '*',
      port: '*',
      pathname: '*',
      search: '*',
      hash: '*',
      allowsCredentials: true,
      allowsAnyPort: true,
      allowsAnySearch: true,
      allowsAnyHash: true,
    });

    const base =
      'https://user:pass@dashboard.bookdeskops.com:8443/api/v1/live-bets?source=file#top';
    const overridePath = new URLPattern({ pathname: '/api/kpis', baseURL: base });
    expect(inspectUrlPattern(overridePath)).toMatchObject({
      protocol: 'https',
      username: '*', // username/password are NEVER inherited from baseURL
      password: '*',
      hostname: 'dashboard.bookdeskops.com',
      port: '8443',
      pathname: '/api/kpis',
      search: '*',
      hash: '*',
    });

    const overrideHost = new URLPattern({ hostname: 'other.bookdeskops.com', baseURL: base });
    expect(inspectUrlPattern(overrideHost)).toMatchObject({
      protocol: 'https',
      hostname: 'other.bookdeskops.com',
      port: '*',
      pathname: '*',
      search: '*',
      hash: '*',
    });

    const relPath = new URLPattern({ pathname: 'kpis', baseURL: base });
    expect(relPath.pathname).toBe('/api/v1/kpis');
  });

  test('canonicalizes lowercase protocol, default port, leading ?/#, and ignoreCase across path/search/hash', () => {
    const p = createStrictUrlPattern(
      {
        protocol: 'https',
        hostname: 'bücher.example',
        port: '443',
        pathname: '/API/:Name',
        search: '?Key=:Val',
        hash: '#Sec',
      },
      { ignoreCase: true },
    );
    expect(inspectUrlPattern(p)).toMatchObject({
      protocol: 'https',
      username: '',
      password: '',
      hostname: 'xn--bcher-kva.example',
      port: '',
      pathname: '/API/:Name',
      search: 'Key=:Val',
      hash: 'Sec',
      allowsCredentials: false,
      allowsAnyPort: false,
    });
    const m = p.exec('https://xn--bcher-kva.example/api/Bob?key=123#sec');
    expect(m?.pathname.groups.Name).toBe('Bob');
    expect(m?.search.groups.Val).toBe('123');
    expect(m?.hash.input).toBe('sec');
    expect(p.test('https://bücher.example:9999/api/Bob?key=123#sec')).toBe(false);
    expect(p.test('https://u:p@bücher.example/api/Bob?key=123#sec')).toBe(false);
  });

  test('handles string ? trap, unescaped + error, search greediness, and duplicate-key contrast', () => {
    // Unescaped ? immediately after :ep is treated as optional modifier, NOT query separator:
    // without '#', search stays '*'; with '#', search becomes ''.
    const trapped = new URLPattern('/api/:ep?source=:src', 'https://dashboard.bookdeskops.com');
    expect(trapped.pathname).toBe('/api/:ep?source=:src');
    expect(trapped.search).toBe('*');
    const trappedHash = new URLPattern(
      '/api/:ep?source=:src#sec',
      'https://dashboard.bookdeskops.com',
    );
    expect(trappedHash.search).toBe('');
    const escaped = new URLPattern(
      '/api/:ep\\?source=:src([^&]+)',
      'https://dashboard.bookdeskops.com',
    );
    expect(escaped.search).toBe('source=:src([^&]+)');
    expect(
      escaped.exec('https://dashboard.bookdeskops.com/api/live-bets?source=file')?.search.groups
        .src,
    ).toBe('file');

    // Unescaped '+' throws in search; escapeUrlPatternText prevents it.
    expect(() => new URLPattern({ search: 'q=a+b' })).toThrow(TypeError);
    expect(escapeUrlPatternText('a+b?c:d*e(f){g}')).toBe('a\\+b\\?c\\:d\\*e\\(f\\)\\{g\\}');
    const literalPlus = buildExactQueryPattern({ q: 'a+b' });
    expect(literalPlus.test('https://x.test/?q=a+b')).toBe(true);
    expect(literalPlus.test('https://x.test/?q=a%20b')).toBe(false);

    // Bounded query param pattern rejects prefix collisions and empty values.
    const sourcePat = buildQueryParamPattern('source');
    expect(sourcePat.exec('https://x.test/?limit=10&source=auto&x=1')?.search.groups.value).toBe(
      'auto',
    );
    expect(sourcePat.test('https://x.test/?mysource=evil')).toBe(false);
    expect(sourcePat.test('https://x.test/?source=')).toBe(false);

    // Duplicate-key contrast: greedy leading * in URLPattern captures LAST; URLSearchParams returns ALL.
    const dupUrl = 'https://x.test/?k=first&k=second';
    expect(buildQueryParamPattern('k').exec(dupUrl)?.search.groups.value).toBe('second');
    expect(readQueryParamAll(dupUrl, 'k')).toEqual(['first', 'second']);

    // Empty search forbids query parameters while accepting bare trailing '?'.
    const noQuery = buildExactQueryPattern({});
    expect(noQuery.test('https://x.test/health')).toBe(true);
    expect(noQuery.test('https://x.test/health?')).toBe(true);
    expect(noQuery.test('https://x.test/health?a=1')).toBe(false);

    // R2 search patterns match SigV4 params case-insensitively.
    expect(
      R2_SEARCH_PATTERNS.sigV4Expires.exec('https://x.test/?X-Amz-Expires=300&a=1')?.search.groups
        .value,
    ).toBe('300');
    expect(R2_SEARCH_PATTERNS.sigV4Expires.test('https://x.test/?X-Amz-Expires=nope')).toBe(false);
  });

  test('every exported REMOTE_URL_PATTERNS, R2_URL_PATTERNS, and ROUTE_PATTERNS forbids credentials', () => {
    for (const [name, pattern] of Object.entries(REMOTE_URL_PATTERNS)) {
      const info = inspectUrlPattern(pattern);
      expect(info.allowsCredentials, `REMOTE_URL_PATTERNS.${name}`).toBe(false);
      if (
        name !== 'fantasy402Bridge' &&
        name !== 'fantasy402BridgeV1' &&
        name !== 'cloudflareAccessPath'
      ) {
        expect(info.allowsAnyPort, `REMOTE_URL_PATTERNS.${name} port`).toBe(false);
      }
    }
    for (const [name, pattern] of Object.entries(R2_URL_PATTERNS)) {
      const info = inspectUrlPattern(pattern);
      expect(info.allowsCredentials, `R2_URL_PATTERNS.${name}`).toBe(false);
      if (
        name === 's3PathStyle' ||
        name === 's3VirtualHosted' ||
        name === 'publicDev' ||
        name === 'canonicalUri' ||
        name === 'localSidecarFile'
      ) {
        expect(info.allowsAnyPort, `R2_URL_PATTERNS.${name} port`).toBe(false);
      }
    }
    for (const [name, pattern] of Object.entries(ROUTE_PATTERNS)) {
      expect(inspectUrlPattern(pattern).allowsCredentials, `ROUTE_PATTERNS.${name}`).toBe(false);
    }
  });

  test('static contract: no uppercase/colon protocol literals in src/ URLPattern definitions', async () => {
    const rootDir = join(import.meta.dirname, '..', '..');
    const offenders: string[] = [];

    for await (const rel of new Bun.Glob('src/**/*.ts').scan({ cwd: rootDir, onlyFiles: true })) {
      if (rel.endsWith('.test.ts')) continue;
      const source = await Bun.file(join(rootDir, rel)).text();
      offenders.push(...findUppercaseProtocolPatternOffenders(source, rel));
    }
    expect(offenders).toEqual([]);
  });

  test('static contract: search-bearing URLPatterns must use URLPatternInit object form', async () => {
    const rootDir = join(import.meta.dirname, '..', '..');
    const offenders: string[] = [];

    for (const glob of ['src/**/*.ts', 'scripts/**/*.ts'] as const) {
      for await (const rel of new Bun.Glob(glob).scan({ cwd: rootDir, onlyFiles: true })) {
        if (rel.endsWith('.test.ts')) continue;
        const rawSource = await Bun.file(join(rootDir, rel)).text();
        offenders.push(...findSearchStringPatternOffenders(rawSource, rel));
      }
    }
    expect(offenders).toEqual([]);
  });

  test('static scanner helpers flag offenders and honor single-line, multiline, and comment boundaries', () => {
    expect(
      findSearchStringPatternOffenders("new URLPattern('/a?b=1', 'https://x.test');", 'fixture.ts'),
    ).toEqual(['fixture.ts:1: /a?b=1']);

    expect(
      findSearchStringPatternOffenders(
        "new URLPattern(\n  '/a?b=1',\n  'https://x.test',\n);",
        'fixture.ts',
      ),
    ).toEqual(['fixture.ts:1: /a?b=1']);

    expect(
      findSearchStringPatternOffenders(
        "new URLPattern('/a?b=1', 'https://x.test'); // urlpattern-allow-string-form",
        'fixture.ts',
      ),
    ).toEqual([]);

    expect(
      findSearchStringPatternOffenders(
        "new URLPattern(\n  '/a?b=1', // urlpattern-allow-string-form\n  'https://x.test',\n);",
        'fixture.ts',
      ),
    ).toEqual([]);

    expect(
      findSearchStringPatternOffenders(
        "new URLPattern( // urlpattern-allow-string-form\n  '/a?b=1',\n  'https://x.test',\n);",
        'fixture.ts',
      ),
    ).toEqual([]);

    expect(
      findSearchStringPatternOffenders(
        "// new URLPattern('/a?b=1')\n/* new URLPattern('/a?b=1') */\nnew URLPattern('/api/:id', 'https://x.test');",
        'fixture.ts',
      ),
    ).toEqual([]);

    expect(
      findUppercaseProtocolPatternOffenders(
        [
          "new URLPattern({ protocol: 'HTTPS:', hostname: 'x.test' });",
          "createStrictUrlPattern({ protocol: 'http:', hostname: 'x.test' });",
          "createStrictUrlPattern({ protocol: ':scheme(r2|s3)', hostname: ':bucket' });",
          "new URLPattern({ protocol: 'https', hostname: 'x.test' });",
          "// new URLPattern({ protocol: 'HTTP:', hostname: 'x.test' });",
        ].join('\n'),
        'fixture.ts',
      ),
    ).toEqual(['fixture.ts: protocol="HTTPS:"', 'fixture.ts: protocol="http:"']);
  });

  test('buildServerUrlPattern escapes IPv6, toAscii/toUnicode handle IDN, and toNodeHttpOptions bridges node:url', () => {
    const v6 = buildServerAddress({ protocol: 'http', hostname: '::1', port: 8791 });
    const pat = buildServerUrlPattern(v6, { pathname: '/mcp', search: '' });
    expect(pat.hostname).toBe('[\\:\\:1]');
    expect(pat.test('http://[::1]:8791/mcp')).toBe(true);
    expect(pat.test('http://[::1]:8792/mcp')).toBe(false);
    expect(pat.test('http://u:p@[::1]:8791/mcp')).toBe(false);
    expect(pat.test('http://[::1]:8791/mcp?x=1')).toBe(false);

    expect(toAsciiHostname('bücher.example')).toBe('xn--bcher-kva.example');
    expect(toUnicodeHostname('xn--bcher-kva.example')).toBe('bücher.example');
    expect(toAsciiHostname('[::1]')).toBe('::1');

    const httpOpts = toNodeHttpOptions(v6, '/mcp', { a: 1 });
    expect(httpOpts.protocol).toBe('http:');
    expect(httpOpts.hostname).toBe('::1');
    expect(httpOpts.port).toBe(8791);
    expect(httpOpts.path).toBe('/mcp?a=1');
  });
});
