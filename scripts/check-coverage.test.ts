import { describe, expect, test } from 'bun:test';

import { computeLcovTotals, evaluateCoverage } from './check-coverage.ts';

const sampleLcov = [
  'TN:',
  'SF:a.ts',
  'FN:1,f1',
  'FNF:2',
  'FNH:1',
  'DA:1,1',
  'DA:2,0',
  'LF:2',
  'LH:1',
  'end_of_record',
].join('\n');

describe('LCOV coverage gate (replaces non-functional bunfig coverageThreshold)', () => {
  test('parses LF/LH/FNF/FNH and enforces floors with pass and fail results', () => {
    const t = computeLcovTotals(sampleLcov + '\n' + sampleLcov.replace('LH:1', 'LH:2'));
    expect(t.linesFound).toBe(4);
    expect(t.linesHit).toBe(3);
    expect(evaluateCoverage(t, { minLinePct: 75, minFunctionPct: 50 }).ok).toBe(true);

    const fail = evaluateCoverage(t, { minLinePct: 90, minFunctionPct: 50 });
    expect(fail.ok).toBe(false);
    expect(fail.failures[0]).toContain('90%');
  });

  test('zero measured lines fails loudly (no silent pass fallback)', () => {
    const res = evaluateCoverage(
      { linesFound: 0, linesHit: 0, functionsFound: 0, functionsHit: 0 },
      { minLinePct: 0, minFunctionPct: 0 },
    );
    expect(res.ok).toBe(false);
  });
});
