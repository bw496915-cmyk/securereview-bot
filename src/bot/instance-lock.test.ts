import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  acquireTelegramPollerLock,
  collectDescendantPids,
  isBotProcessCommandLine,
  isProtectedProcessEntry,
  parsePosixPsOutput,
  type PollerLockIo,
  type ProcessTreeInfo,
} from './instance-lock.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const d of tempDirs.splice(0)) {
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

async function makeTempLockPath(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'poller-lock-test-'));
  tempDirs.push(d);
  return join(d, 'nested', 'poller.lock.json');
}

function memIo(initial?: Record<string, string>) {
  const files = new Map<string, string>(Object.entries(initial ?? {}));
  const io: PollerLockIo = {
    readFile(path: string) {
      const v = files.get(path);
      return v !== undefined ? Promise.resolve(v) : Promise.reject(new Error('ENOENT'));
    },
    writeFileAtomic(path: string, content: string) {
      files.set(path, content);
      return Promise.resolve();
    },
    mkdirp(_path: string) {
      return Promise.resolve();
    },
    remove(path: string) {
      files.delete(path);
      return Promise.resolve();
    },
    removeSync(path: string) {
      files.delete(path);
    },
    writeFileAtomicSync(path: string, content: string) {
      files.set(path, content);
    },
  };
  return { files, io };
}

describe('telegram poller single-instance lock', () => {
  test('acquires cleanly on fresh lock path and removes only its own lock on release', async () => {
    const lockPath = await makeTempLockPath();
    const h1 = await acquireTelegramPollerLock({
      lockPath,
      role: 'bot-cli',
      pid: 5001,
      mode: 'takeover',
      heartbeatMs: 0,
      io: undefined,
    });
    expect(h1.acquired).toBe(true);
    const raw = JSON.parse(await readFile(lockPath, 'utf8')) as { pid?: number; role?: string };
    expect(raw.pid).toBe(5001);
    expect(raw.role).toBe('bot-cli');
    await h1.release();
    await expect(readFile(lockPath, 'utf8')).rejects.toThrow();
  });

  test('refuse mode refuses to poll when a verified live bot holds the lock (prevents 409 Conflict)', async () => {
    const lockPath = await makeTempLockPath();
    const { io } = memIo({
      [lockPath]: JSON.stringify({
        pid: 1111,
        role: 'bot-cli',
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
        hostname: 'host',
      }),
    });
    let terminateCalled = 0;
    const h = await acquireTelegramPollerLock({
      lockPath,
      role: 'bot.ts (telegram-bot.ts automation runner)',
      mode: 'refuse',
      pid: 2222,
      isAlive: (pid) => pid === 1111,
      describeProcess: (pid) => Promise.resolve(pid === 1111 ? 'bun.exe bot-cli.ts' : null),
      terminateProcessTree: () => {
        terminateCalled += 1;
        return Promise.resolve(true);
      },
      io,
      heartbeatMs: 0,
    });
    expect(h.acquired).toBe(false);
    expect(h.reason).toContain('409 Conflict');
    expect(terminateCalled).toBe(0);
    await h.release(); // non-owner release must be a safe no-op
    expect(await io.readFile(lockPath)).toContain('1111');
  });

  test('takeover mode terminates a verified prior bot poller and acquires the lock', async () => {
    const lockPath = await makeTempLockPath();
    const { io } = memIo({
      [lockPath]: JSON.stringify({
        pid: 3333,
        role: 'bot-cli',
        startedAt: new Date(Date.now() - 60_000).toISOString(),
        heartbeatAt: new Date().toISOString(),
        hostname: 'host',
      }),
    });
    const terminated: number[] = [];
    const h = await acquireTelegramPollerLock({
      lockPath,
      role: 'bot-cli',
      mode: 'takeover',
      pid: 4444,
      isAlive: (pid) => pid === 3333 && !terminated.includes(3333),
      describeProcess: (pid) =>
        Promise.resolve(pid === 3333 ? 'C:\\bun\\bun.exe C:\\proj\\bot-cli.ts' : null),
      terminateProcessTree: (pid) => {
        terminated.push(pid);
        return Promise.resolve(true);
      },
      io,
      heartbeatMs: 0,
    });
    expect(h.acquired).toBe(true);
    expect(terminated).toEqual([3333]);
    expect(h.holder?.pid).toBe(4444);
    await h.release();
  });

  test('takeover NEVER kills an unrelated non-bot process that reused a stale PID, and reclaims stale lock', async () => {
    const lockPath = await makeTempLockPath();
    const { io } = memIo({
      [lockPath]: JSON.stringify({
        pid: 1696,
        role: 'bot-cli',
        startedAt: '2026-12-12T00:00:00Z',
        heartbeatAt: '2026-12-12T00:00:00Z',
        hostname: 'host',
      }),
    });
    const terminated: number[] = [];
    const h = await acquireTelegramPollerLock({
      lockPath,
      role: 'bot-cli',
      mode: 'takeover',
      pid: 5555,
      isAlive: () => true,
      describeProcess: () =>
        Promise.resolve('cloudflared.exe tunnel run --token eyJh... (system service)'),
      terminateProcessTree: (pid) => {
        terminated.push(pid);
        return Promise.resolve(true);
      },
      io,
      heartbeatMs: 0,
    });
    expect(h.acquired).toBe(true);
    expect(terminated).toEqual([]);
    expect(terminated).not.toContain(1696);
    await h.release();
  });

  test('dead prior PID lock is treated as stale and reclaimed without describe/terminate', async () => {
    const lockPath = await makeTempLockPath();
    const { io } = memIo({
      [lockPath]: '{not valid json',
    });
    let described = 0;
    const h = await acquireTelegramPollerLock({
      lockPath,
      role: 'bot-cli',
      mode: 'refuse',
      pid: 6666,
      describeProcess: () => {
        described += 1;
        return Promise.resolve(null);
      },
      io,
      heartbeatMs: 0,
    });
    expect(h.acquired).toBe(true);
    expect(described).toBe(0);
    await h.release();
  });

  test('real filesystem integration: second lock sees first while held and acquires after release', async () => {
    const lockPath = await makeTempLockPath();
    const first = await acquireTelegramPollerLock({
      lockPath,
      role: 'first',
      pid: 7771,
      mode: 'refuse',
      isAlive: () => true,
      describeProcess: () => Promise.resolve('bun bot-cli.ts'),
      heartbeatMs: 0,
    });
    const second = await acquireTelegramPollerLock({
      lockPath,
      role: 'second',
      pid: 7772,
      mode: 'refuse',
      isAlive: () => true,
      describeProcess: () => Promise.resolve('bun bot-cli.ts'),
      heartbeatMs: 0,
    });
    expect(first.acquired).toBe(true);
    expect(second.acquired).toBe(false);
    await second.release();
    await first.release();
    const third = await acquireTelegramPollerLock({
      lockPath,
      role: 'third',
      pid: 7773,
      mode: 'refuse',
      heartbeatMs: 0,
    });
    expect(third.acquired).toBe(true);
    await third.release();
  });

  test('process tree collection protects system tunnel processes and bot command line matcher', () => {
    const tree: ProcessTreeInfo[] = [
      { pid: 100, parentPid: 1, name: 'bun.exe', commandLine: 'bun bot-cli.ts' },
      {
        pid: 101,
        parentPid: 100,
        name: 'ssh.exe',
        commandLine: 'ssh -R 80:localhost:8787 ssh.localhost.run',
      },
      { pid: 102, parentPid: 101, name: 'cmd.exe', commandLine: 'cmd child' },
      {
        pid: 1696,
        parentPid: 100,
        name: 'cloudflared.exe',
        commandLine: 'cloudflared.exe tunnel run --token abc',
      },
      { pid: 200, parentPid: 1, name: 'bun.exe', commandLine: 'bun unrelated-server.ts' },
    ];
    const victims = collectDescendantPids(100, tree, 9999);
    expect(victims).toContain(102);
    expect(victims).toContain(101);
    expect(victims.indexOf(102)).toBeLessThan(victims.indexOf(101));
    expect(victims).not.toContain(1696);
    expect(victims).not.toContain(200);
    expect(isProtectedProcessEntry(tree[3]!)).toBe(true);
    expect(isBotProcessCommandLine('bun.exe bot-cli.ts')).toBe(true);
    expect(isBotProcessCommandLine('bun.exe bot.ts')).toBe(true);
    expect(isBotProcessCommandLine('cloudflared.exe tunnel run --token abc')).toBe(false);
  });

  test('parsePosixPsOutput parses metrics-enabled and legacy ps output cleanly', () => {
    const nowMs = Date.parse('2026-12-26T00:00:00.000Z');
    const metricsSample = [
      '  420   1 131072 7200 bun bun --cwd /srv audit-mcp-server.ts',
      '  421 420      0   60 bun bun bot-cli.ts',
      'malformed header line',
    ].join('\n');
    expect(parsePosixPsOutput(metricsSample, { withMetrics: true, nowMs })).toEqual([
      {
        pid: 420,
        parentPid: 1,
        name: 'bun',
        commandLine: 'bun --cwd /srv audit-mcp-server.ts',
        startedAt: '2026-12-25T22:00:00.000Z',
        rssBytes: 131072 * 1024,
        privBytes: null,
      },
      {
        pid: 421,
        parentPid: 420,
        name: 'bun',
        commandLine: 'bun bot-cli.ts',
        startedAt: '2026-12-25T23:59:00.000Z',
        rssBytes: null,
        privBytes: null,
      },
    ]);

    const legacySample = '  510   1 bun bun --no-orphans bot-cli.ts\n';
    expect(parsePosixPsOutput(legacySample, { withMetrics: false })).toEqual([
      {
        pid: 510,
        parentPid: 1,
        name: 'bun',
        commandLine: 'bun --no-orphans bot-cli.ts',
        startedAt: null,
        rssBytes: null,
        privBytes: null,
      },
    ]);
  });
});
