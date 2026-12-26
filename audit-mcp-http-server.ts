import { ensureRuntimeTelemetry } from './src/core/runtime-telemetry.ts';
import { startAuditMcpHttpServer } from './src/mcp/remote-http-server.ts';

ensureRuntimeTelemetry();

const running = await startAuditMcpHttpServer({
  onLog: (entry) => {
    process.stderr.write(JSON.stringify(entry) + '\n');
  },
});

// Never print Bearer tokens or secret values.
process.stderr.write(
  JSON.stringify({
    event: 'remote-mcp-http-started',
    url: running.url,
    allowedTools: running.allowedTools.length,
    liveNetwork: 'off',
  }) + '\n',
);

let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  void running.stop().finally(() => {
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
