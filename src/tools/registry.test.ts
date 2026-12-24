import { describe, expect, test } from 'bun:test';

import { dispatchExtractedAuditTool, EXTRACTED_TOOL_HANDLERS } from './registry.ts';

describe('extracted audit tool registry', () => {
  test('registers extracted tool families and leaves remaining tools to the facade', async () => {
    expect(Object.keys(EXTRACTED_TOOL_HANDLERS).sort()).toEqual([
      'connection_health',
      'data_inventory',
      'ip_lookup',
      'manager_tools_contract',
      'wager_issues',
    ]);
    const fallback = await dispatchExtractedAuditTool('overview', { store: {} as never }, {});
    expect(fallback).toEqual({ handled: false });
  });
});
