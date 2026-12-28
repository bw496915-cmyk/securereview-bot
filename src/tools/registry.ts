import { queryDataInventory } from './data-inventory.ts';
import { queryManagerToolsContract } from './manager-tools-contract.ts';
import { queryConnectionHealth, queryIpLookup } from './network-tools.ts';
import type { AuditToolContext } from './types.ts';
import { queryWagerIssues } from './wager-issues.ts';

export type ExtractedToolDispatchContext = Omit<AuditToolContext, 'routeBot'>;

export type ExtractedToolHandler = (
  ctx: ExtractedToolDispatchContext,
  input: Record<string, unknown>,
) => unknown;

/**
 * Registry for tool families extracted out of src/audit/audit-tools.ts.
 * Remaining tools stay in the compatibility facade until their own extraction.
 */
export const EXTRACTED_TOOL_HANDLERS: Readonly<Record<string, ExtractedToolHandler>> = {
  wager_issues: (ctx, input) => queryWagerIssues(ctx.store, input),
  ip_lookup: (ctx, input) => queryIpLookup(ctx.store, input),
  connection_health: (ctx, input) =>
    queryConnectionHealth(ctx.store, input, { mcpEnv: ctx.mcpEnv, fetch: ctx.fetch }),
  data_inventory: (ctx, input) => queryDataInventory(ctx.store, input, { mcpEnv: ctx.mcpEnv }),
  manager_tools_contract: (ctx, input) => queryManagerToolsContract(input, { mcpEnv: ctx.mcpEnv }),
};

export async function dispatchExtractedAuditTool(
  name: string,
  ctx: ExtractedToolDispatchContext,
  input: Record<string, unknown>,
): Promise<{ handled: true; value: unknown } | { handled: false }> {
  const handler = EXTRACTED_TOOL_HANDLERS[name];
  if (!handler) return { handled: false };
  return { handled: true, value: await handler(ctx, input) };
}
