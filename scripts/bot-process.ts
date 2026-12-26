#!/usr/bin/env bun
/**
 * Local lifecycle CLI for SecureBot processes (`status`, `stop [--all]`, and `clean`).
 * Reads only `.bot.pid`, `data/telegram-poller.lock.json`, and the local OS process tree —
 * never touches `.env`, secrets, or any network endpoint.
 */
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  classifyMcpServerProcessCommandLine,
  describeWindowsProcessDefault,
  isBotProcessCommandLine,
  isDevServerProcessCommandLine,
  isProcessAliveDefault,
  listProcessTreeDefault,
  type McpServerRole,
  type PollerLockRecord,
  type ProcessTreeInfo,
  readPollerLockRecord,
  terminateBotProcessTree,
} from '../src/bot/instance-lock.ts';

export interface BotProcessOptions {
  rootDir?: string;
  lockPath?: string;
  pidPath?: string;
  heartbeatStaleSec?: number;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  describeProcess?: (pid: number) => Promise<string | null>;
  listProcessTree?: () => Promise<ProcessTreeInfo[]>;
  terminateProcessTree?: (pid: number, allowDevServer?: boolean) => Promise<boolean>;
}

export const MCP_STALE_AGE_HOURS = 24;
export const MCP_HIGH_RSS_MB = 512;
export const MCP_HIGH_PRIV_MB = 2048;

export interface McpServerProcessInfo {
  pid: number;
  role: McpServerRole;
  startedAt: string | null;
  ageHours: number | null;
  rssMb: number | null;
  privMb: number | null;
  reloadRecommended: boolean;
}

export interface BotProcessStatus {
  state: 'running' | 'stale' | 'stopped';
  pidPath: string;
  lockPath: string;
  pidFile: number | null;
  lock: PollerLockRecord | null;
  runningPids: number[];
  orphanBotPids: number[];
  devServerPids: number[];
  mcpServerPids: number[];
  mcpServers: McpServerProcessInfo[];
  stalePids: number[];
  uptimeSec: number | null;
  heartbeatAgeSec: number | null;
  heartbeatStale: boolean;
}

export interface BotStopResult {
  stoppedPids: number[];
  stoppedDevServerPids: number[];
  skippedNonBotPids: number[];
  cleanedFiles: string[];
  remainingRunningPids: number[];
}

export interface BotCleanResult {
  cleanedFiles: string[];
  refusedBecauseRunning: number[];
}

export interface BotProcessCliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  options?: BotProcessOptions;
}

const DEFAULT_HEARTBEAT_STALE_SEC = 120;

function defaultRootDir(): string {
  return resolve(import.meta.dirname, '..');
}

function resolvePaths(options: BotProcessOptions): { pidPath: string; lockPath: string } {
  const rootDir = resolve(options.rootDir ?? defaultRootDir());
  return {
    pidPath: options.pidPath ?? join(rootDir, '.bot.pid'),
    lockPath: options.lockPath ?? join(rootDir, 'data', 'telegram-poller.lock.json'),
  };
}

async function readPidFile(pidPath: string): Promise<number | null> {
  const file = Bun.file(pidPath);
  if (!(await file.exists())) return null;
  try {
    const raw = (await file.text()).trim();
    const num = Number(raw);
    return Number.isInteger(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

function ageSecFromIso(iso: string | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor((nowMs - parsed) / 1000));
}

const RUNTIME_NAME_RE = /^(?:bun|node|deno|securereview-bot)(?:\.exe)?$/i;

function isRuntimeProcessEntry(entry: ProcessTreeInfo): boolean {
  if (!entry.name) return true;
  return RUNTIME_NAME_RE.test(entry.name);
}

function collectAncestorPids(entries: readonly ProcessTreeInfo[], selfPid: number): Set<number> {
  const byPid = new Map<number, ProcessTreeInfo>();
  for (const entry of entries) byPid.set(entry.pid, entry);
  const ancestors = new Set<number>([selfPid]);
  let cur = byPid.get(selfPid);
  while (cur && cur.parentPid > 0 && !ancestors.has(cur.parentPid)) {
    ancestors.add(cur.parentPid);
    cur = byPid.get(cur.parentPid);
  }
  return ancestors;
}

function formatMcpServerSummary(m: McpServerProcessInfo): string {
  const details: string[] = [m.role];
  if (m.ageHours !== null) details.push(`${m.ageHours}h`);
  if (m.rssMb !== null) details.push(`${m.rssMb}MB`);
  if (m.privMb !== null) details.push(`${m.privMb}MB priv`);
  return `${m.pid} (${details.join(', ')})${m.reloadRecommended ? ' [RELOAD]' : ''}`;
}

function bytesToMb(bytes: number | null | undefined): number | null {
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0
    ? Math.round((bytes / (1024 * 1024)) * 10) / 10
    : null;
}

function discoverTreePids(
  entries: readonly ProcessTreeInfo[],
  selfPid: number,
  nowMs = Date.now(),
): {
  botPids: number[];
  devServerPids: number[];
  mcpServerPids: number[];
  mcpServers: McpServerProcessInfo[];
} {
  const ancestors = collectAncestorPids(entries, selfPid);
  const botSet = new Set<number>();
  const devSet = new Set<number>();
  const mcpByPid = new Map<number, McpServerProcessInfo>();
  for (const entry of entries) {
    if (entry.pid <= 4 || ancestors.has(entry.pid)) continue;
    if (!isRuntimeProcessEntry(entry)) continue;
    if (isBotProcessCommandLine(entry.commandLine)) {
      botSet.add(entry.pid);
    } else if (isDevServerProcessCommandLine(entry.commandLine)) {
      devSet.add(entry.pid);
    } else {
      const mcpRole = classifyMcpServerProcessCommandLine(entry.commandLine);
      if (mcpRole) {
        const startedAt =
          typeof entry.startedAt === 'string' && entry.startedAt ? entry.startedAt : null;
        const parsedStartMs = startedAt ? Date.parse(startedAt) : Number.NaN;
        const ageHours = Number.isFinite(parsedStartMs)
          ? Math.max(0, Math.round(((nowMs - parsedStartMs) / 3_600_000) * 10) / 10)
          : null;
        const rssMb = bytesToMb(entry.rssBytes);
        const privMb = bytesToMb(entry.privBytes);
        const reloadRecommended =
          (ageHours !== null && ageHours >= MCP_STALE_AGE_HOURS) ||
          (rssMb !== null && rssMb >= MCP_HIGH_RSS_MB) ||
          (privMb !== null && privMb >= MCP_HIGH_PRIV_MB);
        mcpByPid.set(entry.pid, {
          pid: entry.pid,
          role: mcpRole,
          startedAt,
          ageHours,
          rssMb,
          privMb,
          reloadRecommended,
        });
      }
    }
  }
  const mcpServers = [...mcpByPid.values()].sort((a, b) => a.pid - b.pid);
  return {
    botPids: [...botSet].sort((a, b) => a - b),
    devServerPids: [...devSet].sort((a, b) => a - b),
    mcpServerPids: mcpServers.map((m) => m.pid),
    mcpServers,
  };
}

async function removeArtifactFiles(pidPath: string, lockPath: string): Promise<string[]> {
  const [pidExists, lockExists] = await Promise.all([
    Bun.file(pidPath).exists(),
    Bun.file(lockPath).exists(),
  ]);
  const cleanedFiles: string[] = [];
  const removals: Array<Promise<void>> = [];
  if (pidExists) {
    cleanedFiles.push(pidPath);
    removals.push(rm(pidPath, { force: true }));
  }
  if (lockExists) {
    cleanedFiles.push(lockPath);
    removals.push(rm(lockPath, { force: true }));
  }
  await Promise.all(removals);
  return cleanedFiles;
}

export async function inspectBotProcessStatus(
  options: BotProcessOptions = {},
): Promise<BotProcessStatus> {
  const { pidPath, lockPath } = resolvePaths(options);
  const isAlive = options.isAlive ?? isProcessAliveDefault;
  const describeProcess = options.describeProcess ?? describeWindowsProcessDefault;
  const listTree = options.listProcessTree ?? listProcessTreeDefault;
  const nowMs = (options.now ?? Date.now)();
  const heartbeatStaleSec = options.heartbeatStaleSec ?? DEFAULT_HEARTBEAT_STALE_SEC;

  const [pidFile, lock, treeEntries] = await Promise.all([
    readPidFile(pidPath),
    readPollerLockRecord(lockPath),
    listTree().catch(() => [] as ProcessTreeInfo[]),
  ]);

  const trackedSet = new Set<number>();
  if (pidFile !== null) trackedSet.add(pidFile);
  if (lock?.pid) trackedSet.add(lock.pid);
  const trackedPids = [...trackedSet].sort((a, b) => a - b);

  const trackedChecks = await Promise.all(
    trackedPids.map(async (pid) => {
      if (!isAlive(pid)) return { pid, running: false };
      const cmdLine =
        treeEntries.find((e) => e.pid === pid)?.commandLine || (await describeProcess(pid));
      if (!cmdLine || !isBotProcessCommandLine(cmdLine)) {
        return { pid, running: false };
      }
      return { pid, running: true };
    }),
  );

  const runningSet = new Set<number>();
  const stalePids: number[] = [];
  for (const item of trackedChecks) {
    if (item.running) runningSet.add(item.pid);
    else stalePids.push(item.pid);
  }

  const {
    botPids: discoveredBotPids,
    devServerPids,
    mcpServerPids,
    mcpServers,
  } = discoverTreePids(treeEntries, process.pid, nowMs);
  const orphanBotPids: number[] = [];
  for (const pid of discoveredBotPids) {
    if (!trackedSet.has(pid)) orphanBotPids.push(pid);
    runningSet.add(pid);
  }
  const runningPids = [...runningSet].sort((a, b) => a - b);

  const hasArtifacts = pidFile !== null || lock !== null;
  const state: BotProcessStatus['state'] =
    runningPids.length > 0 ? 'running' : hasArtifacts ? 'stale' : 'stopped';

  const uptimeSec =
    runningPids.length > 0 && lock?.startedAt ? ageSecFromIso(lock.startedAt, nowMs) : null;
  const heartbeatAgeSec =
    runningPids.length > 0 && lock?.heartbeatAt ? ageSecFromIso(lock.heartbeatAt, nowMs) : null;
  const heartbeatStale =
    runningPids.length > 0 && heartbeatAgeSec !== null && heartbeatAgeSec > heartbeatStaleSec;

  return {
    state,
    pidPath,
    lockPath,
    pidFile,
    lock,
    runningPids,
    orphanBotPids,
    devServerPids,
    mcpServerPids,
    mcpServers,
    stalePids,
    uptimeSec,
    heartbeatAgeSec,
    heartbeatStale,
  };
}

export async function cleanBotArtifacts(options: BotProcessOptions = {}): Promise<BotCleanResult> {
  const status = await inspectBotProcessStatus(options);
  if (status.runningPids.length > 0) {
    return { cleanedFiles: [], refusedBecauseRunning: status.runningPids };
  }
  const cleanedFiles = await removeArtifactFiles(status.pidPath, status.lockPath);
  return { cleanedFiles, refusedBecauseRunning: [] };
}

export async function stopBotProcesses(
  options: BotProcessOptions & { includeDevServer?: boolean } = {},
): Promise<BotStopResult> {
  const { pidPath, lockPath } = resolvePaths(options);
  const isAlive = options.isAlive ?? isProcessAliveDefault;
  const describeProcess = options.describeProcess ?? describeWindowsProcessDefault;
  const listTree = options.listProcessTree ?? listProcessTreeDefault;
  const terminate =
    options.terminateProcessTree ??
    ((pid: number, allowDevServer = false) => terminateBotProcessTree(pid, { allowDevServer }));

  const [pidFile, lock, treeEntries] = await Promise.all([
    readPidFile(pidPath),
    readPollerLockRecord(lockPath),
    listTree().catch(() => [] as ProcessTreeInfo[]),
  ]);

  const { botPids: discoveredBotPids, devServerPids } = discoverTreePids(treeEntries, process.pid);
  const botCandidates = new Set<number>(discoveredBotPids);
  if (pidFile !== null) botCandidates.add(pidFile);
  if (lock?.pid) botCandidates.add(lock.pid);
  const uniqueBots = [...botCandidates].sort((a, b) => a - b);

  const stoppedPids: number[] = [];
  const stoppedDevServerPids: number[] = [];
  const skippedNonBotPids: number[] = [];
  const remainingRunningPids: number[] = [];
  const discoveredBotSet = new Set<number>(discoveredBotPids);

  for (const pid of uniqueBots) {
    if (!discoveredBotSet.has(pid) && !isAlive(pid)) continue;
    // Intentional sequential termination of distinct bot roots to preserve safe exit order.
    const cmdLine =
      treeEntries.find((e) => e.pid === pid)?.commandLine || (await describeProcess(pid));
    if (!cmdLine || !isBotProcessCommandLine(cmdLine)) {
      skippedNonBotPids.push(pid);
      continue;
    }
    const stopped = await terminate(pid, false);
    if (stopped || !isAlive(pid)) {
      stoppedPids.push(pid);
    } else {
      remainingRunningPids.push(pid);
    }
  }

  if (options.includeDevServer) {
    for (const pid of devServerPids) {
      // Intentional sequential termination after bot roots exit.
      const stopped = await terminate(pid, true);
      if (stopped || !isAlive(pid)) {
        stoppedDevServerPids.push(pid);
      } else {
        remainingRunningPids.push(pid);
      }
    }
  }

  const cleanedFiles =
    remainingRunningPids.length === 0 ? await removeArtifactFiles(pidPath, lockPath) : [];

  return {
    stoppedPids,
    stoppedDevServerPids,
    skippedNonBotPids,
    cleanedFiles,
    remainingRunningPids,
  };
}

function helpText(): string {
  return [
    'SecureBot Local Process Manager',
    '',
    'Usage:',
    '  bun scripts/bot-process.ts status [--json]',
    '  bun scripts/bot-process.ts stop [--all] [--json]',
    '  bun scripts/bot-process.ts clean [--json]',
    '',
    'Aliases:',
    '  bun run bot:status',
    '  bun run bot:stop',
    '  bun run bot:clean',
  ].join('\n');
}

export async function runBotProcessCli(
  argv: readonly string[],
  io: BotProcessCliIo = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  },
): Promise<number> {
  const args = [...argv];
  const cmd = (args.shift() ?? '').trim().toLowerCase();
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    io.out(helpText());
    return 0;
  }
  const wantJson = args.includes('--json');
  const includeDevServer = args.includes('--all');
  const allowedFlags = cmd === 'stop' ? new Set(['--json', '--all']) : new Set(['--json']);
  const unknown = args.filter((a) => !allowedFlags.has(a));
  if (unknown.length > 0) {
    io.err(`Unknown flag: ${unknown[0]}`);
    return 2;
  }

  if (cmd === 'status') {
    const status = await inspectBotProcessStatus(io.options);
    if (wantJson) {
      io.out(JSON.stringify(status, null, 2));
    } else {
      const parts = [`Bot status: ${status.state}`];
      if (status.runningPids.length > 0) parts.push(`running: ${status.runningPids.join(', ')}`);
      if (status.orphanBotPids.length > 0) {
        parts.push(`orphan: ${status.orphanBotPids.join(', ')}`);
      }
      if (status.devServerPids.length > 0) {
        parts.push(`dev-server: ${status.devServerPids.join(', ')}`);
      }
      if (status.mcpServers.length > 0) {
        parts.push(`mcp: ${status.mcpServers.map(formatMcpServerSummary).join(', ')}`);
      }
      if (status.stalePids.length > 0) parts.push(`stale: ${status.stalePids.join(', ')}`);
      if (status.uptimeSec !== null) parts.push(`uptime: ${status.uptimeSec}s`);
      if (status.heartbeatAgeSec !== null) {
        parts.push(
          `heartbeat: ${status.heartbeatAgeSec}s${status.heartbeatStale ? ' [STALE]' : ''}`,
        );
      }
      io.out(parts.length > 1 ? `${parts[0]} (${parts.slice(1).join(' | ')})` : parts[0]!);
    }
    return 0;
  }

  if (cmd === 'clean') {
    const res = await cleanBotArtifacts(io.options);
    if (wantJson) {
      io.out(JSON.stringify(res, null, 2));
    } else if (res.refusedBecauseRunning.length > 0) {
      io.out(
        `Bot clean refused: running bot PID(s) [${res.refusedBecauseRunning.join(', ')}]; run stop first.`,
      );
    } else {
      io.out(`Bot clean: removed ${res.cleanedFiles.length} stale file(s).`);
    }
    return res.refusedBecauseRunning.length > 0 ? 1 : 0;
  }

  if (cmd === 'stop') {
    const res = await stopBotProcesses({ ...io.options, includeDevServer });
    if (wantJson) {
      io.out(JSON.stringify(res, null, 2));
    } else {
      io.out(
        `Bot stop: stopped=[${res.stoppedPids.join(', ')}], ` +
          `stoppedDevServer=[${res.stoppedDevServerPids.join(', ')}], ` +
          `skippedNonBot=[${res.skippedNonBotPids.join(', ')}], ` +
          `cleaned=${res.cleanedFiles.length}, ` +
          `remaining=[${res.remainingRunningPids.join(', ')}]`,
      );
    }
    return res.remainingRunningPids.length > 0 ? 1 : 0;
  }

  io.err(`Unknown command "${cmd}". Run: bun scripts/bot-process.ts --help`);
  return 2;
}

if (import.meta.main) {
  runBotProcessCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
