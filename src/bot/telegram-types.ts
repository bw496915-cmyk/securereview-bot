/**
 * Canonical shared Telegram bot/UI wire types (pure optional-field supersets).
 *
 * Only shapes that are safe supersets across transports live here:
 * - InlineButton includes optional web_app (Mini App buttons) alongside callback_data/url.
 * - TelegramUser includes optional is_bot, last_name as well as first_name/username.
 * - TelegramChat includes optional title as well as username.
 * Message/CallbackQuery/Update envelopes intentionally stay transport-specific because
 * date requiredness, message_thread_id, and reply_to_message differ by polling path.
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
