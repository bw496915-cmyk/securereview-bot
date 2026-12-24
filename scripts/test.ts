#!/usr/bin/env bun
/**
 * `bun run test [--grep <pattern>] [...other args]`
 *
 * Translates jest/mocha-style `--grep <pattern>` (and `-g`, `--grep=...`)
 * into Bun's native `--test-name-pattern` flag. Everything else is
 * forwarded verbatim to `bun test`. Arguments after a literal `--` are
 * not translated, only forwarded.
 */
const argv = process.argv.slice(2);
const passthrough: string[] = [];
let literal = false;

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === undefined) continue;

  if (literal) {
    passthrough.push(a);
    continue;
  }
  if (a === '--') {
    literal = true;
    continue;
  }
  if (a === '--grep' || a === '-g') {
    const pattern = argv[++i];
    if (pattern === undefined) {
      console.error('error: --grep requires a pattern');
      process.exit(2);
    }
    passthrough.push('--test-name-pattern', pattern);
    continue;
  }
  if (a.startsWith('--grep=')) {
    const pattern = a.slice('--grep='.length);
    if (!pattern) {
      console.error('error: --grep= requires a non-empty pattern');
      process.exit(2);
    }
    passthrough.push('--test-name-pattern', pattern);
    continue;
  }

  passthrough.push(a);
}

const proc = Bun.spawn([process.execPath, '--no-env-file', 'test', ...passthrough], {
  stdio: ['inherit', 'inherit', 'inherit'],
});
process.exit(await proc.exited);
