export type McpTransport = 'http' | 'stdio';

export type McpServerStatus = 'ready' | 'needs_token' | 'misconfigured';

export type McpEnv = Record<string, string | undefined>;

export interface McpServerConnection {
  id: string;
  aliases?: readonly string[];
  label: string;
  description: string;
  transport: McpTransport;
  url?: string;
  headers: Record<string, string>;
  /** Maps HTTP header names to env var names (secrets stay in env, not config JSON). */
  headerEnvs?: Record<string, string>;
  command?: string;
  args?: readonly string[];
  env?: Record<string, string>;
  status: McpServerStatus;
  statusDetail?: string;
  requiresToken: boolean;
  tokenEnvs: readonly string[];
  capabilities: readonly string[];
  docsUrl?: string;
  source: 'builtin' | 'custom';
}

export interface McpServerStatusView {
  id: string;
  aliases?: readonly string[];
  label: string;
  description: string;
  transport: McpTransport;
  endpoint: string;
  ready: boolean;
  status: McpServerStatus;
  statusDetail?: string;
  authMethod?: 'bearer' | 'cf-access' | 'none';
  requiresToken: boolean;
  tokenEnvs: readonly string[];
  capabilities: readonly string[];
  docsUrl?: string;
  source: 'builtin' | 'custom';
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpCallContent {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface McpCallResult {
  content?: McpCallContent[];
  isError?: boolean;
  structuredContent?: unknown;
  [key: string]: unknown;
}

export interface McpServerInfo {
  name?: string;
  version?: string;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo?: McpServerInfo;
}
