import type { McpEnv } from '../mcp/types.ts';
import { AuditToolInputError } from './types.ts';

/**
 * Environment kill switch for audit-tool live network operations. Unset or
 * any value other than the explicit off-values keeps the historical default
 * (live operations allowed when the caller explicitly asks for them).
 */
export const AUDIT_TOOLS_LIVE_NETWORK_ENV = 'AUDIT_TOOLS_LIVE_NETWORK';

const OFF_VALUES = new Set(['0', 'false', 'off', 'no', 'deny']);

export function isLiveNetworkAllowed(env: Readonly<Record<string, string | undefined>>): boolean {
  const raw = env[AUDIT_TOOLS_LIVE_NETWORK_ENV]?.trim().toLowerCase();
  return !(raw !== undefined && OFF_VALUES.has(raw));
}

/**
 * True only for audit-tool inputs that ask for an explicit live network
 * probe/session operation. Cached/local reads return false:
 * - connection_health { live: true }
 * - manager_tools_session { action: check | probe | live_meta | prune }
 */
export function toolInvocationRequiresLiveNetwork(
  name: string,
  input: Readonly<Record<string, unknown>>,
): boolean {
  if (name === 'connection_health') {
    const live = input.live;
    return live === true || (typeof live === 'string' && live.trim().toLowerCase() === 'true');
  }
  if (name === 'manager_tools_session') {
    const raw = input.action;
    const action = typeof raw === 'string' ? raw.trim().toLowerCase() : 'status';
    return action === 'check' || action === 'probe' || action === 'live_meta' || action === 'prune';
  }
  return false;
}

/**
 * Live I/O is allowed only when neither the process environment nor the
 * call-scoped MCP environment explicitly disables it. A partial `mcpEnv`
 * therefore cannot accidentally bypass the process-level kill switch.
 */
export function isLiveNetworkAllowedForContext(
  mcpEnv: McpEnv | undefined,
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (!isLiveNetworkAllowed(processEnv)) return false;
  return mcpEnv === undefined || isLiveNetworkAllowed(mcpEnv);
}

/**
 * Throws a client-facing validation error when the kill switch is off and the
 * invocation would perform a live network operation. Never touches the
 * network itself.
 */
export function assertLiveNetworkAllowed(
  name: string,
  input: Readonly<Record<string, unknown>>,
  allowed: boolean,
): void {
  if (!toolInvocationRequiresLiveNetwork(name, input)) return;
  if (allowed) return;
  throw new AuditToolInputError(
    `Live network access is disabled by ${AUDIT_TOOLS_LIVE_NETWORK_ENV}. ` +
      `"${name}" was not executed; use a cached/local read or re-enable live network access explicitly.`,
  );
}
