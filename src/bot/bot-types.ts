import type { ConnectedGroup, GroupDefaultDomain, GroupQaMode } from './group-qa.ts';
import type { BotDocument, InlineKeyboardMarkup } from './telegram-types.ts';

export type { BotDocument, InlineButton, InlineKeyboardMarkup } from './telegram-types.ts';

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
