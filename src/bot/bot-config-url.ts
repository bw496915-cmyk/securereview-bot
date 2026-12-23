import { readFile } from 'node:fs/promises';

type EnvLike = Record<string, string | undefined>;

export function withApiKeyQuery(url: string, apiKey: string): string {
  if (!apiKey) return url;
  try {
    const u = new URL(url);
    u.searchParams.set('api_key', apiKey);
    return u.toString();
  } catch {
    return url;
  }
}

export function redactApiKey(url: string): string {
  try {
    const u = new URL(url);
    if (u.searchParams.has('api_key')) {
      u.searchParams.set('api_key', 'REDACTED');
      return u.toString();
    }
    return url;
  } catch {
    return url.replace(/([?&]api_key=)[^&\s]+/g, '$1REDACTED');
  }
}

export function resolveMiniappBaseUrl(env: EnvLike = process.env): string | null {
  const raw =
    env.MINIAPP_PUBLIC_URL?.trim() ||
    env.TELEGRAM_MINIAPP_URL?.trim() ||
    env.MINIAPP_URL?.trim() ||
    env.TELEGRAM_WEBAPP_URL?.trim() ||
    '';
  const cleaned = raw.replace(/\/+$/, '');
  return cleaned ? cleaned : null;
}

export async function readMiniAppApiKeyReadOnly(
  env: EnvLike = process.env,
  keyFilePath?: string,
): Promise<string> {
  const fromEnv = env.MINIAPP_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (!keyFilePath) return '';
  try {
    return (await readFile(keyFilePath, 'utf8')).trim();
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
  if (!base.startsWith('https://')) {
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
