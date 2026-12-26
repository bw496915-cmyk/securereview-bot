import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runMtSessionCli } from './mt-session.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempSessionFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mt-session-cli-'));
  tempDirs.push(dir);
  return join(dir, 'mt-sessions.json');
}

function makeIo(env?: Record<string, string | undefined>, fetchImpl?: typeof fetch) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line),
      env,
      fetch: fetchImpl,
    },
  };
}

describe('scripts/mt-session CLI', () => {
  test('supports --help and rejects invalid --domain and unknown actions', async () => {
    const h = makeIo({});
    expect(await runMtSessionCli(['--help'], h.io)).toBe(0);
    expect(h.out.join('\n')).toContain('diagnose');
    expect(h.out.join('\n')).toContain('prune');

    const badDomain = makeIo({});
    expect(await runMtSessionCli(['status', '--domain=bogus'], badDomain.io)).toBe(1);
    expect(badDomain.err.join('\n')).toContain('Invalid --domain');

    const badAction = makeIo({});
    expect(await runMtSessionCli(['nope'], badAction.io)).toBe(1);
    expect(badAction.err.join('\n')).toContain('Unknown action: nope');
  });

  test('status and diagnose stay offline and never leak secret values', async () => {
    const sessionFile = await makeTempSessionFile();
    await Bun.write(
      sessionFile,
      JSON.stringify({
        gslive: {
          domain: 'gslive',
          origin: 'https://plive.sportswidgets.pro',
          cookie: 'GSID=top-secret-cookie',
          updatedAt: '2026-12-20T00:00:00.000Z',
        },
      }),
    );
    const env = {
      MANAGER_TOOLS_SESSION_FILE: sessionFile,
      GSBUILDER_MT_USERNAME: 'ppmuser',
      GSBUILDER_MT_PASSWORD: 'pw$#secret-value ',
    };

    const st = makeIo(env);
    expect(await runMtSessionCli(['status'], st.io)).toBe(0);
    const statusJson = JSON.parse(st.out.join('\n')) as {
      action: string;
      status: Array<{ domain: string; hasStoredSession: boolean; sessionLikelyExpired: boolean }>;
    };
    expect(statusJson.action).toBe('status');
    expect(statusJson.status.find((s) => s.domain === 'gslive')?.sessionLikelyExpired).toBe(true);
    expect(st.out.join('\n')).not.toContain('top-secret-cookie');

    const diag = makeIo(env);
    expect(await runMtSessionCli(['diagnose', '--domain=ppm'], diag.io)).toBe(0);
    const diagText = diag.out.join('\n');
    expect(diagText).not.toContain('pw$#secret-value');
    expect(diagText).not.toContain('top-secret-cookie');
    const diagJson = JSON.parse(diagText) as {
      action: string;
      domains: Array<{ env: { passwordLen: number; hasEdgeSpace: boolean } }>;
    };
    expect(diagJson.action).toBe('diagnose');
    expect(diagJson.domains[0]?.env.passwordLen).toBe(17);
    expect(diagJson.domains[0]?.env.hasEdgeSpace).toBe(true);
  });

  test('prune --dry-run reports would_prune, prune keeps live and removes expired, logout clears domain', async () => {
    const sessionFile = await makeTempSessionFile();
    await Bun.write(
      sessionFile,
      JSON.stringify({
        gslive: {
          domain: 'gslive',
          origin: 'https://plive.sportswidgets.pro',
          cookie: 'GSID=live-cookie',
          updatedAt: '2026-12-25T10:00:00.000Z',
        },
        gsbuilder: {
          domain: 'gsbuilder',
          origin: 'https://ppm.sportswidgets.pro',
          cookie: 'GSID=dead-cookie',
          updatedAt: '2026-12-24T01:00:00.000Z',
        },
      }),
    );
    const env = { MANAGER_TOOLS_SESSION_FILE: sessionFile, AUDIT_TOOLS_LIVE_NETWORK: '1' };
    const mockFetch = ((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('plive.sportswidgets.pro')) {
        return Promise.resolve(
          new Response(JSON.stringify({ r: { ganchrowSessionId: 'live-sess' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('', { status: 403 }));
    }) as unknown as typeof fetch;

    const dry = makeIo(env, mockFetch);
    expect(await runMtSessionCli(['prune', '--dry-run'], dry.io)).toBe(0);
    const dryJson = JSON.parse(dry.out.join('\n')) as {
      dryRun: boolean;
      results: Array<{ domain: string; status: string }>;
    };
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.results.map((r) => [r.domain, r.status])).toEqual([
      ['gslive', 'alive'],
      ['gsbuilder', 'would_prune'],
    ]);
    expect(await Bun.file(sessionFile).json()).toHaveProperty('gsbuilder');

    const pruned = makeIo(env, mockFetch);
    expect(await runMtSessionCli(['prune'], pruned.io)).toBe(0);
    const prunedJson = JSON.parse(pruned.out.join('\n')) as {
      dryRun: boolean;
      results: Array<{ domain: string; status: string }>;
    };
    expect(prunedJson.dryRun).toBe(false);
    expect(prunedJson.results.map((r) => [r.domain, r.status])).toEqual([
      ['gslive', 'alive'],
      ['gsbuilder', 'pruned'],
    ]);
    expect(Object.keys((await Bun.file(sessionFile).json()) as Record<string, unknown>)).toEqual([
      'gslive',
    ]);

    const logout = makeIo(env);
    expect(await runMtSessionCli(['logout', '--domain=plive'], logout.io)).toBe(0);
    expect(await Bun.file(sessionFile).exists()).toBe(false);
  });
});
