import { buildRemoteTlsFetchOptions, type RemoteTlsOptions } from '../core/remote-url.ts';

export class TelegramApiError extends Error {
  readonly method: string;
  readonly code: number | undefined;
  readonly retryAfter: number | undefined;

  constructor(method: string, description: string, code?: number, retryAfter?: number) {
    super('Telegram ' + method + ' failed: ' + description);
    this.name = 'TelegramApiError';
    this.method = method;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function chunkMessage(text: string, maxLen = 3900): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf('\n', maxLen);
    if (cut < Math.floor(maxLen * 0.4)) cut = maxLen;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n/, '');
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export type {
  TelegramCallbackQuery,
  TelegramCallbackQueryMessage,
  TelegramMessage,
  TelegramUpdate,
} from './telegram-types.ts';

const NATIVE_FETCH = globalThis.fetch;

/**
 * Single thin HTTP transport for Telegram Bot API over JSON or multipart FormData.
 * Uses Bun 1.5's `Bun.FetchSession` for persistent pooled connections (while honoring an
 * explicit `customFetch` or a test-monkey-patched `globalThis.fetch`), token redaction,
 * structured API errors with retryAfter, and clean disposal.
 */
export class TelegramTransport {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly tlsOptions: RemoteTlsOptions;
  private readonly session: Bun.FetchSession | null;
  private readonly customFetch: typeof fetch | null;
  private readonly userAgent: string;

  constructor(token: string, baseUrl?: string, customFetch?: typeof fetch) {
    this.token = token;
    this.baseUrl = baseUrl ?? 'https://api.telegram.org/bot' + token;
    this.tlsOptions = buildRemoteTlsFetchOptions(this.baseUrl);
    this.customFetch = customFetch ?? null;
    this.userAgent =
      typeof Bun !== 'undefined'
        ? 'securereview-bot/0.1.0 (Bun/' + Bun.version + ')'
        : 'securereview-bot/0.1.0';
    this.session =
      !customFetch && typeof Bun !== 'undefined' && typeof Bun.FetchSession === 'function'
        ? this.tlsOptions.tls
          ? new Bun.FetchSession({ tls: { serverName: this.tlsOptions.tls.serverName } })
          : new Bun.FetchSession()
        : null;
  }

  private doFetch(url: string, init: RequestInit, timeoutMs?: number): Promise<Response> {
    const headers = new Headers(init.headers);
    if (!headers.has('user-agent')) {
      headers.set('user-agent', this.userAgent);
    }
    const signal =
      init.signal ??
      (timeoutMs !== undefined && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined);
    const nextInit: RequestInit & { tls?: { serverName: string } } = {
      ...init,
      headers,
      ...(signal ? { signal } : {}),
      ...(this.tlsOptions.tls ? { tls: { serverName: this.tlsOptions.tls.serverName } } : {}),
    };
    if (this.customFetch) return this.customFetch(url, nextInit);
    if (globalThis.fetch !== NATIVE_FETCH) return globalThis.fetch(url, nextInit);
    if (this.session) return this.session.fetch(url, nextInit);
    return fetch(url, nextInit);
  }

  close(): void {
    this.session?.close();
  }

  [Symbol.dispose](): void {
    this.close();
  }

  redact(text: string): string {
    return this.token ? text.replaceAll(this.token, '[REDACTED]') : text;
  }

  private async parseEnvelope<T>(method: string, res: Response): Promise<T> {
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      throw new TelegramApiError(
        method,
        this.redact('non-JSON response (HTTP ' + res.status + ')'),
        res.status,
      );
    }
    if (typeof raw !== 'object' || raw === null) {
      throw new TelegramApiError(
        method,
        this.redact('invalid JSON envelope (HTTP ' + res.status + ')'),
        res.status,
      );
    }
    const obj = raw as Record<string, unknown>;
    const ok = obj.ok === true;
    const description = typeof obj.description === 'string' ? obj.description : undefined;
    const errorCode = typeof obj.error_code === 'number' ? obj.error_code : undefined;
    const params =
      typeof obj.parameters === 'object' && obj.parameters !== null
        ? (obj.parameters as Record<string, unknown>)
        : null;
    const retryAfter =
      params && typeof params.retry_after === 'number' ? params.retry_after : undefined;
    if (!ok) {
      throw new TelegramApiError(
        method,
        this.redact(description ?? 'unknown error'),
        errorCode ?? res.status,
        retryAfter,
      );
    }
    return obj.result as T;
  }

  async post<T>(
    method: string,
    payload?: Record<string, unknown>,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<T> {
    const resolvedTimeoutMs =
      timeoutMs ??
      (method === 'getUpdates'
        ? Math.max(15_000, ((Number(payload?.timeout) || 25) + 15) * 1000)
        : 15_000);
    const requestSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(resolvedTimeoutMs)])
      : undefined;
    let res: Response;
    try {
      res = await this.doFetch(
        this.baseUrl + '/' + method,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
          ...(requestSignal ? { signal: requestSignal } : {}),
        },
        resolvedTimeoutMs,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error('Telegram ' + method + ' network error: ' + this.redact(msg), { cause: err });
    }
    return this.parseEnvelope<T>(method, res);
  }

  async postForm<T>(method: string, form: FormData, timeoutMs = 30_000): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(
        this.baseUrl + '/' + method,
        { method: 'POST', body: form },
        timeoutMs,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error('Telegram ' + method + ' network error: ' + this.redact(msg), { cause: err });
    }
    return this.parseEnvelope<T>(method, res);
  }
}
