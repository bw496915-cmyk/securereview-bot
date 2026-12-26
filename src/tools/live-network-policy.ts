import type { McpEnv } from '../mcp/types.ts';
import { AuditToolInputError } from './types.ts';

/**
 * Environment opt-in switch for outbound live network operations.
 * Fail-closed by default: unset or unrecognized values disable all outbound
 * API calls. Set to `1`, `true`, `on`, `yes`, or `allow` to explicitly opt in.
 */
export const AUDIT_TOOLS_LIVE_NETWORK_ENV = 'AUDIT_TOOLS_LIVE_NETWORK';

const OFF_VALUES = new Set(['0', 'false', 'off', 'no', 'deny']);
const ON_VALUES = new Set(['1', 'true', 'on', 'yes', 'allow']);

function isExplicitlyDisabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const raw = env[AUDIT_TOOLS_LIVE_NETWORK_ENV]?.trim().toLowerCase();
  return raw !== undefined && OFF_VALUES.has(raw);
}

export function isLiveNetworkAllowed(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const raw = env[AUDIT_TOOLS_LIVE_NETWORK_ENV]?.trim().toLowerCase();
  return raw !== undefined && ON_VALUES.has(raw);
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
 * Live I/O is allowed only when an explicit opt-in is present and neither the
 * process environment nor the call-scoped MCP environment explicitly disables it.
 * A partial `mcpEnv` therefore cannot bypass a process-level kill switch, and
 * unset environments fail closed by default.
 */
export function isLiveNetworkAllowedForContext(
  mcpEnv: McpEnv | undefined,
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (isExplicitlyDisabled(processEnv)) return false;
  if (mcpEnv !== undefined && isExplicitlyDisabled(mcpEnv)) return false;
  if (isLiveNetworkAllowed(processEnv)) return true;
  return mcpEnv !== undefined && isLiveNetworkAllowed(mcpEnv);
}

/**
 * Throws a client-facing validation error when live network access is not
 * explicitly enabled and the invocation would perform a live network operation.
 * Never touches the network itself.
 */
export function assertLiveNetworkAllowed(
  name: string,
  input: Readonly<Record<string, unknown>>,
  allowed: boolean,
): void {
  if (!toolInvocationRequiresLiveNetwork(name, input)) return;
  if (allowed) return;
  throw new AuditToolInputError(
    `Live network access is disabled by default (${AUDIT_TOOLS_LIVE_NETWORK_ENV}). ` +
      `"${name}" was not executed; use a cached/local read or set ${AUDIT_TOOLS_LIVE_NETWORK_ENV}=1 to explicitly opt in.`,
  );
}
