import type { InlineKeyboardButton, InlineKeyboardMarkup } from './telegram-client.ts';
import { brandMessage } from './branding.ts';

export interface BotTextResponse {
  kind: 'text';
  text: string;
  keyboard?: InlineKeyboardMarkup;
}

export interface BotDocumentResponse {
  kind: 'document';
  filePath: string;
  caption: string;
}

export type AutomationBotResponse = BotTextResponse | BotDocumentResponse;

export interface BotContext {
  chatId: number;
  userId: number;
  username?: string;
}

export function button(
  text: string,
  callbackData: string,
): { text: string; callback_data: string } {
  return { text, callback_data: callbackData };
}

export function urlButton(text: string, url: string): InlineKeyboardButton {
  return { text, url };
}

export function getMiniappUrl(): string | null {
  const url =
    process.env.TELEGRAM_MINIAPP_URL?.trim() ||
    process.env.MINIAPP_PUBLIC_URL?.trim() ||
    process.env.MINIAPP_URL?.trim() ||
    process.env.TELEGRAM_WEBAPP_URL?.trim() ||
    '';
  return url ? url.replace(/\/+$/, '') : null;
}

function miniappRow(url: string | null): InlineKeyboardButton[][] {
  return url ? [[urlButton('Open Audit Mini App', url)]] : [];
}

export function miniappKeyboard(url: string | null = getMiniappUrl()): InlineKeyboardMarkup {
  return { inline_keyboard: miniappRow(url) };
}

export function startKeyboard(miniappUrl: string | null = getMiniappUrl()): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      ...miniappRow(miniappUrl),
      [button('📊 Summary', 'cmd:summary'), button('🚨 Players', 'cmd:players')],
      [button('🧾 Issues', 'cmd:issues'), button('🛰 Clusters', 'cmd:clusters')],
      [button('🏷 Markets', 'cmd:markets'), button('⚖️ Settlement', 'cmd:settlement')],
      [button('🔁 Reconcile', 'cmd:reconcile'), button('❓ Help', 'cmd:help')],
    ],
  };
}

export function summaryKeyboard(miniappUrl: string | null = getMiniappUrl()): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      ...miniappRow(miniappUrl),
      [button('🚨 Players', 'cmd:players'), button('🧾 Issues', 'cmd:issues')],
      [button('🏷 Markets', 'cmd:markets'), button('⚖️ Settlement', 'cmd:settlement')],
      [button('🔄 Refresh', 'cmd:refresh'), button('❓ Help', 'cmd:help')],
    ],
  };
}

export function helpKeyboard(miniappUrl: string | null = getMiniappUrl()): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      ...miniappRow(miniappUrl),
      [button('📊 Summary', 'cmd:summary'), button('🚨 Players', 'cmd:players')],
      [button('🧾 Issues', 'cmd:issues'), button('🛰 Clusters', 'cmd:clusters')],
      [button('🏠 Start', 'cmd:start')],
    ],
  };
}

export function respond(
  title: string,
  body: string,
  keyboard?: InlineKeyboardMarkup,
): BotTextResponse {
  return { kind: 'text', text: brandMessage(title, body), keyboard };
}
