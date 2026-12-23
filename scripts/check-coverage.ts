import { join, resolve } from 'node:path';
export interface LcovTotals {
  linesFound: number;
  linesHit: number;
  functionsFound: number;
  functionsHit: number;
}

export interface CoverageFloors {
  minLinePct: number;
  minFunctionPct: number;
}

export function computeLcovTotals(lcov: string): LcovTotals {
  let linesFound = 0;
  let linesHit = 0;
  let functionsFound = 0;
  let functionsHit = 0;
  for (const line of lcov.split(/\r?\n/)) {
    if (line.startsWith('LF:')) linesFound += Number(line.slice(3)) || 0;
    else if (line.startsWith('LH:')) linesHit += Number(line.slice(3)) || 0;
    else if (line.startsWith('FNF:')) functionsFound += Number(line.slice(4)) || 0;
    else if (line.startsWith('FNH:')) functionsHit += Number(line.slice(4)) || 0;
  }
  return { linesFound, linesHit, functionsFound, functionsHit };
}

export function evaluateCoverage(
  totals: LcovTotals,
  floors: CoverageFloors,
): { ok: boolean; linePct: number; functionPct: number; failures: string[] } {
  const linePct = totals.linesFound > 0 ? (totals.linesHit * 100) / totals.linesFound : 0;
  const functionPct =
    totals.functionsFound > 0 ? (totals.functionsHit * 100) / totals.functionsFound : 0;
  const failures: string[] = [];
  if (totals.linesFound === 0)
    failures.push('LCOV contains zero measured lines (coverage did not run)');
  if (linePct + 1e-9 < floors.minLinePct) {
    failures.push(`Line coverage ${linePct.toFixed(2)}% is below floor ${floors.minLinePct}%`);
  }
  if (functionPct + 1e-9 < floors.minFunctionPct) {
    failures.push(
      `Function coverage ${functionPct.toFixed(2)}% is below floor ${floors.minFunctionPct}%`,
    );
  }
  return { ok: failures.length === 0, linePct, functionPct, failures };
}

interface BaselinesDoc {
  coverage?: CoverageFloors;
}

export async function runCoverageGate(): Promise<void> {
  const rootDir = join(import.meta.dirname, '..');
  const baselinesPath = process.env.BASELINES_PATH
    ? resolve(process.env.BASELINES_PATH)
    : join(rootDir, 'benchmarks', 'baselines.json');
  const lcovPath = process.env.COVERAGE_LCOV_PATH
    ? resolve(process.env.COVERAGE_LCOV_PATH)
    : join(rootDir, 'coverage', 'lcov.info');
  if (!(await Bun.file(lcovPath).exists())) {
    throw new Error(
      'Coverage gate failed: ' + lcovPath + ' not found (run with --coverage-reporter=lcov).',
    );
  }
  const doc = JSON.parse(await Bun.file(baselinesPath).text()) as BaselinesDoc;
  if (!doc.coverage) {
    throw new Error('Coverage gate failed: ' + baselinesPath + ' missing coverage floors.');
  }
  const totals = computeLcovTotals(await Bun.file(lcovPath).text());
  const res = evaluateCoverage(totals, doc.coverage);
  if (!res.ok) {
    throw new Error('Coverage gate failed: ' + res.failures.join('; '));
  }
  console.log(
    'Coverage gate PASS: lines ' +
      res.linePct.toFixed(2) +
      '% (min ' +
      doc.coverage.minLinePct +
      '%), functions ' +
      res.functionPct.toFixed(2) +
      '% (min ' +
      doc.coverage.minFunctionPct +
      '%)',
  );
}

if (import.meta.main) {
  try {
    await runCoverageGate();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
