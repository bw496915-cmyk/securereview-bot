#!/usr/bin/env bun
import { statSync } from 'node:fs';
import { join } from 'node:path';

const ext = process.platform === 'win32' ? '.exe' : '';
const outFile = join('dist', `audit-cli${ext}`);
const orderFile = join('dist', 'audit-cli.order');

function run(cmd: string[], env?: Record<string, string | undefined>): number {
  const start = Bun.nanoseconds();
  const proc = Bun.spawnSync(cmd, {
    stdout: 'pipe',
    stderr: 'pipe',
    env: env ? { ...process.env, ...env } : process.env,
    windowsHide: true,
  });
  const ms = (Bun.nanoseconds() - start) / 1e6;
  if (proc.exitCode !== 0) {
    const err = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(`${cmd.join(' ')} failed (${proc.exitCode}): ${err}`);
  }
  return ms;
}

// 1. Baseline bytecode compile
const build1Ms = run([
  process.execPath,
  'build',
  '--compile',
  '--bytecode',
  '--format=esm',
  '--trim',
  'audit-cli.ts',
  '--outfile',
  outFile,
]);

// 2. Profile cold-start & record bytecode order
const baselineRuns = Array.from({ length: 5 }, () => run([outFile, '--help']));
run([outFile, '--help'], { BUN_BYTECODE_ORDER_OUT: orderFile });

// 3. Recompile with --bytecode-order
const build2Ms = run([
  process.execPath,
  'build',
  '--compile',
  '--bytecode',
  '--format=esm',
  '--trim',
  `--bytecode-order=${orderFile}`,
  'audit-cli.ts',
  '--outfile',
  outFile,
]);

const pgoRuns = Array.from({ length: 5 }, () => run([outFile, '--help']));
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const baseMed = median(baselineRuns);
const pgoMed = median(pgoRuns);
const sizeMb = (statSync(outFile).size / (1024 * 1024)).toFixed(2);
const orderKb = (statSync(orderFile).size / 1024).toFixed(1);

console.log(
  JSON.stringify(
    {
      outFile,
      sizeMb: Number(sizeMb),
      orderFile,
      orderKb: Number(orderKb),
      buildBaselineMs: Math.round(build1Ms),
      buildPgoMs: Math.round(build2Ms),
      startupBaselineMedianMs: Number(baseMed.toFixed(1)),
      startupPgoMedianMs: Number(pgoMed.toFixed(1)),
      deltaMs: Number((pgoMed - baseMed).toFixed(1)),
    },
    null,
    2,
  ),
);
