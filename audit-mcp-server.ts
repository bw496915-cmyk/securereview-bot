import { ensureRuntimeTelemetry } from './src/core/runtime-telemetry.ts';
import { startAuditMcpStdioServer } from './src/mcp/audit-server.ts';

ensureRuntimeTelemetry();
const server = startAuditMcpStdioServer();

let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  void server.done.finally(() => {
    process.exit(0);
  });
};

// On normal stdin EOF, let startAuditMcpStdioServer drain queued requests and flush stdout
// instead of exiting immediately mid-response.
void server.done.then(() => {
  process.exitCode = 0;
});

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
