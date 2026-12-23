import { runMcpCli } from './src/mcp/cli.ts';

if (import.meta.main) {
  runMcpCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
