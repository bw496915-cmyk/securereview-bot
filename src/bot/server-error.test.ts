import { describe, expect, test } from 'bun:test';

import {
  createServerErrorResponse,
  formatErrorForLog,
  internalServerErrorResponse,
} from './server-error.ts';

function silenceConsoleError<T>(fn: () => T): T {
  const original = console.error;
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.error = original;
  }
}

function captureConsoleError<T>(fn: () => T): { value: T; logged: string } {
  const original = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === 'string' ? arg : '')).join(' '));
  };
  try {
    return { value: fn(), logged: lines.join('\n') };
  } finally {
    console.error = original;
  }
}

describe('Bun.serve error responses', () => {
  test('production/generic response never reflects error text or stack and has safe headers', async () => {
    const error = new Error('secret-token <script>alert(1)</script>');
    const res = silenceConsoleError(() =>
      createServerErrorResponse(error, {
        logLabel: 'test-prod',
        development: false,
        extraHeaders: { 'x-extra': '1' },
      }),
    );
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-extra')).toBe('1');
    const body = await res.text();
    expect(body).toBe('Internal Server Error');
    expect(body).not.toContain('secret-token');
    expect(body).not.toContain('<script>');
  });

  test('development response renders escaped stack diagnostics with locked-down CSP', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    try {
      const error = new Error('woops <script>alert("x")</script>');
      const res = silenceConsoleError(() =>
        createServerErrorResponse(error, { logLabel: 'test-dev', development: true }),
      );
      expect(res.status).toBe(500);
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
      const body = await res.text();
      expect(body).toContain('data-dev-error="true"');
      expect(body).toContain('Unhandled request error');
      expect(body).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
      expect(body).not.toContain('<script>alert');
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });

  test('NODE_ENV=production overrides development=true even for dev server callbacks', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = silenceConsoleError(() =>
        createServerErrorResponse(new Error('production-secret'), {
          logLabel: 'test-dev-prod',
          development: true,
        }),
      );
      expect(res.status).toBe(500);
      expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
      const body = await res.text();
      expect(body).toBe('Internal Server Error');
      expect(body).not.toContain('production-secret');
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });

  test('internalServerErrorResponse applies extra headers without leaking', async () => {
    const res = internalServerErrorResponse({ 'access-control-allow-origin': '*' });
    expect(res.status).toBe(500);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.text()).toBe('Internal Server Error');
  });

  test('caller extraHeaders cannot override security headers (case-insensitive)', () => {
    const hostile = {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'sniff',
      'Content-Security-Policy': 'default-src *',
      'access-control-allow-origin': 'https://allowed.example',
    };
    const prod = internalServerErrorResponse(hostile);
    expect(prod.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(prod.headers.get('cache-control')).toBe('no-store');
    expect(prod.headers.get('x-content-type-options')).toBe('nosniff');
    expect(prod.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(prod.headers.get('access-control-allow-origin')).toBe('https://allowed.example');

    const originalNodeEnv = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    try {
      const { value: dev } = captureConsoleError(() =>
        createServerErrorResponse(new Error('dev'), {
          development: true,
          extraHeaders: hostile,
        }),
      );
      expect(dev.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(dev.headers.get('cache-control')).toBe('no-store');
      expect(dev.headers.get('x-content-type-options')).toBe('nosniff');
      expect(dev.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(dev.headers.get('access-control-allow-origin')).toBe('https://allowed.example');
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });

  test('formats non-Error and hostile throws without throwing', async () => {
    const throwingGetter: Record<string, unknown> = {};
    Object.defineProperty(throwingGetter, 'cause', {
      enumerable: false,
      get() {
        throw new Error('getter boom');
      },
    });
    const circular: Record<string, unknown> = { message: 'loop' };
    circular.cause = circular;
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const nullPrototype = Object.create(null) as Record<string, unknown>;
    nullPrototype.cause = new Error('nested');

    const cases: unknown[] = [
      null,
      undefined,
      'plain string',
      42,
      Symbol('s'),
      Object.create(null),
      nullPrototype,
      circular,
      throwingGetter,
      revoked.proxy,
    ];
    for (const value of cases) {
      expect(() => formatErrorForLog(value)).not.toThrow();
      const { value: res } = captureConsoleError(() =>
        createServerErrorResponse(value, { development: false }),
      );
      expect(res.status).toBe(500);
      expect(await res.text()).toBe('Internal Server Error');
    }
    expect(formatErrorForLog(circular)).toContain('[circular cause]');
    expect(formatErrorForLog(throwingGetter)).toContain('[cause unavailable]');
    expect(formatErrorForLog(nullPrototype)).toContain('nested');
  });

  test('redacts auth headers, cookies, GSID and API keys from logs and dev detail', async () => {
    const secrets = [
      'bearer-secret-value',
      'gsid-value-123',
      'cookie-secret',
      'query-secret',
      'token-secret',
    ];
    const error = new Error(
      'request failed authorization: Bearer bearer-secret-value x-gsid: gsid-value-123',
    );
    (error as Error & { cause?: unknown }).cause = new Error(
      'fetch https://host/path?api_key=query-secret failed; Cookie: GSID=cookie-secret; token=token-secret',
    );
    const headerObject = {
      headers: {
        cookie: 'GSID=cookie-secret',
        authorization: 'Bearer bearer-secret-value',
      },
    };

    const detail = formatErrorForLog(error);
    for (const secret of secrets) expect(detail).not.toContain(secret);
    expect(detail).toContain('[REDACTED]');

    const originalNodeEnv = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    try {
      const { value: res, logged } = captureConsoleError(() =>
        createServerErrorResponse(error, { development: true }),
      );
      const body = await res.text();
      for (const secret of secrets) {
        expect(logged).not.toContain(secret);
        expect(body).not.toContain(secret);
      }
      expect(logged).toContain('[REDACTED]');
      expect(body).toContain('[REDACTED]');
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }

    const objectDetail = formatErrorForLog(headerObject);
    expect(objectDetail).not.toContain('cookie-secret');
    expect(objectDetail).not.toContain('bearer-secret-value');
  });
});
