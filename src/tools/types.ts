import type { BotResponse, BotRouteContext } from '../bot/bot-types.ts';
import type { AuditBotStore } from '../bot/store.ts';
import type { McpEnv } from '../mcp/types.ts';

export type BotRouterFn = (
  text: string,
  store: AuditBotStore,
  ctx?: BotRouteContext,
) => BotResponse;

export class AuditToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditToolInputError';
  }
}

export interface AuditToolContext {
  store: AuditBotStore;
  mcpEnv?: McpEnv;
  fetch?: typeof fetch;
  routeBot?: BotRouterFn;
}

export type SeverityLabel = 'critical' | 'high' | 'medium' | 'low' | 'info';
