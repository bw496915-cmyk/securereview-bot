import { basename } from 'node:path';

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineButton[][];
}

export interface TelegramBotCommand {
  command: string;
  description: string;
}

export interface TelegramUser {
  id: number;
  username?: string;
  first_name?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  date?: number;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface BotDocument {
  path: string;
  filename?: string;
  caption?: string;
}

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export function tgHtml(value: unknown): string {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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

export class TelegramClient {
  private readonly baseUrl: string;

  constructor(token?: string) {
    const value = token ?? process.env.TELEGRAM_BOT_TOKEN ?? '';
    if (!value.includes(':')) throw new Error('TELEGRAM_BOT_TOKEN is missing or invalid');
    this.baseUrl = 'https://api.telegram.org/bot' + value;
  }

  private async call<T>(method: string, payload?: Record<string, unknown>): Promise<T> {
    const res = await fetch(this.baseUrl + '/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const body = (await res.json()) as TelegramApiResponse<T>;
    if (!body.ok || body.result === undefined) {
      throw new Error('Telegram ' + method + ' failed: ' + (body.description ?? res.statusText));
    }
    return body.result;
  }

  getMe(): Promise<TelegramUser> {
    return this.call<TelegramUser>('getMe');
  }

  getWebhookInfo(): Promise<{ url?: string; pending_update_count?: number }> {
    return this.call('getWebhookInfo');
  }

  deleteWebhook(dropPending = false): Promise<boolean> {
    return this.call<boolean>('deleteWebhook', { drop_pending_updates: dropPending });
  }

  getMyCommands(): Promise<TelegramBotCommand[]> {
    return this.call<TelegramBotCommand[]>('getMyCommands');
  }

  getMyDescription(): Promise<{ description?: string }> {
    return this.call('getMyDescription');
  }

  getMyShortDescription(): Promise<{ short_description?: string }> {
    return this.call('getMyShortDescription');
  }

  setMyCommands(commands: readonly TelegramBotCommand[]): Promise<boolean> {
    return this.call<boolean>('setMyCommands', { commands });
  }

  setMyShortDescription(shortDescription: string): Promise<boolean> {
    return this.call<boolean>('setMyShortDescription', { short_description: shortDescription });
  }

  setMyDescription(description: string): Promise<boolean> {
    return this.call<boolean>('setMyDescription', { description });
  }

  setChatMenuButton(url: string, _text?: string): Promise<boolean> {
    return this.call<boolean>('setChatMenuButton', {
      menu_button: { type: 'web_app', web_app: { url } },
    });
  }

  getUpdates(offset: number, timeoutSec = 25): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>('getUpdates', {
      offset,
      timeout: timeoutSec,
      allowed_updates: ['message', 'edited_message', 'callback_query'],
    });
  }

  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean> {
    return this.call<boolean>('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    });
  }

  async sendMessage(
    chatId: number,
    text: string,
    third?:
      | InlineKeyboardMarkup
      | {
          parse_mode?: 'HTML';
          parseMode?: 'HTML';
          reply_markup?: InlineKeyboardMarkup;
          replyMarkup?: InlineKeyboardMarkup;
        },
  ): Promise<void> {
    const keyboard =
      third && 'inline_keyboard' in third
        ? third
        : third
          ? (third.reply_markup ?? third.replyMarkup)
          : undefined;
    const parseMode =
      third && 'parse_mode' in third
        ? third.parse_mode
        : third && 'parseMode' in third
          ? third.parseMode
          : 'HTML';
    const chunks = chunkMessage(text, 3900);
    for (let i = 0; i < chunks.length; i += 1) {
      const isLast = i === chunks.length - 1;
      await this.call('sendMessage', {
        chat_id: chatId,
        text: chunks[i]!,
        parse_mode: parseMode ?? 'HTML',
        disable_web_page_preview: true,
        ...(isLast && keyboard ? { reply_markup: keyboard } : {}),
      });
    }
  }

  async editOrSendMessage(
    chatId: number,
    messageId: number | undefined,
    text: string,
    keyboard?: InlineKeyboardMarkup,
  ): Promise<void> {
    const chunks = chunkMessage(text, 3900);
    if (messageId && chunks.length === 1) {
      try {
        await this.call('editMessageText', {
          chat_id: chatId,
          message_id: messageId,
          text: chunks[0]!,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          ...(keyboard ? { reply_markup: keyboard } : {}),
        });
        return;
      } catch {
        // Fall through to a fresh message when the original message is gone or unchanged.
      }
    }
    await this.sendMessage(chatId, text, keyboard);
  }

  sendChatAction(chatId: number, action = 'typing'): Promise<boolean> {
    return this.call<boolean>('sendChatAction', { chat_id: chatId, action });
  }

  async sendDocument(
    chatId: number,
    pathOrDoc: string | BotDocument,
    filename?: string,
    caption?: string,
  ): Promise<void> {
    const path = typeof pathOrDoc === 'string' ? pathOrDoc : pathOrDoc.path;
    const file = Bun.file(path);
    const bytes = await file.arrayBuffer();
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append(
      'document',
      new Blob([bytes]),
      filename ??
        (typeof pathOrDoc === 'string' ? basename(path) : (pathOrDoc.filename ?? basename(path))),
    );
    const resolvedCaption =
      caption ?? (typeof pathOrDoc === 'string' ? undefined : pathOrDoc.caption);
    if (resolvedCaption) {
      form.append('caption', resolvedCaption.slice(0, 1000));
      form.append('parse_mode', 'HTML');
    }
    const res = await fetch(this.baseUrl + '/sendDocument', { method: 'POST', body: form });
    const body = (await res.json()) as TelegramApiResponse<unknown>;
    if (!body.ok)
      throw new Error('Telegram sendDocument failed: ' + (body.description ?? res.statusText));
  }
}
