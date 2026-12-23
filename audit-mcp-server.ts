import { ensureRuntimeTelemetry } from './src/core/runtime-telemetry.ts';
import { startAuditMcpStdioServer } from './src/mcp/audit-server.ts';

ensureRuntimeTelemetry();
const server = startAuditMcpStdioServer();

const shutdown = (): void => {
  server.close();
  process.exit(0);
};

process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
