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

function errorLogText(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

export function logUnhandledServerError(error: unknown, logLabel: string): void {
  console.error(`[${logLabel}] unhandled request error:`, errorLogText(error));
}

export function internalServerErrorResponse(
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  return new Response('Internal Server Error', {
    status: 500,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

export function createServerErrorResponse(
  error: unknown,
  options: ServerErrorOptions = {},
): Response {
  const logLabel = options.logLabel ?? 'server';
  const detail = errorLogText(error);
  console.error(`[${logLabel}] unhandled request error:`, detail);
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
  return new Response(html, {
    status: 500,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      ...options.extraHeaders,
    },
  });
}
