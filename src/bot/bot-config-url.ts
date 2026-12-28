import type { EnvLike } from '../core/env-aliases.ts';
import { parseRemoteUrl, redactUrlQueryParams, withUrlQuery } from '../core/remote-url.ts';
import { parseHttpProtocol } from '../core/url-protocol.ts';

export function withApiKeyQuery(url: string, apiKey: string): string {
  if (!apiKey) return url;
  return withUrlQuery(url, { api_key: apiKey })?.toString() ?? url;
}

export function redactApiKey(url: string): string {
  if (parseRemoteUrl(url)) return redactUrlQueryParams(url, ['api_key']);
  return url.replace(/([?&]api_key=)[^&\s]+/g, '$1REDACTED');
}

export function resolveMiniappBaseUrl(env: EnvLike = process.env): string | null {
  const raw =
    env.MINIAPP_PUBLIC_URL?.trim() ||
    env.TELEGRAM_MINIAPP_URL?.trim() ||
    env.MINIAPP_URL?.trim() ||
    env.TELEGRAM_WEBAPP_URL?.trim() ||
    '';
  const cleaned = raw.replace(/\/+$/, '');
  return cleaned || null;
}

export async function readMiniAppApiKeyReadOnly(
  env: EnvLike = process.env,
  keyFilePath?: string,
): Promise<string> {
  const fromEnv = env.MINIAPP_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (!keyFilePath) return '';
  try {
    const file = Bun.file(keyFilePath);
    return (await file.exists()) ? (await file.text()).trim() : '';
  } catch {
    return '';
  }
}

export interface MenuButtonPlan {
  mode: 'web_app' | 'commands';
  /** Argument to pass to setChatMenuButton. */
  target: string;
  /** Safe string for stdout logs (api_key redacted). */
  displayTarget: string;
  warning?: string;
}

export function planMenuButton(input: {
  miniappUrl: string | null;
  apiKey?: string;
  buttonText?: string;
}): MenuButtonPlan & { buttonText: string } {
  const buttonText = input.buttonText ?? '🛡️ Audit App';
  const base = input.miniappUrl?.trim() ?? '';
  if (!base) {
    return {
      mode: 'commands',
      target: 'commands',
      displayTarget: 'commands',
      buttonText,
      warning: 'No Mini App URL configured; falling back to commands menu button.',
    };
  }
  if (parseHttpProtocol(parseRemoteUrl(base)) !== 'https') {
    return {
      mode: 'commands',
      target: 'commands',
      displayTarget: 'commands',
      buttonText,
      warning: `Mini App URL is not HTTPS (${base}); falling back to commands menu button.`,
    };
  }
  const target = withApiKeyQuery(base, input.apiKey ?? '');
  return {
    mode: 'web_app',
    target,
    displayTarget: redactApiKey(target),
    buttonText,
  };
}
