import { basename } from 'node:path';
import type { BotDocument, InlineKeyboardMarkup } from './audit-handlers.ts';

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    message_thread_id?: number;
    chat: { id: number; type: string; title?: string; username?: string };
    from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
    reply_to_message?: {
      message_id: number;
      from?: { id: number; is_bot?: boolean; username?: string };
      text?: string;
    };
    text?: string;
  };
  edited_message?: {
    message_id: number;
    message_thread_id?: number;
    chat: { id: number; type: string; title?: string; username?: string };
    from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
    reply_to_message?: {
      message_id: number;
      from?: { id: number; is_bot?: boolean; username?: string };
      text?: string;
    };
    text?: string;
  };
  callback_query?: {
    id: string;
    from: { id: number; username?: string; first_name?: string };
    message?: {
      message_id: number;
      message_thread_id?: number;
      chat: { id: number; type?: string; title?: string };
    };
    data?: string;
  };
  my_chat_member?: {
    chat: { id: number; type: string; title?: string; username?: string };
    from?: { id: number; username?: string; first_name?: string };
    old_chat_member: { status: string };
    new_chat_member: { status: string };
  };
}

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

export class TelegramClient {
  private readonly token: string;
  private readonly baseUrl: string;

  constructor(token: string) {
    this.token = token;
    this.baseUrl = `https://api.telegram.org/bot${token}`;
  }

  private redact(text: string): string {
    return this.token ? text.replaceAll(this.token, '[REDACTED]') : text;
  }

  private async call<T>(method: string, payload?: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload ? JSON.stringify(payload) : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Telegram ${method} network error: ${this.redact(msg)}`, { cause: err });
    }
    const body = (await res.json()) as TelegramApiResponse<T>;
    if (!body.ok || body.result === undefined) {
      throw new Error(
        `Telegram ${method} failed: ${this.redact(body.description ?? res.statusText)}`,
      );
    }
    return body.result;
  }

  async getMe(): Promise<{
    id: number;
    is_bot?: boolean;
    username?: string;
    first_name?: string;
    can_join_groups?: boolean;
    can_read_all_group_messages?: boolean;
    supports_inline_queries?: boolean;
  }> {
    return this.call('getMe');
  }

  async getWebhookInfo(): Promise<{
    url: string;
    pending_update_count: number;
    allowed_updates?: string[];
  }> {
    return this.call('getWebhookInfo');
  }

  async deleteWebhook(dropPendingUpdates = false): Promise<boolean> {
    return this.call('deleteWebhook', { drop_pending_updates: dropPendingUpdates });
  }

  async getMyCommands(): Promise<Array<{ command: string; description: string }>> {
    return this.call('getMyCommands');
  }

  async getMyDescription(): Promise<{ description: string }> {
    return this.call('getMyDescription');
  }

  async getMyShortDescription(): Promise<{ short_description: string }> {
    return this.call('getMyShortDescription');
  }

  async getChatMenuButton(): Promise<{ type: string; text?: string; web_app?: { url: string } }> {
    return this.call('getChatMenuButton');
  }

  async getChatMember(chatId: number, userId: number): Promise<{ status: string }> {
    return this.call('getChatMember', { chat_id: chatId, user_id: userId });
  }

  async setMyName(name: string): Promise<boolean> {
    return this.call('setMyName', { name });
  }

  async setMyDescription(description: string): Promise<boolean> {
    return this.call('setMyDescription', { description });
  }

  async setMyShortDescription(shortDescription: string): Promise<boolean> {
    return this.call('setMyShortDescription', { short_description: shortDescription });
  }

  async setMyCommands(
    commands: readonly { command: string; description: string }[],
    scope?: {
      type: 'default' | 'all_private_chats' | 'all_group_chats' | 'all_chat_administrators';
    },
  ): Promise<boolean> {
    return this.call('setMyCommands', {
      commands,
      ...(scope ? { scope } : {}),
    });
  }

  async setChatMenuButton(webAppUrl: string, text = '🛡️ Audit App'): Promise<boolean> {
    if (!webAppUrl || webAppUrl === 'commands') {
      return this.call('setChatMenuButton', { menu_button: { type: 'commands' } });
    }
    return this.call('setChatMenuButton', {
      menu_button: {
        type: 'web_app',
        text,
        web_app: { url: webAppUrl },
      },
    });
  }

  async sendChatAction(chatId: number, action = 'typing'): Promise<boolean> {
    return this.call('sendChatAction', { chat_id: chatId, action });
  }

  async getUpdates(offset: number, timeoutSec = 25): Promise<TelegramUpdate[]> {
    return this.call('getUpdates', {
      offset,
      timeout: timeoutSec,
      allowed_updates: ['message', 'edited_message', 'callback_query', 'my_chat_member'],
    });
  }

  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean> {
    return this.call('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    });
  }

  async sendMessage(
    chatId: number,
    text: string,
    options: {
      parseMode?: 'HTML';
      replyMarkup?: InlineKeyboardMarkup;
      messageThreadId?: number;
      replyToMessageId?: number;
    } = {},
  ): Promise<void> {
    const chunks = chunkMessage(text, 3900);
    for (let i = 0; i < chunks.length; i += 1) {
      const isLast = i === chunks.length - 1;
      await this.call('sendMessage', {
        chat_id: chatId,
        text: chunks[i]!,
        ...(options.parseMode ? { parse_mode: options.parseMode } : {}),
        disable_web_page_preview: true,
        ...(options.messageThreadId !== undefined
          ? { message_thread_id: options.messageThreadId }
          : {}),
        ...(i === 0 && options.replyToMessageId !== undefined
          ? {
              reply_parameters: {
                message_id: options.replyToMessageId,
                allow_sending_without_reply: true,
              },
            }
          : {}),
        ...(isLast && options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
      });
    }
  }

  async sendDocument(
    chatId: number,
    doc: BotDocument,
    options: { messageThreadId?: number; replyToMessageId?: number } = {},
  ): Promise<void> {
    const file = Bun.file(doc.path);
    const bytes = await file.arrayBuffer();
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (options.messageThreadId !== undefined) {
      form.append('message_thread_id', String(options.messageThreadId));
    }
    if (options.replyToMessageId !== undefined) {
      form.append(
        'reply_parameters',
        JSON.stringify({ message_id: options.replyToMessageId, allow_sending_without_reply: true }),
      );
    }
    form.append('document', new Blob([bytes]), doc.filename ?? basename(doc.path));
    if (doc.caption) form.append('caption', doc.caption.slice(0, 1000));
    const res = await fetch(`${this.baseUrl}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    const body = (await res.json()) as TelegramApiResponse<unknown>;
    if (!body.ok) {
      throw new Error(
        `Telegram sendDocument failed: ${this.redact(body.description ?? res.statusText)}`,
      );
    }
  }
}

export function chunkMessage(text: string, maxLen = 3900): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf('\n', maxLen);
    if (cut < Math.floor(maxLen * 0.4)) cut = maxLen;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n/, '');
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}
