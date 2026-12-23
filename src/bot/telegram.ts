import type {
  BotDocument,
  InlineKeyboardMarkup,
  TelegramUpdate,
  TelegramUser,
} from './telegram-types.ts';

export type {
  BotDocument,
  InlineButton,
  InlineKeyboardMarkup,
  TelegramCallbackQuery,
  TelegramCallbackQueryMessage,
  TelegramChat,
  TelegramMessage,
  TelegramUpdate,
  TelegramUser,
} from './telegram-types.ts';

export interface TelegramBotCommand {
  command: string;
  description: string;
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
