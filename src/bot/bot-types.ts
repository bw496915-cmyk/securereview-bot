import type { ConnectedGroup, GroupDefaultDomain, GroupQaMode } from './group-qa.ts';

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineButton[][];
}

export interface BotDocument {
  path: string;
  filename?: string;
  caption?: string;
}

export interface BotRouteContext {
  miniAppUrl?: string;
  miniAppApiKey?: string;
  watchlist?: readonly string[];
  chatId?: number;
  chatType?: string;
  chatTitle?: string;
  userId?: number;
  username?: string;
  botUsername?: string;
  canReadAllGroupMessages?: boolean;
  connectedGroups?: readonly ConnectedGroup[];
  defaultDomain?: GroupDefaultDomain;
  groupAdmin?: boolean;
  subscribed?: boolean;
  subscribersCount?: number;
  autoRefreshSec?: number;
  lastAutoRunAt?: string | null;
}

export interface BotResponse {
  text: string;
  parseMode?: 'HTML';
  replyMarkup?: InlineKeyboardMarkup;
  documents?: BotDocument[];
  triggerAuditRun?: boolean;
  triggerExportBundle?: boolean;
  triggerFantasy402Refresh?: boolean;
  triggerCustomerAuditRefresh?: boolean;
  triggerConnectionAudit?: boolean;
  watchlistAction?: { op: 'add' | 'remove'; id: string };
  subscriptionAction?: 'subscribe' | 'unsubscribe';
  groupAction?: {
    op: 'connect' | 'disconnect' | 'mode' | 'domain';
    mode?: GroupQaMode;
    defaultDomain?: GroupDefaultDomain;
  };
}
