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

interface TelegramEnvelope<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

/**
 * Single thin HTTP transport for Telegram Bot API over JSON or multipart FormData.
 * Handles token redaction, structured API errors with retryAfter, and network causes.
 */
export class TelegramTransport {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(token: string, baseUrl?: string) {
    this.token = token;
    this.baseUrl = baseUrl ?? 'https://api.telegram.org/bot' + token;
  }

  redact(text: string): string {
    return this.token ? text.replaceAll(this.token, '[REDACTED]') : text;
  }

  private async parseEnvelope<T>(method: string, res: Response): Promise<T> {
    let payload: TelegramEnvelope<T>;
    try {
      payload = (await res.json()) as TelegramEnvelope<T>;
    } catch {
      throw new TelegramApiError(
        method,
        this.redact('non-JSON response (HTTP ' + res.status + ')'),
        res.status,
      );
    }
    if (!payload.ok) {
      throw new TelegramApiError(
        method,
        this.redact(payload.description ?? 'unknown error'),
        payload.error_code ?? res.status,
        payload.parameters?.retry_after,
      );
    }
    return payload.result as T;
  }

  async post<T>(method: string, payload?: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + '/' + method, {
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
      res = await fetch(this.baseUrl + '/' + method, { method: 'POST', body: form });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error('Telegram ' + method + ' network error: ' + this.redact(msg), { cause: err });
    }
    return this.parseEnvelope<T>(method, res);
  }
}
