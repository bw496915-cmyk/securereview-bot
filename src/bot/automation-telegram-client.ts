import type {
  SendMessageOptions,
  TelegramMessage,
  TelegramUpdate,
  TelegramUser,
} from './telegram-client.ts';
import { TelegramTransport } from './telegram-transport.ts';

export { TelegramApiError } from './telegram-transport.ts';
export type { TelegramMessage, TelegramUpdate };

export class AutomationTelegramClient {
  private readonly transport: TelegramTransport;

  constructor(token?: string) {
    const value = token ?? process.env.TELEGRAM_BOT_TOKEN ?? '';
    if (!value.includes(':')) {
      throw new Error(
        'TELEGRAM_BOT_TOKEN is missing or invalid. Set it in .env before starting the bot.',
      );
    }
    this.transport = new TelegramTransport(value);
  }

  close(): void {
    this.transport.close();
  }

  private call<T>(
    method: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<T> {
    return this.transport.post<T>(method, params, undefined, signal);
  }

  getMe(): Promise<TelegramUser> {
    return this.call<TelegramUser>('getMe');
  }

  getUpdates(offset: number, timeoutSec = 25, signal?: AbortSignal): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>(
      'getUpdates',
      {
        offset,
        timeout: timeoutSec,
        allowed_updates: ['message', 'edited_message', 'callback_query'],
      },
      signal,
    );
  }

  sendMessage(
    chatId: number | string,
    text: string,
    options: SendMessageOptions = {},
  ): Promise<TelegramMessage> {
    return this.call<TelegramMessage>('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: options.parse_mode ?? 'HTML',
      disable_web_page_preview: options.disable_web_page_preview ?? true,
      ...(options.reply_markup ? { reply_markup: options.reply_markup } : {}),
      ...(options.disable_notification ? { disable_notification: true } : {}),
    });
  }

  sendChatAction(chatId: number | string, action = 'typing'): Promise<boolean> {
    return this.call<boolean>('sendChatAction', { chat_id: chatId, action });
  }

  editMessageText(
    chatId: number | string,
    messageId: number,
    text: string,
    options: SendMessageOptions = {},
  ): Promise<TelegramMessage | boolean> {
    return this.call<TelegramMessage | boolean>('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: options.parse_mode ?? 'HTML',
      disable_web_page_preview: options.disable_web_page_preview ?? true,
      ...(options.reply_markup ? { reply_markup: options.reply_markup } : {}),
    });
  }

  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean> {
    return this.call<boolean>('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    });
  }

  async sendDocument(
    chatId: number | string,
    filePath: string,
    caption?: string,
  ): Promise<TelegramMessage> {
    const file = Bun.file(filePath);
    if (!(await file.exists())) throw new Error('File not found: ' + filePath);
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (caption) {
      form.append('caption', caption);
      form.append('parse_mode', 'HTML');
    }
    form.append('document', file, filePath.split(/[\\/]/).pop() || 'artifact.bin');
    return this.transport.postForm<TelegramMessage>('sendDocument', form);
  }

  setMyName(name: string): Promise<boolean> {
    return this.call<boolean>('setMyName', { name });
  }

  setMyDescription(description: string): Promise<boolean> {
    return this.call<boolean>('setMyDescription', { description });
  }

  setMyShortDescription(shortDescription: string): Promise<boolean> {
    return this.call<boolean>('setMyShortDescription', { short_description: shortDescription });
  }

  setMyCommands(commands: readonly { command: string; description: string }[]): Promise<boolean> {
    return this.call<boolean>('setMyCommands', {
      commands: commands.map((item) => ({ command: item.command, description: item.description })),
    });
  }

  setChatMenuButton(
    menuButton: { type: 'commands' | 'default' } | { type: 'web_app'; web_app: { url: string } },
  ): Promise<boolean> {
    return this.call<boolean>('setChatMenuButton', { menu_button: menuButton });
  }
}
