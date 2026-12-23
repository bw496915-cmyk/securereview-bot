import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB
const SHUTDOWN_DEADLINE_MS = 5_000;

export function getCrashLogPath(): string {
  return resolve(process.cwd(), process.env.BOT_CRASH_LOG ?? 'data/bot-crash.log');
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
  if (typeof err === 'string') return err;
  try {
    return typeof Bun !== 'undefined' ? Bun.inspect(err) : JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function logCrash(kind: string, err: unknown, logPath = getCrashLogPath()): void {
  const line =
    `[${new Date().toISOString()}] [PID:${process.pid}] [${kind}]\n` +
    `${formatError(err)}\n---\n`;
  try {
    process.stderr.write(line);
  } catch {
    // EPIPE or closed stderr — still write file log below.
  }
  try {
    appendFileSync(logPath, line, 'utf8');
  } catch {
    // Best-effort crash log.
  }
}

function rotateIfNeeded(logPath: string): void {
  try {
    if (statSync(logPath).size > MAX_LOG_BYTES) {
      renameSync(logPath, `${logPath}.1`);
    }
  } catch {
    // File missing or fs error — ignore.
  }
}

export function safeHandler(
  label: string,
  fn: () => void | Promise<void>,
  logPath = getCrashLogPath(),
): () => Promise<void> {
  return async () => {
    try {
      await fn();
    } catch (err) {
      logCrash(label, err, logPath);
    }
  };
}

export function installCrashGuard(onShutdown?: () => void | Promise<void>): void {
  const logPath = getCrashLogPath();
  let shuttingDown = false;
  let loggedFatal = false;

  const runShutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await onShutdown?.();
    } catch (err) {
      logCrash('shutdown', err, logPath);
    }
  };

  const exitWithDeadline = (code: number): void => {
    const deadline = setTimeout(() => process.exit(code), SHUTDOWN_DEADLINE_MS);
    deadline.unref?.();
    void runShutdown().finally(() => {
      clearTimeout(deadline);
      process.exit(code);
    });
  };

  try {
    mkdirSync(dirname(logPath), { recursive: true });
  } catch {
    // Ignore directory creation errors; appendFileSync is best-effort.
  }
  rotateIfNeeded(logPath);

  process.on('unhandledRejection', (reason) => {
    logCrash('unhandledRejection', reason, logPath);
  });

  process.on('uncaughtException', (err, origin) => {
    loggedFatal = true;
    logCrash(`uncaughtException:${origin}`, err, logPath);
    process.exit(1);
  });

  process.on('exit', (code) => {
    if (code !== 0 && !loggedFatal) {
      logCrash('exit', `process exiting with non-zero code ${code}`, logPath);
    }
  });

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => exitWithDeadline(0));
  }
}
