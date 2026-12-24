import { describe, expect, test } from 'bun:test';

import {
  allowedWebMcpTools,
  isWebMcpToolAllowed,
  parseMcpCallAllowlist,
  WEB_MCP_CALL_ALLOWLIST_ENV,
  WEB_MCP_READONLY_TOOL_ALLOWLIST,
} from './web-allowlist.ts';

describe('Mini App MCP read-only call allowlist', () => {
  test('allows read-only built-ins and denies write-capable default servers', () => {
    const env = {};
    expect(isWebMcpToolAllowed('deepwiki', 'ask_wiki_question', env)).toBe(true);
    expect(isWebMcpToolAllowed('deepwiki', 'read_wiki_structure', env)).toBe(true);
    expect(isWebMcpToolAllowed('cloudflare-docs', 'search_cloudflare_documentation', env)).toBe(
      true,
    );
    expect(isWebMcpToolAllowed('bookdeskops', 'r2_list_reports', env)).toBe(true);
    expect(isWebMcpToolAllowed('bookdeskops', 'wager_query', env)).toBe(true);
    expect(isWebMcpToolAllowed('bookdeskops-portal', 'portal_list_servers', env)).toBe(true);

    // Write-capable servers / tools are never on the default allowlist.
    expect(WEB_MCP_READONLY_TOOL_ALLOWLIST.github).toBeUndefined();
    expect(WEB_MCP_READONLY_TOOL_ALLOWLIST.cloudflare).toBeUndefined();
    expect(isWebMcpToolAllowed('github', 'create_issue', env)).toBe(false);
    expect(isWebMcpToolAllowed('cloudflare', 'execute', env)).toBe(false);
    expect(isWebMcpToolAllowed('cloudflare-docs', 'execute', env)).toBe(false);
    expect(isWebMcpToolAllowed('bookdeskops-portal', 'portal_codemode_execute', env)).toBe(false);
    expect(isWebMcpToolAllowed('bookdeskops-portal', 'portal_toggle_single_server', env)).toBe(
      false,
    );
    expect(isWebMcpToolAllowed('bookdeskops-portal', 'portal_toggle_servers', env)).toBe(false);
    expect(isWebMcpToolAllowed('custom', 'anything', env)).toBe(false);
    expect(isWebMcpToolAllowed('deepwiki', 'unknown_tool', env)).toBe(false);
  });

  test('MINIAPP_MCP_CALL_ALLOWLIST extends the policy with exact server:tool pairs only', () => {
    const env = {
      [WEB_MCP_CALL_ALLOWLIST_ENV]:
        ' github : get_issue , custom:read_thing ,,broken, :nope, deepwiki: *, deepwiki:read_wiki_structure',
    };
    expect(isWebMcpToolAllowed('github', 'get_issue', env)).toBe(true);
    expect(isWebMcpToolAllowed('github', 'create_issue', env)).toBe(false);
    expect(isWebMcpToolAllowed('custom', 'read_thing', env)).toBe(true);
    expect(isWebMcpToolAllowed('custom', 'write_thing', env)).toBe(false);
    // A literal "*" tool is not a wildcard.
    expect(isWebMcpToolAllowed('deepwiki', '*', env)).toBe(false);
    // Duplicate default entries do not duplicate in the merged list.
    expect(allowedWebMcpTools('deepwiki', env).filter((t) => t === 'read_wiki_structure')).toEqual([
      'read_wiki_structure',
    ]);
    // Malformed entries are ignored without throwing.
    expect(parseMcpCallAllowlist('nope, :tool, server:, ok:tool').get('ok')).toEqual(
      new Set(['tool']),
    );
  });
});
