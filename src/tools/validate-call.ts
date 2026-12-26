import { AUDIT_TOOL_DEFINITIONS, getAuditToolDefinition } from '../audit/audit-tool-definitions.ts';
import type { McpEnv } from '../mcp/types.ts';
import { assertLiveNetworkAllowed, isLiveNetworkAllowedForContext } from './live-network-policy.ts';
import { isPlainObject } from './shared.ts';
import { AuditToolInputError } from './types.ts';

export function validateAuditToolCall(
  name: string,
  args: Record<string, unknown> | undefined,
  mcpEnv?: McpEnv,
): Record<string, unknown> {
  const definition = getAuditToolDefinition(name);
  if (!definition) {
    throw new AuditToolInputError(
      `Unknown audit tool "${name}". Available tools: ${AUDIT_TOOL_DEFINITIONS.map((t) => t.name).join(', ')}`,
    );
  }
  const input: Record<string, unknown> = args === undefined ? {} : args;
  if (!isPlainObject(input)) {
    throw new AuditToolInputError('"arguments" must be a JSON object');
  }
  const schemaProps = isPlainObject(definition.inputSchema.properties)
    ? definition.inputSchema.properties
    : {};
  const unknownKeys = Object.keys(input).filter((key) => !(key in schemaProps));
  if (unknownKeys.length > 0) {
    throw new AuditToolInputError(
      `Unknown argument(s) for ${name}: ${unknownKeys.join(', ')}. Allowed: ${Object.keys(schemaProps).join(', ') || '(none)'}`,
    );
  }
  const schemaRequired = Array.isArray(definition.inputSchema.required)
    ? (definition.inputSchema.required as unknown[]).filter(
        (key): key is string => typeof key === 'string',
      )
    : [];
  const missingKeys = schemaRequired.filter((key) => input[key] === undefined);
  if (missingKeys.length > 0) {
    throw new AuditToolInputError(
      `Missing required argument(s) for ${name}: ${missingKeys.join(', ')}`,
    );
  }
  // Live probes/session checks are explicit (`live: true` / action check|probe|live_meta)
  // and remain disabled unless AUDIT_TOOLS_LIVE_NETWORK=1 opts in.
  assertLiveNetworkAllowed(name, input, isLiveNetworkAllowedForContext(mcpEnv));
  return input;
}
