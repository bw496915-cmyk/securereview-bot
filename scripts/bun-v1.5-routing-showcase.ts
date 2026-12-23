/**
 * Bun.serve routing showcase: async/Promise handlers, route precedence,
 * typed/decoded params, static responses, buffered vs file routes and directory routes.
 * Run with: bun run showcase:bun15-routing
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface RoutingShowcaseResult {
  asyncRoute: { ok: boolean };
  promiseRoute: { p: boolean };
  precedence: { exact: string; param: string; wildcard: string; fallbackStatus: number };
  params: { space: string; unicode: string; invalidPercent: string };
  staticResponse: { etag: string | null; notModified: number };
  bufferedFile: { etag: string | null; notModified: number; byteLength: number };
  fileRoute: { rangeStatus: number; contentRange: string | null; rangeLength: number };
  directoryRoute: {
    fileStatus: number;
    fileText: string;
    indexPath: string;
    indexText: string;
    redirectStatus: number;
    redirectLocation: string | null;
    rangeStatus: number;
    rangeContentRange: string | null;
    nonCanonicalStatus: number;
  };
  redirect: { status: number; location: string | null };
}

export async function runRoutingShowcase(): Promise<RoutingShowcaseResult> {
  const dir = await mkdtemp(join(tmpdir(), 'bun-v15-routing-'));
  try {
    const publicDir = join(dir, 'public');
    await mkdir(join(publicDir, 'sub'), { recursive: true });
    await writeFile(join(publicDir, 'hello.txt'), 'hello static');
    await writeFile(join(publicDir, 'sub', 'index.html'), 'sub index');
    await writeFile(join(dir, 'data.bin'), new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    const bufferedBytes = await Bun.file(join(dir, 'data.bin')).bytes();

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      routes: {
        '/health': new Response('OK'),
        '/blog': Response.redirect('https://bun.com/blog'),
        '/buffered.bin': new Response(bufferedBytes, {
          headers: { 'content-type': 'application/octet-stream' },
        }),
        '/file.bin': new Response(Bun.file(join(dir, 'data.bin'))),
        '/api/async': async () => {
          await Bun.sleep(1);
          return Response.json({ ok: true });
        },
        '/api/promise': () =>
          new Promise<Response>((resolve) => {
            setTimeout(() => resolve(Response.json({ p: true })), 1);
          }),
        '/api/users/me': () => new Response('me'),
        '/api/users/:id': (req) => Response.json({ id: req.params.id }),
        '/api/users/*': () => new Response('wild'),
        '/static/*': { dir: publicDir },
      },
      fetch() {
        return new Response('unmatched', { status: 404 });
      },
    });
    const base = 'http://127.0.0.1:' + String(server.port);
    try {
      const health = await fetch(base + '/health');
      const healthEtag = health.headers.get('etag');
      const health304 = healthEtag
        ? await fetch(base + '/health', { headers: { 'if-none-match': healthEtag } })
        : null;
      const buffered = await fetch(base + '/buffered.bin');
      const bufferedEtag = buffered.headers.get('etag');
      const buffered304 = bufferedEtag
        ? await fetch(base + '/buffered.bin', { headers: { 'if-none-match': bufferedEtag } })
        : null;
      const range = await fetch(base + '/file.bin', { headers: { range: 'bytes=2-5' } });
      const rangeLength = (await range.arrayBuffer()).byteLength;
      const exact = await fetch(base + '/api/users/me').then((r) => r.text());
      const param = (await fetch(base + '/api/users/Ada%20Lovelace').then((r) => r.json())) as {
        id: string;
      };
      const wildcard = await fetch(base + '/api/users/a/b').then((r) => r.text());
      const fallback = await fetch(base + '/unmatched-route');
      const unicode = (await fetch(base + '/api/users/%E2%9C%93').then((r) => r.json())) as {
        id: string;
      };
      const invalidPercent = (await fetch(base + '/api/users/%ZZ').then((r) => r.json())) as {
        id: string;
      };
      const blog = await fetch(base + '/blog', { redirect: 'manual' });

      const dirFile = await fetch(base + '/static/hello.txt');
      const dirFileText = await dirFile.text();
      const dirIndex = await fetch(base + '/static/sub/');
      const dirIndexText = await dirIndex.text();
      const dirRedirect = await fetch(base + '/static/sub', { redirect: 'manual' });
      const dirRange = await fetch(base + '/static/hello.txt', {
        headers: { range: 'bytes=0-4' },
      });
      const nonCanonical = await fetch(base + '/static/%2e%2e/data.bin');

      return {
        asyncRoute: (await fetch(base + '/api/async').then((r) => r.json())) as { ok: boolean },
        promiseRoute: (await fetch(base + '/api/promise').then((r) => r.json())) as { p: boolean },
        precedence: {
          exact,
          param: param.id,
          wildcard,
          fallbackStatus: fallback.status,
        },
        params: {
          space: param.id,
          unicode: unicode.id,
          invalidPercent: invalidPercent.id,
        },
        staticResponse: { etag: healthEtag, notModified: health304?.status ?? 0 },
        bufferedFile: {
          etag: bufferedEtag,
          notModified: buffered304?.status ?? 0,
          byteLength: (await buffered.arrayBuffer()).byteLength,
        },
        fileRoute: {
          rangeStatus: range.status,
          contentRange: range.headers.get('content-range'),
          rangeLength,
        },
        directoryRoute: {
          fileStatus: dirFile.status,
          fileText: dirFileText,
          indexPath: '/static/sub/',
          indexText: dirIndexText,
          redirectStatus: dirRedirect.status,
          redirectLocation: dirRedirect.headers.get('location'),
          rangeStatus: dirRange.status,
          rangeContentRange: dirRange.headers.get('content-range'),
          nonCanonicalStatus: nonCanonical.status,
        },
        redirect: { status: blog.status, location: blog.headers.get('location') },
      };
    } finally {
      await server.stop(true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function printRoutingShowcase(result: RoutingShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Routing Showcase ===\n');
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  printRoutingShowcase(await runRoutingShowcase());
}
