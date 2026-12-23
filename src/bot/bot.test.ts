import { describe, expect, test } from 'bun:test';

import { executeBotCommand, parseCallbackData } from './audit-commands.ts';
import type { AuditWorkspace } from './audit-workspace.ts';
import { escapeHtml, parseBotCommand, splitMessage } from './branding.ts';
import { stripBotMention } from './group-qa.ts';
import { TelegramApiError, TelegramClient } from './telegram-client.ts';
import { TelegramTransport } from './telegram-transport.ts';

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

  test('TelegramTransport uses Bun.FetchSession over HTTP, supports disposal, and redacts tokens', async () => {
    let seenUserAgent = '';
    const server = Bun.serve({
      port: 0,
      routes: {
        '/getMe': {
          POST: (req) => {
            seenUserAgent = req.headers.get('user-agent') ?? '';
            return Response.json({
              ok: true,
              result: { id: 12345, is_bot: true, username: 'securereview_bot' },
            });
          },
        },
        '/fail': {
          POST: () =>
            Response.json(
              {
                ok: false,
                error_code: 429,
                description: 'Too Many Requests for token 12345:SECRET_TOKEN',
                parameters: { retry_after: 7 },
              },
              { status: 429 },
            ),
        },
      },
      fetch: () => new Response('Not Found', { status: 404 }),
    });

    try {
      const baseUrl = server.url.origin;
      {
        using client = new TelegramClient('12345:SECRET_TOKEN', { baseUrl });
        const me = await client.getMe();
        expect(me.username).toBe('securereview_bot');
        expect(seenUserAgent).toContain('securereview-bot/0.1.0');
      }

      const transport = new TelegramTransport('12345:SECRET_TOKEN', baseUrl);
      try {
        await expect(transport.post('fail')).rejects.toThrow(TelegramApiError);
        try {
          await transport.post('fail');
        } catch (err) {
          expect(err).toBeInstanceOf(TelegramApiError);
          expect((err as TelegramApiError).retryAfter).toBe(7);
          expect((err as TelegramApiError).message).not.toContain('SECRET_TOKEN');
          expect((err as TelegramApiError).message).toContain('[REDACTED]');
        }
      } finally {
        transport.close();
      }
    } finally {
      await server.stop(true);
    }
  });

  test('stripBotMention removes exact case-insensitive @bot mentions without touching prefix lookalikes', () => {
    expect(stripBotMention('@SecureReview_Bot status?', 'securereview_bot')).toBe('status?');
    expect(stripBotMention('check @securereview_bot, please', 'securereview_bot')).toBe(
      'check , please',
    );
    expect(
      stripBotMention('ping @securereview_bot2 and @securereview_bot!', 'securereview_bot'),
    ).toBe('ping @securereview_bot2 and !');
  });
});
