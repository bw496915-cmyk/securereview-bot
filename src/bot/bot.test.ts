import { describe, expect, test } from 'bun:test';
import type { AuditWorkspace } from './audit-workspace.ts';
import { executeBotCommand, parseCallbackData } from './audit-commands.ts';
import { escapeHtml, parseBotCommand, splitMessage } from './branding.ts';

function stubWorkspace(): AuditWorkspace {
  return {
    config: {
      dataDir: 'C:/data',
      outDir: 'C:/reports',
      minTicketsForPlayer: 10,
      minTicketsForMarket: 20,
      cacheTtlMs: 300000,
    },
    getOutputs: () => Promise.reject(new Error('not used')),
    refresh: () => Promise.reject(new Error('not used')),
    getCacheInfo: () => ({ loaded: false, loadedAt: null, ageMs: null }),
    listFiles: () => Promise.resolve(['run_summary.json', 'market_audit.csv']),
    resolveArtifact: (file: string) => 'C:/reports/' + file,
    artifactInfo: (file: string) =>
      Promise.resolve(
        file === 'run_summary.json' ? { path: 'C:/reports/run_summary.json', size: 2048 } : null,
      ),
  } as unknown as AuditWorkspace;
}

describe('Telegram audit bot helpers', () => {
  test('parses commands with bot mention and arguments', () => {
    expect(parseBotCommand('/player@securereview_bot EMM102')).toEqual({
      command: 'player',
      args: ['EMM102'],
    });
    expect(parseBotCommand('not a command')).toBeNull();
    expect(parseCallbackData('cmd:summary')).toEqual({ command: 'summary', args: [] });
    expect(parseCallbackData('unknown')).toBeNull();
  });

  test('splits long branded messages under Telegram limits', () => {
    const text = Array.from({ length: 220 }, (_, index) => 'line ' + index).join('\n');
    const chunks = splitMessage(text, 500);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 500)).toBe(true);
    expect(chunks.join('\n')).toContain('line 219');
  });

  test('escapes dynamic HTML and renders branded start/export responses', async () => {
    expect(escapeHtml('<tag>&"')).toBe('&lt;tag&gt;&amp;"');
    const workspace = stubWorkspace();
    const context = { chatId: 1, userId: 2, username: 'tester' };
    const start = await executeBotCommand('start', [], workspace, context);
    expect(start.kind).toBe('text');
    if (start.kind === 'text') {
      expect(start.text).toContain('Betting Integrity &amp; Pricing Audit');
      expect(start.keyboard?.inline_keyboard.length).toBeGreaterThan(0);
    }
    const list = await executeBotCommand('export', [], workspace, context);
    expect(list.kind).toBe('text');
    if (list.kind === 'text') expect(list.text).toContain('run_summary.json');
    const document = await executeBotCommand('export', ['run_summary.json'], workspace, context);
    expect(document.kind).toBe('document');
    if (document.kind === 'document') expect(document.filePath).toContain('run_summary.json');
  });
});
