/**
 * Bun v1.5.0 feature showcase.
 *
 * Run with: bun run showcase:bun15
 * Exercises the release-note APIs end-to-end with in-memory fixtures.
 */
import dc from 'node:diagnostics_channel';
import { Database } from 'bun:sqlite';

export interface ShowcaseResult {
  allKeyed: { user: { id: number; name: string }; roles: string[] };
  allSettledKeyed: { ok: string; err: string };
  patchedText: string;
  words: string;
  zipBytes: number;
  extractedText: string;
  traceId: string;
  tracePath: string;
  routes: {
    staticHealth: string;
    precedence: string;
    param: string;
    wildcard: string;
    fallbackStatus: number;
  };
  sqlAnswer: number;
  extglobMatchesIndex: boolean;
  extglobSkipsTest: boolean;
  rangeMatches2: boolean;
  rangeSkips4: boolean;
  structuredCloneNsPerOp: number;
}

export async function runShowcase(): Promise<ShowcaseResult> {
  // 1. Keyed promise combinators
  const allKeyed = await Promise.allKeyed({
    user: Promise.resolve({ id: 1, name: 'Ada' }),
    roles: Promise.resolve(['admin', 'reviewer']),
  });
  const settled = await Promise.allSettledKeyed({
    ok: Promise.resolve('ok'),
    err: Promise.reject(new Error('expected rejection')),
  });
  const allSettledKeyed = {
    ok: settled.ok.status,
    err: settled.err.status,
  };

  // 2. Bun.diff create/apply and word-level formatting
  const patch = Bun.diff.createPatch('a\nb\n', 'a\nc\n');
  const patchedText = Bun.diff.applyPatch('a\nb\n', patch);
  const words = Bun.diff
    .words('the quick fox', 'the slow fox')
    .map((change) =>
      change.added ? '+' + change.value : change.removed ? '-' + change.value : change.value,
    )
    .join('');

  // 3. Bun.Archive zip round-trip
  const zipArchive = new Bun.Archive({ 'hello.txt': 'Hello from Bun 1.5 zip!' }, { format: 'zip' });
  const zipBytes = (await zipArchive.bytes()).byteLength;
  const extractedFiles = await new Bun.Archive(await zipArchive.bytes()).files();
  const extractedText = (await extractedFiles.get('hello.txt')?.text()) ?? '';

  // 4. Bun.FetchSession + node:diagnostics_channel undici trace header injection
  const traceId = 'bun-1.5-trace';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      return Response.json({
        traceId: req.headers.get('x-trace-id') ?? '',
        path: new URL(req.url).pathname,
      });
    },
  });
  const session = new Bun.FetchSession();
  const listener = (message: unknown) => {
    const request = (message as { request?: { addHeader?: (name: string, value: string) => void } })
      .request;
    request?.addHeader?.('x-trace-id', traceId);
  };
  const trace = await (async () => {
    try {
      dc.subscribe('undici:request:create', listener);
      const response = await session.fetch('http://127.0.0.1:' + String(server.port) + '/health');
      const body = (await response.json()) as { traceId: string; path: string };
      return { traceId: body.traceId, path: body.path };
    } finally {
      dc.unsubscribe('undici:request:create', listener);
      await server.stop(true);
    }
  })();

  // 4b. Bun.serve native routes: static response, param decode, precedence & wildcard fallback
  const routeServer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    routes: {
      '/health': new Response('OK'),
      '/users/me': new Response('me'),
      '/users/:id': (req) => Response.json({ id: req.params.id }),
      '/files/*': (req) =>
        Response.json({ wildcard: new URL(req.url).pathname.slice('/files/'.length) }),
    },
    fetch() {
      return new Response('unmatched', { status: 404 });
    },
  });
  const routeBase = 'http://127.0.0.1:' + String(routeServer.port);
  const routes = await (async () => {
    try {
      const [health, precedence, param, wildcard, fallback] = await Promise.all([
        fetch(routeBase + '/health').then((r) => r.text()),
        fetch(routeBase + '/users/me').then((r) => r.text()),
        fetch(routeBase + '/users/Ada%20Lovelace').then((r) => r.json()) as Promise<{ id: string }>,
        fetch(routeBase + '/files/a/b.txt').then((r) => r.json()) as Promise<{ wildcard: string }>,
        fetch(routeBase + '/unmatched-route'),
      ]);
      return {
        staticHealth: health,
        precedence,
        param: param.id,
        wildcard: wildcard.wildcard,
        fallbackStatus: fallback.status,
      };
    } finally {
      await routeServer.stop(true);
    }
  })();

  // 5. bun:sqlite user-defined SQL function
  const sqlAnswer = (() => {
    const db = new Database(':memory:');
    try {
      db.function('answer', () => 42);
      const row = db.query('SELECT answer() AS answer').get() as { answer: number } | null;
      return row?.answer ?? 0;
    } finally {
      db.close();
    }
  })();

  // 6. Bun.Glob extglob and brace-range support
  const extglob = new Bun.Glob('**/!(*.test).ts');
  const range = new Bun.Glob('file-{1..3}.json');
  const extglobMatchesIndex = extglob.match('src/index.ts');
  const extglobSkipsTest = extglob.match('src/index.test.ts');
  const rangeMatches2 = range.match('file-2.json');
  const rangeSkips4 = range.match('file-4.json');

  // 7. structuredClone benchmark (10k runs after warmup)
  const sample = {
    id: 1,
    nested: { names: ['Ada', 'Grace'], flags: { active: true }, values: [1, 2, 3, 4] },
  };
  for (let i = 0; i < 100; i++) structuredClone(sample);
  const runs = 10_000;
  const started = performance.now();
  for (let i = 0; i < runs; i++) structuredClone(sample);
  const structuredCloneNsPerOp = ((performance.now() - started) * 1_000_000) / runs;

  return {
    allKeyed,
    allSettledKeyed,
    patchedText,
    words,
    zipBytes,
    extractedText,
    traceId: trace.traceId,
    tracePath: trace.path,
    routes,
    sqlAnswer,
    extglobMatchesIndex,
    extglobSkipsTest,
    rangeMatches2,
    rangeSkips4,
    structuredCloneNsPerOp,
  };
}

export function printShowcase(result: ShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Feature Showcase ===\n');
  console.log('1. Promise.allKeyed:', result.allKeyed);
  console.log('   Promise.allSettledKeyed:', result.allSettledKeyed);
  console.log('');
  console.log('2. Bun.diff.applyPatch:', JSON.stringify(result.patchedText));
  console.log('   Bun.diff.words:', result.words);
  console.log('');
  console.log('3. Bun.Archive (zip):', {
    zipBytes: result.zipBytes,
    extractedText: result.extractedText,
  });
  console.log('');
  console.log('4. Bun.FetchSession + diagnostics_channel:', {
    traceId: result.traceId,
    path: result.tracePath,
  });
  console.log('');
  console.log('5. bun:sqlite db.function():', { answer: result.sqlAnswer });
  console.log('');
  console.log('6. Bun.Glob:', {
    extglobMatchesIndex: result.extglobMatchesIndex,
    extglobSkipsTest: result.extglobSkipsTest,
    rangeMatches2: result.rangeMatches2,
    rangeSkips4: result.rangeSkips4,
  });
  console.log('');
  console.log(
    '7. structuredClone() avg (10k runs): ' + Math.round(result.structuredCloneNsPerOp) + ' ns/op',
  );
}

if (import.meta.main) {
  printShowcase(await runShowcase());
}
