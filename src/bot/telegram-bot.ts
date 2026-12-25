import { executeBotCommand, parseCallbackData } from './audit-commands.ts';
import { AuditWorkspace } from './audit-workspace.ts';
import {
  AutomationTelegramClient,
  type TelegramMessage,
  type TelegramUpdate,
} from './automation-telegram-client.ts';
import {
  type AutomationSnapshot,
  buildAutomationSnapshot,
  diffAutomationSnapshots,
  fingerprintWorkspaceInputs,
  formatAutomationAlert,
  loadAutomationState,
  saveAutomationState,
} from './automation.ts';
import { type AutomationBotResponse, summaryKeyboard } from './bot-ui.ts';
import { BOT_BRAND, escapeHtml, parseBotCommand, splitMessage } from './branding.ts';
import { acquireTelegramPollerLock } from './instance-lock.ts';
import { computePollErrorBackoffMs, sleepWithAbort } from './poll-backoff.ts';

function parseAllowedChatIds(): Set<string> | null {
  const raw = process.env.TELEGRAM_ALLOWED_CHAT_IDS ?? '';
  const ids = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return ids.length > 0 ? new Set(ids) : null;
}

export class TelegramAuditBot {
  private readonly client: AutomationTelegramClient;
  private readonly workspace: AuditWorkspace;
  private readonly allowedChatIds: Set<string> | null;
  private readonly alertChatIds: Set<string> | null;
  private readonly monitorEnabled: boolean;
  private offset = 0;
  private running = false;
  private pollController: AbortController | null = null;
  private consecutivePollErrors = 0;
  private monitorTimer: ReturnType<typeof setInterval> | null = null;
  private pollerLockRelease: (() => Promise<void>) | null = null;
  private monitorBusy = false;
  private lastFingerprint: string | null = null;
  private lastSnapshot: AutomationSnapshot | null = null;
  private lastFailureFingerprint: string | null = null;

  constructor(
    options: {
      token?: string;
      workspace?: AuditWorkspace;
      allowedChatIds?: Set<string> | null;
      alertChatIds?: Set<string> | null;
      monitor?: boolean;
    } = {},
  ) {
    this.client = new AutomationTelegramClient(options.token);
    this.workspace = options.workspace ?? new AuditWorkspace();
    this.allowedChatIds =
      options.allowedChatIds === undefined ? parseAllowedChatIds() : options.allowedChatIds;
    const configAlerts = this.workspace.config.alertChatIds;
    this.alertChatIds =
      options.alertChatIds === undefined
        ? configAlerts.length > 0
          ? new Set(configAlerts)
          : null
        : options.alertChatIds;
    this.monitorEnabled = options.monitor ?? true;
  }

  private isAllowed(chatId: number | string): boolean {
    if (!this.allowedChatIds) return true;
    return this.allowedChatIds.has(String(chatId));
  }

  private sanitizeError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    const token = process.env.TELEGRAM_BOT_TOKEN;
    return token ? message.replaceAll(token, '[redacted]') : message;
  }

  private async sendResponse(chatId: number, response: AutomationBotResponse): Promise<void> {
    if (response.kind === 'document') {
      await this.client.sendDocument(chatId, response.filePath, response.caption);
      return;
    }
    const chunks = splitMessage(response.text);
    for (let index = 0; index < chunks.length; index += 1) {
      const isLast = index === chunks.length - 1;
      await this.client.sendMessage(chatId, chunks[index] ?? '', {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(isLast && response.keyboard ? { reply_markup: response.keyboard } : {}),
      });
    }
  }

  private async sendError(chatId: number, error: unknown): Promise<void> {
    const message = this.sanitizeError(error);
    const text =
      '⚠️ <b>' +
      escapeHtml(BOT_BRAND.name) +
      '</b>\n\n<code>' +
      escapeHtml(message.slice(0, 600)) +
      '</code>\n\nUse /help to retry a supported command.';
    try {
      await this.client.sendMessage(chatId, text, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
    } catch {
      // Best-effort error response.
    }
  }

  private async sendAlert(text: string): Promise<void> {
    if (!this.alertChatIds || this.alertChatIds.size === 0) return;
    for (const chatId of this.alertChatIds) {
      try {
        await this.client.sendMessage(chatId, text, {
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          reply_markup: summaryKeyboard(this.workspace.config.miniappUrl),
        });
      } catch (error) {
        console.error('[bot] alert delivery failed for ' + chatId + ':', this.sanitizeError(error));
      }
    }
  }

  private async runCommand(
    chatId: number,
    command: string,
    args: string[],
    message?: TelegramMessage,
  ): Promise<void> {
    try {
      await this.client.sendChatAction(chatId, 'typing').catch(() => false);
      const response = await executeBotCommand(command, args, this.workspace, {
        chatId,
        userId: message?.from?.id ?? chatId,
        username: message?.from?.username,
      });
      await this.sendResponse(chatId, response);
      if (command.trim().toLowerCase() === 'refresh') {
        await this.captureAutomationState(true);
      }
    } catch (error) {
      console.error('[bot] command failed:', this.sanitizeError(error));
      await this.sendError(chatId, error);
    }
  }

  private async captureAutomationState(notify: boolean): Promise<void> {
    const cfg = this.workspace.config;
    try {
      const outputs = await this.workspace.getOutputs();
      const snapshot = buildAutomationSnapshot(outputs);
      const fingerprint = await fingerprintWorkspaceInputs(cfg.dataDir, cfg.ppmDir);
      const previous = this.lastSnapshot;
      if (notify && previous) {
        const diff = diffAutomationSnapshots(previous, snapshot);
        if (diff.hasChanges) await this.sendAlert(formatAutomationAlert(diff, snapshot, outputs));
      }
      this.lastSnapshot = snapshot;
      this.lastFingerprint = fingerprint;
      await saveAutomationState(cfg.outDir, {
        version: 1,
        inputFingerprint: fingerprint,
        lastRunAt: new Date().toISOString(),
        snapshot,
      });
    } catch (error) {
      console.error('[bot] automation snapshot capture failed:', this.sanitizeError(error));
    }
  }

  private async runAutomationTick(): Promise<void> {
    const cfg = this.workspace.config;
    if (!this.monitorEnabled || cfg.autoRefreshMs <= 0 || this.monitorBusy) return;
    let fingerprint: string;
    try {
      fingerprint = await fingerprintWorkspaceInputs(cfg.dataDir, cfg.ppmDir);
    } catch (error) {
      console.error('[bot] automation fingerprint failed:', this.sanitizeError(error));
      return;
    }
    if (this.lastFingerprint !== null && fingerprint === this.lastFingerprint) return;
    if (!this.lastSnapshot && this.lastFingerprint === null && fingerprint === '') return;
    this.monitorBusy = true;
    try {
      const outputs = await this.workspace.refresh(true);
      const snapshot = buildAutomationSnapshot(outputs);
      const previous = this.lastSnapshot;
      if (previous) {
        const diff = diffAutomationSnapshots(previous, snapshot);
        if (diff.hasChanges) {
          await this.sendAlert(formatAutomationAlert(diff, snapshot, outputs));
        }
      } else {
        console.log(
          '[' +
            BOT_BRAND.name +
            '] automation baseline captured: ' +
            outputs.issues.length +
            ' issues, ' +
            outputs.summary.playerAlerts +
            ' player alerts, settlement ' +
            outputs.summary.settlementCovered +
            '/' +
            outputs.summary.settlementLegs,
        );
      }
      this.lastSnapshot = snapshot;
      this.lastFingerprint = fingerprint;
      this.lastFailureFingerprint = null;
      await saveAutomationState(cfg.outDir, {
        version: 1,
        inputFingerprint: fingerprint,
        lastRunAt: new Date().toISOString(),
        snapshot,
      });
      console.log(
        '[' +
          BOT_BRAND.name +
          '] automated audit refresh complete: grading, reconciliation & backtests updated',
      );
    } catch (error) {
      const message = this.sanitizeError(error);
      console.error('[bot] automated audit refresh failed:', message);
      if (this.lastFailureFingerprint !== fingerprint) {
        this.lastFailureFingerprint = fingerprint;
        await this.sendAlert(
          '<b>Automated audit refresh failed</b>\n<code>' +
            escapeHtml(message.slice(0, 800)) +
            '</code>',
        );
      }
    } finally {
      this.monitorBusy = false;
    }
  }

  private async initAutomation(): Promise<void> {
    const cfg = this.workspace.config;
    if (!this.monitorEnabled || cfg.autoRefreshMs <= 0) return;
    const state = await loadAutomationState(cfg.outDir);
    if (state) {
      this.lastSnapshot = state.snapshot;
      this.lastFingerprint = state.inputFingerprint;
    }
    void this.runAutomationTick();
    this.monitorTimer = setInterval(() => {
      void this.runAutomationTick();
    }, cfg.autoRefreshMs);
    console.log(
      '[' +
        BOT_BRAND.name +
        '] auto-grading/backtest monitor every ' +
        Math.round(cfg.autoRefreshMs / 1000) +
        's' +
        (this.alertChatIds && this.alertChatIds.size > 0
          ? ' | alert chats=' + this.alertChatIds.size
          : ' | alerts: no chat IDs configured'),
    );
  }

  private async handleMessage(message: TelegramMessage): Promise<void> {
    const chatId = message.chat.id;
    if (!this.isAllowed(chatId)) {
      await this.client.sendMessage(
        chatId,
        BOT_BRAND.emoji + ' This audit bot is restricted to approved chats.',
      );
      return;
    }
    const text = (message.text ?? message.caption ?? '').trim();
    if (!text) return;
    const parsed = parseBotCommand(text);
    if (parsed) {
      await this.runCommand(chatId, parsed.command, parsed.args, message);
      return;
    }
    if (/^(hi|hello|hey|start|menu)$/i.test(text)) {
      await this.runCommand(chatId, 'start', [], message);
      return;
    }
    await this.runCommand(chatId, 'search', text.split(/\s+/).filter(Boolean), message);
  }

  private async handleCallback(update: TelegramUpdate): Promise<void> {
    const query = update.callback_query;
    if (!query) return;
    await this.client.answerCallbackQuery(query.id).catch(() => false);
    const chatId = query.message?.chat.id ?? query.from.id;
    if (!this.isAllowed(chatId)) return;
    const parsed = parseCallbackData(query.data);
    if (!parsed) {
      await this.client.sendMessage(chatId, BOT_BRAND.emoji + ' Unknown action. Use /help.');
      return;
    }
    await this.runCommand(chatId, parsed.command, parsed.args);
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    const message = update.message ?? update.edited_message;
    if (message) {
      await this.handleMessage(message);
      return;
    }
    if (update.callback_query) await this.handleCallback(update);
  }

  async start(): Promise<void> {
    const lock = await acquireTelegramPollerLock({
      role: 'bot.ts (telegram-bot.ts automation runner)',
      mode: 'refuse',
    });
    if (!lock.acquired) {
      this.running = false;
      console.error('[bot] ' + lock.reason);
      return;
    }
    this.pollerLockRelease = lock.release;
    try {
      await this.startPollingLoop();
    } finally {
      await this.stopPollerLock();
    }
  }

  private async stopPollerLock(): Promise<void> {
    const release = this.pollerLockRelease;
    this.pollerLockRelease = null;
    if (release) await release();
  }

  private async startPollingLoop(): Promise<void> {
    const me = await this.client.getMe();
    this.running = true;
    console.log(
      '[' +
        BOT_BRAND.name +
        '] bot online as @' +
        (me.username ?? String(me.id)) +
        ' | data=' +
        this.workspace.config.dataDir +
        ' | out=' +
        this.workspace.config.outDir,
    );
    await this.initAutomation();
    this.pollController = new AbortController();
    this.consecutivePollErrors = 0;
    while (this.running) {
      try {
        const updates = await this.client.getUpdates(this.offset, 25, this.pollController.signal);
        this.consecutivePollErrors = 0;
        for (const update of updates) {
          this.offset = Math.max(this.offset, update.update_id + 1);
          try {
            await this.handleUpdate(update);
          } catch (error) {
            console.error('[bot] update failed:', this.sanitizeError(error));
          }
        }
      } catch (error) {
        if (!this.running) break;
        this.consecutivePollErrors += 1;
        const { delayMs, reason } = computePollErrorBackoffMs(error, this.consecutivePollErrors);
        console.error(
          `[bot] poll ${reason === 'rate_limit' ? 'rate-limited' : 'error'} (retry in ${Math.round(delayMs / 1000)}s):`,
          this.sanitizeError(error),
        );
        await sleepWithAbort(delayMs, this.pollController.signal);
      }
    }
  }

  stop(): void {
    this.running = false;
    this.pollController?.abort();
    this.pollController = null;
    this.client.close();
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
    void this.stopPollerLock();
  }
}

export async function startTelegramBot(): Promise<TelegramAuditBot> {
  const bot = new TelegramAuditBot();
  process.on('SIGINT', () => bot.stop());
  process.on('SIGTERM', () => bot.stop());
  await bot.start();
  return bot;
}
