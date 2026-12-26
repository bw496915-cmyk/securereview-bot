import { readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface PollerLockRecord {
  pid: number;
  role: string;
  startedAt: string;
  heartbeatAt: string;
  hostname: string;
}

export interface PollerLockIo {
  readFile: (path: string) => Promise<string>;
  writeFileAtomic: (path: string, content: string) => Promise<void>;
  mkdirp: (path: string) => Promise<void>;
  remove: (path: string) => Promise<void>;
  removeSync: (path: string) => void;
  writeFileAtomicSync: (path: string, content: string) => void;
}

export interface ProcessTreeInfo {
  pid: number;
  parentPid: number;
  name: string;
  commandLine: string;
  startedAt?: string | null;
  rssBytes?: number | null;
  privBytes?: number | null;
}

export interface AcquirePollerLockOptions {
  lockPath?: string;
  role: string;
  mode?: 'takeover' | 'refuse';
  io?: PollerLockIo;
  now?: () => number;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  describeProcess?: (pid: number) => Promise<string | null>;
  terminateProcessTree?: (pid: number) => Promise<boolean>;
  listProcessTree?: () => Promise<ProcessTreeInfo[]>;
  stopPid?: (pid: number) => Promise<void>;
  heartbeatMs?: number;
}

export interface PollerLockHandle {
  acquired: boolean;
  holder: PollerLockRecord | null;
  reason: string;
  release: () => Promise<void>;
  releaseSync: () => void;
}

const BOT_CMDLINE_RE = /(?:bot-cli\.ts|src[\\/]bot\.ts|[\\/]bot\.ts|\bbot\.ts\b|telegram-bot)/i;
const DEV_SERVER_CMDLINE_RE = /scripts[\\/]dev-server\.ts/i;
const AUDIT_MCP_CMDLINE_RE = /audit-mcp-server\.ts/i;
const DATA_OPS_MCP_CMDLINE_RE = /securebot-data-ops[\\/]bin[\\/]mcp-entry\.ts/i;

export type McpServerRole = 'audit-mcp' | 'data-ops-mcp';
const PROTECTED_NAME_RE =
  /^(?:services|svchost|wininit|csrss|lsass|smss|explorer|conhost|dwm|sihost|taskhostw)\.exe$/i;

export function defaultPollerLockPath(): string {
  return resolve(import.meta.dir, '..', '..', 'data', 'telegram-poller.lock.json');
}

export function isBotProcessCommandLine(commandLine: string | null | undefined): boolean {
  if (!commandLine) return false;
  return BOT_CMDLINE_RE.test(commandLine);
}

export function isDevServerProcessCommandLine(commandLine: string | null | undefined): boolean {
  if (!commandLine) return false;
  return DEV_SERVER_CMDLINE_RE.test(commandLine);
}

export function classifyMcpServerProcessCommandLine(
  commandLine: string | null | undefined,
): McpServerRole | null {
  if (!commandLine) return null;
  if (AUDIT_MCP_CMDLINE_RE.test(commandLine)) return 'audit-mcp';
  if (DATA_OPS_MCP_CMDLINE_RE.test(commandLine)) return 'data-ops-mcp';
  return null;
}

export function isMcpServerProcessCommandLine(commandLine: string | null | undefined): boolean {
  return classifyMcpServerProcessCommandLine(commandLine) !== null;
}

export function isProtectedProcessEntry(entry: ProcessTreeInfo): boolean {
  if (entry.pid <= 4) return true;
  if (PROTECTED_NAME_RE.test(entry.name)) return true;
  if (/cloudflared/i.test(entry.name) && /tunnel\s+run\s+--token/i.test(entry.commandLine))
    return true;
  return false;
}

export function collectDescendantPids(
  rootPid: number,
  entries: readonly ProcessTreeInfo[],
  selfPid: number,
): number[] {
  const byParent = new Map<number, ProcessTreeInfo[]>();
  const byPid = new Map<number, ProcessTreeInfo>();
  for (const e of entries) {
    byPid.set(e.pid, e);
    const arr = byParent.get(e.parentPid) ?? [];
    arr.push(e);
    byParent.set(e.parentPid, arr);
  }
  const out: number[] = [];
  const visited = new Set<number>([rootPid, selfPid]);
  const stack = [...(byParent.get(rootPid) ?? [])].reverse();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur.pid)) continue;
    visited.add(cur.pid);
    for (const child of (byParent.get(cur.pid) ?? []).slice().reverse()) {
      if (!visited.has(child.pid)) stack.push(child);
    }
    if (!isProtectedProcessEntry(cur)) out.push(cur.pid);
  }
  // Kill deepest descendants before their parents (reverse discovery order)
  return out.reverse().filter((pid) => byPid.has(pid));
}

export function isProcessAliveDefault(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
    return code === 'EPERM';
  }
}

function defaultIo(): PollerLockIo {
  const writeAtomic = async (path: string, content: string): Promise<void> => {
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, path);
  };
  const writeAtomicSync = (path: string, content: string): void => {
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, path);
  };
  return {
    readFile(path: string) {
      return readFile(path, 'utf8');
    },
    writeFileAtomic: writeAtomic,
    mkdirp(path: string) {
      return mkdir(path, { recursive: true }).then(() => undefined);
    },
    remove(path: string) {
      return rm(path, { force: true });
    },
    removeSync(path: string) {
      rmSync(path, { force: true });
    },
    writeFileAtomicSync: writeAtomicSync,
  };
}

async function runCommandText(argv: string[], timeoutMs = 10_000): Promise<string | null> {
  try {
    const proc = Bun.spawn(argv, {
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // process already exited
      }
    }, timeoutMs);
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    clearTimeout(timer);
    return code === 0 ? out.trim() : null;
  } catch {
    return null;
  }
}

export async function describeWindowsProcessDefault(pid: number): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  const ps =
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue; ` +
    `if ($p) { $p.CommandLine }`;
  const out = await runCommandText([
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    ps,
  ]);
  return out && out.length > 0 ? out : null;
}

export async function listWindowsProcessTreeDefault(): Promise<ProcessTreeInfo[]> {
  if (process.platform !== 'win32') return [];
  const ps =
    `Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ` +
    `Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,PrivatePageCount,` +
    `@{N='StartedAt';E={if($_.CreationDate){$_.CreationDate.ToUniversalTime().ToString('o')}else{$null}}} | ` +
    `ConvertTo-Json -Compress -Depth 2`;
  const out = await runCommandText(
    ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', ps],
    15_000,
  );
  if (!out) return [];
  try {
    const parsed: unknown = JSON.parse(out);
    const arr = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? [parsed]
        : [];
    const result: ProcessTreeInfo[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const pid = Number(rec.ProcessId);
      const parentPid = Number(rec.ParentProcessId);
      if (!Number.isInteger(pid)) continue;
      const rssRaw = Number(rec.WorkingSetSize);
      const privRaw = Number(rec.PrivatePageCount);
      result.push({
        pid,
        parentPid: Number.isFinite(parentPid) ? parentPid : 0,
        name: typeof rec.Name === 'string' ? rec.Name : '',
        commandLine: typeof rec.CommandLine === 'string' ? rec.CommandLine : '',
        startedAt: typeof rec.StartedAt === 'string' && rec.StartedAt ? rec.StartedAt : null,
        rssBytes: Number.isFinite(rssRaw) && rssRaw > 0 ? rssRaw : null,
        privBytes: Number.isFinite(privRaw) && privRaw > 0 ? privRaw : null,
      });
    }
    return result;
  } catch {
    return [];
  }
}

export function parsePosixPsOutput(
  out: string,
  options: { withMetrics?: boolean; nowMs?: number } = {},
): ProcessTreeInfo[] {
  const withMetrics = options.withMetrics === true;
  const nowMs = options.nowMs ?? Date.now();
  const result: ProcessTreeInfo[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (withMetrics) {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!match?.[1]) continue;
      const pid = Number(match[1]);
      const parentPid = Number(match[2]);
      if (!Number.isInteger(pid)) continue;
      const rssKb = Number(match[3]);
      const etimesSec = Number(match[4]);
      result.push({
        pid,
        parentPid: Number.isFinite(parentPid) ? parentPid : 0,
        name: match[5] ?? '',
        commandLine: (match[6] ?? '').trim(),
        startedAt:
          Number.isFinite(etimesSec) && etimesSec >= 0
            ? new Date(nowMs - etimesSec * 1000).toISOString()
            : null,
        rssBytes: Number.isFinite(rssKb) && rssKb > 0 ? rssKb * 1024 : null,
        privBytes: null,
      });
    } else {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!match?.[1]) continue;
      const pid = Number(match[1]);
      const parentPid = Number(match[2]);
      if (!Number.isInteger(pid)) continue;
      result.push({
        pid,
        parentPid: Number.isFinite(parentPid) ? parentPid : 0,
        name: match[3] ?? '',
        commandLine: (match[4] ?? '').trim(),
        startedAt: null,
        rssBytes: null,
        privBytes: null,
      });
    }
  }
  return result;
}

export async function listPosixProcessTreeDefault(): Promise<ProcessTreeInfo[]> {
  if (process.platform === 'win32') return [];
  const withMetricsOut = await runCommandText(
    ['ps', '-eo', 'pid=,ppid=,rss=,etimes=,comm=,args='],
    10_000,
  );
  if (withMetricsOut) {
    return parsePosixPsOutput(withMetricsOut, { withMetrics: true });
  }
  const fallbackOut = await runCommandText(['ps', '-eo', 'pid=,ppid=,comm=,args='], 10_000);
  return fallbackOut ? parsePosixPsOutput(fallbackOut, { withMetrics: false }) : [];
}

export function listProcessTreeDefault(): Promise<ProcessTreeInfo[]> {
  return process.platform === 'win32'
    ? listWindowsProcessTreeDefault()
    : listPosixProcessTreeDefault();
}

async function stopPidForceDefault(pid: number): Promise<void> {
  if (pid <= 4 || pid === process.pid || process.platform !== 'win32') return;
  await runCommandText(['taskkill.exe', '/PID', String(pid), '/F'], 8_000);
}

async function defaultTerminateProcessTree(
  rootPid: number,
  selfPid: number,
  listTree: () => Promise<ProcessTreeInfo[]>,
  stopPid: (pid: number) => Promise<void>,
  allowDevServer = false,
): Promise<boolean> {
  if (rootPid === selfPid || rootPid <= 4) return false;
  const entries = await listTree();
  if (entries.length === 0) return !isProcessAliveDefault(rootPid);
  const rootEntry = entries.find((e) => e.pid === rootPid);
  if (!rootEntry || isProtectedProcessEntry(rootEntry)) return false;
  const allowed =
    isBotProcessCommandLine(rootEntry.commandLine) ||
    (allowDevServer && isDevServerProcessCommandLine(rootEntry.commandLine));
  if (rootEntry.commandLine && !allowed) return false;
  const victims = collectDescendantPids(rootPid, entries, selfPid);
  for (const pid of victims) {
    await stopPid(pid);
  }
  await stopPid(rootPid);
  for (let i = 0; i < 20; i += 1) {
    if (!isProcessAliveDefault(rootPid)) return true;
    await Bun.sleep(150);
  }
  return !isProcessAliveDefault(rootPid);
}

function parseLockRecord(text: string): PollerLockRecord | null {
  try {
    const v: unknown = JSON.parse(text);
    if (!v || typeof v !== 'object') return null;
    const r = v as Record<string, unknown>;
    if (typeof r.pid !== 'number' || !Number.isInteger(r.pid) || r.pid <= 0) return null;
    return {
      pid: r.pid,
      role: typeof r.role === 'string' ? r.role : 'unknown',
      startedAt: typeof r.startedAt === 'string' ? r.startedAt : '',
      heartbeatAt: typeof r.heartbeatAt === 'string' ? r.heartbeatAt : '',
      hostname: typeof r.hostname === 'string' ? r.hostname : '',
    };
  } catch {
    return null;
  }
}

function noop(): void {
  // no-op lock release for non-owners
}

export async function acquireTelegramPollerLock(
  options: AcquirePollerLockOptions,
): Promise<PollerLockHandle> {
  const io = options.io ?? defaultIo();
  const lockPath = options.lockPath ?? defaultPollerLockPath();
  const selfPid = options.pid ?? process.pid;
  const now = options.now ?? (() => Date.now());
  const mode = options.mode ?? 'refuse';
  const isAlive = options.isAlive ?? isProcessAliveDefault;
  const describeProc = options.describeProcess ?? describeWindowsProcessDefault;
  const terminateTree =
    options.terminateProcessTree ??
    (async (pid: number): Promise<boolean> =>
      defaultTerminateProcessTree(
        pid,
        selfPid,
        options.listProcessTree ?? listWindowsProcessTreeDefault,
        options.stopPid ?? stopPidForceDefault,
      ));

  const refused = (holder: PollerLockRecord | null, reason: string): PollerLockHandle => ({
    acquired: false,
    holder,
    reason,
    release: () => Promise.resolve(),
    releaseSync: noop,
  });

  await io.mkdirp(dirname(lockPath));

  for (let attempt = 0; attempt < 4; attempt += 1) {
    let existingRaw: string;
    try {
      existingRaw = await io.readFile(lockPath);
    } catch {
      existingRaw = '';
    }
    const existing = existingRaw ? parseLockRecord(existingRaw) : null;

    if (existing && existing.pid !== selfPid) {
      const alive = isAlive(existing.pid);
      if (alive) {
        const cmdLine = await describeProc(existing.pid);
        const isVerifiedBot = isBotProcessCommandLine(cmdLine);
        if (mode === 'refuse') {
          return refused(
            existing,
            `Another Telegram poller is already running (pid ${existing.pid}, role "${existing.role}", started ${existing.startedAt || 'n/a'})` +
              (cmdLine ? ` [${cmdLine.slice(0, 140)}]` : '') +
              `. Refusing a second getUpdates loop to prevent Telegram 409 Conflict. Stop that process first or use bot-cli.ts (takeover mode).`,
          );
        }
        if (!isVerifiedBot) {
          // Stale lock file whose PID was reused by an unrelated process — never kill it.
          await io.remove(lockPath);
          continue;
        }
        const terminated = await terminateTree(existing.pid);
        if (!terminated && isAlive(existing.pid)) {
          return refused(
            existing,
            `Prior bot poller pid ${existing.pid} (${existing.role}) could not be stopped for takeover.`,
          );
        }
        await io.remove(lockPath);
      } else {
        await io.remove(lockPath);
      }
    } else if (existing && existing.pid === selfPid) {
      // Same-process re-acquisition: clean state below.
    }

    const ts = new Date(now()).toISOString();
    const record: PollerLockRecord = {
      pid: selfPid,
      role: options.role,
      startedAt: ts,
      heartbeatAt: ts,
      hostname: process.env.COMPUTERNAME ?? process.env.HOSTNAME ?? 'local',
    };
    await io.writeFileAtomic(lockPath, JSON.stringify(record, null, 2) + '\n');

    const heartbeatMs = options.heartbeatMs ?? 15_000;
    let released = false;
    const stillOwns = async (): Promise<boolean> => {
      try {
        const cur = parseLockRecord(await io.readFile(lockPath));
        return Boolean(cur && cur.pid === record.pid && cur.startedAt === record.startedAt);
      } catch {
        return false;
      }
    };
    const stillOwnsSync = (): boolean => {
      try {
        const cur = parseLockRecord(readFileSync(lockPath, 'utf8'));
        return Boolean(cur && cur.pid === record.pid && cur.startedAt === record.startedAt);
      } catch {
        return false;
      }
    };

    const heartbeat = async (): Promise<void> => {
      if (released) return;
      if (!(await stillOwns()) || released) return;
      const next: PollerLockRecord = {
        ...record,
        heartbeatAt: new Date(now()).toISOString(),
      };
      await io.writeFileAtomic(lockPath, JSON.stringify(next, null, 2) + '\n');
    };
    const timer =
      heartbeatMs > 0
        ? setInterval(() => {
            void heartbeat().catch(() => {});
          }, heartbeatMs)
        : null;
    timer?.unref?.();

    const releaseSync = (): void => {
      if (released) return;
      released = true;
      if (timer) clearInterval(timer);
      try {
        if (stillOwnsSync()) unlinkSync(lockPath);
      } catch {
        // best-effort sync cleanup on exit
      }
    };

    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      if (timer) clearInterval(timer);
      try {
        if (await stillOwns()) await io.remove(lockPath);
      } catch {
        // best-effort cleanup
      }
    };

    const cleanupOnExit = (): void => releaseSync();
    process.once('exit', cleanupOnExit);

    return {
      acquired: true,
      holder: record,
      reason: 'Lock acquired',
      release: async () => {
        process.off('exit', cleanupOnExit);
        await release();
      },
      releaseSync: () => {
        process.off('exit', cleanupOnExit);
        releaseSync();
      },
    };
  }

  return refused(null, 'Could not acquire Telegram poller lock after stale-lock cleanup attempts.');
}

// Synchronous helper retained for process exit hooks in non-async contexts
export function removeLockFileSyncIfOwned(lockPath: string, pid: number): void {
  try {
    const raw = readFileSync(lockPath, 'utf8');
    const rec = parseLockRecord(raw);
    if (rec && rec.pid === pid) unlinkSync(lockPath);
  } catch {
    // ignore missing/corrupt lock at exit
  }
}

export async function readPollerLockRecord(
  lockPath: string = defaultPollerLockPath(),
): Promise<PollerLockRecord | null> {
  const file = Bun.file(lockPath);
  if (!(await file.exists())) return null;
  try {
    return parseLockRecord(await file.text());
  } catch {
    return null;
  }
}

export async function terminateBotProcessTree(
  rootPid: number,
  options: {
    selfPid?: number;
    allowDevServer?: boolean;
    listProcessTree?: () => Promise<ProcessTreeInfo[]>;
    stopPid?: (pid: number) => Promise<void>;
  } = {},
): Promise<boolean> {
  const selfPid = options.selfPid ?? process.pid;
  if (!Number.isInteger(rootPid) || rootPid <= 4 || rootPid === selfPid) return false;
  if (process.platform !== 'win32' && !options.listProcessTree && !options.stopPid) {
    const entries = await listPosixProcessTreeDefault();
    if (entries.length > 0) {
      const rootEntry = entries.find((e) => e.pid === rootPid);
      if (!rootEntry || isProtectedProcessEntry(rootEntry)) return false;
      const allowed =
        isBotProcessCommandLine(rootEntry.commandLine) ||
        (Boolean(options.allowDevServer) && isDevServerProcessCommandLine(rootEntry.commandLine));
      if (rootEntry.commandLine && !allowed) return false;
    }
    try {
      process.kill(rootPid, 'SIGTERM');
    } catch {
      return !isProcessAliveDefault(rootPid);
    }
    for (let i = 0; i < 20; i += 1) {
      if (!isProcessAliveDefault(rootPid)) return true;
      await Bun.sleep(150);
    }
    try {
      process.kill(rootPid, 'SIGKILL');
    } catch {
      return !isProcessAliveDefault(rootPid);
    }
    for (let i = 0; i < 5; i += 1) {
      if (!isProcessAliveDefault(rootPid)) return true;
      await Bun.sleep(100);
    }
    return !isProcessAliveDefault(rootPid);
  }
  return defaultTerminateProcessTree(
    rootPid,
    selfPid,
    options.listProcessTree ?? listProcessTreeDefault,
    options.stopPid ?? stopPidForceDefault,
    options.allowDevServer ?? false,
  );
}
