#!/usr/bin/env bun
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { auditManagerToolsBundleAlignment } from '../src/audit/manager-tools-bundle-inventory.ts';

function argValue(argv: readonly string[], name: string): string | null {
  const index = argv.indexOf(name);
  if (index >= 0 && argv[index + 1]) return argv[index + 1]!;
  const prefixed = argv.find((value) => value.startsWith(name + '='));
  return prefixed ? prefixed.slice(name.length + 1) : null;
}

function resolveComponentRoot(argv: readonly string[]): string | null {
  const envDir = process.env.MANAGER_TOOLS_COMPONENTS_DIR;
  const candidates = [
    argValue(argv, '--dir'),
    envDir,
    resolve(
      import.meta.dirname,
      '..',
      '..',
      '..',
      'scratch',
      'audits',
      'plive',
      'recon',
      'components',
    ),
  ].filter((value): value is string => Boolean(value));
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

if (import.meta.main) {
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      process.exitCode = sig === 'SIGINT' ? 130 : 143;
    });
  }

  const argv = process.argv.slice(2);
  const checkMode = argv.includes('--check');
  const jsonMode = argv.includes('--json');
  const out = argValue(argv, '--out');
  const root = resolveComponentRoot(argv);

  if (!root) {
    console.error(
      'Component bundle directory not found. Pass --dir <path> or set MANAGER_TOOLS_COMPONENTS_DIR.',
    );
    process.exitCode = 2;
  } else {
    try {
      const report = await auditManagerToolsBundleAlignment(root);
      if (out) await Bun.write(resolve(out), JSON.stringify(report, null, 2) + '\n');

      if (jsonMode) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(
          `[${report.inventory.generatedAt}] ${report.inventory.count} component bundles · ` +
            `aligned=${report.aligned} · missing source maps: ${report.inventory.missingSourceMaps}`,
        );
        console.log(
          `Domains: ganchrow shared=[${report.domains.ganchrowShared.join(', ')}] · ` +
            `standalone=[${report.domains.standalone.join(', ')}]`,
        );
        for (const row of report.rows) {
          const flags = [
            row.inContract ? 'contract' : 'MISSING-CONTRACT',
            row.hasLogicContract ? 'logic' : 'MISSING-LOGIC',
            row.bundleFileMatches ? 'hash-ok' : 'HASH-MISMATCH',
          ].join(' ');
          console.log(
            `${row.component.padEnd(22)} ${String(row.bytes).padStart(7)} B  ` +
              `${row.sha256.slice(0, 12)}  ${flags}  map=${row.sourceMapPresent ? 'present' : 'missing'}`,
          );
        }
        if (out) console.log('wrote ' + resolve(out));
      }

      if (checkMode && !report.aligned) {
        console.error(
          `error: drift detected — drifted=${report.driftedComponents.join(',') || 'none'} ` +
            `unmapped=${report.unmappedComponents.join(',') || 'none'} ` +
            `missingLogic=${report.missingLogicContracts.join(',') || 'none'} ` +
            `hashMismatch=${report.bundleFilenameMismatches.join(',') || 'none'}`,
        );
        process.exitCode = 1;
      } else {
        process.exitCode = 0;
      }
    } catch (error) {
      console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    }
  }
}
