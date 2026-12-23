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

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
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

export class TelegramApiError extends Error {
  method: string;
  code: number | undefined;
  retryAfter: number | undefined;

  constructor(method: string, description: string, code?: number, retryAfter?: number) {
    super('Telegram API ' + method + ' failed: ' + description);
    this.name = 'TelegramApiError';
    this.method = method;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export class TelegramClient {
  private readonly token: string;
  private readonly baseUrl: string;

  constructor(token?: string) {
    const value = token ?? Bun.env.TELEGRAM_BOT_TOKEN ?? '';
    if (!value.includes(':')) {
      throw new Error(
        'TELEGRAM_BOT_TOKEN is missing or invalid. Set it in .env before starting the bot.',
      );
    }
    this.token = value;
    this.baseUrl = 'https://api.telegram.org/bot' + value;
  }

  private async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.baseUrl + '/' + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
      });
    } catch (error) {
      throw new Error(
        'Telegram API ' +
          method +
          ' network error: ' +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      );
    }
    let payload: TelegramApiResponse<T>;
    try {
      payload = (await response.json()) as TelegramApiResponse<T>;
    } catch {
      throw new TelegramApiError(
        method,
        'non-JSON response (HTTP ' + response.status + ')',
        response.status,
      );
    }
    if (!payload.ok) {
      throw new TelegramApiError(
        method,
        payload.description ?? 'unknown error',
        payload.error_code ?? response.status,
        payload.parameters?.retry_after,
      );
    }
    return payload.result as T;
  }

  getMe(): Promise<TelegramUser> {
    return this.call<TelegramUser>('getMe');
  }

  getUpdates(offset: number, timeoutSec = 25): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>('getUpdates', {
      offset,
      timeout: timeoutSec,
      allowed_updates: ['message', 'edited_message', 'callback_query'],
    });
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
    const response = await fetch(this.baseUrl + '/sendDocument', {
      method: 'POST',
      body: form,
    });
    const payload = (await response.json()) as TelegramApiResponse<TelegramMessage>;
    if (!payload.ok) {
      throw new TelegramApiError(
        'sendDocument',
        payload.description ?? 'unknown error',
        payload.error_code ?? response.status,
        payload.parameters?.retry_after,
      );
    }
    return payload.result as TelegramMessage;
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
