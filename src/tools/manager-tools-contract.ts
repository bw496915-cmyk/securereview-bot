import {
  buildManagerToolsContractReport,
  MANAGER_TOOLS_CONTRACT_TOPICS,
  type ManagerToolsContractTopic,
  resolveManagerToolsDomainScope,
} from '../audit/manager-tools-contract.ts';
import { readAllStoredManagerToolsSessions } from '../mcp/manager-tools-session.ts';
import type { McpEnv } from '../mcp/types.ts';
import { optEnum, optStr } from './shared.ts';
import { AuditToolInputError } from './types.ts';

export interface ManagerToolsContractQueryOptions {
  mcpEnv?: McpEnv;
}

/**
 * Read-only MCP/CLI query for the verified LinePros Manager Tools contract.
 * Static contract data comes from `src/audit/manager-tools-contract.ts`; optional
 * `permissionKey` evaluation uses permissions cached from the local session file.
 */
export async function queryManagerToolsContract(
  input: Record<string, unknown> = {},
  options: ManagerToolsContractQueryOptions = {},
): Promise<Record<string, unknown>> {
  const topic = optEnum(
    input,
    'topic',
    MANAGER_TOOLS_CONTRACT_TOPICS,
    'all',
  ) as ManagerToolsContractTopic;
  const rawDomain = optStr(input, 'domain', 80);
  const domainScope = resolveManagerToolsDomainScope(rawDomain);
  if (!domainScope) {
    throw new AuditToolInputError(
      '"domain" must be one of: all, gslive, gsbuilder, plive, ppm, live, prematch',
    );
  }
  const permissionKey = optStr(input, 'permissionKey', 200);
  const wagerId = optStr(input, 'wagerId', 60);
  const env = options.mcpEnv ?? process.env;
  const stored = permissionKey ? await readAllStoredManagerToolsSessions(env) : {};
  return buildManagerToolsContractReport({
    topic,
    domain: domainScope,
    permissionKey,
    wagerId,
    storedSessions: {
      gslive: stored.gslive ?? null,
      gsbuilder: stored.gsbuilder ?? null,
    },
  });
}
