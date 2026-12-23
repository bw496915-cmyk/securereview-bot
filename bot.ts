import { BOT_BRAND } from './src/bot/branding.ts';
import { startTelegramBot } from './src/bot/telegram-bot.ts';
import { ensureRuntimeTelemetry } from './src/core/runtime-telemetry.ts';

ensureRuntimeTelemetry();

try {
  await startTelegramBot();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error('[' + BOT_BRAND.name + '] failed to start:', message);
  process.exitCode = 1;
}
