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

export function tgHtml(value: unknown): string {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export { chunkMessage } from './telegram-transport.ts';
export interface TelegramAdminClient {
  getMe(): Promise<TelegramUser>;
  getWebhookInfo(): Promise<{ url?: string; pending_update_count?: number }>;
  deleteWebhook(dropPending?: boolean): Promise<boolean>;
  getMyCommands(): Promise<TelegramBotCommand[]>;
  getMyDescription(): Promise<{ description?: string }>;
  getMyShortDescription(): Promise<{ short_description?: string }>;
  setMyCommands(commands: readonly TelegramBotCommand[]): Promise<boolean>;
  setMyShortDescription(shortDescription: string): Promise<boolean>;
  setMyDescription(description: string): Promise<boolean>;
  setChatMenuButton(url: string, text?: string): Promise<boolean>;
  getUpdates(offset: number, timeoutSec?: number): Promise<TelegramUpdate[]>;
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>;
  sendMessage(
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
  ): Promise<void>;
  editOrSendMessage(
    chatId: number,
    messageId: number | undefined,
    text: string,
    keyboard?: InlineKeyboardMarkup,
  ): Promise<void>;
  sendChatAction(chatId: number, action?: string): Promise<boolean>;
  sendDocument(
    chatId: number,
    pathOrDoc: string | BotDocument,
    filename?: string,
    caption?: string,
  ): Promise<void>;
}
