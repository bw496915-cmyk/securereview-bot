import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  cleanBotArtifacts,
  inspectBotProcessStatus,
  runBotProcessCli,
  stopBotProcesses,
} from './bot-process.ts';

const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function makeFixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bot-process-'));
  tempDirs.push(dir);
  await mkdir(join(dir, 'data'), { recursive: true });
  return dir;
}

describe('scripts/bot-process', () => {
  test('inspectBotProcessStatus reports stopped, running, stale, orphan, dev-server, and heartbeat health', async () => {
    const empty = await makeFixture();
    const stopped = await inspectBotProcessStatus({
      rootDir: empty,
      isAlive: () => false,
      describeProcess: () => Promise.resolve(null),
      listProcessTree: () => Promise.resolve([]),
    });
    expect(stopped.state).toBe('stopped');
    expect(stopped.runningPids).toEqual([]);
    expect(stopped.orphanBotPids).toEqual([]);
    expect(stopped.devServerPids).toEqual([]);
    expect(stopped.stalePids).toEqual([]);
    expect(stopped.heartbeatStale).toBe(false);

    const runningDir = await makeFixture();
    const nowMs = Date.parse('2026-12-24T12:05:00Z');
    await writeFile(join(runningDir, '.bot.pid'), '4242\n');
    await writeFile(
      join(runningDir, 'data', 'telegram-poller.lock.json'),
      JSON.stringify({
        pid: 4242,
        role: 'bot-cli',
        startedAt: '2026-12-24T12:00:00Z',
        heartbeatAt: '2026-12-24T12:01:00Z',
        hostname: 'test',
      }),
    );
    const running = await inspectBotProcessStatus({
      rootDir: runningDir,
      now: () => nowMs,
      isAlive: (pid) => pid === 4242,
      describeProcess: () => Promise.resolve('bun --no-orphans bot-cli.ts'),
      listProcessTree: () =>
        Promise.resolve([
          { pid: 4242, parentPid: 1, name: 'bun.exe', commandLine: 'bun bot-cli.ts' },
          { pid: 7777, parentPid: 1, name: 'bun.exe', commandLine: 'bun bot-cli.ts' },
          {
            pid: 8888,
            parentPid: 1,
            name: 'bun.exe',
            commandLine: 'bun scripts/dev-server.ts --port=8788',
          },
          {
            pid: 9001,
            parentPid: 1,
            name: 'pwsh.exe',
            commandLine: 'pwsh.exe -Command "bun fmt bot-cli.ts && bun run bot:status"',
          },
        ]),
    });
    expect(running.state).toBe('running');
    expect(running.runningPids).toEqual([4242, 7777]);
    expect(running.orphanBotPids).toEqual([7777]);
    expect(running.devServerPids).toEqual([8888]);
    expect(running.stalePids).toEqual([]);
    expect(running.uptimeSec).toBe(300);
    expect(running.heartbeatAgeSec).toBe(240);
    expect(running.heartbeatStale).toBe(true);

    const recycled = await inspectBotProcessStatus({
      rootDir: runningDir,
      isAlive: (pid) => pid === 4242,
      describeProcess: () => Promise.resolve('notepad.exe'),
      listProcessTree: () => Promise.resolve([]),
    });
    expect(recycled.state).toBe('stale');
    expect(recycled.runningPids).toEqual([]);
    expect(recycled.stalePids).toEqual([4242]);
  });

  test('cleanBotArtifacts cleans stale files and refuses while a verified bot is running', async () => {
    const staleDir = await makeFixture();
    await writeFile(join(staleDir, '.bot.pid'), '9999\n');
    await writeFile(
      join(staleDir, 'data', 'telegram-poller.lock.json'),
      JSON.stringify({ pid: 9999, role: 'bot-cli', startedAt: '', heartbeatAt: '', hostname: 't' }),
    );
    const cleaned = await cleanBotArtifacts({
      rootDir: staleDir,
      isAlive: () => false,
      describeProcess: () => Promise.resolve(null),
      listProcessTree: () => Promise.resolve([]),
    });
    expect(cleaned.refusedBecauseRunning).toEqual([]);
    expect(cleaned.cleanedFiles).toHaveLength(2);
    expect(await Bun.file(join(staleDir, '.bot.pid')).exists()).toBe(false);
    expect(await Bun.file(join(staleDir, 'data', 'telegram-poller.lock.json')).exists()).toBe(
      false,
    );

    const liveDir = await makeFixture();
    await writeFile(join(liveDir, '.bot.pid'), '4242\n');
    const refused = await cleanBotArtifacts({
      rootDir: liveDir,
      isAlive: (pid) => pid === 4242,
      describeProcess: () => Promise.resolve('bun bot-cli.ts'),
      listProcessTree: () => Promise.resolve([]),
    });
    expect(refused.refusedBecauseRunning).toEqual([4242]);
    expect(refused.cleanedFiles).toEqual([]);
    expect(await Bun.file(join(liveDir, '.bot.pid')).exists()).toBe(true);
  });

  test('stopBotProcesses terminates tracked + orphan bots, optional dev-server (--all), refuses non-bot PIDs, and cleans stale files', async () => {
    const dir = await makeFixture();
    await writeFile(join(dir, '.bot.pid'), '5001\n');
    await writeFile(
      join(dir, 'data', 'telegram-poller.lock.json'),
      JSON.stringify({
        pid: 5002,
        role: 'bot-cli',
        startedAt: '2026-12-24T00:00:00Z',
        heartbeatAt: '2026-12-24T00:00:10Z',
        hostname: 'test',
      }),
    );

    const alive = new Set([5001, 5002, 5003, 5004]);
    const killed: Array<{ pid: number; allowDevServer: boolean }> = [];
    const res = await stopBotProcesses({
      rootDir: dir,
      includeDevServer: true,
      isAlive: (pid) => alive.has(pid),
      describeProcess: (pid) =>
        Promise.resolve(pid === 5001 ? 'bun bot-cli.ts' : 'chrome.exe --profile'),
      listProcessTree: () =>
        Promise.resolve([
          { pid: 5001, parentPid: 1, name: 'bun.exe', commandLine: 'bun bot-cli.ts' },
          { pid: 5003, parentPid: 1, name: 'bun.exe', commandLine: 'bun bot.ts' },
          {
            pid: 5004,
            parentPid: 1,
            name: 'bun.exe',
            commandLine: 'bun scripts/dev-server.ts --port=8788',
          },
        ]),
      terminateProcessTree: (pid, allowDevServer = false) => {
        killed.push({ pid, allowDevServer });
        alive.delete(pid);
        return Promise.resolve(true);
      },
    });
    expect(killed).toEqual([
      { pid: 5001, allowDevServer: false },
      { pid: 5003, allowDevServer: false },
      { pid: 5004, allowDevServer: true },
    ]);
    expect(res.stoppedPids).toEqual([5001, 5003]);
    expect(res.stoppedDevServerPids).toEqual([5004]);
    expect(res.skippedNonBotPids).toEqual([5002]);
    expect(res.remainingRunningPids).toEqual([]);
    expect(res.cleanedFiles).toHaveLength(2);
    expect(await Bun.file(join(dir, '.bot.pid')).exists()).toBe(false);
    expect(await Bun.file(join(dir, 'data', 'telegram-poller.lock.json')).exists()).toBe(false);
  });

  test('runBotProcessCli supports help, status --json, clean --json, stop --all --json, and rejects unknown commands/flags', async () => {
    const dir = await makeFixture();
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      options: {
        rootDir: dir,
        isAlive: () => false,
        describeProcess: () => Promise.resolve(null),
        listProcessTree: () => Promise.resolve([]),
      },
    };
    expect(await runBotProcessCli(['--help'], io)).toBe(0);
    expect(out.join('\n')).toContain('bot:clean');

    out.length = 0;
    expect(await runBotProcessCli(['status', '--json'], io)).toBe(0);
    expect(JSON.parse(out.join('\n'))).toMatchObject({ state: 'stopped' });

    out.length = 0;
    expect(await runBotProcessCli(['clean', '--json'], io)).toBe(0);
    expect(JSON.parse(out.join('\n'))).toMatchObject({
      cleanedFiles: [],
      refusedBecauseRunning: [],
    });

    out.length = 0;
    expect(await runBotProcessCli(['stop', '--all', '--json'], io)).toBe(0);
    expect(JSON.parse(out.join('\n'))).toMatchObject({
      stoppedPids: [],
      stoppedDevServerPids: [],
      remainingRunningPids: [],
    });

    expect(await runBotProcessCli(['status', '--all'], io)).toBe(2);
    expect(await runBotProcessCli(['unknown'], io)).toBe(2);
    expect(err.length).toBeGreaterThanOrEqual(2);
  });
});
