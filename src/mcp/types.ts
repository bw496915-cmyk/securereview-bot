export type McpErrorCode =
  | 'not_ready'
  | 'config_error'
  | 'unauthorized'
  | 'http_error'
  | 'rpc_error'
  | 'transport_error'
  | 'timeout';

export class McpError extends Error {
  readonly code: McpErrorCode;
  readonly httpStatus?: number;

  constructor(message: string, code: McpErrorCode, httpStatus?: number) {
    super(message);
    this.name = 'McpError';
    this.code = code;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
  }
}

export type McpTransport = 'http' | 'stdio';

export type McpServerStatus = 'ready' | 'needs_token' | 'misconfigured';

export type McpEnv = Record<string, string | undefined>;

export type McpAuthMethod = 'bearer' | 'cf-access' | 'none';

export interface McpServerConnection {
  id: string;
  aliases?: readonly string[];
  label: string;
  description: string;
  transport: McpTransport;
  url?: string;
  headers: Readonly<Record<string, string>>;
  /** Maps HTTP header names to env var names (secrets stay in env, not config JSON). */
  headerEnvs?: Readonly<Record<string, string>>;
  command?: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
  status: McpServerStatus;
  statusDetail?: string;
  /** Expected auth mechanism even before credentials are configured. */
  authMethod?: McpAuthMethod;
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
  authMethod?: McpAuthMethod;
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
