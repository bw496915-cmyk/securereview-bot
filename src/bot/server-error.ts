/**
 * Shared Bun.serve error-response helpers.
 *
 * Production error responses never reflect exception messages, stack traces or
 * source paths. The loopback dev server can opt into an escaped stack page,
 * matching Bun's development-mode debugging guidance.
 */
export interface ServerErrorOptions {
  readonly logLabel?: string;
  readonly development?: boolean;
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

const REDACTED = '[REDACTED]';
const MAX_ERROR_DETAIL_CHARS = 8_000;
const MAX_CAUSE_DEPTH = 4;

const SENSITIVE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----)/g,
    '$1' + REDACTED + '$2',
  ],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{3,}/gi, '$1 ' + REDACTED],
  [
    /\b(authorization|proxy-authorization|x-api-key|x-gsid|cookie|set-cookie)\b(\s*["']?\s*[:=]\s*["']?)[^\r\n]*/gi,
    '$1$2' + REDACTED,
  ],
  [/([?&](?:api_key|key|token|secret|password|gsid|session)=)[^&#\s]*/gi, '$1' + REDACTED],
  [
    /\b(gsid|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?id|token|password|passwd|secret|client[_-]?secret)\b(\s*[=:]\s*)["']?[^\s&;,"'<>}]+["']?/gi,
    '$1$2' + REDACTED,
  ],
  [
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    REDACTED,
  ],
];

/**
 * Removes credential material (Authorization/Cookie/x-gsid headers, GSID
 * cookies, API keys in query strings, common token shapes) from a log line.
 * Over-redaction is deliberate. Never throws.
 */
export function redactSensitiveText(text: string): string {
  try {
    let out = text;
    for (const [pattern, replacement] of SENSITIVE_PATTERNS) {
      out = out.replace(pattern, replacement);
    }
    return out;
  } catch {
    return REDACTED;
  }
}

function safeObjectText(value: object): string {
  try {
    const json = JSON.stringify(value);
    if (typeof json === 'string') return json;
  } catch {
    // Circular structures, throwing getters/toJSON, BigInt, etc. fall through.
  }
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return '[unprintable object]';
  }
}

/** Formats one thrown value without invoking same-origin assumptions or leaking raw objects. */
function safeErrorText(error: unknown): string {
  try {
    if (error instanceof Error) {
      let stack: unknown;
      try {
        stack = error.stack;
      } catch {
        // Ignore throwing stack getters.
      }
      if (typeof stack === 'string' && stack.length > 0) return stack;
      let name = 'Error';
      let message = '';
      try {
        if (typeof error.name === 'string') name = error.name;
      } catch {
        // Ignore throwing name getters.
      }
      try {
        if (typeof error.message === 'string') message = error.message;
      } catch {
        // Ignore throwing message getters.
      }
      return message ? name + ': ' + message : name;
    }
    if (typeof error === 'string') return error;
    if (error === null) return 'null';
    if (error === undefined) return 'undefined';
    if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') {
      try {
        return error.toString();
      } catch {
        return '[' + typeof error + ']';
      }
    }
    if (typeof error === 'symbol') {
      try {
        return error.toString();
      } catch {
        return '[symbol]';
      }
    }
    if (typeof error === 'function') return '[function]';
    if (typeof error === 'object') return safeObjectText(error);
    return '[unprintable value]';
  } catch {
    return '[unprintable error]';
  }
}

/**
 * Formats any thrown value (Error, string, null, object, proxy, circular
 * cause chain) into a bounded, redacted string. Guaranteed not to throw.
 */
export function formatErrorForLog(error: unknown): string {
  try {
    const parts: string[] = [];
    const seen = new Set<object>();
    let current: unknown = error;
    for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
      if (current === null || current === undefined) break;
      if (typeof current === 'object') {
        if (seen.has(current)) {
          parts.push('[circular cause]');
          break;
        }
        seen.add(current);
      }
      parts.push(safeErrorText(current));
      if (typeof current !== 'object' && typeof current !== 'function') break;
      let next: unknown;
      try {
        next = (current as { cause?: unknown }).cause;
      } catch {
        parts.push('[cause unavailable]');
        break;
      }
      if (next === undefined) break;
      current = next;
    }
    const joined = parts.join('\nCaused by: ');
    const bounded =
      joined.length > MAX_ERROR_DETAIL_CHARS
        ? joined.slice(0, MAX_ERROR_DETAIL_CHARS) + '…[truncated]'
        : joined;
    return redactSensitiveText(bounded);
  } catch {
    return '[unprintable error]';
  }
}

function writeServerErrorLog(logLabel: string, detail: string): void {
  try {
    console.error(`[${logLabel}] unhandled request error:`, detail);
  } catch {
    // Logging must never turn into an unhandled error response.
  }
}

export function logUnhandledServerError(error: unknown, logLabel: string): void {
  writeServerErrorLog(logLabel, formatErrorForLog(error));
}

export function internalServerErrorResponse(
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  // Caller headers (e.g. CORS) are merged first; security headers are applied
  // via case-insensitive Headers.set so they can never be overwritten.
  const headers = new Headers(extraHeaders);
  headers.set('content-type', 'text/plain; charset=utf-8');
  headers.set('cache-control', 'no-store');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('content-security-policy', "default-src 'none'");
  return new Response('Internal Server Error', {
    status: 500,
    headers,
  });
}

export function createServerErrorResponse(
  error: unknown,
  options: ServerErrorOptions = {},
): Response {
  const logLabel = options.logLabel ?? 'server';
  const detail = formatErrorForLog(error);
  writeServerErrorLog(logLabel, detail);
  const development = options.development === true && process.env.NODE_ENV !== 'production';
  if (!development) return internalServerErrorResponse(options.extraHeaders);

  const escaped = Bun.escapeHTML(detail);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="dark light" />
<title>500 Internal Server Error (development)</title>
<style>
  :root { color-scheme: dark; --bg:#0d1015; --card:#141820; --line:#252c3a; --text:#e9edf5; --muted:#8f9bb0; --danger:#fecaca; --danger-bg:#3f1212; --danger-line:#ef4444; }
  @media (prefers-color-scheme: light) { :root { color-scheme: light; --bg:#f8fafc; --card:#fff; --line:#e2e8f0; --text:#0f172a; --muted:#475569; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; padding: 28px 16px; background: var(--bg); color: var(--text); font-family: Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.5; }
  main { width: min(900px, 100%); margin: 0 auto; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 24px; box-shadow: 0 20px 60px #0000002e; }
  .eyebrow { display: inline-flex; align-items: center; gap: 6px; color: var(--danger); background: var(--danger-bg); border: 1px solid var(--danger-line); border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 700; }
  h1 { margin: 12px 0 6px; font-size: 22px; letter-spacing: -0.01em; }
  p { margin: 0 0 16px; color: var(--muted); font-size: 13.5px; }
  pre { margin: 0; padding: 14px; border-radius: 10px; border: 1px solid var(--line); background: #020617; color: #e2e8f0; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
  footer { margin-top: 14px; color: var(--muted); font-size: 12px; }
</style>
</head>
<body>
<main data-dev-error="true">
  <span class="eyebrow">500 · development error</span>
  <h1>Unhandled request error</h1>
  <p>This detailed stack page is shown only by the loopback development server. Production responses return a generic 500.</p>
  <pre>${escaped}</pre>
  <footer>Refresh to retry · source paths are local to this machine</footer>
</main>
</body>
</html>`;
  const headers = new Headers(options.extraHeaders);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'no-store');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'");
  return new Response(html, {
    status: 500,
    headers,
  });
}
