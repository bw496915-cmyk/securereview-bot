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

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    message_thread_id?: number;
    chat: { id: number; type: string; title?: string; username?: string };
    from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
    reply_to_message?: {
      message_id: number;
      from?: { id: number; is_bot?: boolean; username?: string };
      text?: string;
    };
    text?: string;
  };
  edited_message?: {
    message_id: number;
    message_thread_id?: number;
    chat: { id: number; type: string; title?: string; username?: string };
    from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
    reply_to_message?: {
      message_id: number;
      from?: { id: number; is_bot?: boolean; username?: string };
      text?: string;
    };
    text?: string;
  };
  callback_query?: {
    id: string;
    from: { id: number; username?: string; first_name?: string };
    message?: {
      message_id: number;
      message_thread_id?: number;
      chat: { id: number; type?: string; title?: string };
    };
    data?: string;
  };
  my_chat_member?: {
    chat: { id: number; type: string; title?: string; username?: string };
    from?: { id: number; username?: string; first_name?: string };
    old_chat_member: { status: string };
    new_chat_member: { status: string };
  };
}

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
  private readonly session: Bun.FetchSession | null;
  private readonly customFetch: typeof fetch | null;
  private readonly userAgent: string;

  constructor(token: string, baseUrl?: string, customFetch?: typeof fetch) {
    this.token = token;
    this.baseUrl = baseUrl ?? 'https://api.telegram.org/bot' + token;
    this.customFetch = customFetch ?? null;
    this.userAgent =
      typeof Bun !== 'undefined'
        ? 'securereview-bot/0.1.0 (Bun/' + Bun.version + ')'
        : 'securereview-bot/0.1.0';
    this.session =
      !customFetch && typeof Bun !== 'undefined' && typeof Bun.FetchSession === 'function'
        ? new Bun.FetchSession()
        : null;
  }

  private doFetch(url: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    if (!headers.has('user-agent')) {
      headers.set('user-agent', this.userAgent);
    }
    const nextInit: RequestInit = { ...init, headers };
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

  async post<T>(method: string, payload?: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(this.baseUrl + '/' + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error('Telegram ' + method + ' network error: ' + this.redact(msg), { cause: err });
    }
    return this.parseEnvelope<T>(method, res);
  }

  async postForm<T>(method: string, form: FormData): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(this.baseUrl + '/' + method, { method: 'POST', body: form });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error('Telegram ' + method + ' network error: ' + this.redact(msg), { cause: err });
    }
    return this.parseEnvelope<T>(method, res);
  }
}
