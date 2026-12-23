/**
 * Native bun repl non-interactive showcase: -e and -p with top-level await and bare object literals.
 * Run with: bun run showcase:repl
 */
export interface ReplShowcaseResult {
  evalOutput: string;
  objectPrintOutput: string;
  awaitPrintOutput: string;
}

function runRepl(args: readonly string[]): string {
  const proc = Bun.spawnSync([process.execPath, 'repl', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
    timeout: 10_000,
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      'bun repl failed (' +
        proc.exitCode +
        '): ' +
        new TextDecoder().decode(proc.stderr).slice(0, 300),
    );
  }
  return new TextDecoder().decode(proc.stdout).trim();
}

export function runReplShowcase(): ReplShowcaseResult {
  return {
    evalOutput: runRepl(['-e', 'console.log(1 + 1)']),
    objectPrintOutput: runRepl(['-p', '{ a: 1, b: 2 }']),
    awaitPrintOutput: runRepl(['-p', 'await Promise.resolve(6 * 7)']),
  };
}

export function printReplShowcase(result: ReplShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' REPL Showcase ===\n');
  console.log('-e console.log(1 + 1):', result.evalOutput);
  console.log('-p { a: 1, b: 2 }:', result.objectPrintOutput.replaceAll('\n', ' '));
  console.log('-p await Promise.resolve(6 * 7):', result.awaitPrintOutput);
}

if (import.meta.main) {
  printReplShowcase(runReplShowcase());
}
