import { describe, expect, test } from 'bun:test';

import { AUDIT_TOOL_DEFINITIONS, callAuditTool, loadAuditBotStore, runAudit } from './index.ts';

describe('package entry barrel', () => {
  test('exposes the audit runner, store loader, and 14 read-only tool definitions', () => {
    expect(typeof runAudit).toBe('function');
    expect(typeof loadAuditBotStore).toBe('function');
    expect(AUDIT_TOOL_DEFINITIONS).toHaveLength(14);
    expect(AUDIT_TOOL_DEFINITIONS.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    const names = new Set(AUDIT_TOOL_DEFINITIONS.map((t) => t.name));
    expect(
      names.has('slice_analytics') &&
        names.has('player_profile') &&
        names.has('audit_policy') &&
        names.has('lookalikes'),
    ).toBe(true);
    expect(typeof callAuditTool).toBe('function');
  });
});
