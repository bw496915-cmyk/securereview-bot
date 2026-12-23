/**
 * Canonical shared Telegram bot/UI wire types (pure optional-field supersets).
 *
 * - InlineButton includes optional web_app (Mini App buttons) alongside callback_data/url.
 * - TelegramUser includes optional is_bot, last_name as well as first_name/username.
 * - TelegramChat includes optional title as well as username.
 * - TelegramMessage, TelegramCallbackQueryMessage, TelegramCallbackQuery, and TelegramUpdate
 *   are canonical across all transports. Optional fields (`date`, `caption`, `message_thread_id`,
 *   `reply_to_message`, `my_chat_member`, and `callback_query.message.chat.type`) accommodate
 *   differences between polling and send/edit payloads; callers needing required `date: number`
 *   should narrow locally (e.g. `type DatedTelegramMessage = TelegramMessage & { date: number }`).
 */

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}

export type InlineKeyboardButton = InlineButton;

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineButton[][];
}

export interface BotDocument {
  path: string;
  filename?: string;
  caption?: string;
}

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
  message_thread_id?: number;
  chat: TelegramChat;
  from?: TelegramUser;
  reply_to_message?: {
    message_id: number;
    from?: TelegramUser;
    text?: string;
  };
  text?: string;
  caption?: string;
  date?: number;
}

export interface TelegramCallbackQueryMessage {
  message_id: number;
  message_thread_id?: number;
  chat: {
    id: number;
    type?: string;
    title?: string;
    username?: string;
  };
  from?: TelegramUser;
  reply_to_message?: {
    message_id: number;
    from?: TelegramUser;
    text?: string;
  };
  text?: string;
  caption?: string;
  date?: number;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramCallbackQueryMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  my_chat_member?: {
    chat: TelegramChat;
    from?: TelegramUser;
    old_chat_member: { status: string };
    new_chat_member: { status: string };
  };
}
