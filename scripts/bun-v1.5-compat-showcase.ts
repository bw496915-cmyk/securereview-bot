/**
 * Bun 1.5 breaking-change compatibility showcase.
 * Run with: bun run showcase:compat
 */
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface CompatShowcaseResult {
  shellExport: string;
  fdAfterEmptyWrite: string;
  gunzipConcatenated: string;
  cookieSerialized: string;
  archiveWriteIsZip: boolean;
  proxyContentEncoding: string | null;
  proxyBody: string;
  streamContentLength: string | null;
  streamBody: string;
  midSegmentParams: Record<string, string>;
  unknownMethodStatus: number;
}

export async function runCompatShowcase(): Promise<CompatShowcaseResult> {
  const dir = await mkdtemp(join(tmpdir(), 'bun-v15-compat-'));
  const upstream = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const pathname = new URL(req.url).pathname;
      if (pathname === '/gzip') {
        return new Response(Bun.gzipSync('hello world'), {
          headers: { 'content-encoding': 'gzip', 'content-type': 'text/plain' },
        });
      }
      return new Response('upstream');
    },
  });
  const proxy = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const pathname = new URL(req.url).pathname;
      if (pathname === '/proxy') {
        const res = await fetch('http://127.0.0.1:' + String(upstream.port) + '/gzip');
        return new Response(res.body, res);
      }
      if (pathname === '/stream') {
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode('part1'));
            await Bun.sleep(20);
            controller.enqueue(new TextEncoder().encode('part2'));
            controller.close();
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/plain' } });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const routed = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    routes: {
      '/files:batchGet/:id': (req) => Response.json(req.params),
      '/x': () => new Response('x'),
    },
    fetch() {
      return new Response('fallback', { status: 404 });
    },
  });

  try {
    // Bun Shell exports current value after later assignment.
    await writeFile(
      join(dir, 'export.sh'),
      ['A=first', 'export A', 'A=second', "bun -e 'console.log(process.env.A)'", ''].join('\n'),
    );
    const shell = Bun.spawnSync([process.execPath, join(dir, 'export.sh')], {
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    const shellExport = new TextDecoder().decode(shell.stdout).trim();

    // Bun.write(fd, '') no longer truncates the file.
    const fdPath = join(dir, 'fd.txt');
    await writeFile(fdPath, 'hello');
    const handle = await open(fdPath, 'r+');
    try {
      const fdTarget = handle.fd as unknown as Parameters<typeof Bun.write>[0];
      await Bun.write(fdTarget, '');
    } finally {
      await handle.close();
    }
    const fdAfterEmptyWrite = await Bun.file(fdPath).text();

    // gunzipSync handles concatenated gzip members.
    const g1 = Bun.gzipSync('hello ');
    const g2 = Bun.gzipSync('world');
    const merged = new Uint8Array(g1.byteLength + g2.byteLength);
    merged.set(g1, 0);
    merged.set(g2, g1.byteLength);
    const gunzipConcatenated = new TextDecoder().decode(Bun.gunzipSync(merged));

    // Parsed cookie values are not percent-encoded a second time.
    const cookieSerialized = Bun.Cookie.parse('a=b%20c').toString();

    // Bun.Archive.write with a .zip path writes an actual zip.
    const zipPath = join(dir, 'bundle.zip');
    await Bun.Archive.write(zipPath, { 'a.txt': 'hi' });
    const zipHeader = new Uint8Array(await Bun.file(zipPath).bytes()).slice(0, 4);
    const archiveWriteIsZip =
      zipHeader[0] === 0x50 &&
      zipHeader[1] === 0x4b &&
      zipHeader[2] === 0x03 &&
      zipHeader[3] === 0x04;

    // Proxy strips decompressed Content-Encoding and streamed responses omit Content-Length.
    const proxyRes = await fetch('http://127.0.0.1:' + String(proxy.port) + '/proxy');
    const proxyContentEncoding = proxyRes.headers.get('content-encoding');
    const proxyBody = await proxyRes.text();
    const streamRes = await fetch('http://127.0.0.1:' + String(proxy.port) + '/stream');
    const streamContentLength = streamRes.headers.get('content-length');
    const streamBody = await streamRes.text();

    // A ':' in the middle of a route segment is literal; only :id is a parameter.
    const routeRes = await fetch('http://127.0.0.1:' + String(routed.port) + '/files:batchGet/42');
    const midSegmentParams = (await routeRes.json()) as Record<string, string>;
    const unknown = await fetch('http://127.0.0.1:' + String(routed.port) + '/x', {
      method: 'FOO',
    });

    return {
      shellExport,
      fdAfterEmptyWrite,
      gunzipConcatenated,
      cookieSerialized,
      archiveWriteIsZip,
      proxyContentEncoding,
      proxyBody,
      streamContentLength,
      streamBody,
      midSegmentParams,
      unknownMethodStatus: unknown.status,
    };
  } finally {
    await routed.stop(true);
    await proxy.stop(true);
    await upstream.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}

export function printCompatShowcase(result: CompatShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Compatibility Showcase ===\n');
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  printCompatShowcase(await runCompatShowcase());
}
