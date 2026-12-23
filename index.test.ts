import { describe, expect, test } from 'bun:test';
import { AUDIT_TOOL_DEFINITIONS, callAuditTool, loadAuditBotStore, runAudit } from './index.ts';

describe('package entry barrel', () => {
  test('exposes the audit runner, store loader, and 10 read-only tool definitions', () => {
    expect(typeof runAudit).toBe('function');
    expect(typeof loadAuditBotStore).toBe('function');
    expect(AUDIT_TOOL_DEFINITIONS).toHaveLength(10);
    expect(AUDIT_TOOL_DEFINITIONS.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    const names = AUDIT_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names.includes('slice_analytics') && names.includes('player_profile')).toBe(true);
    expect(typeof callAuditTool).toBe('function');
  });
});
