import { describe, expect, test } from 'bun:test';

import { createServerErrorResponse, internalServerErrorResponse } from './server-error.ts';

function silenceConsoleError<T>(fn: () => T): T {
  const original = console.error;
  console.error = () => {};
  try {
    return fn();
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
});
