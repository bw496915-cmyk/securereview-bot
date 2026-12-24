import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  planMenuButton,
  readMiniAppApiKeyReadOnly,
  redactApiKey,
  resolveMiniappBaseUrl,
  withApiKeyQuery,
} from './bot-config-url.ts';
import {
  createTunnelSupervisor,
  shouldAcceptChat,
  shouldSkipScheduledRefresh,
} from './tunnel-supervisor.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('bot-config-url', () => {
  test('resolveMiniappBaseUrl precedence, trimming, and trailing slash stripping', () => {
    expect(
      resolveMiniappBaseUrl({
        MINIAPP_PUBLIC_URL: ' https://public.example.com/ ',
        TELEGRAM_MINIAPP_URL: 'https://tg.example.com',
        MINIAPP_URL: 'https://m.example.com',
        TELEGRAM_WEBAPP_URL: 'https://w.example.com',
      }),
    ).toBe('https://public.example.com');
    expect(
      resolveMiniappBaseUrl({
        TELEGRAM_MINIAPP_URL: 'https://tg.example.com///',
        MINIAPP_URL: 'https://m.example.com',
      }),
    ).toBe('https://tg.example.com');
    expect(resolveMiniappBaseUrl({ MINIAPP_URL: ' https://m.example.com/ ' })).toBe(
      'https://m.example.com',
    );
    expect(resolveMiniappBaseUrl({ TELEGRAM_WEBAPP_URL: 'https://w.example.com/' })).toBe(
      'https://w.example.com',
    );
    expect(resolveMiniappBaseUrl({ MINIAPP_PUBLIC_URL: '   ' })).toBeNull();
    expect(resolveMiniappBaseUrl({})).toBeNull();
  });

  test('withApiKeyQuery and redactApiKey', () => {
    const out = withApiKeyQuery('https://a.example.com/path?x=1', 'secret-key-123');
    expect(out).toContain('api_key=secret-key-123');
    expect(out).toContain('x=1');
    expect(redactApiKey(out)).not.toContain('secret-key-123');
    expect(redactApiKey(out)).toContain('api_key=REDACTED');
    expect(withApiKeyQuery('https://a.example.com', '')).toBe('https://a.example.com');
  });

  test('planMenuButton handles https + api key, http fallback, and missing URL', () => {
    const httpsPlan = planMenuButton({
      miniappUrl: 'https://mini.example.com',
      apiKey: 'super-secret-key',
    });
    expect(httpsPlan.mode).toBe('web_app');
    expect(httpsPlan.target).toContain('api_key=super-secret-key');
    expect(httpsPlan.displayTarget).not.toContain('super-secret-key');
    expect(httpsPlan.warning).toBeUndefined();

    const httpPlan = planMenuButton({ miniappUrl: 'http://localhost:8787', apiKey: 'k' });
    expect(httpPlan.mode).toBe('commands');
    expect(httpPlan.target).toBe('commands');
    expect(httpPlan.warning).toBeTruthy();

    const missingPlan = planMenuButton({ miniappUrl: null });
    expect(missingPlan.mode).toBe('commands');
    expect(missingPlan.target).toBe('commands');
    expect(missingPlan.warning).toBeTruthy();
  });

  test('readMiniAppApiKeyReadOnly uses env then file and never writes missing file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bot-key-test-'));
    tempDirs.push(dir);
    const keyPath = join(dir, 'miniapp-api-key.txt');
    expect(await readMiniAppApiKeyReadOnly({ MINIAPP_API_KEY: ' env-key ' }, keyPath)).toBe(
      'env-key',
    );
    expect(await readMiniAppApiKeyReadOnly({}, keyPath)).toBe('');
    await writeFile(keyPath, 'file-key-abcdefghijklmnop\n', 'utf8');
    expect(await readMiniAppApiKeyReadOnly({}, keyPath)).toBe('file-key-abcdefghijklmnop');
  });
});

describe('shouldAcceptChat', () => {
  test('empty allow-set allows all; non-empty checks membership', () => {
    expect(shouldAcceptChat(new Set(), '-100123')).toBe(true);
    expect(shouldAcceptChat(new Set(['-100123']), -100123)).toBe(true);
    expect(shouldAcceptChat(new Set(['-100123']), '-999')).toBe(false);
  });
});

describe('createTunnelSupervisor', () => {
  test('($a) empty initial URL + autoTunnel creates tunnel on first tick', async () => {
    let currentUrl = '';
    const menuCalls: Array<string | null> = [];
    let created = 0;
    const sup = createTunnelSupervisor({
      getCurrentUrl: () => currentUrl,
      autoTunnel: true,
      isHealthy: () => true,
      createTunnel: () => {
        created += 1;
        return { url: 'https://tun1.example.com', stop: () => {} };
      },
      applyTunnel: (url) => {
        currentUrl = url;
      },
      onMenuButton: (url) => {
        menuCalls.push(url);
      },
    });
    await sup.tick();
    expect(created).toBe(1);
    expect(currentUrl).toBe('https://tun1.example.com');
    expect(menuCalls).toEqual(['https://tun1.example.com']);
    expect(sup.isReconnecting()).toBe(false);
  });

  test('($a) failed reconnect clearing URL does not dead-end future ticks; healthy URL is a no-op', async () => {
    let currentUrl = 'https://old.example.com';
    let attempt = 0;
    const menuCalls: Array<string | null> = [];
    const sup = createTunnelSupervisor({
      getCurrentUrl: () => currentUrl,
      autoTunnel: true,
      isHealthy: (url) => url === 'https://new.example.com',
      createTunnel: () => {
        attempt += 1;
        if (attempt === 1) return null;
        return { url: 'https://new.example.com', stop: () => {} };
      },
      applyTunnel: (url) => {
        currentUrl = url;
      },
      onMenuButton: (url) => {
        menuCalls.push(url);
      },
    });

    await sup.tick();
    expect(currentUrl).toBe('');
    expect(attempt).toBe(1);
    expect(menuCalls).toEqual([null]);

    await sup.tick();
    expect(currentUrl).toBe('https://new.example.com');
    expect(attempt).toBe(2);
    expect(menuCalls).toEqual([null, 'https://new.example.com']);

    await sup.tick();
    expect(attempt).toBe(2);
    expect(menuCalls).toEqual([null, 'https://new.example.com']);
  });

  test('($a) throwing isHealthy / createTunnel / onMenuButton never wedges supervisor', async () => {
    let currentUrl = 'https://old.example.com';
    let shouldThrowHealth = true;
    let shouldThrowCreate = true;
    const errors: string[] = [];
    const sup = createTunnelSupervisor({
      getCurrentUrl: () => currentUrl,
      autoTunnel: true,
      isHealthy: () => {
        if (shouldThrowHealth) throw new Error('health boom');
        return true;
      },
      createTunnel: () => {
        if (shouldThrowCreate) throw new Error('create boom');
        return { url: 'https://recovered.example.com', stop: () => {} };
      },
      applyTunnel: (url) => {
        currentUrl = url;
      },
      onMenuButton: () => {
        if (shouldThrowHealth) throw new Error('menu boom');
      },
      onError: (msg) => {
        errors.push(msg);
      },
    });

    await sup.tick();
    expect(sup.isReconnecting()).toBe(false);
    expect(currentUrl).toBe('');

    shouldThrowHealth = false;
    await sup.tick();
    expect(sup.isReconnecting()).toBe(false);
    expect(currentUrl).toBe('');

    shouldThrowCreate = false;
    await sup.tick();
    expect(sup.isReconnecting()).toBe(false);
    expect(currentUrl).toBe('https://recovered.example.com');
    expect(errors.length).toBeGreaterThan(0);
  });

  test('($a) concurrent tick while in-flight does not start a second reconnect', async () => {
    let currentUrl = '';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let createCalls = 0;
    const sup = createTunnelSupervisor({
      getCurrentUrl: () => currentUrl,
      autoTunnel: true,
      isHealthy: () => true,
      createTunnel: async () => {
        createCalls += 1;
        await gate;
        return { url: 'https://slow.example.com', stop: () => {} };
      },
      applyTunnel: (url) => {
        currentUrl = url;
      },
      onMenuButton: () => {},
    });

    const first = sup.tick();
    await Bun.sleep(5);
    expect(sup.isReconnecting()).toBe(true);
    await sup.tick();
    expect(createCalls).toBe(1);
    release();
    await first;
    expect(sup.isReconnecting()).toBe(false);
    expect(currentUrl).toBe('https://slow.example.com');
  });

  test('failureThreshold ignores transient single failure, resets on healthy tick, and reconnects on consecutive failures', async () => {
    let currentUrl = 'https://steady.example.com';
    let healthy = false;
    let createCalls = 0;
    const menuCalls: Array<string | null> = [];
    const sup = createTunnelSupervisor({
      getCurrentUrl: () => currentUrl,
      autoTunnel: true,
      failureThreshold: 2,
      isHealthy: () => healthy,
      createTunnel: () => {
        createCalls += 1;
        return { url: 'https://replacement.example.com', stop: () => {} };
      },
      applyTunnel: (url) => {
        currentUrl = url;
      },
      onMenuButton: (url) => {
        menuCalls.push(url);
      },
    });

    await sup.tick();
    expect(currentUrl).toBe('https://steady.example.com');
    expect(createCalls).toBe(0);
    expect(menuCalls).toEqual([]);

    healthy = true;
    await sup.tick();
    expect(currentUrl).toBe('https://steady.example.com');
    expect(createCalls).toBe(0);

    healthy = false;
    await sup.tick();
    expect(currentUrl).toBe('https://steady.example.com');
    expect(createCalls).toBe(0);
    expect(menuCalls).toEqual([]);

    await sup.tick();
    expect(currentUrl).toBe('https://replacement.example.com');
    expect(createCalls).toBe(1);
    expect(menuCalls).toEqual([null, 'https://replacement.example.com']);
  });
});

describe('shouldSkipScheduledRefresh', () => {
  test('skips within half the interval unless forced or never succeeded', () => {
    expect(shouldSkipScheduledRefresh(0, 60_000, 100_000)).toBe(false);
    expect(shouldSkipScheduledRefresh(100_000, 60_000, 110_000)).toBe(true);
    expect(shouldSkipScheduledRefresh(100_000, 60_000, 129_999)).toBe(true);
    expect(shouldSkipScheduledRefresh(100_000, 60_000, 130_000)).toBe(false);
    expect(shouldSkipScheduledRefresh(100_000, 60_000, 110_000, true)).toBe(false);
    expect(shouldSkipScheduledRefresh(100_000, 0, 100_001)).toBe(false);
  });
});
