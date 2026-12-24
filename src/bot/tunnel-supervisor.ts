export function shouldAcceptChat(
  allowedChats: ReadonlySet<string>,
  chatId: string | number,
): boolean {
  if (allowedChats.size === 0) return true;
  return allowedChats.has(String(chatId));
}

export interface TunnelHandle {
  url: string;
  stop: () => void;
}

export interface TunnelSupervisorDeps {
  getCurrentUrl: () => string;
  autoTunnel: boolean;
  isHealthy: (url: string) => Promise<boolean> | boolean;
  createTunnel: () => Promise<TunnelHandle | null> | TunnelHandle | null;
  /** Apply new url/stop atomically; implementations should stop any previous handle. */
  applyTunnel: (url: string, stop: (() => void) | null) => void;
  /** Called with null to switch the menu to commands, or a URL for web_app. */
  onMenuButton: (url: string | null) => Promise<void> | void;
  /** Consecutive failed health checks required before tearing down the current tunnel (default 1). */
  failureThreshold?: number;
  onLog?: (message: string) => void;
  onError?: (message: string, error?: unknown) => void;
}

export interface TunnelSupervisor {
  tick: () => Promise<void>;
  isReconnecting: () => boolean;
  start: (intervalMs: number) => () => void;
}

/** Returns true when a non-forced scheduled refresh ran successfully within half the interval. */
export function shouldSkipScheduledRefresh(
  lastSuccessMs: number,
  intervalMs: number,
  nowMs = Date.now(),
  force = false,
): boolean {
  if (force || lastSuccessMs <= 0 || !Number.isFinite(intervalMs) || intervalMs <= 0) {
    return false;
  }
  const cooldownMs = Math.floor(intervalMs * 0.5);
  return nowMs - lastSuccessMs < cooldownMs;
}

export function createTunnelSupervisor(deps: TunnelSupervisorDeps): TunnelSupervisor {
  let reconnecting = false;
  let consecutiveFailures = 0;

  async function tick(): Promise<void> {
    if (reconnecting) return;
    reconnecting = true;
    try {
      const current = deps.getCurrentUrl();
      if (current) {
        let healthy = false;
        try {
          healthy = await deps.isHealthy(current);
        } catch (err) {
          deps.onError?.('Mini App tunnel health check threw:', err);
          healthy = false;
        }
        if (healthy) {
          consecutiveFailures = 0;
          return;
        }

        consecutiveFailures += 1;
        const threshold = Math.max(1, Math.trunc(deps.failureThreshold ?? 1));
        if (consecutiveFailures < threshold) {
          deps.onError?.(
            `Mini App tunnel health check failed (${consecutiveFailures}/${threshold}); keeping current tunnel: ${current}`,
          );
          return;
        }
        consecutiveFailures = 0;

        deps.onError?.(`Mini App tunnel unhealthy; switching menu to commands: ${current}`);
        try {
          await deps.onMenuButton(null);
        } catch (err) {
          deps.onError?.('Failed to switch menu button to commands:', err);
        }
        deps.applyTunnel('', null);
      }

      if (!deps.autoTunnel) return;

      let tun: TunnelHandle | null = null;
      try {
        tun = await deps.createTunnel();
      } catch (err) {
        deps.onError?.('Mini App tunnel creation threw:', err);
        return;
      }
      if (tun) {
        deps.applyTunnel(tun.url, tun.stop);
        try {
          await deps.onMenuButton(tun.url);
        } catch (err) {
          deps.onError?.('Failed to update menu button after reconnect:', err);
        }
        deps.onLog?.(`Mini App tunnel (re)connected: ${tun.url}`);
      } else if (current) {
        deps.onError?.('Mini App tunnel reconnect failed; staying local-only');
      }
    } catch (err) {
      deps.onError?.('Tunnel supervisor tick failed:', err);
    } finally {
      reconnecting = false;
    }
  }

  return {
    tick,
    isReconnecting: () => reconnecting,
    start: (intervalMs: number) => {
      const timer = setInterval(() => {
        void tick();
      }, intervalMs);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
