import { join } from 'node:path';

import { isRingClusterId } from '../audit/cluster-id.ts';
import { createAuditOptions } from '../audit/config.ts';
import { safeFileName } from '../audit/html.ts';
import { runAudit } from '../audit/run.ts';
import type { AuditReportStore, AuditSnapshot } from './store.ts';
import {
  type InlineButton,
  type InlineKeyboardMarkup,
  type TelegramAdminClient,
  type TelegramBotCommand,
  type TelegramCallbackQuery,
  type TelegramMessage,
  type TelegramUpdate,
  tgHtml,
} from './telegram.ts';

export const AUTOMATION_BOT_SHORT_DESCRIPTION =
  'Sportsbook Betting Integrity, Syndicate Ring, Microstructure & Pricing Audit Bot';

export const AUTOMATION_BOT_DESCRIPTION = [
  'Security & Betting Integrity Audit Bot (@securereview_bot).',
  'Connected to the gsLive + PPM cross-platform forensic engine:',
  '• Winning-player Z-score, BH FDR & CUSUM alerts',
  '• Syndicate rings, dedicated IPs & shadow accounts',
  '• Wager collars, max-limit sizing & live bot-delays (5-60s)',
  '• Risk profile templates (AGENT_* / PLAYER_*) & asymmetries',
  '• PPM +EV prop sharps & lead/lag co-betting',
  '• Prioritized trader remediation specs & HTML/CSV exports',
].join('\n');

export const AUTOMATION_BOT_COMMANDS: readonly TelegramBotCommand[] = [
  { command: 'start', description: 'Open interactive audit command center' },
  { command: 'menu', description: 'Show interactive audit module menu' },
  { command: 'summary', description: 'Full gsLive + PPM executive audit snapshot' },
  { command: 'actions', description: 'Prioritized trader collar & hold-delay queue' },
  { command: 'alerts', description: 'Winning-player Z-score & CUSUM alerts' },
  { command: 'player', description: 'Full cross-platform forensic card (/player EMM102)' },
  { command: 'dossier', description: 'Send standalone HTML dossier (/dossier EMM102)' },
  { command: 'rings', description: 'Syndicate rings, dedicated IPs & shadow peers' },
  { command: 'micro', description: 'Execution microstructure & collar circumvention' },
  { command: 'betlogs', description: 'Risk profiles, live bot-delays & confirm slices' },
  { command: 'asymmetry', description: 'gsLive vs PPM profile & throttle asymmetries' },
  { command: 'ppm', description: 'PPM +EV sharps, leaking markets & lead/lag pairs' },
  { command: 'patterns', description: 'Behavioral archetypes, lift catalog & pairs' },
  { command: 'predict', description: 'Next-window +ROI forecasts & holdout backtest' },
  { command: 'pricing', description: 'Market pricing exceptions, settlement & CLV' },
  { command: 'agents', description: 'Agent sheet P&L & flagged player rollup' },
  { command: 'issues', description: 'Deterministic payout, regrade & latency issues' },
  { command: 'reconcile', description: 'Report reconciliation & timing-basis diagnostics' },
  { command: 'search', description: 'Search player, IP, agent, group, profile or event' },
  { command: 'export', description: 'Download CSV, JSON or HTML audit files' },
  { command: 'collect', description: 'Generate Manager Tools deep-pull console snippet' },
  { command: 'runaudit', description: 'Run a fresh end-to-end audit against exports' },
  { command: 'subscribe', description: 'Subscribe chat to automatic audit watch alerts' },
  { command: 'unsubscribe', description: 'Unsubscribe chat from automatic alerts' },
  { command: 'whoami', description: 'Show chat ID, connection & subscription status' },
  { command: 'help', description: 'Full command & quick-lookup reference' },
];

export const EXPORT_FILES: Record<string, { file: string; label: string }> = {
  actions: { file: 'trader_action_queue.csv', label: 'Trader Remediation Queue CSV' },
  alerts: { file: 'winning_player_anomalies.csv', label: 'Winning-Player Alerts CSV' },
  scores: { file: 'player_scores.csv', label: 'All Player Scores CSV' },
  forensics: { file: 'player_forensics.csv', label: 'Player Forensics CSV' },
  rings: { file: 'linkage_clusters.csv', label: 'Syndicate Ring Clusters CSV' },
  edges: { file: 'linkage_edges.csv', label: 'Pairwise Linkage Edges CSV' },
  shadows: { file: 'linkage_shadow_peers.csv', label: 'Shadow / Beard Peers CSV' },
  micro: { file: 'player_microstructure.csv', label: 'Player Microstructure CSV' },
  collars: { file: 'collar_evasion_diagnostics.csv', label: 'Collar Evasion Groups CSV' },
  betlogs: { file: 'player_betlog_meta.csv', label: 'Player Betlog Metadata CSV' },
  profiles: { file: 'profile_template_audit.csv', label: 'Risk Profile Templates CSV' },
  slices: { file: 'betlog_special_slices.csv', label: 'Betlog Special Slices CSV' },
  deepevents: { file: 'betlog_deep_events.csv', label: 'Deep Audit Events CSV' },
  asymmetry: {
    file: 'cross_platform_profile_asymmetry.csv',
    label: 'Cross-Platform Asymmetries CSV',
  },
  ppm: { file: 'ppm_player_scores.csv', label: 'PPM Player Scores CSV' },
  ppmmarkets: { file: 'ppm_market_ev.csv', label: 'PPM Market +EV CSV' },
  cobets: { file: 'ppm_cobet_linkage.csv', label: 'PPM Lead/Lag Co-Bet & IP CSV' },
  patterns: { file: 'pattern_catalog.csv', label: 'Pattern Lift Catalog CSV' },
  predictions: { file: 'player_predictions.csv', label: 'Player Predictions CSV' },
  pricing: { file: 'pricing_exceptions.csv', label: 'Pricing Exceptions CSV' },
  agents: { file: 'agent_summary.csv', label: 'Agent Summary CSV' },
  issues: { file: 'data_quality_issues.csv', label: 'Deterministic Audit Issues CSV' },
  reconcile: { file: 'reconciliation_diagnostics.csv', label: 'Reconciliation Diagnostics CSV' },
  summaryjson: { file: 'run_summary.json', label: 'Run Summary JSON' },
  dashboard: { file: 'index.html', label: 'Full Standalone HTML Dashboard' },
  dossiersindex: { file: 'dossiers/index.html', label: 'gsLive Dossiers Index HTML' },
  ppmdossiersindex: {
    file: 'gsbuilder-dossiers/index.html',
    label: 'gsBuilder Sharp Dossiers Index HTML',
  },
};

export interface BotRuntimeConfig {
  store: AuditReportStore;
  dataDir?: string;
  ppmDir?: string;
  reportFrom?: number;
  reportTo?: number;
  allowedChatIds?: ReadonlySet<number>;
  subscribersFile?: string;
}

function n(val: unknown, fallback = 0): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function money(val: unknown, signed = false): string {
  const num = n(val, 0);
  const absFormatted = '$' + Math.round(Math.abs(num)).toLocaleString('en-US');
  if (num < -0.49) return '-' + absFormatted;
  if (signed && num > 0.49) return '+' + absFormatted;
  return absFormatted;
}

function pct(val: unknown, signed = false): string {
  const num = n(val, 0) * 100;
  const prefix = signed && num > 0.05 ? '+' : '';
  return prefix + num.toFixed(1) + '%';
}

function fixed(val: unknown, digits = 2): string {
  return n(val, 0).toFixed(digits);
}

function sevIcon(sev: string | undefined): string {
  switch ((sev ?? '').toLowerCase()) {
    case 'critical':
    case 'immediate':
    case 'high':
      return '🔴';
    case 'medium':
      return '🟠';
    case 'low':
      return '🟡';
    case 'watch':
    case 'review':
      return '🔵';
    default:
      return '⚪';
  }
}

function mainMenuKeyboard(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: '📊 Summary', callback_data: 'm:sum' },
        { text: '⚡ Trader Actions', callback_data: 'm:act' },
      ],
      [
        { text: '🚨 Player Alerts', callback_data: 'm:alt' },
        { text: '🕸 Syndicate Rings', callback_data: 'm:rng' },
      ],
      [
        { text: '🎯 Microstructure', callback_data: 'm:mic' },
        { text: '⏱ Betlog Meta', callback_data: 'm:bet' },
      ],
      [
        { text: '🔀 Asymmetries', callback_data: 'm:asy' },
        { text: '💎 PPM +EV & CoBets', callback_data: 'm:ppm' },
      ],
      [
        { text: '🧬 Patterns', callback_data: 'm:pat' },
        { text: '🔮 Predictions', callback_data: 'm:prd' },
      ],
      [
        { text: '📈 Pricing & CLV', callback_data: 'm:prc' },
        { text: '🏢 Agents', callback_data: 'm:agt' },
      ],
      [
        { text: '⚠️ Audit Issues', callback_data: 'm:iss' },
        { text: '⚖️ Reconcile', callback_data: 'm:rec' },
      ],
      [
        { text: '📥 Export Files', callback_data: 'm:exp' },
        { text: '🧲 Collector Cmd', callback_data: 'm:col' },
      ],
    ],
  };
}

function backToMenuRow(...extra: InlineButton[]): InlineButton[] {
  return [...extra, { text: '🏠 Main Menu', callback_data: 'm:menu' }];
}

export async function syncBotProfile(client: TelegramAdminClient): Promise<{
  bot: Awaited<ReturnType<TelegramAdminClient['getMe']>>;
  commandsRegistered: number;
  webhookUrl: string;
}> {
  const [bot, wh] = await Promise.all([client.getMe(), client.getWebhookInfo()]);
  if (wh.url) {
    await client.deleteWebhook(false);
  }
  await Promise.all([
    client.setMyCommands(AUTOMATION_BOT_COMMANDS),
    client.setMyShortDescription(AUTOMATION_BOT_SHORT_DESCRIPTION),
    client.setMyDescription(AUTOMATION_BOT_DESCRIPTION),
  ]);
  return {
    bot,
    commandsRegistered: AUTOMATION_BOT_COMMANDS.length,
    webhookUrl: wh.url ?? '',
  };
}

export class SecurityAuditBot {
  private readonly client: TelegramAdminClient;
  private readonly config: BotRuntimeConfig;
  private readonly subscribers = new Set<number>();
  private subscribersLoaded = false;
  private auditInFlight = false;

  constructor(client: TelegramAdminClient, config: BotRuntimeConfig) {
    this.client = client;
    this.config = config;
  }

  private subscribersPath(): string {
    return (
      this.config.subscribersFile ?? join(this.config.store.getReportDir(), '.bot-subscribers.json')
    );
  }

  private async ensureSubscribersLoaded(): Promise<void> {
    if (this.subscribersLoaded) return;
    this.subscribersLoaded = true;
    try {
      const f = Bun.file(this.subscribersPath());
      if (await f.exists()) {
        const arr = (await f.json()) as unknown;
        if (Array.isArray(arr)) {
          for (const item of arr) {
            const id = Number(item);
            if (Number.isFinite(id)) this.subscribers.add(id);
          }
        }
      }
    } catch {
      // ignore missing/corrupt subscriber file
    }
  }

  private async saveSubscribers(): Promise<void> {
    try {
      await Bun.write(
        this.subscribersPath(),
        JSON.stringify([...this.subscribers], null, 2) + '\n',
      );
    } catch {
      // ignore write failure in read-only test dirs
    }
  }

  getSubscribers(): number[] {
    return [...this.subscribers];
  }

  private isAuthorized(chatId: number): boolean {
    if (!this.config.allowedChatIds || this.config.allowedChatIds.size === 0) return true;
    return this.config.allowedChatIds.has(chatId);
  }

  async notifySubscribers(html: string): Promise<void> {
    await this.ensureSubscribersLoaded();
    for (const chatId of this.subscribers) {
      try {
        await this.client.sendMessage(chatId, html, mainMenuKeyboard());
      } catch {
        // continue notifying remaining chats
      }
    }
  }

  async handleUpdate(update: TelegramUpdate): Promise<void> {
    await this.ensureSubscribersLoaded();
    if (update.callback_query) {
      await this.handleCallbackQuery(update.callback_query);
      return;
    }
    const msg = update.message ?? update.edited_message;
    if (!msg || !msg.text) return;
    await this.handleMessage(msg);
  }

  private async handleMessage(msg: TelegramMessage): Promise<void> {
    const chatId = msg.chat.id;
    if (!this.isAuthorized(chatId)) {
      await this.client.sendMessage(
        chatId,
        '⛔ <b>Unauthorized chat</b> (<code>' +
          tgHtml(chatId) +
          '</code>). Add this chat ID to <code>TELEGRAM_ALLOWED_CHAT_IDS</code> to grant access.',
      );
      return;
    }

    const rawText = (msg.text ?? '').trim();
    if (!rawText) return;

    if (!rawText.startsWith('/')) {
      if (msg.chat.type === 'private') {
        const snap = await this.config.store.getSnapshot();
        const view = this.renderSmartLookup(snap, rawText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
      }
      return;
    }

    const spaceIdx = rawText.indexOf(' ');
    const cmdToken =
      (spaceIdx >= 0 ? rawText.slice(1, spaceIdx) : rawText.slice(1))
        .split('@')[0]
        ?.toLowerCase() ?? '';
    const argText = spaceIdx >= 0 ? rawText.slice(spaceIdx + 1).trim() : '';

    const snap = await this.config.store.getSnapshot();

    switch (cmdToken) {
      case 'start':
      case 'menu': {
        const view = this.renderWelcome(snap);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'help': {
        await this.client.sendMessage(chatId, this.renderHelp(), mainMenuKeyboard());
        return;
      }
      case 'whoami': {
        const subscribed = this.subscribers.has(chatId);
        await this.client.sendMessage(
          chatId,
          [
            '🛡 <b>@securereview_bot Connection Diagnostics</b>',
            '• Chat ID: <code>' +
              tgHtml(chatId) +
              '</code> (<code>' +
              tgHtml(msg.chat.type) +
              '</code>)',
            '• User: <b>' +
              tgHtml(msg.from?.first_name ?? 'unknown') +
              '</b>' +
              (msg.from?.username ? ' (@' + tgHtml(msg.from.username) + ')' : ''),
            '• Auto-Watch Alerts: <b>' +
              (subscribed ? 'SUBSCRIBED ✅' : 'not subscribed (/subscribe)') +
              '</b>',
            '• Active Report Dir: <code>' + tgHtml(this.config.store.getReportDir()) + '</code>',
            '• Latest Audit Run: <code>' + tgHtml(snap.summary?.generatedAt ?? 'none') + '</code>',
            '• Loaded Tickets / PPM Legs: <b>' +
              (snap.summary?.tickets ?? 0).toLocaleString('en-US') +
              '</b> / <b>' +
              (snap.summary?.ppmLegs ?? 0).toLocaleString('en-US') +
              '</b>',
          ].join('\n'),
          mainMenuKeyboard(),
        );
        return;
      }
      case 'subscribe': {
        this.subscribers.add(chatId);
        await this.saveSubscribers();
        await this.client.sendMessage(
          chatId,
          '✅ <b>Subscribed</b> chat <code>' +
            tgHtml(chatId) +
            '</code> to live audit refresh & sharp-alert notifications.',
          mainMenuKeyboard(),
        );
        return;
      }
      case 'unsubscribe': {
        this.subscribers.delete(chatId);
        await this.saveSubscribers();
        await this.client.sendMessage(
          chatId,
          '🔕 <b>Unsubscribed</b> chat <code>' +
            tgHtml(chatId) +
            '</code> from automatic notifications.',
          mainMenuKeyboard(),
        );
        return;
      }
      case 'summary': {
        const view = this.renderSummary(snap);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'actions': {
        const view = this.renderActions(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'alerts': {
        const view = this.renderAlerts(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'player': {
        if (!argText) {
          const topIds = snap.playerScores
            .filter((p) => p.severity && p.severity !== 'none')
            .slice(0, 8)
            .map((p) => p.playerId ?? '');
          await this.client.sendMessage(
            chatId,
            '🔎 Usage: <code>/player &lt;PLAYER_ID&gt;</code> (or just send a player handle directly).\nTap a flagged candidate below:',
            this.playerButtonsKeyboard(topIds),
          );
          return;
        }
        const view = this.renderPlayer(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'dossier': {
        if (!argText) {
          await this.client.sendMessage(
            chatId,
            '📄 Usage: <code>/dossier &lt;PLAYER_ID&gt;</code> — e.g. <code>/dossier EMM102</code> or <code>/dossier G440</code>.',
          );
          return;
        }
        await this.sendPlayerDossiers(chatId, snap, argText);
        return;
      }
      case 'rings': {
        const view = this.renderRings(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'micro': {
        const view = this.renderMicrostructure(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'betlogs': {
        const view = this.renderBetlogs(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'asymmetry': {
        const view = this.renderAsymmetry(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'ppm': {
        const view = this.renderPpm(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'patterns': {
        const view = this.renderPatterns(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'predict': {
        const view = this.renderPredictions(snap);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'pricing':
      case 'markets': {
        const view = this.renderPricing(snap);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'agents': {
        const view = this.renderAgents(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'issues': {
        const view = this.renderIssues(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'reconcile': {
        const view = this.renderReconciliation(snap);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'search': {
        if (!argText) {
          await this.client.sendMessage(
            chatId,
            '🔎 Usage: <code>/search &lt;player | IP | agent | userGroup | profile | eventId&gt;</code>\nExamples:\n• <code>/search 104.0.124.231</code>\n• <code>/search AGENT_UNITED</code>\n• <code>/search 428916</code>\n• <code>/search KFLATS69</code>',
          );
          return;
        }
        const view = this.renderSearch(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'export': {
        if (!argText) {
          const view = this.renderExportMenu();
          await this.client.sendMessage(chatId, view.html, view.keyboard);
          return;
        }
        await this.sendExportFile(chatId, argText.toLowerCase());
        return;
      }
      case 'collect': {
        const view = this.renderCollectorSnippet(snap, argText);
        await this.client.sendMessage(chatId, view.html, view.keyboard);
        return;
      }
      case 'runaudit': {
        await this.executeFreshAudit(chatId);
        return;
      }
      default: {
        await this.client.sendMessage(
          chatId,
          '❓ Unknown command <code>/' +
            tgHtml(cmdToken) +
            '</code>. Use /menu or /help, or send any Player ID, Ring ID, Agent, or IP directly.',
          mainMenuKeyboard(),
        );
      }
    }
  }

  private async handleCallbackQuery(cb: TelegramCallbackQuery): Promise<void> {
    const data = cb.data ?? '';
    const chatId = cb.message?.chat.id;
    const msgId = cb.message?.message_id;
    await this.client.answerCallbackQuery(cb.id);
    if (chatId === undefined || !this.isAuthorized(chatId)) return;

    const snap = await this.config.store.getSnapshot();

    if (data.startsWith('f:')) {
      await this.sendExportFile(chatId, data.slice(2));
      return;
    }
    if (data.startsWith('dgs:')) {
      await this.sendSingleDossier(chatId, data.slice(4), 'gslive');
      return;
    }
    if (data.startsWith('dpp:')) {
      await this.sendSingleDossier(chatId, data.slice(4), 'ppm');
      return;
    }
    if (data.startsWith('p:')) {
      const view = this.renderPlayer(snap, data.slice(2));
      await this.client.sendMessage(chatId, view.html, view.keyboard);
      return;
    }
    if (data.startsWith('tkt:')) {
      const view = this.renderPlayerTickets(snap, data.slice(4));
      await this.client.sendMessage(chatId, view.html, view.keyboard);
      return;
    }
    if (data.startsWith('lnk:')) {
      const view = this.renderPlayerLinks(snap, data.slice(4));
      await this.client.sendMessage(chatId, view.html, view.keyboard);
      return;
    }
    if (data.startsWith('rng:')) {
      const view = this.renderRings(snap, data.slice(4));
      await this.client.editOrSendMessage(chatId, msgId, view.html, view.keyboard);
      return;
    }
    if (data.startsWith('agt:')) {
      const view = this.renderAgents(snap, data.slice(4));
      await this.client.sendMessage(chatId, view.html, view.keyboard);
      return;
    }

    let view: { html: string; keyboard: InlineKeyboardMarkup };
    switch (data) {
      case 'm:menu':
        view = this.renderWelcome(snap);
        break;
      case 'm:sum':
        view = this.renderSummary(snap);
        break;
      case 'm:act':
        view = this.renderActions(snap, '');
        break;
      case 'm:act:imm':
        view = this.renderActions(snap, 'immediate');
        break;
      case 'm:act:high':
        view = this.renderActions(snap, 'high');
        break;
      case 'm:alt':
        view = this.renderAlerts(snap, '');
        break;
      case 'm:rng':
        view = this.renderRings(snap, '');
        break;
      case 'm:mic':
        view = this.renderMicrostructure(snap, '');
        break;
      case 'm:bet':
        view = this.renderBetlogs(snap, '');
        break;
      case 'm:bet:prof':
        view = this.renderBetlogs(snap, 'profiles');
        break;
      case 'm:bet:del':
        view = this.renderBetlogs(snap, 'delays');
        break;
      case 'm:bet:slc':
        view = this.renderBetlogs(snap, 'slices');
        break;
      case 'm:bet:evt':
        view = this.renderBetlogs(snap, 'events');
        break;
      case 'm:asy':
        view = this.renderAsymmetry(snap, '');
        break;
      case 'm:ppm':
        view = this.renderPpm(snap, '');
        break;
      case 'm:ppm:mkt':
        view = this.renderPpm(snap, 'markets');
        break;
      case 'm:ppm:ev':
        view = this.renderPpm(snap, 'events');
        break;
      case 'm:ppm:cob':
        view = this.renderPpm(snap, 'cobets');
        break;
      case 'm:ppm:iss':
        view = this.renderPpm(snap, 'issues');
        break;
      case 'm:pat':
        view = this.renderPatterns(snap, '');
        break;
      case 'm:prd':
        view = this.renderPredictions(snap);
        break;
      case 'm:prc':
        view = this.renderPricing(snap);
        break;
      case 'm:agt':
        view = this.renderAgents(snap, '');
        break;
      case 'm:iss':
        view = this.renderIssues(snap, '');
        break;
      case 'm:rec':
        view = this.renderReconciliation(snap);
        break;
      case 'm:exp':
        view = this.renderExportMenu();
        break;
      case 'm:col':
        view = this.renderCollectorSnippet(snap, '');
        break;
      default:
        view = this.renderWelcome(snap);
    }
    await this.client.editOrSendMessage(chatId, msgId, view.html, view.keyboard);
  }

  private playerButtonsKeyboard(
    playerIds: readonly string[],
    extraRows: InlineButton[][] = [],
  ): InlineKeyboardMarkup {
    const rows: InlineButton[][] = [];
    const clean = playerIds.filter(Boolean).slice(0, 8);
    for (let i = 0; i < clean.length; i += 2) {
      const pair: InlineButton[] = [];
      const a = clean[i];
      const b = clean[i + 1];
      if (a) pair.push({ text: '👤 ' + a, callback_data: 'p:' + a.slice(0, 28) });
      if (b) pair.push({ text: '👤 ' + b, callback_data: 'p:' + b.slice(0, 28) });
      rows.push(pair);
    }
    rows.push(...extraRows);
    rows.push(backToMenuRow());
    return { inline_keyboard: rows };
  }

  renderWelcome(snap: AuditSnapshot): { html: string; keyboard: InlineKeyboardMarkup } {
    const s = snap.summary;
    if (!s) {
      return {
        html:
          '🛡 <b>Security &amp; Betting Integrity Audit Bot</b>\nNo audit snapshot found in <code>' +
          tgHtml(snap.reportDir) +
          '</code>.\nRun <code>/runaudit</code> to generate reports.',
        keyboard: mainMenuKeyboard(),
      };
    }
    const html = [
      '🛡 <b>Security &amp; Betting Integrity Command Center</b>',
      '<i>gsLive In-Play + PPM Props/Parlays Cross-Platform Forensic Engine</i>',
      '',
      '• <b>gsLive Scope:</b> <code>' +
        s.tickets.toLocaleString('en-US') +
        '</code> tickets (<code>' +
        s.rawLegs.toLocaleString('en-US') +
        '</code> legs) · <code>' +
        s.scoredPlayers.toLocaleString('en-US') +
        '</code> players · <code>' +
        s.agentCount +
        '</code> agents',
      '• <b>PPM Scope:</b> <code>' +
        (s.ppmLegs ?? 0).toLocaleString('en-US') +
        '</code> legs · <code>' +
        (s.ppmPlayers ?? 0).toLocaleString('en-US') +
        '</code> players (<code>' +
        (s.ppmOverlapPlayers ?? 0).toLocaleString('en-US') +
        '</code> overlap) · <code>' +
        (s.ppmPositiveEvLegs ?? 0).toLocaleString('en-US') +
        '</code> +EV legs',
      '• <b>Alerts &amp; Rings:</b> 🔴 <b>' +
        s.playerAlerts +
        '</b> gsLive alerts (<b>' +
        s.dossierCount +
        '</b> dossiers) · 🕸 <b>' +
        (s.linkageClusters ?? 0) +
        '</b> rings (<b>' +
        (s.linkageShadowPeers ?? 0) +
        '</b> shadow peers) · 💎 <b>' +
        (s.ppmSharpCandidates ?? 0) +
        '</b> PPM sharps',
      '• <b>Trader Action Queue:</b> ⚡ <b>' +
        (s.traderActionCount ?? snap.traderActions.length) +
        '</b> targets (<b>' +
        (s.immediateActionCount ?? 0) +
        '</b> immediate) · 🔀 <b>' +
        (s.crossPlatformAsymmetries ?? snap.asymmetries.length) +
        '</b> profile asymmetries',
      '• <b>Integrity &amp; Pricing:</b> 📈 <b>' +
        s.pricingExceptions +
        '</b> market exceptions · ⚠️ <b>' +
        s.deterministicIssues +
        '</b> gsLive issues / <b>' +
        (s.ppmIssues ?? 0) +
        '</b> PPM issues · ✅ <b>' +
        pct(s.settlementCoverageRate) +
        '</b> settlement oracle (<b>' +
        s.settlementMismatches +
        '</b> mismatches)',
      '',
      '💡 <i>Tip: Tap any module below, or simply type any Player ID (<code>EMM102</code>, <code>G440</code>), Ring (<code>' +
        tgHtml(snap.linkageClusters[0]?.clusterId ?? 'RING-…') +
        '</code>), IP (<code>104.0.124.231</code>), Profile (<code>AGENT_UNITED</code>), or Agent directly.</i>',
    ].join('\n');
    return { html, keyboard: mainMenuKeyboard() };
  }

  renderHelp(): string {
    return [
      '📖 <b>@securereview_bot Complete Function Reference</b>',
      '',
      '<b>Executive &amp; Triage</b>',
      '• /menu — Interactive button dashboard',
      '• /summary — Full cross-platform KPI &amp; reconciliation overview',
      '• /actions <code>[immediate|high|review]</code> — Ranked trader collar &amp; hold-delay remediation specs',
      '• /alerts <code>[high|medium|low|watch]</code> — Statistically anomalous winning players',
      '',
      '<b>Player, Ring &amp; Execution Forensics</b>',
      '• /player <code>&lt;ID&gt;</code> — 360° cross-platform forensic card (Z, CUSUM, exact p, bootstrap CI, collar, hold delay, profile, PPM +EV, peers)',
      '• /dossier <code>&lt;ID&gt;</code> — Download interactive HTML dossier(s) into chat',
      '• /rings <code>[CLUSTER_ID]</code> — Syndicate rings, dedicated residential/office IPs &amp; unflagged shadow accounts',
      '• /micro <code>[uncollared|ring|maxers]</code> — Max-limit %, fractional to-win sizing, alt-lines &amp; collar circumvention',
      '• /betlogs <code>[profiles|delays|slices|events]</code> — Trader risk profile templates, 5–60s bot-delays, danger-zone confirmations &amp; deep logs',
      '• /asymmetry — Accounts throttled on gsLive but open on PPM (or vice versa)',
      '',
      '<b>Cross-Platform PPM, Models &amp; Integrity</b>',
      '• /ppm <code>[sharps|markets|events|cobets|issues]</code> — PPM +EV hunters, leaking markets &amp; lead/lag co-betting',
      '• /patterns <code>[archetypes|catalog|pairs]</code> — Behavioral archetypes &amp; alert-enrichment lift',
      '• /predict — Holdout-validated next-window positive-ROI probabilities',
      '• /pricing — Negative-hold market exceptions, settlement oracle &amp; price-movement proxy',
      '• /agents <code>[AGENT]</code> — Bookmaker agent sheet risk &amp; sharp concentration',
      '• /issues <code>[CODE|EVENT_ID]</code> — Regrades, latency spikes, manual interventions &amp; payout checks',
      '• /reconcile — Official report reconciliation &amp; date-basis root causes',
      '',
      '<b>Operations, Exports &amp; Live Pull-In</b>',
      '• /search <code>&lt;query&gt;</code> — Search across players, IPs, groups, profiles, agents &amp; events',
      '• /export <code>[key]</code> — Download any CSV, JSON or HTML report directly',
      '• /collect <code>[PLAYER_IDS...]</code> — Generate Manager Tools DevTools 4-basis deep pull command',
      '• /runaudit — Re-run full audit pipeline on disk &amp; refresh cache',
      '• /subscribe / /unsubscribe / /whoami — Live alert subscriptions &amp; chat diagnostics',
    ].join('\n');
  }

  renderSummary(snap: AuditSnapshot): { html: string; keyboard: InlineKeyboardMarkup } {
    const s = snap.summary;
    if (!s) return this.renderWelcome(snap);
    const recon = s.reportReconciliation;
    const bSum = snap.betlogSummary ?? {};
    const html = [
      '📊 <b>Executive Audit Snapshot</b>',
      '• Window: <code>' +
        tgHtml((s.analysisFrom ?? '').slice(0, 16)) +
        '</code> → <code>' +
        tgHtml((s.analysisTo ?? '').slice(0, 16)) +
        '</code>',
      '• Generated: <code>' + tgHtml(s.generatedAt.slice(0, 19).replace('T', ' ')) + ' UTC</code>',
      '',
      '<b>1. gsLive In-Play Engine</b>',
      '• Raw Legs / Tickets: <b>' +
        s.rawLegs.toLocaleString('en-US') +
        '</b> / <b>' +
        s.tickets.toLocaleString('en-US') +
        '</b> (settled <code>' +
        s.settledTickets.toLocaleString('en-US') +
        '</code> · scored <code>' +
        s.scoredTickets.toLocaleString('en-US') +
        '</code> · free <code>' +
        s.freeTickets +
        '</code>)',
      '• Players / Agents: <b>' +
        s.scoredPlayers.toLocaleString('en-US') +
        '</b> / <b>' +
        s.agentCount +
        '</b> · Alerts: 🔴 <b>' +
        s.playerAlerts +
        '</b> (dossiers: <b>' +
        s.dossierCount +
        '</b>)',
      '• Rings &amp; Shadow Peers: <b>' +
        (s.linkageClusters ?? 0) +
        '</b> rings · <b>' +
        (s.linkageHighConfidenceEdges ?? 0) +
        '</b> high-conf edges · <b>' +
        (s.linkageProfitableShadowPeers ?? 0) +
        '/' +
        (s.linkageShadowPeers ?? 0) +
        '</b> profitable shadow accounts',
      '',
      '<b>2. Betlog Telemetry &amp; Risk Profiles</b>',
      '• Profiles: <b>' +
        tgHtml(bSum.distinctProfiles ?? 0) +
        '</b> templates (<b>' +
        (s.customPlayerProfiles ?? 0) +
        '</b> <code>PLAYER_*</code> overrides · <b>' +
        (s.profileSwitchPlayers ?? 0) +
        '</b> switched mid-window)',
      '• Live Hold Delays: <b>' +
        (s.elevatedBotDelayPlayers ?? 0) +
        '</b> elevated ≥10s · 🔴 <b>' +
        tgHtml(bSum.unthrottledSharpWinners ?? 0) +
        '</b> unthrottled 5s sharp winners',
      '• Danger-Zone &amp; Sub-Structures: <b>' +
        (s.supplementalConfirmLegs ?? 0).toLocaleString('en-US') +
        '</b> supp confirm (<b>' +
        (s.supplementalRejectedLegs ?? 0) +
        '</b> rejected) · <b>' +
        (s.correlatedSgpLegs ?? 0) +
        '</b> SGP <code>lg</code> · <b>' +
        (s.nonOmegaFeedLegs ?? 0) +
        '</b> non-omega feed',
      '',
      '<b>3. Cross-Platform PPM &amp; Models</b>',
      '• PPM Prematch/Props: <b>' +
        (s.ppmLegs ?? 0).toLocaleString('en-US') +
        '</b> legs · <b>' +
        (s.ppmSharpCandidates ?? 0) +
        '</b> sharp dossiers · <b>' +
        (s.ppmPositiveEvLegs ?? 0).toLocaleString('en-US') +
        '</b> +EV legs · <b>' +
        (s.ppmCoBetLinks ?? 0) +
        '</b> co-bet/IP links (<b>' +
        (s.ppmDedicatedIpLinks ?? 0) +
        '</b> dedicated-IP)',
      '• Asymmetries &amp; Actions: 🔀 <b>' +
        (s.crossPlatformAsymmetries ?? 0) +
        '</b> profile asymmetries · ⚡ <b>' +
        (s.traderActionCount ?? 0) +
        '</b> trader actions (<b>' +
        (s.immediateActionCount ?? 0) +
        '</b> immediate)',
      '• Predictive Backtest AUC: Pattern model <b>' +
        fixed(s.predictionBacktestAuc, 3) +
        '</b> · Settlement Oracle: <b>' +
        s.settlementCovered.toLocaleString('en-US') +
        '/' +
        s.settlementLegs.toLocaleString('en-US') +
        '</b> (<b>' +
        pct(s.settlementCoverageRate) +
        '</b>, <b>' +
        s.settlementMismatches +
        '</b> mismatches)',
      recon
        ? '• Player Reconciliation: <b>' +
          (recon.players - recon.mismatches) +
          '/' +
          recon.players +
          '</b> matched (profit diff <code>' +
          money(recon.profitDiff, true) +
          '</code>, leg diff <code>' +
          recon.legCountDiff +
          '</code>)'
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      html,
      keyboard: {
        inline_keyboard: [
          [
            { text: '⚡ Immediate Actions', callback_data: 'm:act:imm' },
            { text: '🚨 Top Alerts', callback_data: 'm:alt' },
          ],
          [
            { text: '📥 Send HTML Dashboard', callback_data: 'f:dashboard' },
            { text: '📥 Run Summary JSON', callback_data: 'f:summaryjson' },
          ],
          backToMenuRow(),
        ],
      },
    };
  }

  renderActions(
    snap: AuditSnapshot,
    filterArg: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const f = filterArg.trim().toLowerCase();
    const filtered = snap.traderActions.filter((r) =>
      f === 'immediate' || f === 'high' || f === 'review' ? r.urgency === f : true,
    );
    const shown = filtered.slice(0, 12);
    const lines = [
      '⚡ <b>Prioritized Trader Remediation Queue</b> (' +
        shown.length +
        ' of ' +
        filtered.length +
        (f ? ' · filter: <code>' + tgHtml(f) + '</code>' : '') +
        ')',
      '',
    ];
    const quickPlayers: string[] = [];
    for (const r of shown) {
      if (r.targetType === 'player' && r.targetId) quickPlayers.push(r.targetId);
      lines.push(
        sevIcon(r.urgency) +
          ' <b>#' +
          tgHtml(r.priorityRank) +
          ' ' +
          tgHtml(r.targetId) +
          '</b> (<code>' +
          tgHtml(r.agent) +
          '</code>) — <b>' +
          money(r.combinedProfit, true) +
          '</b>',
      );
      lines.push(
        '   <code>' +
          tgHtml(r.vulnerability) +
          '</code> · cur <code>' +
          money(r.currentCollar) +
          ' / ' +
          tgHtml(r.currentDelaySec) +
          's</code> → target <b>' +
          tgHtml(r.recommendedCollar) +
          ' · ' +
          tgHtml(r.recommendedDelaySec) +
          '</b>',
      );
      lines.push('   ↳ <i>' + tgHtml(r.recommendedActionSpec) + '</i>');
    }
    if (shown.length === 0) lines.push('No trader actions match that filter.');

    const filterRow: InlineButton[] = [
      { text: 'All (' + snap.traderActions.length + ')', callback_data: 'm:act' },
      { text: '🔴 Immediate', callback_data: 'm:act:imm' },
      { text: '🟠 High', callback_data: 'm:act:high' },
    ];
    const ringRow: InlineButton[] = snap.linkageClusters.slice(0, 3).map((c) => ({
      text: '🕸 ' + (c.clusterId ?? ''),
      callback_data: 'rng:' + (c.clusterId ?? ''),
    }));
    const extraRows: InlineButton[][] = [filterRow];
    if (ringRow.length > 0) extraRows.push(ringRow);
    extraRows.push([{ text: '📥 Download trader_action_queue.csv', callback_data: 'f:actions' }]);
    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard(quickPlayers.slice(0, 4), extraRows),
    };
  }

  renderAlerts(
    snap: AuditSnapshot,
    filterArg: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const f = filterArg.trim().toLowerCase();
    const candidates = snap.playerScores.filter((p) => {
      const sev = (p.severity ?? '').toLowerCase();
      if (!sev || sev === 'none') return false;
      return f ? sev === f : true;
    });
    const shown = candidates.slice(0, 14);
    const lines = [
      '🚨 <b>gsLive Winning-Player Candidates</b> (' +
        shown.length +
        ' of ' +
        candidates.length +
        ')',
      '',
    ];
    for (const p of shown) {
      lines.push(
        sevIcon(p.severity) +
          ' <b>' +
          tgHtml(p.playerId) +
          '</b> (<code>' +
          tgHtml(p.agent) +
          '</code>) · <b>' +
          money(p.profit, true) +
          '</b> (' +
          pct(p.roi, true) +
          ')',
      );
      lines.push(
        '   ' +
          tgHtml(p.tickets) +
          'T (' +
          tgHtml(p.wins) +
          'W/' +
          tgHtml(p.losses) +
          'L, exp ' +
          fixed(p.expectedWins, 1) +
          ') · WinZ <b>' +
          fixed(p.winZ, 2) +
          '</b> (q=' +
          fixed(p.winQ, 4) +
          ') · ProfZ <b>' +
          fixed(p.profitZ, 2) +
          '</b> · CUSUM <b>' +
          fixed(p.cusumWinRatio, 2) +
          '</b>',
      );
      lines.push(
        '   ' +
          tgHtml(p.topSport) +
          ' / ' +
          tgHtml(p.topLeague) +
          ' · <code>[' +
          tgHtml(p.topMarketId) +
          ']</code> ' +
          tgHtml(p.topMarket),
      );
    }
    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard(
        shown.map((p) => p.playerId ?? ''),
        [[{ text: '📥 Download winning_player_anomalies.csv', callback_data: 'f:alerts' }]],
      ),
    };
  }

  renderPlayer(
    snap: AuditSnapshot,
    rawPlayerId: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const pid = rawPlayerId.trim().toUpperCase();
    const rec = snap.byPlayerId.get(pid);
    if (!rec || (!rec.score && !rec.ppm && !rec.betlog)) {
      return this.renderSearch(snap, pid);
    }
    const sc = rec.score;
    const fo = rec.forensic;
    const st = rec.stat;
    const mi = rec.micro;
    const bl = rec.betlog;
    const pt = rec.pattern;
    const pr = rec.prediction;
    const pp = rec.ppm;
    const ac = rec.action;
    const asy = rec.asymmetry;

    const lines: string[] = [
      '👤 <b>Forensic Dossier: ' +
        tgHtml(pid) +
        '</b> ' +
        sevIcon(sc?.severity ?? pp?.severity) +
        ' <code>' +
        tgHtml((sc?.severity ?? pp?.severity ?? 'unflagged').toUpperCase()) +
        '</code>',
      '• Agent: <b>' +
        tgHtml(sc?.agent || bl?.agent || pp?.agent || '—') +
        '</b> · User ID: <code>' +
        tgHtml(sc?.userId || bl?.userId || '—') +
        '</code>' +
        (bl?.ringClusterId ? ' · Ring: 🕸 <b>' + tgHtml(bl.ringClusterId) + '</b>' : ''),
    ];

    if (ac) {
      lines.push(
        '',
        '⚡ <b>Trader Action (#' +
          tgHtml(ac.priorityRank) +
          ' · ' +
          tgHtml((ac.urgency ?? '').toUpperCase()) +
          '):</b>',
        '<code>' +
          tgHtml(ac.vulnerability) +
          '</code> → <b>' +
          tgHtml(ac.recommendedCollar) +
          ' · ' +
          tgHtml(ac.recommendedDelaySec) +
          '</b>',
        '<i>' + tgHtml(ac.recommendedActionSpec) + '</i>',
      );
    } else if (asy) {
      lines.push(
        '',
        '🔀 <b>Cross-Platform Asymmetry (<code>' + tgHtml(asy.asymmetryKind) + '</code>):</b>',
        '<i>' + tgHtml(asy.remediationNote) + '</i>',
      );
    }

    if (sc) {
      lines.push(
        '',
        '<b>📊 gsLive In-Play Performance</b>',
        '• Tickets: <b>' +
          tgHtml(sc.tickets) +
          '</b> (' +
          tgHtml(sc.wins) +
          'W–' +
          tgHtml(sc.losses) +
          'L vs exp ' +
          fixed(sc.expectedWins, 1) +
          ') · Risk: <b>' +
          money(sc.risk) +
          '</b>',
        '• Profit / ROI: <b>' +
          money(sc.profit, true) +
          '</b> (<b>' +
          pct(sc.roi, true) +
          '</b>)' +
          (fo
            ? ' · Ex-top win: <b>' +
              money(fo.profitExcludingTopWin, true) +
              '</b> (top ' +
              pct(fo.topWinShare) +
              ')'
            : ''),
        '• Rigor: WinZ <b>' +
          fixed(sc.winZ, 2) +
          '</b> (q=' +
          fixed(sc.winQ, 4) +
          ') · ProfZ <b>' +
          fixed(sc.profitZ, 2) +
          '</b> · CUSUM <b>' +
          fixed(sc.cusumWinRatio, 2) +
          '</b>',
      );
      if (st) {
        lines.push(
          '• Exact Tail / 95% ROI CI: p=<code>' +
            fixed(st.exactWinP, 6) +
            '</code> · CI <code>[' +
            pct(st.roiCiLow, true) +
            ', ' +
            pct(st.roiCiHigh, true) +
            ']</code>',
        );
      }
      lines.push(
        '• Focus: <b>' +
          tgHtml(sc.topSport) +
          ' / ' +
          tgHtml(sc.topLeague) +
          '</b> · <code>[' +
          tgHtml(sc.topMarketId) +
          ']</code> ' +
          tgHtml(sc.topMarket),
      );
    }

    if (mi || bl) {
      lines.push('', '<b>🎯 Execution Microstructure &amp; Betlog Meta</b>');
      if (mi) {
        lines.push(
          '• Sharp Score: <b>' +
            tgHtml(mi.sharpExecutionScore) +
            '/100</b> · Collar: <b>' +
            money(mi.avgOfferedLimit) +
            '</b> (<code>' +
            money(mi.firstOfferedLimit) +
            '→' +
            money(mi.lastOfferedLimit) +
            '</code> · <code>' +
            tgHtml(mi.collarStatus) +
            '</code>)',
          '• Sizing: MaxLim <b>' +
            pct(mi.maxLimitShare) +
            '</b> · To-Win <b>' +
            pct(mi.toWinSizingShare) +
            '</b> · Alt-Line <b>' +
            pct(mi.altLineShare) +
            '</b>',
        );
      }
      if (bl) {
        lines.push(
          '• Profile: <code>' +
            tgHtml(bl.primaryProfile) +
            '</code>' +
            (bl.profileSwitched === 'true'
              ? ' ⚠️ <b>SWITCHED</b> (<code>' + tgHtml(bl.allProfiles) + '</code>)'
              : '') +
            ' · Throttle: <code>' +
            tgHtml(bl.throttleStatus) +
            '</code>',
          '• Hold Delay / Accept Lat: cfg <b>' +
            (bl.minDelaySec === bl.maxDelaySec
              ? tgHtml(bl.maxDelaySec) + 's'
              : tgHtml(bl.minDelaySec) + 's→' + tgHtml(bl.maxDelaySec) + 's') +
            '</b> · actual med <b>' +
            fixed(bl.medianAcceptLatencySec, 2) +
            's</b> / max <b>' +
            fixed(bl.maxAcceptLatencySec, 1) +
            's</b>',
          '• Danger-Zone / Sub-Meta: Supp <b>' +
            tgHtml(bl.suppTriggeredLegs) +
            '</b> (' +
            pct(bl.suppTriggerShare) +
            ', rej ' +
            tgHtml(bl.suppRejectedLegs) +
            ') · Acc=2 <b>' +
            pct(bl.acceptAnyMovementShare) +
            '</b> · SGP <b>' +
            tgHtml(bl.correlatedSgpLegs) +
            '</b> · MS <b>' +
            tgHtml(bl.marketSetLegs) +
            '</b>',
        );
      }
    }

    if (pt || pr) {
      lines.push(
        '• Archetype / Forecast: <code>' +
          tgHtml(pt?.archetype ?? '—') +
          '</code>' +
          (pr ? ' · Next +ROI Prob: <b>' + pct(pr.predictedPositiveProb) + '</b>' : ''),
      );
      if (pt?.patterns) {
        lines.push('• Patterns: <code>' + tgHtml(pt.patterns) + '</code>');
      }
    }

    if (pp) {
      lines.push(
        '',
        '<b>💎 Cross-Platform PPM (Props &amp; Parlays)</b>',
        '• PPM Tier / Profile: ' +
          sevIcon(pp.severity) +
          ' <code>' +
          tgHtml(pp.severity) +
          '</code> · <code>' +
          tgHtml(pp.primaryProfile || '—') +
          '</code>',
        '• Legs / P&amp;L / EV: <b>' +
          tgHtml(pp.legs) +
          '</b> legs (' +
          tgHtml(pp.wins) +
          'W–' +
          tgHtml(pp.losses) +
          'L) · Profit <b>' +
          money(pp.profit, true) +
          '</b> · Book EV <b>' +
          money(pp.evSum, true) +
          '</b> (<b>' +
          tgHtml(pp.positiveEvLegs) +
          '</b> +EV legs)',
        '• Combined gsLive + PPM P&amp;L: <b>' + money(pp.combinedProfit, true) + '</b>',
      );
    }

    const buttons: InlineButton[][] = [];
    const row1: InlineButton[] = [];
    if (sc && sc.severity && sc.severity !== 'none') {
      row1.push({ text: '📄 Send gsLive HTML Dossier', callback_data: 'dgs:' + pid.slice(0, 26) });
    }
    if (pp && pp.severity && pp.severity !== 'none') {
      row1.push({ text: '📊 Send PPM HTML Dossier', callback_data: 'dpp:' + pid.slice(0, 26) });
    }
    if (row1.length > 0) buttons.push(row1);

    buttons.push([
      { text: '🎟 Ticket Evidence', callback_data: 'tkt:' + pid.slice(0, 26) },
      { text: '🔗 Linkage & Co-Bets', callback_data: 'lnk:' + pid.slice(0, 26) },
    ]);
    buttons.push(backToMenuRow({ text: '⚡ All Actions', callback_data: 'm:act' }));

    return { html: lines.join('\n'), keyboard: { inline_keyboard: buttons } };
  }

  renderPlayerTickets(
    snap: AuditSnapshot,
    rawPlayerId: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const pid = rawPlayerId.trim().toUpperCase();
    const evRows = snap.playerEvidence
      .filter((r) => (r.playerId ?? '').toUpperCase() === pid)
      .sort((a, b) => Math.abs(n(b.groupResult)) - Math.abs(n(a.groupResult)))
      .slice(0, 12);
    const lines = ['🎟 <b>Top Ticket Evidence for ' + tgHtml(pid) + '</b>', ''];
    if (evRows.length === 0) {
      lines.push(
        'No flagged gsLive ticket evidence rows stored for <code>' +
          tgHtml(pid) +
          '</code> (only flagged/watch candidates emit per-ticket evidence rows).',
      );
    } else {
      for (const r of evRows) {
        const won = n(r.won) === 1 ? '✅ WIN' : '❌ LOSS';
        lines.push(
          won +
            ' <b>' +
            money(r.groupResult, true) +
            '</b> (bet ' +
            money(r.bet) +
            ' @ <code>' +
            fixed(r.finalOdds, 2) +
            '</code>' +
            (n(r.isMaxLimit) === 1 ? ' <b>[MAX]</b>' : '') +
            (n(r.hasAltLine) === 1 ? ' <b>[ALT]</b>' : '') +
            ')',
        );
        lines.push(
          '   <code>#' +
            tgHtml(r.ticketNumber || r.ticketId) +
            '</code> · ' +
            tgHtml(r.ticketSport) +
            '/' +
            tgHtml(r.ticketLeague) +
            ' · <code>[' +
            tgHtml(r.ticketMarketId) +
            ']</code> ' +
            tgHtml(r.ticketMarket) +
            ' · hold <code>' +
            (r.acceptLatencySec ? fixed(r.acceptLatencySec, 1) + 's' : '—') +
            '/' +
            tgHtml(r.configuredDelay || '5') +
            's</code>' +
            (r.supplementalState ? ' <code>SUPP:' + tgHtml(r.supplementalState) + '</code>' : ''),
        );
      }
    }
    return {
      html: lines.join('\n'),
      keyboard: {
        inline_keyboard: [
          backToMenuRow({ text: '⬅️ Back to ' + pid, callback_data: 'p:' + pid.slice(0, 28) }),
        ],
      },
    };
  }

  renderPlayerLinks(
    snap: AuditSnapshot,
    rawPlayerId: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const pid = rawPlayerId.trim().toUpperCase();
    const gsEdges = snap.linkageEdges.filter(
      (e) => (e.playerA ?? '').toUpperCase() === pid || (e.playerB ?? '').toUpperCase() === pid,
    );
    const ppmLinks = snap.ppmCoBetLinks.filter(
      (e) =>
        (e.sharpPlayerId ?? '').toUpperCase() === pid ||
        (e.peerPlayerId ?? '').toUpperCase() === pid,
    );
    const lines = ['🔗 <b>Linkage, Shared-IP &amp; Co-Bet Graph for ' + tgHtml(pid) + '</b>', ''];
    const peerIds: string[] = [];

    if (gsEdges.length > 0) {
      lines.push('<b>gsLive Linkage Edges (' + gsEdges.length + '):</b>');
      for (const e of gsEdges.slice(0, 8)) {
        const peer =
          (e.playerA ?? '').toUpperCase() === pid ? (e.playerB ?? '') : (e.playerA ?? '');
        if (peer) peerIds.push(peer);
        lines.push(
          '• ↔ <b>' +
            tgHtml(peer) +
            '</b> (conf <b>' +
            tgHtml(e.confidenceScore) +
            '%</b> · <code>' +
            tgHtml(e.signals) +
            '</code>)' +
            (e.dedicatedIps ? ' · IP <code>' + tgHtml(e.dedicatedIps) + '</code>' : '') +
            (n(e.syncCoBets) > 0 ? ' · sync <b>' + tgHtml(e.syncCoBets) + '</b>' : ''),
        );
      }
    }
    if (ppmLinks.length > 0) {
      lines.push(
        '',
        '<b>PPM Lead/Lag &amp; Cross-Platform IP Pairs (' + ppmLinks.length + '):</b>',
      );
      for (const c of ppmLinks.slice(0, 8)) {
        const peer =
          (c.sharpPlayerId ?? '').toUpperCase() === pid
            ? (c.peerPlayerId ?? '')
            : (c.sharpPlayerId ?? '');
        if (peer) peerIds.push(peer);
        lines.push(
          '• ↔ <b>' +
            tgHtml(peer) +
            '</b> (conf <b>' +
            tgHtml(c.confidenceScore) +
            '%</b> · <code>' +
            tgHtml(c.timingRole) +
            '</code> · ' +
            tgHtml(c.matchingPlays) +
            ' plays' +
            (c.dedicatedSharedIps
              ? ' · DED IP <code>' + tgHtml(c.dedicatedSharedIps) + '</code>'
              : '') +
            ')',
        );
      }
    }
    if (gsEdges.length === 0 && ppmLinks.length === 0) {
      lines.push(
        'No dedicated-IP, user-group, or synchronized co-bet edges recorded for ' +
          tgHtml(pid) +
          '.',
      );
    }

    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard([...new Set(peerIds)].slice(0, 6), [
        [{ text: '⬅️ Back to ' + pid, callback_data: 'p:' + pid.slice(0, 28) }],
      ]),
    };
  }

  renderRings(
    snap: AuditSnapshot,
    ringArg: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const query = ringArg.trim().toUpperCase();
    const clusters = query
      ? snap.linkageClusters.filter((c) => (c.clusterId ?? '').toUpperCase() === query)
      : snap.linkageClusters;

    const lines = ['🕸 <b>Syndicate Rings &amp; Shadow Accounts</b>', ''];
    const memberButtons: string[] = [];

    for (const c of clusters) {
      const members = (c.members ?? '').split(';').filter(Boolean);
      for (const m of members) memberButtons.push(m);
      lines.push(
        '🔴 <b>' +
          tgHtml(c.clusterId) +
          '</b> — ' +
          tgHtml(c.label) +
          ' (<b>' +
          tgHtml(c.memberCount) +
          '</b> accts: ' +
          tgHtml(c.flaggedCount) +
          ' flagged + ' +
          tgHtml(c.shadowCount) +
          ' shadow)',
      );
      lines.push(
        '   Combined P&amp;L: <b>' +
          money(c.combinedProfit, true) +
          '</b> (' +
          pct(c.combinedRoi, true) +
          ' ROI on ' +
          money(c.totalRisk) +
          ' risk · ' +
          tgHtml(c.totalTickets) +
          ' tickets)',
      );
      lines.push(
        '   Agents: <code>' +
          tgHtml(c.agents) +
          '</code>' +
          (c.dedicatedIps ? ' · Dedicated IP: <code>' + tgHtml(c.dedicatedIps) + '</code>' : '') +
          (c.userGroups ? ' · Groups: <code>' + tgHtml(c.userGroups) + '</code>' : ''),
      );
      lines.push('   Members: <code>' + tgHtml(members.join(', ')) + '</code>', '');
    }

    if (!query && snap.shadowPeers.length > 0) {
      lines.push('<b>Top Unflagged Shadow / Beard Peers (' + snap.shadowPeers.length + '):</b>');
      for (const sp of snap.shadowPeers.slice(0, 6)) {
        lines.push(
          '• <b>' +
            tgHtml(sp.playerId) +
            '</b> (<code>' +
            tgHtml(sp.agent) +
            '</code>) · <b>' +
            money(sp.profit, true) +
            '</b> (' +
            tgHtml(sp.tickets) +
            'T) · linked to <code>' +
            tgHtml(sp.linkedFlaggedPlayers) +
            '</code>' +
            (sp.sharedDedicatedIps
              ? ' via <code>' + tgHtml(sp.sharedDedicatedIps) + '</code>'
              : ''),
        );
      }
    }

    const ringButtons: InlineButton[] = snap.linkageClusters.slice(0, 4).map((c) => ({
      text: '🕸 ' + (c.clusterId ?? ''),
      callback_data: 'rng:' + (c.clusterId ?? ''),
    }));

    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard([...new Set(memberButtons)].slice(0, 6), [
        ...(ringButtons.length > 0 ? [ringButtons] : []),
        [
          { text: '📥 Rings CSV', callback_data: 'f:rings' },
          { text: '📥 Shadow Peers CSV', callback_data: 'f:shadows' },
        ],
      ]),
    };
  }

  renderMicrostructure(
    snap: AuditSnapshot,
    arg: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const f = arg.trim().toLowerCase();
    const lines = [
      '🎯 <b>Order Execution Microstructure &amp; Collar Evasion</b>',
      '',
      '<b>Collar Circumvention Clusters (' + snap.collarGroups.length + '):</b>',
    ];
    for (const g of snap.collarGroups.slice(0, 5)) {
      lines.push(
        '• <b>' +
          tgHtml(g.groupId) +
          '</b> [' +
          tgHtml(g.platform) +
          '] · ' +
          tgHtml(g.accountCount) +
          ' accts × ' +
          money(g.perAccountAvgLimit) +
          ' = <b>' +
          money(g.syntheticEffectiveLimit) +
          '</b> eff. limit · MaxLim <b>' +
          pct(g.avgMaxLimitShare) +
          '</b> · Combined <b>' +
          money(g.combinedProfit, true) +
          '</b>',
      );
    }

    const players = snap.playerMicrostructure
      .filter((p) => {
        if (f === 'uncollared') return p.collarStatus === 'uncollared_sharp';
        if (f === 'ring') return p.collarStatus === 'collar_evasion_ring';
        if (f === 'maxers') return n(p.maxLimitShare) >= 0.5 && n(p.tickets) >= 5;
        return p.collarStatus !== 'standard' || n(p.sharpExecutionScore) >= 50;
      })
      .slice(0, 10);

    lines.push('', '<b>Top Sharp Execution &amp; Collar Leaderboard:</b>');
    for (const p of players) {
      lines.push(
        '• <b>' +
          tgHtml(p.playerId) +
          '</b> (score <b>' +
          tgHtml(p.sharpExecutionScore) +
          '</b> · <code>' +
          tgHtml(p.collarStatus) +
          '</code>) · lim <code>' +
          money(p.avgOfferedLimit) +
          '</code> · MaxLim <b>' +
          pct(p.maxLimitShare) +
          '</b> · TW <b>' +
          pct(p.toWinSizingShare) +
          '</b> · Combined <b>' +
          money(p.combinedPlatformProfit, true) +
          '</b>',
      );
    }

    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard(
        players.slice(0, 6).map((p) => p.playerId ?? ''),
        [
          [
            { text: '📥 Microstructure CSV', callback_data: 'f:micro' },
            { text: '📥 Collar Evasion CSV', callback_data: 'f:collars' },
          ],
        ],
      ),
    };
  }

  renderBetlogs(
    snap: AuditSnapshot,
    subview: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const mode = subview.trim().toLowerCase();
    const bSum = snap.betlogSummary ?? {};
    const lines: string[] = [];
    const quickPlayers: string[] = [];

    if (mode === 'profiles') {
      const bleeding = [...snap.profiles]
        .sort((a, b) => n(b.playerProfit) - n(a.playerProfit))
        .slice(0, 12);
      lines.push(
        '🏷 <b>Top Bleeding Risk Profile Templates</b> (of ' + snap.profiles.length + ')',
        '',
      );
      for (const p of bleeding) {
        if (p.topWinningPlayer) quickPlayers.push(p.topWinningPlayer);
        lines.push(
          '• <code>' +
            tgHtml(p.profile) +
            '</code> (' +
            tgHtml(p.players) +
            'p, ' +
            tgHtml(p.flaggedPlayers) +
            ' flagged) · P&amp;L <b>' +
            money(p.playerProfit, true) +
            '</b> (hold ' +
            pct(p.houseHold, true) +
            ')',
        );
        lines.push(
          '   collar <code>' +
            money(p.avgOfferedLimit) +
            '/' +
            money(p.maxOfferedLimit) +
            '</code> · hold <code>' +
            fixed(p.avgDelaySec, 1) +
            's/' +
            tgHtml(p.maxDelaySec) +
            's</code> · MaxLim <b>' +
            pct(p.maxLimitShare) +
            '</b> · top: <b>' +
            tgHtml(p.topWinningPlayer) +
            '</b> (' +
            money(p.topWinningProfit, true) +
            ')',
        );
      }
    } else if (mode === 'delays') {
      const throttled = [...snap.playerBetlogMeta]
        .filter((p) => n(p.maxDelaySec) >= 10 || p.throttleStatus === 'unthrottled_sharp')
        .sort(
          (a, b) =>
            (a.throttleStatus === 'unthrottled_sharp' ? -1 : 1) -
              (b.throttleStatus === 'unthrottled_sharp' ? -1 : 1) ||
            n(b.maxDelaySec) - n(a.maxDelaySec),
        )
        .slice(0, 14);
      lines.push('⏱ <b>Unthrottled 5s Sharps &amp; Elevated Bot-Delay Accounts</b>', '');
      for (const p of throttled) {
        if (p.playerId) quickPlayers.push(p.playerId);
        lines.push(
          sevIcon(p.throttleStatus === 'unthrottled_sharp' ? 'high' : 'watch') +
            ' <b>' +
            tgHtml(p.playerId) +
            '</b> (<code>' +
            tgHtml(p.throttleStatus) +
            '</code>) · delay <b>' +
            (p.minDelaySec === p.maxDelaySec
              ? tgHtml(p.maxDelaySec) + 's'
              : tgHtml(p.minDelaySec) + 's→' + tgHtml(p.maxDelaySec) + 's') +
            '</b> · med accept <code>' +
            fixed(p.medianAcceptLatencySec, 1) +
            's</code> · P&amp;L <b>' +
            money(p.profit, true) +
            '</b>',
        );
      }
    } else if (mode === 'slices') {
      lines.push('🧩 <b>Betlog Execution Policy, Feed &amp; Sub-Structure Slices</b>', '');
      for (const s of snap.betlogSlices) {
        lines.push(
          '• <code>' +
            tgHtml(s.sliceKey) +
            '</code> — <b>' +
            n(s.legs).toLocaleString('en-US') +
            '</b> legs (' +
            tgHtml(s.players) +
            'p) · Win <b>' +
            pct(s.winShare) +
            '</b> · Player P&amp;L <b>' +
            money(s.playerProfit, true) +
            '</b> (' +
            pct(s.roi, true) +
            ')',
        );
      }
    } else if (mode === 'events') {
      lines.push('📜 <b>Deep Betlog &amp; Trader Intervention Event Stream</b>', '');
      for (const ev of snap.deepEvents.slice(0, 12)) {
        if (ev.playerId) quickPlayers.push(ev.playerId);
        lines.push(
          '• <code>[' +
            tgHtml(ev.source) +
            '] ' +
            tgHtml(ev.eventKind) +
            '</code> — <b>' +
            tgHtml(ev.playerId || '—') +
            '</b>',
        );
        lines.push('   ' + tgHtml(ev.detail));
      }
    } else {
      lines.push(
        '⏱ <b>Betlog Metadata, Risk Profiles &amp; Live Bot-Delays</b>',
        '• Raw Legs Audited: <b>' + n(bSum.rawLegsLoaded).toLocaleString('en-US') + '</b>',
        '• Risk Profile Templates: <b>' +
          tgHtml(bSum.distinctProfiles ?? 0) +
          '</b> (<b>' +
          tgHtml(bSum.customPlayerProfiles ?? 0) +
          '</b> <code>PLAYER_*</code> overrides · <b>' +
          tgHtml(bSum.profileSwitchPlayers ?? 0) +
          '</b> mid-window switches)',
        '• Live Bot-Delays: <b>' +
          tgHtml(bSum.elevatedBotDelayPlayers ?? 0) +
          '</b> accounts ≥10s (<b>' +
          tgHtml(bSum.heavyBotDelayPlayers ?? 0) +
          '</b> heavy ≥15s up to 60s)',
        '• Unthrottled 5s Sharps: 🔴 <b>' +
          tgHtml(bSum.unthrottledSharpWinners ?? 0) +
          '</b> flagged/ring winners still on 5s default hold',
        '• Danger-Zone Confirmations: <b>' +
          n(bSum.supplementalConfirmLegs).toLocaleString('en-US') +
          '</b> (<b>' +
          tgHtml(bSum.supplementalRejectedLegs ?? 0) +
          '</b> <code>REJECTED</code> voids)',
        '• Sub-Structures: <b>' +
          tgHtml(bSum.correlatedSgpLegs ?? 0) +
          '</b> SGP <code>lg</code> · <b>' +
          tgHtml(bSum.marketSetLegs ?? 0) +
          '</b> <code>ms=1</code> · <b>' +
          tgHtml(bSum.nonOmegaFeedLegs ?? 0) +
          '</b> <code>main</code> feed · <b>' +
          tgHtml(bSum.freeBetLegs ?? 0) +
          '</b> promo',
        '',
        '<b>Top Highlighted Accounts:</b>',
      );
      for (const p of snap.playerBetlogMeta.slice(0, 8)) {
        if (p.playerId) quickPlayers.push(p.playerId);
        lines.push(
          '• <b>' +
            tgHtml(p.playerId) +
            '</b> (<code>' +
            tgHtml(p.primaryProfile) +
            '</code>' +
            (p.profileSwitched === 'true' ? ' <b>SWITCHED</b>' : '') +
            ') · <code>' +
            tgHtml(p.throttleStatus) +
            '</code> (' +
            tgHtml(p.maxDelaySec) +
            's) · <b>' +
            money(p.profit, true) +
            '</b>',
        );
      }
    }

    const subMenu: InlineButton[][] = [
      [
        { text: '🏷 Profiles', callback_data: 'm:bet:prof' },
        { text: '⏱ Bot-Delays', callback_data: 'm:bet:del' },
        { text: '🧩 Slices', callback_data: 'm:bet:slc' },
        { text: '📜 Events', callback_data: 'm:bet:evt' },
      ],
      [
        { text: '📥 Betlog Meta CSV', callback_data: 'f:betlogs' },
        { text: '📥 Profiles CSV', callback_data: 'f:profiles' },
      ],
    ];

    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard([...new Set(quickPlayers)].slice(0, 4), subMenu),
    };
  }

  renderAsymmetry(
    snap: AuditSnapshot,
    filterArg: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const f = filterArg.trim().toLowerCase();
    const list = snap.asymmetries.filter((a) =>
      f ? (a.asymmetryKind ?? '').toLowerCase().includes(f) : true,
    );
    const shown = list.slice(0, 12);
    const lines = [
      '🔀 <b>Cross-Platform gsLive ↔ PPM Profile &amp; Throttle Asymmetries</b> (' +
        shown.length +
        ' of ' +
        list.length +
        ')',
      '',
    ];
    for (const a of shown) {
      lines.push(
        '• <b>' +
          tgHtml(a.playerId) +
          '</b> (<code>' +
          tgHtml(a.agent) +
          '</code>) · <code>' +
          tgHtml(a.asymmetryKind) +
          '</code> · Combined <b>' +
          money(a.combinedProfit, true) +
          '</b>',
      );
      lines.push(
        '   gsLive: <code>' +
          tgHtml(a.gsliveProfile) +
          '</code> (' +
          tgHtml(a.gsliveMaxDelaySec) +
          's, ' +
          money(a.gsliveProfit, true) +
          ') ↔ PPM: <code>' +
          tgHtml(a.ppmProfile || 'AGENT_*') +
          '</code> (' +
          tgHtml(a.ppmLegs) +
          'L, ' +
          tgHtml(a.ppmPositiveEvLegs) +
          ' +EV, ' +
          money(a.ppmProfit, true) +
          ')',
      );
    }
    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard(
        shown.slice(0, 6).map((a) => a.playerId ?? ''),
        [
          [
            {
              text: '📥 Download cross_platform_profile_asymmetry.csv',
              callback_data: 'f:asymmetry',
            },
          ],
        ],
      ),
    };
  }

  renderPpm(
    snap: AuditSnapshot,
    subview: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const mode = subview.trim().toLowerCase();
    const lines: string[] = [];
    const quickPlayers: string[] = [];

    if (mode === 'markets') {
      lines.push('💎 <b>Top +EV Leaking PPM Markets</b>', '');
      for (const m of snap.ppmMarkets.filter((x) => n(x.positiveEvLegs) > 0).slice(0, 12)) {
        lines.push(
          '• <b>' +
            tgHtml(m.sport) +
            '/' +
            tgHtml(m.league) +
            '</b> <code>[' +
            tgHtml(m.marketId) +
            ']</code> ' +
            tgHtml(m.market) +
            ' — <b>' +
            tgHtml(m.positiveEvLegs) +
            '</b> +EV legs (' +
            pct(m.positiveEvShare) +
            ') · Sum EV <b>' +
            money(m.evSum, true) +
            '</b> · Player P&amp;L <b>' +
            money(m.playerProfit, true) +
            '</b>',
        );
      }
    } else if (mode === 'events') {
      lines.push('🏟 <b>Top +EV Leaking PPM Events</b>', '');
      for (const e of snap.ppmEvents.filter((x) => n(x.positiveEvLegs) > 0).slice(0, 12)) {
        lines.push(
          '• <code>' +
            tgHtml(e.eventId) +
            '</code> <b>' +
            tgHtml(e.matchup) +
            '</b> (' +
            tgHtml(e.league) +
            ') — <b>' +
            tgHtml(e.positiveEvLegs) +
            '</b> +EV legs · ' +
            tgHtml(e.players) +
            'p · Player P&amp;L <b>' +
            money(e.playerProfit, true) +
            '</b>',
        );
      }
    } else if (mode === 'cobets') {
      lines.push(
        '🔗 <b>PPM Matching-Play Lead/Lag &amp; Cross-Platform Shared-IP Pairs</b> (' +
          snap.ppmCoBetLinks.length +
          ')',
        '',
      );
      for (const c of snap.ppmCoBetLinks.slice(0, 12)) {
        if (c.sharpPlayerId) quickPlayers.push(c.sharpPlayerId);
        lines.push(
          '• <b>' +
            tgHtml(c.sharpPlayerId) +
            '</b> ↔ <b>' +
            tgHtml(c.peerPlayerId) +
            '</b> (conf <b>' +
            tgHtml(c.confidenceScore) +
            '%</b> · <code>' +
            tgHtml(c.timingRole) +
            '</code>) · ' +
            tgHtml(c.matchingPlays) +
            ' plays (≤60s: ' +
            tgHtml(c.syncWithin60s) +
            ', med Δt: ' +
            tgHtml(c.medianDeltaSec || '—') +
            's)' +
            (c.dedicatedSharedIps
              ? ' · DED IP <code>' + tgHtml(c.dedicatedSharedIps) + '</code>'
              : ''),
        );
      }
    } else if (mode === 'issues') {
      lines.push(
        '⚠️ <b>Top PPM Prematch / Prop Anomaly Issues</b> (' + snap.ppmIssues.length + ')',
        '',
      );
      for (const it of snap.ppmIssues.slice(0, 12)) {
        if (it.playerId) quickPlayers.push(it.playerId);
        lines.push(
          sevIcon(it.severity) +
            ' <code>' +
            tgHtml(it.code) +
            '</code> — <b>' +
            tgHtml(it.playerId) +
            '</b> · risk ' +
            money(it.risk) +
            ' · EV ' +
            money(it.ev, true) +
            '\n   ' +
            tgHtml(it.message),
        );
      }
    } else {
      const sharps = snap.ppmPlayers.filter((p) => p.severity && p.severity !== 'none');
      lines.push(
        '💎 <b>PPM Cross-Platform Sharp &amp; +EV Candidates</b> (' + sharps.length + ' dossiers)',
        '',
      );
      for (const p of sharps.slice(0, 12)) {
        if (p.playerId) quickPlayers.push(p.playerId);
        lines.push(
          sevIcon(p.severity) +
            ' <b>' +
            tgHtml(p.playerId) +
            '</b> (<code>' +
            tgHtml(p.agent) +
            '</code>) · PPM <b>' +
            money(p.profit, true) +
            '</b> · EV <b>' +
            money(p.evSum, true) +
            '</b> (' +
            tgHtml(p.positiveEvLegs) +
            ' +EV) · WinZ <b>' +
            fixed(p.winZ, 2) +
            '</b> · Combined <b>' +
            money(p.combinedProfit, true) +
            '</b>',
        );
      }
    }

    const subButtons: InlineButton[][] = [
      [
        { text: '👤 Sharps', callback_data: 'm:ppm' },
        { text: '📊 +EV Markets', callback_data: 'm:ppm:mkt' },
        { text: '🏟 Events', callback_data: 'm:ppm:ev' },
      ],
      [
        { text: '🔗 Lead/Lag & IPs', callback_data: 'm:ppm:cob' },
        { text: '⚠️ PPM Issues', callback_data: 'm:ppm:iss' },
      ],
      [
        { text: '📥 PPM Players CSV', callback_data: 'f:ppm' },
        { text: '📥 Co-Bet Links CSV', callback_data: 'f:cobets' },
      ],
    ];

    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard([...new Set(quickPlayers)].slice(0, 4), subButtons),
    };
  }

  renderPatterns(
    snap: AuditSnapshot,
    subview: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const mode = subview.trim().toLowerCase();
    const lines: string[] = [];
    if (mode === 'pairs') {
      lines.push('🧬 <b>Top Sharp Pattern Co-Occurrence Pairs</b>', '');
      for (const r of snap.patternCooccurrence.slice(0, 12)) {
        lines.push(
          '• <code>' +
            tgHtml(r.patternA) +
            ' + ' +
            tgHtml(r.patternB) +
            '</code> — lift <b>' +
            fixed(r.alertLift, 1) +
            '×</b> · ' +
            tgHtml(r.coFlaggedCount) +
            ' flagged / ' +
            tgHtml(r.coRingCount) +
            ' ring · P&amp;L <b>' +
            money(r.flaggedOrRingProfit, true) +
            '</b>',
        );
      }
    } else {
      lines.push('🧬 <b>Behavioral Archetypes &amp; Pattern Alert-Lift</b>', '');
      for (const a of snap.patternArchetypes.slice(0, 8)) {
        lines.push(
          '• <code>' +
            tgHtml(a.archetype) +
            '</code> — ' +
            tgHtml(a.playerCount) +
            'p (' +
            tgHtml(a.flaggedCount) +
            ' flagged, ' +
            tgHtml(a.shadowRingCount) +
            ' shadow) · lift <b>' +
            fixed(a.alertLift, 1) +
            '×</b> · flagged P&amp;L <b>' +
            money(a.flaggedProfit, true) +
            '</b>',
        );
      }
      lines.push('', '<b>Highest Alert-Enrichment Patterns:</b>');
      const topLift = [...snap.patternCatalog]
        .filter((p) => n(p.flaggedCount) > 0)
        .sort((a, b) => n(b.alertLift) - n(a.alertLift))
        .slice(0, 8);
      for (const p of topLift) {
        lines.push(
          '• <code>' +
            tgHtml(p.pattern) +
            '</code> — <b>' +
            fixed(p.alertLift, 1) +
            '×</b> lift (' +
            tgHtml(p.flaggedCount) +
            '/' +
            tgHtml(p.playerCount) +
            ' flagged · ' +
            money(p.flaggedProfit, true) +
            ')',
        );
      }
    }
    return {
      html: lines.join('\n'),
      keyboard: {
        inline_keyboard: [
          [{ text: '📥 Download pattern_catalog.csv', callback_data: 'f:patterns' }],
          backToMenuRow(),
        ],
      },
    };
  }

  renderPredictions(snap: AuditSnapshot): { html: string; keyboard: InlineKeyboardMarkup } {
    const bt = snap.predictionBacktest ?? {};
    const top = snap.playerPredictions.slice(0, 12);
    const lines = [
      '🔮 <b>Next-Window Positive-ROI Forecasts</b>',
      '• Temporal Holdout Backtest: AUC <b>' +
        fixed(bt.auc ?? snap.summary?.predictionBacktestAuc, 3) +
        '</b> · Brier <code>' +
        fixed(bt.brier, 4) +
        '</code> · Precision@0.5 <b>' +
        pct(bt.precisionAtHalf) +
        '</b>',
      '',
    ];
    for (const r of top) {
      lines.push(
        sevIcon(r.severity) +
          ' <b>' +
          tgHtml(r.playerId) +
          '</b> — Next +ROI Prob: <b>' +
          pct(r.predictedPositiveProb) +
          '</b> (' +
          pct(r.expectedLift, true) +
          ' lift) · ' +
          tgHtml(r.tickets) +
          'T · ' +
          money(r.profit, true) +
          '\n   drivers: <code>' +
          tgHtml(r.topDrivers || '—') +
          '</code>',
      );
    }
    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard(
        top.slice(0, 6).map((r) => r.playerId ?? ''),
        [[{ text: '📥 Download player_predictions.csv', callback_data: 'f:predictions' }]],
      ),
    };
  }

  renderPricing(snap: AuditSnapshot): { html: string; keyboard: InlineKeyboardMarkup } {
    const s = snap.summary;
    const lines = [
      '📈 <b>Market Pricing Exceptions, Settlement Oracle &amp; Line Movement</b>',
      s
        ? '• Settlement Oracle: <b>' +
          s.settlementCovered.toLocaleString('en-US') +
          '/' +
          s.settlementLegs.toLocaleString('en-US') +
          '</b> legs verified (<b>' +
          pct(s.settlementCoverageRate) +
          '</b> coverage · <b>' +
          s.settlementMismatches +
          '</b> mismatches)'
        : '',
      '',
      '<b>Flagged Market Pricing Exceptions (' + snap.pricingExceptions.length + '):</b>',
    ].filter(Boolean);

    for (const m of snap.pricingExceptions.slice(0, 10)) {
      lines.push(
        sevIcon(m.severity) +
          ' <b>' +
          tgHtml(m.sport) +
          ' · ' +
          tgHtml(m.market) +
          '</b> (' +
          tgHtml(m.periodGroup) +
          ') — ' +
          tgHtml(m.tickets) +
          'T · WinZ <b>' +
          fixed(m.winZ, 2) +
          '</b> · Hold <b>' +
          pct(m.hold, true) +
          '</b> · House P&amp;L <b>' +
          money(m.houseProfit, true) +
          '</b>',
      );
    }

    const movers = [...snap.priceMovement]
      .filter((r) => n(r.legs) >= 10)
      .sort((a, b) => n(b.positiveMovementShare) - n(a.positiveMovementShare))
      .slice(0, 5);
    if (movers.length > 0) {
      lines.push('', '<b>Top Opening-to-Accepted Line Movers (≥10 legs):</b>');
      for (const mv of movers) {
        lines.push(
          '• <b>' +
            tgHtml(mv.playerId) +
            '</b> — ' +
            tgHtml(mv.legs) +
            ' legs · beat opening price <b>' +
            pct(mv.positiveMovementShare) +
            '</b> · avg move <b>' +
            pct(mv.avgMovement, true) +
            '</b>',
        );
      }
    }

    return {
      html: lines.join('\n'),
      keyboard: {
        inline_keyboard: [
          [{ text: '📥 Download pricing_exceptions.csv', callback_data: 'f:pricing' }],
          backToMenuRow(),
        ],
      },
    };
  }

  renderAgents(
    snap: AuditSnapshot,
    agentArg: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const q = agentArg.trim().toUpperCase();
    if (q) {
      const agRow = snap.agentSummary.find((a) => (a.agent ?? '').toUpperCase() === q);
      const gsPlayers = snap.playerScores
        .filter((p) => (p.agent ?? '').toUpperCase() === q)
        .sort((a, b) => n(b.profit) - n(a.profit));
      const ppmPlayers = snap.ppmPlayers
        .filter((p) => (p.agent ?? '').toUpperCase() === q)
        .sort((a, b) => n(b.profit) - n(a.profit));
      const lines = [
        '🏢 <b>Agent Sheet Breakdown: ' + tgHtml(q) + '</b>',
        agRow
          ? '• gsLive: <b>' +
            tgHtml(agRow.players) +
            '</b> players · <b>' +
            tgHtml(agRow.tickets) +
            '</b> tickets · Player P&amp;L <b>' +
            money(agRow.profit, true) +
            '</b> (' +
            pct(agRow.roi, true) +
            ') · Flagged: <b>' +
            tgHtml(agRow.flaggedPlayers) +
            '</b>'
          : '• Not in gsLive agent_summary.csv',
        '',
      ];
      if (gsPlayers.length > 0) {
        lines.push('<b>Top gsLive Winners on Sheet:</b>');
        for (const p of gsPlayers.slice(0, 8)) {
          lines.push(
            sevIcon(p.severity) +
              ' <b>' +
              tgHtml(p.playerId) +
              '</b> — <b>' +
              money(p.profit, true) +
              '</b> (' +
              tgHtml(p.tickets) +
              'T · WinZ ' +
              fixed(p.winZ, 2) +
              ')',
          );
        }
      }
      if (ppmPlayers.length > 0) {
        lines.push('', '<b>Top PPM Winners on Sheet (' + ppmPlayers.length + ' active):</b>');
        for (const p of ppmPlayers.slice(0, 8)) {
          lines.push(
            sevIcon(p.severity) +
              ' <b>' +
              tgHtml(p.playerId) +
              '</b> — PPM <b>' +
              money(p.profit, true) +
              '</b> (' +
              tgHtml(p.legs) +
              'L · ' +
              tgHtml(p.positiveEvLegs) +
              ' +EV)',
          );
        }
      }
      const btnIds = [
        ...gsPlayers.slice(0, 4).map((p) => p.playerId ?? ''),
        ...ppmPlayers.slice(0, 2).map((p) => p.playerId ?? ''),
      ];
      return {
        html: lines.join('\n'),
        keyboard: this.playerButtonsKeyboard([...new Set(btnIds)]),
      };
    }

    const topAgents = snap.agentSummary.slice(0, 14);
    const lines = ['🏢 <b>Agent Risk &amp; Flagged Player Leaderboard</b>', ''];
    for (const a of topAgents) {
      lines.push(
        '• <b>' +
          tgHtml(a.agent) +
          '</b> — flagged <b>' +
          tgHtml(a.flaggedPlayers) +
          '</b>/' +
          tgHtml(a.players) +
          'p · ' +
          tgHtml(a.tickets) +
          'T · Player P&amp;L <b>' +
          money(a.profit, true) +
          '</b> (ProfZ ' +
          fixed(a.profitZ, 2) +
          ')' +
          (a.topFlaggedPlayer ? ' · top <code>' + tgHtml(a.topFlaggedPlayer) + '</code>' : ''),
      );
    }
    const agBtns: InlineButton[][] = [];
    for (let i = 0; i < Math.min(6, topAgents.length); i += 2) {
      const row: InlineButton[] = [];
      const a1 = topAgents[i]?.agent;
      const a2 = topAgents[i + 1]?.agent;
      if (a1) row.push({ text: '🏢 ' + a1, callback_data: 'agt:' + a1.slice(0, 26) });
      if (a2) row.push({ text: '🏢 ' + a2, callback_data: 'agt:' + a2.slice(0, 26) });
      agBtns.push(row);
    }
    agBtns.push([{ text: '📥 Download agent_summary.csv', callback_data: 'f:agents' }]);
    agBtns.push(backToMenuRow());
    return { html: lines.join('\n'), keyboard: { inline_keyboard: agBtns } };
  }

  renderIssues(
    snap: AuditSnapshot,
    filterArg: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const q = filterArg.trim().toUpperCase();
    const s = snap.summary;
    const filtered = q
      ? snap.issues.filter(
          (i) =>
            (i.code ?? '').toUpperCase().includes(q) ||
            (i.eventId ?? '').toUpperCase() === q ||
            (i.playerId ?? '').toUpperCase() === q,
        )
      : snap.issues;

    const lines = [
      '⚠️ <b>Deterministic Audit Issues</b> (' +
        filtered.length +
        ' matching of ' +
        snap.issues.length +
        ')',
    ];
    if (!q && s?.issueCounts) {
      lines.push('', '<b>Rule Code Breakdown:</b>');
      for (const [code, cnt] of Object.entries(s.issueCounts).sort((a, b) => b[1] - a[1])) {
        lines.push('• <code>' + tgHtml(code) + '</code>: <b>' + cnt + '</b>');
      }
    }
    lines.push('', '<b>Sample High-Priority Incidents:</b>');
    for (const it of filtered.slice(0, 10)) {
      lines.push(
        sevIcon(it.severity) +
          ' <code>' +
          tgHtml(it.code) +
          '</code> · <b>' +
          tgHtml(it.playerId) +
          '</b> · ev <code>' +
          tgHtml(it.eventId || '—') +
          '</code> · tkt <code>' +
          tgHtml(it.ticketId) +
          '</code>',
      );
      lines.push('   ' + tgHtml(it.message));
    }
    return {
      html: lines.join('\n'),
      keyboard: {
        inline_keyboard: [
          [{ text: '📥 Download data_quality_issues.csv', callback_data: 'f:issues' }],
          backToMenuRow(),
        ],
      },
    };
  }

  renderReconciliation(snap: AuditSnapshot): { html: string; keyboard: InlineKeyboardMarkup } {
    const recon = snap.summary?.reportReconciliation;
    const causeCounts = new Map<string, number>();
    for (const d of snap.reconciliationDiagnostics) {
      const c = d.causeHint || 'unknown';
      causeCounts.set(c, (causeCounts.get(c) ?? 0) + 1);
    }
    const lines = [
      '⚖️ <b>Official Report Reconciliation &amp; Timing Diagnostics</b>',
      recon
        ? '• Player Reconciliation: <b>' +
          (recon.players - recon.mismatches) +
          '/' +
          recon.players +
          '</b> exact matches (<b>' +
          recon.mismatches +
          '</b> mismatches · profit diff <code>' +
          money(recon.profitDiff, true) +
          '</code> · leg diff <code>' +
          recon.legCountDiff +
          '</code>)'
        : '• Player reconciliation not available.',
      '• Summary Segment Reconciliation: <b>' +
        ((snap.summary?.summaryReconciliationSegments ?? 0) -
          (snap.summary?.summaryReconciliationMismatches ?? 0)) +
        '/' +
        (snap.summary?.summaryReconciliationSegments ?? 0) +
        '</b> matched',
      '',
      '<b>Diagnostic Root-Cause Classification (' +
        snap.reconciliationDiagnostics.length +
        ' rows):</b>',
    ];
    for (const [cause, cnt] of [...causeCounts.entries()].sort((a, b) => b[1] - a[1])) {
      lines.push('• ' + tgHtml(cause) + ': <b>' + cnt + '</b>');
    }
    lines.push('', '<b>Largest Remaining Player Differences:</b>');
    const mismatches = snap.reconciliation.filter((r) => r.match === 'false').slice(0, 8);
    for (const m of mismatches) {
      lines.push(
        '• <b>' +
          tgHtml(m.playerId) +
          '</b> (<code>' +
          tgHtml(m.agent) +
          '</code>) — leg diff <code>' +
          tgHtml(m.legCountDiff) +
          '</code> · profit diff <code>' +
          money(m.profitDiff, true) +
          '</code>',
      );
    }
    return {
      html: lines.join('\n'),
      keyboard: {
        inline_keyboard: [
          [{ text: '📥 Download reconciliation_diagnostics.csv', callback_data: 'f:reconcile' }],
          backToMenuRow({ text: '🧲 4-Basis Collector Cmd', callback_data: 'm:col' }),
        ],
      },
    };
  }

  renderSearch(
    snap: AuditSnapshot,
    rawQuery: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const q = rawQuery.trim();
    const qu = q.toUpperCase();
    const matchedPlayers = new Set<string>();
    const lines = ['🔎 <b>Forensic Search Results for</b> <code>' + tgHtml(q) + '</code>', ''];

    // 1. Player matches
    const pHits = snap.playerScores
      .filter(
        (p) =>
          (p.playerId ?? '').toUpperCase().includes(qu) ||
          (p.userId ?? '').toUpperCase() === qu ||
          (p.agent ?? '').toUpperCase() === qu,
      )
      .slice(0, 8);
    if (pHits.length > 0) {
      lines.push('<b>gsLive Players (' + pHits.length + ' shown):</b>');
      for (const p of pHits) {
        if (p.playerId) matchedPlayers.add(p.playerId);
        lines.push(
          sevIcon(p.severity) +
            ' <b>' +
            tgHtml(p.playerId) +
            '</b> (<code>' +
            tgHtml(p.agent) +
            '</code>) · <b>' +
            money(p.profit, true) +
            '</b> · ' +
            tgHtml(p.tickets) +
            'T · WinZ ' +
            fixed(p.winZ, 2),
        );
      }
    }

    // 2. Profile / Betlog matches
    const profHits = snap.playerBetlogMeta
      .filter((p) => (p.allProfiles ?? '').toUpperCase().includes(qu))
      .slice(0, 6);
    if (profHits.length > 0) {
      lines.push('', '<b>Risk Profile Matches:</b>');
      for (const p of profHits) {
        if (p.playerId) matchedPlayers.add(p.playerId);
        lines.push(
          '• <b>' +
            tgHtml(p.playerId) +
            '</b> — <code>' +
            tgHtml(p.allProfiles) +
            '</code> · delay ' +
            tgHtml(p.maxDelaySec) +
            's · ' +
            money(p.profit, true),
        );
      }
    }

    // 3. IP / UserGroup / Edge matches
    const edgeHits = snap.linkageEdges
      .filter(
        (e) =>
          (e.dedicatedIps ?? '').includes(q) ||
          (e.relayIps ?? '').includes(q) ||
          (e.sharedGroups ?? '').includes(q),
      )
      .slice(0, 6);
    const ppmIpHits = snap.ppmCoBetLinks
      .filter(
        (c) => (c.dedicatedSharedIps ?? '').includes(q) || (c.sharedUserGroups ?? '').includes(q),
      )
      .slice(0, 6);
    if (edgeHits.length > 0 || ppmIpHits.length > 0) {
      lines.push('', '<b>IP / User-Group Network Hits:</b>');
      for (const e of edgeHits) {
        if (e.playerA) matchedPlayers.add(e.playerA);
        if (e.playerB) matchedPlayers.add(e.playerB);
        lines.push(
          '• <b>' +
            tgHtml(e.playerA) +
            ' ↔ ' +
            tgHtml(e.playerB) +
            '</b> · IP <code>' +
            tgHtml(e.dedicatedIps || e.relayIps) +
            '</code> · grp <code>' +
            tgHtml(e.sharedGroups) +
            '</code>',
        );
      }
      for (const c of ppmIpHits) {
        if (c.sharpPlayerId) matchedPlayers.add(c.sharpPlayerId);
        if (c.peerPlayerId) matchedPlayers.add(c.peerPlayerId);
        lines.push(
          '• [PPM] <b>' +
            tgHtml(c.sharpPlayerId) +
            ' ↔ ' +
            tgHtml(c.peerPlayerId) +
            '</b> · IP <code>' +
            tgHtml(c.dedicatedSharedIps) +
            '</code> · grp <code>' +
            tgHtml(c.sharedUserGroups) +
            '</code>',
        );
      }
    }

    // 4. PPM player matches
    const ppmHits = snap.ppmPlayers
      .filter(
        (p) =>
          ((p.playerId ?? '').toUpperCase().includes(qu) || (p.agent ?? '').toUpperCase() === qu) &&
          !matchedPlayers.has(p.playerId ?? ''),
      )
      .slice(0, 6);
    if (ppmHits.length > 0) {
      lines.push('', '<b>PPM Players:</b>');
      for (const p of ppmHits) {
        if (p.playerId) matchedPlayers.add(p.playerId);
        lines.push(
          sevIcon(p.severity) +
            ' <b>' +
            tgHtml(p.playerId) +
            '</b> (<code>' +
            tgHtml(p.agent) +
            '</code>) · PPM <b>' +
            money(p.profit, true) +
            '</b> · EV ' +
            money(p.evSum, true),
        );
      }
    }

    // 5. Issue / Event matches
    const issHits = snap.issues
      .filter(
        (i) =>
          (i.eventId ?? '') === q ||
          (i.ticketId ?? '') === q ||
          (i.code ?? '').toUpperCase().includes(qu),
      )
      .slice(0, 5);
    if (issHits.length > 0) {
      lines.push('', '<b>Audit Issue Hits:</b>');
      for (const it of issHits) {
        if (it.playerId) matchedPlayers.add(it.playerId);
        lines.push(
          '• <code>' +
            tgHtml(it.code) +
            '</code> — <b>' +
            tgHtml(it.playerId) +
            '</b> (ev <code>' +
            tgHtml(it.eventId) +
            '</code>, tkt <code>' +
            tgHtml(it.ticketId) +
            '</code>)',
        );
      }
    }

    if (lines.length <= 2) {
      lines.push('No matches found across players, profiles, IPs, groups, events, or issues.');
    }

    return {
      html: lines.join('\n'),
      keyboard: this.playerButtonsKeyboard([...matchedPlayers].slice(0, 6)),
    };
  }

  renderSmartLookup(
    snap: AuditSnapshot,
    rawText: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const q = rawText.trim().toUpperCase();
    if (isRingClusterId(q)) return this.renderRings(snap, q);
    if (snap.byPlayerId.has(q)) return this.renderPlayer(snap, q);
    if (snap.agentSummary.some((a) => (a.agent ?? '').toUpperCase() === q)) {
      return this.renderAgents(snap, q);
    }
    return this.renderSearch(snap, rawText);
  }

  renderExportMenu(): { html: string; keyboard: InlineKeyboardMarkup } {
    const lines = [
      '📥 <b>Download Audit Reports, CSVs &amp; Self-Contained HTML</b>',
      'Tap any button below or run <code>/export &lt;key&gt;</code> (e.g. <code>/export actions</code>, <code>/export dashboard</code>):',
    ];
    return {
      html: lines.join('\n'),
      keyboard: {
        inline_keyboard: [
          [
            { text: '🌐 HTML Dashboard', callback_data: 'f:dashboard' },
            { text: '⚡ Trader Actions CSV', callback_data: 'f:actions' },
          ],
          [
            { text: '🚨 Alerts CSV', callback_data: 'f:alerts' },
            { text: '🕸 Rings CSV', callback_data: 'f:rings' },
          ],
          [
            { text: '⏱ Betlog Meta CSV', callback_data: 'f:betlogs' },
            { text: '🏷 Profiles CSV', callback_data: 'f:profiles' },
          ],
          [
            { text: '🔀 Asymmetries CSV', callback_data: 'f:asymmetry' },
            { text: '🎯 Microstructure CSV', callback_data: 'f:micro' },
          ],
          [
            { text: '💎 PPM Players CSV', callback_data: 'f:ppm' },
            { text: '🔗 PPM Co-Bets CSV', callback_data: 'f:cobets' },
          ],
          [
            { text: '⚠️ Audit Issues CSV', callback_data: 'f:issues' },
            { text: '⚖️ Reconcile CSV', callback_data: 'f:reconcile' },
          ],
          [
            { text: '📂 gsLive Dossiers HTML', callback_data: 'f:dossiersindex' },
            { text: '📂 PPM Dossiers HTML', callback_data: 'f:ppmdossiersindex' },
          ],
          backToMenuRow(),
        ],
      },
    };
  }

  renderCollectorSnippet(
    snap: AuditSnapshot,
    arg: string,
  ): { html: string; keyboard: InlineKeyboardMarkup } {
    const customIds = arg
      .split(/[\s,;]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const bSum = snap.betlogSummary ?? {};
    const recList = Array.isArray(bSum.recommendedFocusPlayers)
      ? (bSum.recommendedFocusPlayers as string[])
      : ['EMM102', 'GOLF74630', 'CH2817', 'BREN1023', 'RILYYOR569', 'G440'];
    const focus = customIds.length > 0 ? customIds : recList;
    const partnerRaw = bSum.partnerId;
    const partner =
      typeof partnerRaw === 'string' || typeof partnerRaw === 'number' ? String(partnerRaw) : '118';
    const fromDate = (snap.summary?.analysisFrom ?? '2026-12-13').slice(0, 10);
    const toDate = (snap.summary?.analysisTo ?? '2026-12-21').slice(0, 10);

    const playerCmd =
      'await window.gsliveCollectPlayerDeep({ partnerId: ' +
      partner +
      ', playerIds: ' +
      JSON.stringify(focus) +
      ', days: 30, maxLogBets: 500 });';

    const fullCmd =
      'await window.gsliveCollect({ partnerId: ' +
      partner +
      ", from: '" +
      fromDate +
      "T05:00:00Z', to: '" +
      toDate +
      "T04:59:59Z', dateFilterBys: ['calcTime','logTime','eventStartTime','resultTime'], maxLogBets: 250, maxEventLogs: 80, focusPlayerIds: " +
      JSON.stringify(focus) +
      ' });';

    const html = [
      '🧲 <b>Manager Tools Authenticated Deep Collector (v2.0-deep)</b>',
      '1. Paste <code>scripts/gslive-collect.browser.js</code> into Manager Tools DevTools Console.',
      '2. Run either command below and drop the downloaded bundle into your data directory:',
      '',
      '<b>Targeted Sharp / Ring Deep Pull (' + focus.length + ' players):</b>',
      '<pre>' + tgHtml(playerCmd) + '</pre>',
      '',
      '<b>Full 4-Basis Window + Paginated ActivityLog + SystemPlayers Pull:</b>',
      '<pre>' + tgHtml(fullCmd) + '</pre>',
    ].join('\n');

    return { html, keyboard: { inline_keyboard: [backToMenuRow()] } };
  }

  private async sendExportFile(chatId: number, key: string): Promise<void> {
    const spec = EXPORT_FILES[key];
    if (!spec) {
      await this.client.sendMessage(
        chatId,
        '❓ Unknown export key <code>' +
          tgHtml(key) +
          '</code>. Available keys: <code>' +
          tgHtml(Object.keys(EXPORT_FILES).join(', ')) +
          '</code>',
      );
      return;
    }
    const fullPath = join(this.config.store.getReportDir(), spec.file);
    if (!(await Bun.file(fullPath).exists())) {
      await this.client.sendMessage(
        chatId,
        '⚠️ File <code>' +
          tgHtml(spec.file) +
          '</code> is not present on disk yet. Run /runaudit first.',
      );
      return;
    }
    await this.client.sendChatAction(chatId, 'upload_document');
    const outName = spec.file.replaceAll('/', '-');
    await this.client.sendDocument(
      chatId,
      fullPath,
      outName,
      '📥 <b>' + tgHtml(spec.label) + '</b> (<code>' + tgHtml(spec.file) + '</code>)',
    );
  }

  private async sendSingleDossier(
    chatId: number,
    rawPlayerId: string,
    flavor: 'gslive' | 'ppm',
  ): Promise<boolean> {
    const pid = rawPlayerId.trim().toUpperCase();
    const safe = safeFileName(pid) + '.html';
    const subDir = flavor === 'gslive' ? 'dossiers' : 'gsbuilder-dossiers';
    const fullPath = join(this.config.store.getReportDir(), subDir, safe);
    if (!(await Bun.file(fullPath).exists())) {
      return false;
    }
    await this.client.sendChatAction(chatId, 'upload_document');
    await this.client.sendDocument(
      chatId,
      fullPath,
      flavor + '-dossier-' + safe,
      '📄 <b>' +
        (flavor === 'gslive' ? 'gsLive In-Play' : 'PPM Prematch/Props') +
        ' HTML Dossier: ' +
        tgHtml(pid) +
        '</b>',
    );
    return true;
  }

  private async sendPlayerDossiers(
    chatId: number,
    snap: AuditSnapshot,
    rawPlayerId: string,
  ): Promise<void> {
    const pid = rawPlayerId.trim().toUpperCase();
    const sentGs = await this.sendSingleDossier(chatId, pid, 'gslive');
    const sentPpm = await this.sendSingleDossier(chatId, pid, 'ppm');
    if (!sentGs && !sentPpm) {
      const view = this.renderPlayer(snap, pid);
      await this.client.sendMessage(
        chatId,
        'ℹ️ Standalone HTML dossier file is only generated for flagged/watch candidates; showing inline forensic profile instead:\n\n' +
          view.html,
        view.keyboard,
      );
    }
  }

  private async executeFreshAudit(chatId: number): Promise<void> {
    if (!this.config.dataDir) {
      await this.client.sendMessage(
        chatId,
        '⚠️ <code>AUDIT_DATA_DIR</code> is not configured for live re-runs.',
      );
      return;
    }
    if (this.auditInFlight) {
      await this.client.sendMessage(chatId, '⏳ An audit run is already in progress; please wait.');
      return;
    }
    this.auditInFlight = true;
    try {
      await this.client.sendMessage(
        chatId,
        '🔄 <b>Running full cross-platform audit...</b>\nSource: <code>' +
          tgHtml(this.config.dataDir) +
          '</code>',
      );
      const opts = createAuditOptions({
        dataDir: this.config.dataDir,
        outDir: this.config.store.getReportDir(),
        ppmDir: this.config.ppmDir,
        reportFrom: this.config.reportFrom,
        reportTo: this.config.reportTo,
      });
      await runAudit(opts);
      this.config.store.invalidate();
      const fresh = await this.config.store.getSnapshot(true);
      const view = this.renderSummary(fresh);
      await this.client.sendMessage(
        chatId,
        '✅ <b>Audit regeneration complete!</b>\n\n' + view.html,
        view.keyboard,
      );
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      await this.client.sendMessage(
        chatId,
        '❌ <b>Audit run failed:</b> <code>' + tgHtml(errMsg) + '</code>',
      );
    } finally {
      this.auditInFlight = false;
    }
  }
}
