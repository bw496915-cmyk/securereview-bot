import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createAuditOptions } from './src/audit/config.ts';
import {
  type CustomerPatternsCache,
  loadCustomerAuditCaches,
  writeCustomerAuditOutputs,
} from './src/audit/customer-audit.ts';
import {
  buildFantasy402Report,
  type Fantasy402PeerContext,
  fetchFantasy402Bundle,
  inspectFantasy402BridgeHealth,
  isFantasy402LivePaused,
  saveFantasy402Bundle,
  writeFantasy402Outputs,
} from './src/audit/fantasy402.ts';
import { runAudit } from './src/audit/run.ts';
import {
  BOT_COMMANDS,
  BOT_DESCRIPTION,
  BOT_SHORT_DESCRIPTION,
  type BotResponse,
  type BotRouteContext,
  routeBotCallback,
  routeBotMessage,
} from './src/bot/audit-handlers.ts';
import { TelegramClient } from './src/bot/audit-telegram.ts';
import { fingerprintWorkspaceInputs } from './src/bot/automation.ts';
import { withApiKeyQuery } from './src/bot/bot-config-url.ts';
import {
  rebuildCustomerAuditSyncFromCache,
  refreshCustomerAuditFromMcp,
} from './src/bot/customer-audit-service.ts';
import { writeAuditExportBundleZip } from './src/bot/export-bundle.ts';
import { formatInfraConnectionAudit } from './src/bot/format-fantasy402.ts';
import {
  type ConnectedGroup,
  groupCommandRequiresAdmin,
  isGroupChatType,
  isGroupQaQuestion,
  loadConnectedGroups,
  recordGroupQuestion,
  removeConnectedGroup,
  saveConnectedGroups,
  shouldHandleGroupMessage,
  upsertConnectedGroup,
} from './src/bot/group-qa.ts';
import { acquireTelegramPollerLock } from './src/bot/instance-lock.ts';
import { handleMcpCommandAsync, isMcpBotMessage, parseMcpBotArg } from './src/bot/mcp-commands.ts';
import { loadOrCreateMiniAppApiKey } from './src/bot/miniapp-api-key.ts';
import { computePollErrorBackoffMs, sleepWithAbort } from './src/bot/poll-backoff.ts';
import {
  applyConnectionAuditReport,
  applyFantasy402Report,
  type AuditBotStore,
  loadAuditBotStore,
  loadWatchlist,
  saveWatchlist,
} from './src/bot/store.ts';
import { TelegramApiError } from './src/bot/telegram-transport.ts';
import { createTunnelSupervisor, shouldAcceptChat } from './src/bot/tunnel-supervisor.ts';
import { broadcastMiniAppEvent, startMiniAppServer } from './src/bot/webapp.ts';
import {
  broadcastPaced,
  createCooldownGate,
  extractHttpStatusFromError,
  shouldRunScheduledRefresh,
} from './src/core/api-rate-limit.ts';
import { resolveAuditPaths } from './src/core/audit-paths.ts';
import { installCrashGuard, safeHandler } from './src/core/crash-guard.ts';
import {
  createTrackedCronRegistry,
  msToCron,
  writeRuntimeTelemetrySnapshot,
} from './src/core/cron-scheduler.ts';
import { buildRemoteTlsFetchOptions, parseRemoteUrl } from './src/core/remote-url.ts';
import {
  buildLoopbackOrigin,
  DEFAULT_MINIAPP_HOST,
  DEFAULT_MINIAPP_PORT,
  resolveConfiguredPort,
} from './src/core/route-contracts.ts';
import {
  createEmptyTelemetrySnapshot,
  ensureRuntimeTelemetry,
  getRuntimeTelemetrySnapshot,
} from './src/core/runtime-telemetry.ts';
import {
  defaultConnectionAuditReportPath,
  runCloudflareConnectionAudit,
} from './src/mcp/cloudflare-audit.ts';
import { isLiveNetworkAllowed } from './src/tools/live-network-policy.ts';

function parseUnix(raw?: string): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

async function isTunnelHealthy(url: string, apiKey?: string): Promise<boolean> {
  try {
    const healthUrl = parseRemoteUrl('/api/health', url);
    if (!healthUrl) return false;
    const res = await fetch(healthUrl, {
      headers: apiKey ? { 'x-api-key': apiKey } : undefined,
      signal: AbortSignal.timeout(6000),
      ...buildRemoteTlsFetchOptions(healthUrl),
    });
    await res.body?.cancel().catch(() => {});
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForTunnelHealth(
  url: string,
  timeoutMs = 20000,
  apiKey?: string,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isTunnelHealthy(url, apiKey)) return true;
    await Bun.sleep(1500);
  }
  return false;
}

async function startSshTunnel(
  localPort: number,
  apiKey?: string,
): Promise<{ url: string; stop: () => void } | null> {
  try {
    const proc = Bun.spawn(
      [
        'ssh',
        '-T',
        '-o',
        'StrictHostKeyChecking=no',
        '-o',
        'ServerAliveInterval=30',
        '-R',
        `80:127.0.0.1:${localPort}`,
        'nokey@localhost.run',
      ],
      { stdout: 'pipe', stderr: 'pipe', windowsHide: true },
    );
    const urlPromise = new Promise<string | null>((resolveUrl) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolveUrl(null);
        }
      }, 12000);
      void proc.exited.then(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolveUrl(null);
        }
      });
      const scanStream = async (stream: ReadableStream<Uint8Array> | null): Promise<void> => {
        if (!stream) return;
        try {
          const reader = stream.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const match = /https:\/\/[a-z0-9.-]+\.lhr\.life/i.exec(buf);
            if (match && !settled) {
              settled = true;
              clearTimeout(timer);
              resolveUrl(match[0]);
            }
            if (buf.length > 8192) buf = buf.slice(-2048);
          }
        } catch {
          // Ignore stream close errors on tunnel shutdown
        }
      };
      void scanStream(proc.stdout);
      void scanStream(proc.stderr);
    });
    const url = await urlPromise;
    if (!url) {
      proc.kill();
      return null;
    }
    if (!(await waitForTunnelHealth(url, 20000, apiKey))) {
      proc.kill();
      return null;
    }
    return { url, stop: () => proc.kill() };
  } catch {
    return null;
  }
}

async function startNativeCloudflareTunnel(
  localPort: number,
  apiKey?: string,
): Promise<{ url: string; stop: () => void } | null> {
  try {
    const bin = process.env.CLOUDFLARED_PATH?.trim() || 'cloudflared';
    const proc = Bun.spawn(
      [bin, 'tunnel', '--url', buildLoopbackOrigin(localPort), '--no-autoupdate'],
      { stdout: 'pipe', stderr: 'pipe', windowsHide: true },
    );
    const urlPromise = new Promise<string | null>((resolveUrl) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolveUrl(null);
        }
      }, 15000);
      void proc.exited.then(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolveUrl(null);
        }
      });
      const scanStream = async (stream: ReadableStream<Uint8Array> | null): Promise<void> => {
        if (!stream) return;
        try {
          const reader = stream.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(buf);
            if (match && !settled) {
              settled = true;
              clearTimeout(timer);
              resolveUrl(match[0]);
            }
            if (buf.length > 8192) buf = buf.slice(-2048);
          }
        } catch {
          // Ignore stream close errors on tunnel shutdown
        }
      };
      void scanStream(proc.stderr);
      void scanStream(proc.stdout);
    });
    const url = await urlPromise;
    if (!url) {
      proc.kill();
      return null;
    }
    if (!(await waitForTunnelHealth(url, 20000, apiKey))) {
      proc.kill();
      return null;
    }
    return { url, stop: () => proc.kill() };
  } catch {
    return null;
  }
}

const NATIVE_CLOUDFLARE_COOLDOWN_MS = 30 * 60_000;
let nativeCloudflareCooldownUntilMs = 0;

async function startMiniAppTunnel(
  localPort: number,
  apiKey?: string,
): Promise<{ url: string; stop: () => void } | null> {
  const provider = (process.env.MINIAPP_TUNNEL_PROVIDER?.trim() || 'cloudflare').toLowerCase();
  if (provider === 'ssh') {
    const ssh = await startSshTunnel(localPort, apiKey);
    if (ssh) return ssh;
    console.error(
      'SSH localhost.run tunnel unavailable; falling back to native Cloudflare Quick Tunnel',
    );
    return startNativeCloudflareTunnel(localPort, apiKey);
  }
  if (Date.now() < nativeCloudflareCooldownUntilMs) {
    return startSshTunnel(localPort, apiKey);
  }
  const native = await startNativeCloudflareTunnel(localPort, apiKey);
  if (native) {
    nativeCloudflareCooldownUntilMs = 0;
    return native;
  }
  nativeCloudflareCooldownUntilMs = Date.now() + NATIVE_CLOUDFLARE_COOLDOWN_MS;
  console.error(
    'Native Cloudflare Quick Tunnel unreachable (check cloudflared version — installed versions pre-2025 fail trycloudflare.com DNS provisioning); falling back to SSH localhost.run tunnel for 30m',
  );
  return startSshTunnel(localPort, apiKey);
}

async function loadSubscriberIds(path: string, seedIds: readonly string[]): Promise<Set<number>> {
  const set = new Set<number>();
  for (const s of seedIds) {
    const n = Number(s);
    if (Number.isFinite(n) && n !== 0) set.add(n);
  }
  try {
    const file = Bun.file(path);
    if (await file.exists()) {
      const parsed = (await file.json()) as unknown;
      if (Array.isArray(parsed)) {
        for (const x of parsed) {
          const n = Number(x);
          if (Number.isFinite(n) && n !== 0) set.add(n);
        }
      }
    }
  } catch {
    // Ignore missing/invalid subscriber file.
  }
  return set;
}

async function saveSubscriberIds(path: string, set: ReadonlySet<number>): Promise<void> {
  try {
    await Bun.write(
      path,
      JSON.stringify(
        [...set].sort((a, b) => a - b),
        null,
        2,
      ) + '\n',
    );
  } catch {
    // Best-effort persistence.
  }
}

async function main(): Promise<void> {
  ensureRuntimeTelemetry();
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    console.error('Missing TELEGRAM_BOT_TOKEN in environment or .env');
    process.exit(1);
  }
  const pollerLock = await acquireTelegramPollerLock({ role: 'bot-cli', mode: 'takeover' });
  if (!pollerLock.acquired) {
    console.error('[poller-lock] ' + pollerLock.reason);
    process.exit(1);
  }
  registerShutdown(() => pollerLock.release());
  console.log(
    '[poller-lock] Acquired single-instance Telegram poller lock (pid ' + process.pid + ')',
  );
  const auditPaths = resolveAuditPaths({
    rootDir: import.meta.dirname,
    env: process.env,
  });
  for (const warn of auditPaths.warnings) {
    console.warn(`warning: ${warn}`);
  }
  const dataDir = auditPaths.gsLiveDir;
  const outDir = auditPaths.outDir;
  const ppmDir = auditPaths.ppmDir;
  const f402Dir = auditPaths.fantasy402Dir;
  const r2Dir = auditPaths.r2Dir;
  const f402BridgeUrl = process.env.FANTASY402_BRIDGE_URL?.trim() || undefined;
  const f402RefreshMs = Number(process.env.FANTASY402_REFRESH_MS ?? 300_000);
  const customerAuditRefreshMs = Number(process.env.CUSTOMER_AUDIT_REFRESH_MS ?? 600_000);
  const watchlistPath =
    process.env.BOT_WATCHLIST_PATH?.trim() ||
    join(import.meta.dirname, 'data', 'bot-watchlist.json');
  const miniAppApiKey =
    process.env.MINIAPP_API_KEY?.trim() ||
    (await loadOrCreateMiniAppApiKey(join(import.meta.dirname, 'data', 'miniapp-api-key.txt')));
  const subscribersPath =
    process.env.BOT_SUBSCRIBERS_PATH?.trim() ||
    join(import.meta.dirname, 'data', 'bot-subscribers.json');
  const groupsPath =
    process.env.BOT_GROUPS_PATH?.trim() || join(import.meta.dirname, 'data', 'bot-groups.json');
  const pidPath = join(import.meta.dirname, '.bot.pid');
  await Bun.write(pidPath, String(process.pid) + '\n').catch(() => {});
  registerShutdown(() => rm(pidPath, { force: true }).catch(() => {}));
  const reportFrom = parseUnix(process.env.AUDIT_REPORT_FROM);
  const reportTo = parseUnix(process.env.AUDIT_REPORT_TO);
  const miniAppPort = resolveConfiguredPort(process.env.MINIAPP_PORT, DEFAULT_MINIAPP_PORT);
  const autoTunnel = (process.env.MINIAPP_AUTO_TUNNEL ?? 'true').toLowerCase() !== 'false';
  const autoRefreshMs = Number(process.env.AUDIT_AUTO_REFRESH_MS ?? 60_000);
  const allowedChats = new Set(
    (process.env.TELEGRAM_ALLOWED_CHAT_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (allowedChats.size === 0) {
    console.error(
      '⚠️ WARNING: TELEGRAM_ALLOWED_CHAT_IDS is unset/empty — bot is OPEN to ALL chats and users. Set TELEGRAM_ALLOWED_CHAT_IDS (comma-separated chat IDs) to restrict access.',
    );
  }
  const seedAlertChats = (process.env.TELEGRAM_ALERT_CHAT_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let store: AuditBotStore = await loadAuditBotStore(outDir, { r2Dir });
  let watchlist: string[] = await loadWatchlist(watchlistPath);
  const subscribers = await loadSubscriberIds(subscribersPath, seedAlertChats);
  let connectedGroups: ConnectedGroup[] = await loadConnectedGroups(groupsPath);
  let auditRunning = false;
  let broadcastAuditEvent: ((payload: Record<string, unknown>) => void) | null = null;
  let f402Refreshing = false;
  let lastF402RefreshOkMs = 0;
  const f402Cooldown = createCooldownGate({
    baseFailureMs: 120_000,
    minRateLimitMs: 300_000,
    maxCooldownMs: 1_800_000,
  });
  let customerAuditRefreshing = false;
  let lastCustomerAuditRefreshOkMs = 0;
  const customerAuditCooldown = createCooldownGate({
    baseFailureMs: 300_000,
    minRateLimitMs: 600_000,
    maxCooldownMs: 1_800_000,
  });
  let connectionAuditRunning = false;
  const initialCaCaches = await loadCustomerAuditCaches(r2Dir, f402Dir).catch(() => ({
    customerPatterns: null,
    wagersByState: null,
  }));
  let customerPatternsCache: CustomerPatternsCache | null = initialCaCaches.customerPatterns;
  let wagersByStateCache: Record<string, unknown> | null = initialCaCaches.wagersByState;
  let lastAutoRunAt: string | null = null;
  let lastFingerprint = await fingerprintWorkspaceInputs(dataDir, ppmDir).catch(() => '');

  const runAuditAndReload = async (): Promise<void> => {
    if (auditRunning) return;
    auditRunning = true;
    try {
      await runAudit(
        createAuditOptions({
          dataDir,
          outDir,
          gsBuilderDir: ppmDir,
          ppmDir,
          reportFrom,
          reportTo,
          fantasy402Dir: f402Dir,
          r2Dir,
        }),
      );
      store = await loadAuditBotStore(outDir, { r2Dir });
      broadcastAuditEvent?.({ type: 'audit_reloaded', loadedAt: store.loadedAt });
      lastFingerprint = await fingerprintWorkspaceInputs(dataDir, ppmDir).catch(
        () => lastFingerprint,
      );
    } finally {
      auditRunning = false;
    }
  };

  const peerContextFromStore = (): Fantasy402PeerContext => {
    const gsPlayers = new Map<string, { severity: string }>();
    for (const p of store.playerScores) {
      const k = (p.playerId ?? '').trim().toUpperCase();
      if (k) gsPlayers.set(k, { severity: p.severity ?? 'none' });
    }
    const ppmPlayers = new Map<string, { severity: string }>();
    for (const p of store.ppmPlayers) {
      const k = (p.playerId ?? '').trim().toUpperCase();
      if (k) ppmPlayers.set(k, { severity: p.severity ?? 'none' });
    }
    return {
      gslivePlayers: gsPlayers,
      gsbuilderPlayers: ppmPlayers,
      gsliveAgents: new Set(
        store.agentSummary.map((a) => (a.agent ?? '').toUpperCase()).filter(Boolean),
      ),
      gsbuilderAgents: new Set(
        store.ppmPlayers.map((p) => (p.agent ?? '').toUpperCase()).filter(Boolean),
      ),
    };
  };

  const refreshFantasy402Live = async (opts: { force?: boolean } = {}): Promise<boolean> => {
    if (!isLiveNetworkAllowed(process.env) || isFantasy402LivePaused(process.env)) return false;
    const nowMs = Date.now();
    const f402CoolUntil = f402Cooldown.snapshot(nowMs).blockedUntilMs || null;
    if (
      f402Refreshing ||
      !shouldRunScheduledRefresh({
        lastSuccessMs: lastF402RefreshOkMs,
        nowMs,
        refreshMs: f402RefreshMs,
        coolingDownUntilMs: f402CoolUntil,
        force: Boolean(opts.force),
      })
    ) {
      return false;
    }
    f402Refreshing = true;
    try {
      const bundle = await fetchFantasy402Bundle({ baseUrl: f402BridgeUrl, timeoutMs: 12_000 });
      await saveFantasy402Bundle(f402Dir, bundle);
      const report = buildFantasy402Report(bundle, peerContextFromStore());
      applyFantasy402Report(store, report);
      await writeFantasy402Outputs(outDir, report);
      if (!customerAuditRefreshing) {
        try {
          const caReport = rebuildCustomerAuditSyncFromCache(
            store,
            customerPatternsCache,
            wagersByStateCache,
          );
          await writeCustomerAuditOutputs(outDir, caReport);
        } catch (caErr) {
          console.error(
            'Customer audit rebuild after F402 refresh failed:',
            caErr instanceof Error ? caErr.message : caErr,
          );
        }
      }
      const bridgeHealth = inspectFantasy402BridgeHealth(bundle);
      if (bridgeHealth.degraded) {
        const waitMs = f402Cooldown.recordFailure(
          bridgeHealth.diagnosticCode ?? 'bridge_degraded',
          Date.now(),
          300_000,
        );
        console.warn(
          `[f402] bridge upstream degraded (${bridgeHealth.diagnosticCode ?? bridgeHealth.liveStatus ?? 'unavailable'}); cooling down ${Math.round(waitMs / 1000)}s`,
        );
      } else {
        f402Cooldown.recordSuccess();
      }
      lastF402RefreshOkMs = Date.now();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const { status, retryAfterMs } = extractHttpStatusFromError(err);
      if (status === 429) {
        const waitMs = f402Cooldown.recordRateLimit(retryAfterMs, msg);
        console.warn(`[f402] HTTP 429 rate limited; cooling down ${Math.round(waitMs / 1000)}s`);
      } else {
        f402Cooldown.recordFailure(msg);
      }
      throw err;
    } finally {
      f402Refreshing = false;
    }
  };

  const refreshCustomerAuditLive = async (opts: { force?: boolean } = {}): Promise<boolean> => {
    if (!isLiveNetworkAllowed(process.env) || isFantasy402LivePaused(process.env)) return false;
    const nowMs = Date.now();
    const caCoolUntil = customerAuditCooldown.snapshot(nowMs).blockedUntilMs || null;
    if (
      customerAuditRefreshing ||
      !shouldRunScheduledRefresh({
        lastSuccessMs: lastCustomerAuditRefreshOkMs,
        nowMs,
        refreshMs: customerAuditRefreshMs,
        coolingDownUntilMs: caCoolUntil,
        force: Boolean(opts.force),
      })
    ) {
      return false;
    }
    customerAuditRefreshing = true;
    try {
      await refreshCustomerAuditFromMcp(store, r2Dir, outDir);
      const fresh = await loadCustomerAuditCaches(r2Dir, f402Dir);
      customerPatternsCache = fresh.customerPatterns;
      wagersByStateCache = fresh.wagersByState;
      customerAuditCooldown.recordSuccess();
      lastCustomerAuditRefreshOkMs = Date.now();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const { status, retryAfterMs } = extractHttpStatusFromError(err);
      if (status === 429) {
        const waitMs = customerAuditCooldown.recordRateLimit(retryAfterMs, msg);
        console.warn(
          `[customer-audit] HTTP 429 rate limited; cooling down ${Math.round(waitMs / 1000)}s`,
        );
      } else {
        customerAuditCooldown.recordFailure(msg);
      }
      throw err;
    } finally {
      customerAuditRefreshing = false;
    }
  };

  const refreshConnectionAuditLive = async (): Promise<void> => {
    if (!isLiveNetworkAllowed(process.env)) return;
    if (connectionAuditRunning) return;
    connectionAuditRunning = true;
    try {
      const report = await runCloudflareConnectionAudit({ timeoutMs: 8000 });
      applyConnectionAuditReport(store, report);
      await writeFile(
        defaultConnectionAuditReportPath(outDir),
        JSON.stringify(report, null, 2) + '\n',
        'utf8',
      ).catch(() => {});
    } finally {
      connectionAuditRunning = false;
    }
  };

  const cronRegistry = createTrackedCronRegistry({
    onUpdate: () => {
      void persistTelemetry();
    },
    onFailureStreak: (entry) =>
      console.error(
        `[cron] ${entry.id} failed ${entry.consecutiveFailures}x consecutively: ${entry.lastError ?? 'unknown'}`,
      ),
  });

  const persistTelemetry = async (): Promise<void> => {
    try {
      const mem = process.memoryUsage();
      await writeRuntimeTelemetrySnapshot(outDir, {
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        pid: process.pid,
        source: 'bot-cli',
        diagnostics: getRuntimeTelemetrySnapshot() ?? createEmptyTelemetrySnapshot(),
        crons: cronRegistry.snapshot(),
        memory: {
          rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
          heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
        },
      });
    } catch {
      // Best-effort telemetry persistence.
    }
  };

  const server = startMiniAppServer({
    port: miniAppPort,
    hostname: process.env.MINIAPP_HOST?.trim() || DEFAULT_MINIAPP_HOST,
    getStore: () => store,
    getWatchlist: () => watchlist,
    getCronStatus: () => cronRegistry.snapshot(),
    addWatch: async (id) => {
      watchlist = await saveWatchlist(watchlistPath, [...watchlist, id]);
      return watchlist;
    },
    removeWatch: async (id) => {
      const upper = id.trim().toUpperCase();
      watchlist = await saveWatchlist(
        watchlistPath,
        watchlist.filter((x) => x !== upper),
      );
      return watchlist;
    },
    runAuditAndReload,
    refreshFantasy402: () => refreshFantasy402Live({ force: true }),
    refreshCustomerAudit: async () => {
      try {
        return await refreshCustomerAuditLive({ force: true });
      } catch (err) {
        console.error(
          'Mini App customer audit refresh failed:',
          err instanceof Error ? err.message : err,
        );
        return false;
      }
    },
    apiKey: miniAppApiKey,
  });

  let tunnelStop: (() => void) | null = null;
  broadcastAuditEvent = (payload) => {
    broadcastMiniAppEvent(server, payload);
  };

  let miniAppUrl =
    process.env.MINIAPP_PUBLIC_URL?.trim() || process.env.TELEGRAM_MINIAPP_URL?.trim() || '';
  if (miniAppUrl && !(await waitForTunnelHealth(miniAppUrl, 8000, miniAppApiKey))) {
    console.error('Configured Mini App URL is unreachable; ignoring:', miniAppUrl);
    miniAppUrl = '';
  }
  if (!miniAppUrl && autoTunnel) {
    const tun = await startMiniAppTunnel(server.port ?? miniAppPort, miniAppApiKey);
    if (tun) {
      miniAppUrl = tun.url;
      tunnelStop = tun.stop;
    }
  }

  const client = new TelegramClient(token);
  registerShutdown(() => {
    client.close();
    tunnelStop?.();
    void server.stop(true);
  });
  const { me, wh } = await Promise.allKeyed({
    me: client.getMe(),
    wh: client.getWebhookInfo(),
  });
  if (wh.url) {
    await client.deleteWebhook(false);
  }
  await Promise.all([
    client.setMyCommands(BOT_COMMANDS),
    client.setMyCommands(BOT_COMMANDS, { type: 'all_group_chats' }).catch(() => false),
    client.setMyShortDescription(BOT_SHORT_DESCRIPTION).catch(() => false),
    client.setMyDescription(BOT_DESCRIPTION).catch(() => false),
  ]);
  if (miniAppUrl.startsWith('https://')) {
    await client
      .setChatMenuButton(withApiKeyQuery(miniAppUrl, miniAppApiKey), '🛡️ Audit App')
      .catch((err) => {
        console.error(
          'setChatMenuButton warning:',
          err instanceof Error ? err.message : String(err),
        );
      });
  } else {
    await client.setChatMenuButton('commands').catch(() => false);
  }
  const tunnelSupervisor = createTunnelSupervisor({
    getCurrentUrl: () => miniAppUrl,
    autoTunnel,
    failureThreshold: 2,
    isHealthy: (url) => isTunnelHealthy(url, miniAppApiKey),
    createTunnel: () => startMiniAppTunnel(server.port ?? miniAppPort, miniAppApiKey),
    applyTunnel: (url, stop) => {
      tunnelStop?.();
      miniAppUrl = url;
      tunnelStop = stop;
    },
    onMenuButton: async (url) => {
      if (url && url.startsWith('https://')) {
        await client
          .setChatMenuButton(withApiKeyQuery(url, miniAppApiKey), '🛡️ Audit App')
          .catch(() => false);
      } else {
        await client.setChatMenuButton('commands').catch(() => false);
      }
    },
    onLog: (msg) => console.log(msg),
    onError: (msg, err) =>
      console.error(
        err === undefined
          ? msg
          : `${msg} ${err instanceof Error ? err.message : JSON.stringify(err)}`,
      ),
  });
  const stopTunnelSupervisor = tunnelSupervisor.start(120_000);
  registerShutdown(stopTunnelSupervisor);

  if (
    f402RefreshMs > 0 &&
    isLiveNetworkAllowed(process.env) &&
    !isFantasy402LivePaused(process.env)
  ) {
    void refreshFantasy402Live().catch((err) => {
      console.error(
        'Initial fantasy402 bridge pull failed:',
        err instanceof Error ? err.message : String(err),
      );
    });
    const f402CronExpr = process.env.F402_REFRESH_CRON?.trim() || msToCron(f402RefreshMs);
    const f402Job = Bun.cron(
      f402CronExpr,
      safeHandler(
        'cron:f402',
        cronRegistry.register(
          'cron:f402',
          f402CronExpr,
          async () => {
            await refreshFantasy402Live();
          },
          { cooldownGate: f402Cooldown },
        ),
      ),
    );
    f402Job.unref();
    registerShutdown(() => {
      f402Job.stop();
    });
  } else if (f402RefreshMs > 0) {
    console.log(
      '[paused] Fantasy402 bridge polling paused (set FANTASY402_ALLOW_LIVE=1 to resume)',
    );
  }

  if (
    customerAuditRefreshMs > 0 &&
    isLiveNetworkAllowed(process.env) &&
    !isFantasy402LivePaused(process.env)
  ) {
    void refreshCustomerAuditLive().catch((err) => {
      console.error(
        'Initial customer audit R2 refresh failed (using cached R2 data if present):',
        err instanceof Error ? err.message : err,
      );
    });
    const caCronExpr =
      process.env.CUSTOMER_AUDIT_REFRESH_CRON?.trim() || msToCron(customerAuditRefreshMs);
    const caJob = Bun.cron(
      caCronExpr,
      safeHandler(
        'cron:customer-audit',
        cronRegistry.register(
          'cron:customer-audit',
          caCronExpr,
          async () => {
            await refreshCustomerAuditLive();
          },
          { cooldownGate: customerAuditCooldown },
        ),
      ),
    );
    caJob.unref();
    registerShutdown(() => {
      caJob.stop();
    });
  } else if (customerAuditRefreshMs > 0) {
    console.log(
      '[paused] Customer audit R2 refresh paused (set AUDIT_TOOLS_LIVE_NETWORK=1 and FANTASY402_ALLOW_LIVE=1 to resume)',
    );
  }

  if (autoRefreshMs > 0) {
    const autoCronExpr = process.env.AUTO_REFRESH_CRON?.trim() || msToCron(autoRefreshMs);
    const autoAuditJob = Bun.cron(
      autoCronExpr,
      safeHandler(
        'cron:auto-audit',
        cronRegistry.register('cron:auto-audit', autoCronExpr, async () => {
          if (auditRunning) return;
          const fp = await fingerprintWorkspaceInputs(dataDir, ppmDir).catch(() => '');
          if (!fp || fp === lastFingerprint) return;
          lastFingerprint = fp;
          try {
            await runAuditAndReload();
            lastAutoRunAt = new Date().toISOString();
            if (subscribers.size > 0) {
              const digest = routeBotMessage('/digest', store, {
                miniAppUrl,
                miniAppApiKey,
                watchlist,
              });
              await broadcastPaced(
                [...subscribers],
                (subChatId) =>
                  client.sendMessage(
                    subChatId,
                    '🔔 <b>Automated Audit Refresh Detected Updated Exports</b>\n\n' + digest.text,
                    { parseMode: 'HTML', replyMarkup: digest.replyMarkup },
                  ),
                {
                  sleep: (ms) => Bun.sleep(ms),
                  paceMs: 50,
                  maxRetryAfterSec: 30,
                  retryAfterSecOf: (sendErr) =>
                    sendErr instanceof TelegramApiError &&
                    (sendErr.code === 429 || sendErr.retryAfter)
                      ? (sendErr.retryAfter ?? 5)
                      : null,
                  onRateLimit: (waitSec) =>
                    console.warn(
                      `[bot] Telegram 429 during auto-audit broadcast; sleeping ${waitSec}s and aborting remaining sends`,
                    ),
                  onError: (sendErr) =>
                    console.error(
                      '[bot] auto-audit digest send failed:',
                      sendErr instanceof Error ? sendErr.message : String(sendErr),
                    ),
                },
              );
            }
          } catch (err) {
            console.error(
              'Auto-refresh audit failed:',
              err instanceof Error ? err.message : String(err),
            );
            throw err;
          }
        }),
      ),
    );
    autoAuditJob.unref();
    registerShutdown(() => {
      autoAuditJob.stop();
    });
  }

  console.log(
    `Bot @${me.username ?? me.id} online | commands=${BOT_COMMANDS.length} | groups=${connectedGroups.length} | privacyReadAll=${Boolean(me.can_read_all_group_messages)} | local=${server.url.origin} | miniApp=${miniAppUrl || 'local-only'} | gsLivePlayers=${store.playerScores.length} | gsBuilderDossiers=${store.ppmSharps.length} | f402Customers=${store.fantasy402Players.length} | actions=${store.traderActions.length} | asymmetries=${store.asymmetries.length}`,
  );

  const adminCache = new Map<string, { admin: boolean; expiresAt: number }>();
  const resolveGroupAdmin = async (
    chatId: number,
    userId?: number,
  ): Promise<boolean | undefined> => {
    if (!userId) return false;
    const key = chatId + ':' + userId;
    const now = Date.now();
    const hit = adminCache.get(key);
    if (hit && hit.expiresAt > now) return hit.admin;
    try {
      const member = await client.getChatMember(chatId, userId);
      const admin = member.status === 'administrator' || member.status === 'creator';
      adminCache.set(key, { admin, expiresAt: now + 60_000 });
      return admin;
    } catch {
      return undefined;
    }
  };

  const routeCtx = (
    chatId?: number,
    userId?: number,
    username?: string,
    chatType?: string,
    chatTitle?: string,
    groupAdmin?: boolean,
  ): BotRouteContext => {
    const group =
      chatId !== undefined ? connectedGroups.find((g) => g.chatId === chatId) : undefined;
    return {
      miniAppUrl,
      miniAppApiKey,
      watchlist,
      chatId,
      chatType,
      chatTitle,
      userId,
      username,
      botUsername: me.username,
      canReadAllGroupMessages: Boolean(me.can_read_all_group_messages),
      connectedGroups,
      defaultDomain: group?.defaultDomain ?? 'all',
      groupAdmin,
      subscribed: chatId !== undefined ? subscribers.has(chatId) : false,
      subscribersCount: subscribers.size,
      autoRefreshSec: autoRefreshMs > 0 ? Math.round(autoRefreshMs / 1000) : 0,
      lastAutoRunAt,
    };
  };

  const deliver = async (
    chatId: number,
    resp: BotResponse,
    meta: {
      userId?: number;
      username?: string;
      chatType?: string;
      chatTitle?: string;
      messageThreadId?: number;
      replyToMessageId?: number;
    } = {},
  ): Promise<void> => {
    if (resp.groupAction && isGroupChatType(meta.chatType)) {
      if (resp.groupAction.op === 'disconnect') {
        connectedGroups = await saveConnectedGroups(
          groupsPath,
          removeConnectedGroup(connectedGroups, chatId),
        );
      } else if (resp.groupAction.op === 'domain') {
        connectedGroups = await saveConnectedGroups(
          groupsPath,
          upsertConnectedGroup(connectedGroups, {
            chatId,
            title: meta.chatTitle || `Group ${chatId}`,
            chatType: meta.chatType || 'group',
            connectedBy: meta.username,
            defaultDomain: resp.groupAction.defaultDomain ?? 'all',
          }),
        );
      } else if (resp.groupAction.op === 'mode') {
        connectedGroups = await saveConnectedGroups(
          groupsPath,
          upsertConnectedGroup(connectedGroups, {
            chatId,
            title: meta.chatTitle || `Group ${chatId}`,
            chatType: meta.chatType || 'group',
            connectedBy: meta.username,
            qaMode: resp.groupAction.mode ?? 'open',
          }),
        );
      } else {
        connectedGroups = await saveConnectedGroups(
          groupsPath,
          upsertConnectedGroup(connectedGroups, {
            chatId,
            title: meta.chatTitle || `Group ${chatId}`,
            chatType: meta.chatType || 'group',
            connectedBy: meta.username,
            qaMode: resp.groupAction.mode ?? 'open',
            alertsEnabled: subscribers.has(chatId),
          }),
        );
      }
    }
    if (resp.subscriptionAction === 'subscribe') {
      subscribers.add(chatId);
      await saveSubscriberIds(subscribersPath, subscribers);
      if (isGroupChatType(meta.chatType) && connectedGroups.some((g) => g.chatId === chatId)) {
        connectedGroups = await saveConnectedGroups(
          groupsPath,
          upsertConnectedGroup(connectedGroups, {
            chatId,
            title: meta.chatTitle || `Group ${chatId}`,
            chatType: meta.chatType || 'group',
            alertsEnabled: true,
          }),
        );
      }
    } else if (resp.subscriptionAction === 'unsubscribe') {
      subscribers.delete(chatId);
      await saveSubscriberIds(subscribersPath, subscribers);
      if (isGroupChatType(meta.chatType) && connectedGroups.some((g) => g.chatId === chatId)) {
        connectedGroups = await saveConnectedGroups(
          groupsPath,
          upsertConnectedGroup(connectedGroups, {
            chatId,
            title: meta.chatTitle || `Group ${chatId}`,
            chatType: meta.chatType || 'group',
            alertsEnabled: false,
          }),
        );
      }
    }
    if (resp.watchlistAction) {
      if (resp.watchlistAction.op === 'add') {
        watchlist = await saveWatchlist(watchlistPath, [...watchlist, resp.watchlistAction.id]);
      } else {
        watchlist = await saveWatchlist(
          watchlistPath,
          watchlist.filter((x) => x !== resp.watchlistAction!.id),
        );
      }
    }
    await client.sendMessage(chatId, resp.text, {
      parseMode: resp.parseMode,
      replyMarkup: resp.replyMarkup,
      messageThreadId: meta.messageThreadId,
      replyToMessageId: meta.replyToMessageId,
    });
    if (resp.triggerExportBundle) {
      try {
        const bundle = await writeAuditExportBundleZip(
          store,
          join(store.outDir, 'audit-evidence-bundle.zip'),
        );
        resp.documents = [
          {
            path: bundle.zipPath,
            caption:
              'Audit evidence ZIP bundle (' +
              bundle.included.length +
              ' report files, ' +
              Math.round(bundle.byteSize / 1024) +
              ' KB)',
          },
        ];
      } catch (err) {
        resp.documents = [];
        const msg = err instanceof Error ? err.message : String(err);
        await client
          .sendMessage(chatId, 'Evidence bundle build failed: ' + msg, {
            messageThreadId: meta.messageThreadId,
          })
          .catch(() => false);
      }
    }
    if (resp.documents) {
      for (const doc of resp.documents) {
        await client.sendChatAction(chatId, 'upload_document').catch(() => false);
        await client.sendDocument(chatId, doc, {
          messageThreadId: meta.messageThreadId,
          replyToMessageId: meta.replyToMessageId,
        });
      }
    }
    if (resp.triggerAuditRun) {
      if (auditRunning) {
        await client.sendMessage(chatId, '⏳ An audit run is already in progress.', {
          messageThreadId: meta.messageThreadId,
        });
        return;
      }
      try {
        await runAuditAndReload();
        const updated = routeBotMessage(
          '/summary',
          store,
          routeCtx(chatId, meta.userId, meta.username, meta.chatType, meta.chatTitle),
        );
        await client.sendMessage(chatId, '✅ Audit complete & reloaded!\n\n' + updated.text, {
          parseMode: 'HTML',
          replyMarkup: updated.replyMarkup,
          messageThreadId: meta.messageThreadId,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await client.sendMessage(chatId, '❌ Audit run failed: ' + msg, {
          messageThreadId: meta.messageThreadId,
        });
      }
    }
    if (resp.triggerFantasy402Refresh) {
      if (f402Refreshing) {
        await client.sendMessage(chatId, '⏳ A Fantasy402 live refresh is already in progress.', {
          messageThreadId: meta.messageThreadId,
        });
        return;
      }
      try {
        const refreshed = await refreshFantasy402Live({ force: true });
        if (!refreshed) {
          await client.sendMessage(
            chatId,
            '⏸ Fantasy402 live refresh is paused (set AUDIT_TOOLS_LIVE_NETWORK=1 and FANTASY402_ALLOW_LIVE=1 to re-enable).',
            { messageThreadId: meta.messageThreadId },
          );
          return;
        }
        const updated = routeBotMessage(
          '/fantasy402',
          store,
          routeCtx(chatId, meta.userId, meta.username, meta.chatType, meta.chatTitle),
        );
        await client.sendMessage(
          chatId,
          '✅ Fantasy402 live bridge refreshed!\n\n' + updated.text,
          {
            parseMode: 'HTML',
            replyMarkup: updated.replyMarkup,
            messageThreadId: meta.messageThreadId,
          },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await client.sendMessage(chatId, '❌ Fantasy402 live refresh failed: ' + msg, {
          messageThreadId: meta.messageThreadId,
        });
      }
    }
    if (resp.triggerCustomerAuditRefresh) {
      if (customerAuditRefreshing) {
        await client.sendMessage(chatId, '⏳ A customer audit R2 refresh is already in progress.', {
          messageThreadId: meta.messageThreadId,
        });
        return;
      }
      try {
        const refreshed = await refreshCustomerAuditLive({ force: true });
        if (!refreshed) {
          await client.sendMessage(
            chatId,
            '⏸ Customer audit R2 refresh is paused (set AUDIT_TOOLS_LIVE_NETWORK=1 and FANTASY402_ALLOW_LIVE=1 to re-enable).',
            { messageThreadId: meta.messageThreadId },
          );
          return;
        }
        const updated = routeBotMessage(
          '/customers',
          store,
          routeCtx(chatId, meta.userId, meta.username, meta.chatType, meta.chatTitle),
        );
        await client.sendMessage(
          chatId,
          '✅ Customer audit R2 snapshots refreshed!\n\n' + updated.text,
          {
            parseMode: 'HTML',
            replyMarkup: updated.replyMarkup,
            messageThreadId: meta.messageThreadId,
          },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await client.sendMessage(chatId, '❌ Customer audit R2 refresh failed: ' + msg, {
          messageThreadId: meta.messageThreadId,
        });
      }
    }
    if (resp.triggerConnectionAudit) {
      if (connectionAuditRunning) {
        await client.sendMessage(
          chatId,
          '⏳ An infrastructure connection audit is already running.',
          {
            messageThreadId: meta.messageThreadId,
          },
        );
        return;
      }
      try {
        await refreshConnectionAuditLive();
        const updated = formatInfraConnectionAudit(
          store,
          routeCtx(chatId, meta.userId, meta.username, meta.chatType, meta.chatTitle),
        );
        await client.sendMessage(chatId, '✅ Connection audit complete!\n\n' + updated.text, {
          parseMode: 'HTML',
          replyMarkup: updated.replyMarkup,
          messageThreadId: meta.messageThreadId,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await client.sendMessage(chatId, '❌ Connection audit failed: ' + msg, {
          messageThreadId: meta.messageThreadId,
        });
      }
    }
  };

  let pollingStopped = false;
  const pollShutdownController = new AbortController();
  registerShutdown(() => {
    pollingStopped = true;
    pollShutdownController.abort();
  });
  let consecutivePollErrors = 0;
  let offset = 0;
  while (!pollingStopped) {
    try {
      const updates = await client.getUpdates(offset, 25, pollShutdownController.signal);
      consecutivePollErrors = 0;
      for (const upd of updates) {
        offset = Math.max(offset, upd.update_id + 1);
        if (upd.my_chat_member) {
          const m = upd.my_chat_member;
          const chatId = m.chat.id;
          if (!shouldAcceptChat(allowedChats, chatId)) {
            console.error('Ignoring my_chat_member from non-allow-listed chat:', chatId);
            continue;
          }
          const newStatus = m.new_chat_member.status;
          const oldStatus = m.old_chat_member.status;
          if (isGroupChatType(m.chat.type)) {
            const joined =
              (oldStatus === 'left' || oldStatus === 'kicked') &&
              (newStatus === 'member' || newStatus === 'administrator');
            const left = newStatus === 'left' || newStatus === 'kicked';
            if (joined) {
              const resp = routeBotMessage(
                '/connect open',
                store,
                routeCtx(chatId, m.from?.id, m.from?.username, m.chat.type, m.chat.title),
              );
              await deliver(chatId, resp, {
                userId: m.from?.id,
                username: m.from?.username,
                chatType: m.chat.type,
                chatTitle: m.chat.title,
              }).catch(() => {});
            } else if (left) {
              connectedGroups = await saveConnectedGroups(
                groupsPath,
                removeConnectedGroup(connectedGroups, chatId),
              );
            }
          }
          continue;
        }
        const msgObj = upd.message ?? upd.edited_message;
        if (msgObj?.text && !msgObj.from?.is_bot) {
          const chatId = msgObj.chat.id;
          const chatType = msgObj.chat.type;
          const chatTitle = msgObj.chat.title;
          if (allowedChats.size > 0 && !allowedChats.has(String(chatId))) continue;
          const existingGroup = connectedGroups.find((g) => g.chatId === chatId);
          const isReplyToBot = Boolean(
            msgObj.reply_to_message?.from?.id === me.id ||
            (me.username &&
              msgObj.reply_to_message?.from?.username?.toLowerCase() === me.username.toLowerCase()),
          );
          if (
            !shouldHandleGroupMessage({
              text: msgObj.text,
              chatType,
              botUsername: me.username,
              isReplyToBot,
              qaMode: existingGroup?.qaMode ?? 'mentions',
              store,
            })
          ) {
            continue;
          }
          try {
            const isGroup = isGroupChatType(chatType);
            const groupAdmin =
              isGroup && groupCommandRequiresAdmin(msgObj.text)
                ? await resolveGroupAdmin(chatId, msgObj.from?.id)
                : undefined;
            const messageCtx = routeCtx(
              chatId,
              msgObj.from?.id,
              msgObj.from?.username,
              chatType,
              chatTitle,
              groupAdmin,
            );
            const resp = isMcpBotMessage(msgObj.text)
              ? await handleMcpCommandAsync(parseMcpBotArg(msgObj.text), messageCtx, { store })
              : routeBotMessage(msgObj.text, store, messageCtx);
            await deliver(chatId, resp, {
              userId: msgObj.from?.id,
              username: msgObj.from?.username,
              chatType,
              chatTitle,
              messageThreadId: msgObj.message_thread_id,
              replyToMessageId: isGroup ? msgObj.message_id : undefined,
            });
            if (
              isGroup &&
              isGroupQaQuestion(msgObj.text) &&
              connectedGroups.some((g) => g.chatId === chatId)
            ) {
              connectedGroups = await saveConnectedGroups(
                groupsPath,
                recordGroupQuestion(connectedGroups, chatId, msgObj.from?.username),
              );
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error('Message handler error:', msg);
            await client
              .sendMessage(chatId, '⚠️ Error: ' + msg, {
                messageThreadId: msgObj.message_thread_id,
                replyToMessageId: isGroupChatType(chatType) ? msgObj.message_id : undefined,
              })
              .catch(() => {});
          }
        } else if (upd.callback_query?.data && upd.callback_query.message) {
          const chatId = upd.callback_query.message.chat.id;
          const chatType = upd.callback_query.message.chat.type;
          const chatTitle = upd.callback_query.message.chat.title;
          if (allowedChats.size > 0 && !allowedChats.has(String(chatId))) continue;
          await client.answerCallbackQuery(upd.callback_query.id).catch(() => {});
          try {
            const callbackData = upd.callback_query.data;
            const isMcpCallback = callbackData.startsWith('mcp:');
            const needsAdminCheck = isMcpCallback || groupCommandRequiresAdmin(callbackData);
            const groupAdmin =
              isGroupChatType(chatType) && needsAdminCheck
                ? await resolveGroupAdmin(chatId, upd.callback_query.from.id)
                : undefined;
            const cbCtx = routeCtx(
              chatId,
              upd.callback_query.from.id,
              upd.callback_query.from.username,
              chatType,
              chatTitle,
              groupAdmin,
            );
            const resp = isMcpCallback
              ? await handleMcpCommandAsync(callbackData.slice(4), cbCtx, { store })
              : routeBotCallback(callbackData, store, cbCtx);
            await deliver(chatId, resp, {
              userId: upd.callback_query.from.id,
              username: upd.callback_query.from.username,
              chatType,
              chatTitle,
              messageThreadId: upd.callback_query.message.message_thread_id,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error('Callback handler error:', msg);
            await client
              .sendMessage(chatId, '⚠️ Error: ' + msg, {
                messageThreadId: upd.callback_query.message.message_thread_id,
              })
              .catch(() => {});
          }
        }
      }
    } catch (err) {
      if (pollingStopped) break;
      consecutivePollErrors += 1;
      const { delayMs, reason } = computePollErrorBackoffMs(err, consecutivePollErrors);
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `Polling ${reason === 'rate_limit' ? 'rate-limited' : 'error'}, retrying in ${Math.round(delayMs / 1000)}s:`,
        msg,
      );
      await sleepWithAbort(delayMs, pollShutdownController.signal);
    }
  }
}

const shutdownHooks: Array<() => void | Promise<void>> = [];
function registerShutdown(fn: () => void | Promise<void>): void {
  shutdownHooks.push(fn);
}

installCrashGuard(async () => {
  for (const fn of shutdownHooks) {
    try {
      await fn();
    } catch {
      // Ignore cleanup errors during shutdown.
    }
  }
});

await main();
