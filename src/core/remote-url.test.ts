import { describe, expect, test } from 'bun:test';

import {
  buildQueryParams,
  buildRemoteTlsFetchOptions,
  canParseRemoteUrl,
  classifyRemoteUrl,
  isCloudflareAccessRedirectUrl,
  parseRemoteUrl,
  redactUrlQueryParams,
  REMOTE_URL_PATTERNS,
  requireRemoteHttpUrl,
  resolveRemoteTlsServerName,
  resolveSameOriginSafeRedirect,
  withUrlQuery,
} from './remote-url.ts';

describe('remote-url Bun 1.5 global URL, URLPattern, and TLS serverName helpers', () => {
  test('parseRemoteUrl and canParseRemoteUrl use global URL.parse / URL.canParse safely', () => {
    expect(parseRemoteUrl('')).toBeNull();
    expect(parseRemoteUrl('   ')).toBeNull();
    expect(parseRemoteUrl('not a url')).toBeNull();
    expect(canParseRemoteUrl('https://api.telegram.org/bot1:a/getMe')).toBe(true);
    expect(canParseRemoteUrl('/api/health', 'https://example.test')).toBe(true);
    expect(canParseRemoteUrl('://bad')).toBe(false);
    expect(parseRemoteUrl('  /api/health  ', 'https://example.test')?.href).toBe(
      'https://example.test/api/health',
    );
  });

  test('requireRemoteHttpUrl enforces scheme and rejects embedded credentials', () => {
    expect(
      requireRemoteHttpUrl('https://dashboard.bookdeskops.com', {
        label: 'FANTASY402_BRIDGE_URL',
      }).origin,
    ).toBe('https://dashboard.bookdeskops.com');
    expect(() =>
      requireRemoteHttpUrl('http://dashboard.bookdeskops.com', { label: 'bridge' }),
    ).toThrow(/https:/);
    expect(
      requireRemoteHttpUrl('http://127.0.0.1:8787', { allowHttp: true, label: 'local' }).port,
    ).toBe('8787');
    expect(() =>
      requireRemoteHttpUrl('https://user:pass@example.test/', { label: 'secretUrl' }),
    ).toThrow(/credentials/);
    expect(() => requireRemoteHttpUrl('not-a-url', { label: 'broken' })).toThrow(/Invalid broken/);
  });

  test('resolveRemoteTlsServerName and buildRemoteTlsFetchOptions honor RFC 6066 SNI rules', () => {
    expect(resolveRemoteTlsServerName('https://API.Telegram.ORG./bot1:a/getMe')).toBe(
      'api.telegram.org',
    );
    expect(resolveRemoteTlsServerName('http://api.telegram.org/')).toBeNull();
    expect(resolveRemoteTlsServerName('https://93.184.216.34/path')).toBeNull();
    expect(resolveRemoteTlsServerName('https://[2606:2800:220:1:248:1893:25c8:1946]/')).toBeNull();
    expect(resolveRemoteTlsServerName('https://93.184.216.34/path', 'CDN.Example.COM.')).toBe(
      'cdn.example.com',
    );
    expect(resolveRemoteTlsServerName('http://93.184.216.34/path', 'cdn.example.com')).toBeNull();

    expect(buildRemoteTlsFetchOptions('https://plive.sportswidgets.pro/manager-tools/')).toEqual({
      tls: { serverName: 'plive.sportswidgets.pro' },
    });
    expect(buildRemoteTlsFetchOptions('http://127.0.0.1:8787/api/health')).toEqual({});
    expect(buildRemoteTlsFetchOptions('https://127.0.0.1:8443/')).toEqual({});
  });

  test('isCloudflareAccessRedirectUrl and resolveSameOriginSafeRedirect enforce origin and Access guards', () => {
    expect(
      isCloudflareAccessRedirectUrl(
        'https://team.cloudflareaccess.com/cdn-cgi/access/login',
        'https://dashboard.bookdeskops.com/api/kpis',
      ),
    ).toBe(true);
    expect(
      isCloudflareAccessRedirectUrl(
        '/cdn-cgi/access/login?next=/api/kpis',
        'https://dashboard.bookdeskops.com/api/kpis',
      ),
    ).toBe(true);
    expect(
      isCloudflareAccessRedirectUrl(
        '/api/v1/live-bets?source=file',
        'https://dashboard.bookdeskops.com/api/live-bets?source=file',
      ),
    ).toBe(false);

    expect(
      resolveSameOriginSafeRedirect(
        '/api/v1/live-bets?source=file',
        'https://dashboard.bookdeskops.com/api/live-bets?source=file',
        'https://dashboard.bookdeskops.com',
      )?.href,
    ).toBe('https://dashboard.bookdeskops.com/api/v1/live-bets?source=file');
    expect(
      resolveSameOriginSafeRedirect(
        'https://evil.example.test/api/v1/live-bets',
        'https://dashboard.bookdeskops.com/api/live-bets',
        'https://dashboard.bookdeskops.com',
      ),
    ).toBeNull();
    expect(
      resolveSameOriginSafeRedirect(
        '/cdn-cgi/access/login',
        'https://dashboard.bookdeskops.com/api/live-bets',
        'https://dashboard.bookdeskops.com',
      ),
    ).toBeNull();
  });

  test('classifyRemoteUrl matches all 15 URLPatterns and redacts Telegram bot token', () => {
    expect(Object.keys(REMOTE_URL_PATTERNS)).toHaveLength(15);

    const tg = classifyRemoteUrl('https://api.telegram.org/bot123456:SECRET/sendMessage');
    expect(tg.kind).toBe('telegram_bot_api');
    expect(tg.serverName).toBe('api.telegram.org');
    expect(tg.groups.token).toBe('[REDACTED]');
    expect(tg.groups.method).toBe('sendMessage');

    expect(classifyRemoteUrl('https://dashboard.bookdeskops.com/api/kpis').kind).toBe(
      'fantasy402_bridge',
    );
    const f402v1 = classifyRemoteUrl(
      'https://dashboard.bookdeskops.com/api/v1/live-wagers?source=file',
    );
    expect(f402v1.kind).toBe('fantasy402_bridge');
    expect(f402v1.groups).toEqual({ endpoint: 'live-wagers', version: 'v1' });

    const mtApi = classifyRemoteUrl('https://plive.sportswidgets.pro/api/v3/manager-tools/signin/');
    expect(mtApi.kind).toBe('manager_tools');
    expect(mtApi.serverName).toBe('plive.sportswidgets.pro');
    expect(mtApi.groups.sub).toBe('plive');

    const mtApp = classifyRemoteUrl('https://ppm.sportswidgets.pro/manager-tools/ajax.php');
    expect(mtApp.kind).toBe('manager_tools');
    expect(mtApp.serverName).toBe('ppm.sportswidgets.pro');

    expect(classifyRemoteUrl('https://mcp.bookdeskops.com/mcp').kind).toBe('bookdeskops_mcp');
    expect(classifyRemoteUrl('https://mcp-portal.bookdeskops.com/mcp').kind).toBe(
      'bookdeskops_mcp',
    );
    expect(classifyRemoteUrl('https://bookdeskops.com/').kind).toBe('bookdeskops_host');
    expect(classifyRemoteUrl('https://desk.bookdeskops.com/health').kind).toBe('bookdeskops_host');
    expect(classifyRemoteUrl('https://api.cloudflare.com/client/v4/zones').kind).toBe(
      'cloudflare_api',
    );
    expect(classifyRemoteUrl('https://mcp.cloudflare.com/mcp').kind).toBe('cloudflare_mcp');
    expect(classifyRemoteUrl('https://docs.mcp.cloudflare.com/mcp').kind).toBe('cloudflare_mcp');
    expect(classifyRemoteUrl('https://mcp.deepwiki.com/mcp').kind).toBe('deepwiki_mcp');
    expect(classifyRemoteUrl('https://api.githubcopilot.com/mcp/').kind).toBe('github_copilot_mcp');
    expect(classifyRemoteUrl('https://acct123.r2.cloudflarestorage.com/bucket/key').kind).toBe(
      'r2_s3',
    );
    expect(classifyRemoteUrl('https://myorg.cloudflareaccess.com/cdn-cgi/access/login').kind).toBe(
      'cloudflare_access',
    );
    expect(classifyRemoteUrl('https://example.org/unknown').kind).toBe('other');
    expect(classifyRemoteUrl('invalid').kind).toBe('other');
  });

  test('query helpers build params, clone URLs, remove null keys, and redact sensitive values', () => {
    expect(
      buildQueryParams({ a: 'x y', b: 2, c: true, skip: undefined, nil: null }).toString(),
    ).toBe('a=x+y&b=2&c=true');

    const original = new URL('https://example.test/path?keep=1&drop=2#frag');
    const updated = withUrlQuery(original, { drop: undefined, added: 'a b', keep: 3 });
    expect(updated?.toString()).toBe('https://example.test/path?keep=3&added=a+b#frag');
    expect(original.toString()).toBe('https://example.test/path?keep=1&drop=2#frag');
    expect(withUrlQuery('/rel', { x: 1 }, 'https://example.test/base/')?.href).toBe(
      'https://example.test/rel?x=1',
    );
    expect(withUrlQuery('not a url', { x: 1 })).toBeNull();

    expect(redactUrlQueryParams('https://example.test/p?api_key=secret&x=1', ['api_key'])).toBe(
      'https://example.test/p?api_key=REDACTED&x=1',
    );
    expect(redactUrlQueryParams('https://example.test/p?x=1', ['api_key'])).toBe(
      'https://example.test/p?x=1',
    );
    expect(redactUrlQueryParams('not a url', ['api_key'])).toBe('not a url');
    expect(
      redactUrlQueryParams(new URL('https://example.test/p?token=abc&token=def'), ['token'], '***'),
    ).toBe('https://example.test/p?token=***');
  });
});
