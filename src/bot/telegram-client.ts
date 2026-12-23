import { basename } from 'node:path';
import type { BotDocument, InlineKeyboardMarkup as BotInlineKeyboardMarkup } from './bot-types.ts';
import { chunkMessage, TelegramTransport } from './telegram-transport.ts';
import type { TelegramUpdate as RichTelegramUpdate } from './telegram-transport.ts';

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export { TelegramApiError } from './telegram-transport.ts';
export { chunkMessage } from './telegram-transport.ts';

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
  caption?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export type InlineKeyboardMarkup = { inline_keyboard: InlineKeyboardButton[][] };

export interface SendMessageOptions {
  parse_mode?: 'HTML' | 'MarkdownV2';
  reply_markup?: InlineKeyboardMarkup;
  disable_web_page_preview?: boolean;
  disable_notification?: boolean;
}

export interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

export class TelegramClient {
  private readonly transport: TelegramTransport;

  constructor(token?: string) {
    const value = token ?? process.env.TELEGRAM_BOT_TOKEN ?? '';
    if (!value.includes(':')) {
      throw new Error('TELEGRAM_BOT_TOKEN is missing or invalid');
    }
    this.transport = new TelegramTransport(value);
  }

  private call<T>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
    return this.transport.post<T>(method, payload);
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

  async getUpdates(offset: number, timeoutSec = 25): Promise<RichTelegramUpdate[]> {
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
      replyMarkup?: BotInlineKeyboardMarkup;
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
    await this.transport.postForm<unknown>('sendDocument', form);
  }
}
