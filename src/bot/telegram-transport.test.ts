import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runTelegramCommand } from '../audit/audit-tools.ts';
import { readTlsServerName } from '../core/remote-url.ts';
import { loadTestStore } from '../test-support/test-store.ts';
import { BOT_COMMANDS as reExportedCmds } from './audit-handlers.ts';
import { TelegramClient as ReExportedClient } from './audit-telegram.ts';
import { AutomationTelegramClient } from './automation-telegram-client.ts';
import { BOT_COMMANDS as canonicalCmds } from './commands.ts';
import { TelegramClient } from './telegram-client.ts';
import { chunkMessage, TelegramApiError, TelegramTransport } from './telegram-transport.ts';

const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
});

function setMockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): void {
  const fn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return Promise.resolve(handler(url, init));
  };
  globalThis.fetch = fn as unknown as typeof fetch;
}

describe('unified TelegramTransport and canonical TelegramClient', () => {
  test('canonical class identity is shared through audit-telegram re-export and BOT_COMMANDS manifest is single', () => {
    expect(ReExportedClient).toBe(TelegramClient);
    expect(reExportedCmds).toBe(canonicalCmds);
    expect(canonicalCmds.some((c) => c.command === 'policy')).toBe(true);
    expect(canonicalCmds.some((c) => c.command === 'lookalikes')).toBe(true);
    expect(new Set(canonicalCmds.map((c) => c.command)).size).toBe(canonicalCmds.length);
    expect(chunkMessage('short')).toEqual(['short']);
  });

  test('TelegramTransport redacts token and surfaces retryAfter on TelegramApiError', async () => {
    const token = '998877:SECRETTOKENXYZ';
    setMockFetch(() =>
      Response.json({
        ok: false,
        error_code: 429,
        description: 'Too Many Requests for ' + token,
        parameters: { retry_after: 7 },
      }),
    );
    const tr = new TelegramTransport(token);
    try {
      await tr.post('getMe');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err instanceof TelegramApiError).toBe(true);
      const apiErr = err as TelegramApiError;
      expect(apiErr.retryAfter).toBe(7);
      expect(apiErr.code).toBe(429);
      expect(apiErr.message).not.toContain(token);
      expect(apiErr.message).toContain('[REDACTED]');
    }
  });

  test('TelegramTransport attaches AbortSignal timeouts and TLS serverName to post, getUpdates, and postForm', async () => {
    const signals: Array<AbortSignal | null | undefined> = [];
    const serverNames: Array<string | undefined> = [];
    setMockFetch((_url, init) => {
      signals.push(init?.signal);
      serverNames.push(readTlsServerName(init));
      return Response.json({ ok: true, result: true });
    });
    const tr = new TelegramTransport('123:TIMEOUTCHECK');
    await tr.post('getMe');
    await tr.post('getUpdates', { offset: 1, timeout: 25 });
    const form = new FormData();
    form.append('chat_id', '1');
    await tr.postForm('sendDocument', form);
    expect(signals).toHaveLength(3);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    expect(serverNames).toEqual(['api.telegram.org', 'api.telegram.org', 'api.telegram.org']);
  });

  test('TelegramTransport.post rejects promptly when caller AbortSignal fires', async () => {
    setMockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          const sig = init?.signal;
          if (!sig) return;
          if (sig.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }
          sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          });
        }),
    );
    const controller = new AbortController();
    const tr = new TelegramTransport('123:ABORTCHECK');
    const promise = tr.post('getUpdates', { offset: 0, timeout: 25 }, 25_000, controller.signal);
    controller.abort();
    await expect(promise).rejects.toThrow();
  });

  test('TelegramTransport network errors redact token and attach cause', async () => {
    const token = '123:LEAKCHECK';
    setMockFetch(() => {
      throw new Error('socket refused on ' + token);
    });
    try {
      await new TelegramTransport(token).post('getMe');
      throw new Error('should throw');
    } catch (err) {
      expect(err instanceof Error).toBe(true);
      expect((err as Error).message).not.toContain(token);
      expect((err as Error).cause).toBeInstanceOf(Error);
    }
  });

  test('canonical TelegramClient menu button commands mode and multipart document upload', async () => {
    const bodies: unknown[] = [];
    setMockFetch((_url, init) => {
      bodies.push(init?.body);
      return Response.json({ ok: true, result: true });
    });
    const client = new TelegramClient('123:abc');
    await client.setChatMenuButton('commands');
    expect(JSON.parse(String(bodies[0]))).toEqual({ menu_button: { type: 'commands' } });
    await client.setChatMenuButton('https://example.test');
    expect(
      (JSON.parse(String(bodies[1])) as { menu_button: { type: string } }).menu_button.type,
    ).toBe('web_app');

    const seenForms: boolean[] = [];
    setMockFetch((_url, init) => {
      seenForms.push(init?.body instanceof FormData);
      return Response.json({ ok: true, result: { message_id: 1 } });
    });
    const tempDir = await mkdtemp(join(tmpdir(), 'tg-transport-doc-'));
    try {
      const filePath = join(tempDir, 'document-body.txt');
      await Bun.write(filePath, 'document-body');
      await client.sendDocument(99, { path: filePath, caption: 'cap' });
      expect(seenForms).toEqual([true]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test('AutomationTelegramClient preserves snake_case options and TelegramMessage return contract', async () => {
    let sentPayload: Record<string, unknown> = {};
    setMockFetch((_url, init) => {
      const rawBody = init?.body;
      sentPayload = JSON.parse(typeof rawBody === 'string' ? rawBody : '{}') as Record<
        string,
        unknown
      >;
      return Response.json({
        ok: true,
        result: { message_id: 77, chat: { id: 42, type: 'private' }, date: 1000, text: 'hi' },
      });
    });
    const ac = new AutomationTelegramClient('123:abc');
    const msg = await ac.sendMessage(42, 'hi', { parse_mode: 'HTML' });
    expect(msg.message_id).toBe(77);
    expect(sentPayload.parse_mode).toBe('HTML');
    expect(sentPayload.chat_id).toBe(42);
  });

  test('telegram_command without injected router fails cleanly after allowlist check', async () => {
    const store = await loadTestStore();
    await expect(runTelegramCommand(store, { command: '/runaudit' })).rejects.toThrow('allowlist');
    await expect(runTelegramCommand(store, { command: '/summary' })).rejects.toThrow(
      'router injection',
    );
  });
});
