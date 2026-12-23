import { join } from 'node:path';

import {
  BOT_COMMANDS,
  BOT_DESCRIPTION,
  BOT_PROFILE_NAME,
  BOT_SHORT_DESCRIPTION,
} from '../src/bot/audit-handlers.ts';
import { TelegramClient } from '../src/bot/audit-telegram.ts';
import {
  planMenuButton,
  readMiniAppApiKeyReadOnly,
  resolveMiniappBaseUrl,
} from '../src/bot/bot-config-url.ts';

async function main(): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    console.error('Missing TELEGRAM_BOT_TOKEN in environment or .env');
    process.exit(1);
  }

  const client = new TelegramClient(token);
  const me = await client.getMe();
  const results: Array<{ action: string; ok: boolean; detail?: string }> = [];

  async function attempt(action: string, run: () => Promise<boolean>): Promise<void> {
    try {
      const ok = await run();
      results.push({ action, ok });
    } catch (error) {
      results.push({
        action,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  await attempt('setMyName', () => client.setMyName(BOT_PROFILE_NAME));
  await attempt('setMyShortDescription', () => client.setMyShortDescription(BOT_SHORT_DESCRIPTION));
  await attempt('setMyDescription', () => client.setMyDescription(BOT_DESCRIPTION));
  await attempt('setMyCommands(default)', () => client.setMyCommands(BOT_COMMANDS));
  await attempt('setMyCommands(all_private_chats)', () =>
    client.setMyCommands(BOT_COMMANDS, { type: 'all_private_chats' }),
  );
  await attempt('setMyCommands(all_group_chats)', () =>
    client.setMyCommands(BOT_COMMANDS, { type: 'all_group_chats' }),
  );

  const miniappUrl = resolveMiniappBaseUrl();
  const apiKey = await readMiniAppApiKeyReadOnly(
    process.env,
    join(import.meta.dirname, '..', 'data', 'miniapp-api-key.txt'),
  );
  const menuPlan = planMenuButton({ miniappUrl, apiKey });
  if (menuPlan.warning) console.warn('⚠️ ' + menuPlan.warning);
  await attempt(`setChatMenuButton(${menuPlan.mode})`, () =>
    menuPlan.mode === 'web_app'
      ? client.setChatMenuButton(menuPlan.target, menuPlan.buttonText)
      : client.setChatMenuButton('commands'),
  );

  console.log('🛡️ ' + BOT_PROFILE_NAME);
  console.log('Bot: @' + (me.username ?? String(me.id)) + ' (' + me.id + ')');
  console.log(
    'Group settings: can_join_groups=' +
      Boolean(me.can_join_groups) +
      ' · can_read_all_group_messages=' +
      Boolean(me.can_read_all_group_messages),
  );
  if (me.username) {
    console.log(
      'Create/connect Q&A group link: https://t.me/' + me.username + '?startgroup=audit_qa',
    );
  }
  console.log(
    'Menu button payload: ' +
      (menuPlan.mode === 'web_app'
        ? JSON.stringify({
            type: 'web_app',
            text: menuPlan.buttonText,
            web_app: { url: menuPlan.displayTarget },
          })
        : JSON.stringify({ type: 'commands' })),
  );
  for (const result of results) {
    console.log(
      (result.ok ? '✅' : '⚠️') +
        ' ' +
        result.action +
        (result.detail ? ' — ' + result.detail : ''),
    );
  }
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

await main();
