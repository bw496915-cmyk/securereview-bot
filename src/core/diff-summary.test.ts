import { describe, expect, test } from 'bun:test';

import { summarizeTextDrift } from './diff-summary.ts';

describe('summarizeTextDrift (native Bun.diff)', () => {
  test('reports unchanged inputs without diff lines', () => {
    expect(summarizeTextDrift('a.json', 'same', 'same')).toContain('no text differences');
  });

  test('shows - removed and + added lines and truncates long base64 lines and overflow count', () => {
    const before = ['a', 'old-value', 'tail', 'x'.repeat(300)].join('\n') + '\n';
    const after = ['a', 'new-value', 'tail', 'y'.repeat(300)].join('\n') + '\n';
    const out = summarizeTextDrift('module-map.json', before, after, 3, 40);
    expect(out).toContain('- old-value');
    expect(out).toContain('+ new-value');
    expect(out).toContain('more changed lines');
    for (const line of out.split('\n').slice(1)) expect(line.length).toBeLessThanOrEqual(46);
  });
});
