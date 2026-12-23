export interface ChunkWritable {
  write(chunk: Uint8Array): unknown;
  end?(): unknown;
  once?(event: 'drain' | 'close' | 'error', listener: (err?: unknown) => void): unknown;
  off?(event: 'drain' | 'close' | 'error', listener: (err?: unknown) => void): unknown;
  removeListener?(event: 'drain' | 'close' | 'error', listener: (err?: unknown) => void): unknown;
}

export interface StreamResponseOptions {
  end?: boolean;
  signal?: AbortSignal;
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Stream aborted');
}

function waitForDrain(target: ChunkWritable, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    let settled = false;
    const detach = (event: 'drain' | 'close' | 'error', fn: (err?: unknown) => void) => {
      if (typeof target.off === 'function') target.off(event, fn);
      else if (typeof target.removeListener === 'function') target.removeListener(event, fn);
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      detach('drain', onDrain);
      detach('close', onClose);
      detach('error', onError);
    };
    const onDrain = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Writable closed before drain'));
    };
    const onError = (err?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        err instanceof Error
          ? err
          : new Error(typeof err === 'string' ? err : 'Writable stream error'),
      );
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal ? abortError(signal) : new Error('Stream aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    target.once?.('drain', onDrain);
    target.once?.('close', onClose);
    target.once?.('error', onError);
  });
}

/**
 * Streams a Web `Response` body into any Node-style writable target (such as `node:http`'s
 * `ServerResponse`) using Bun 1.5 native `for await (const chunk of response.body)` iteration.
 * Honors `write() === false` backpressure with full listener cleanup on `drain`/`close`/`error`/`abort`,
 * and cancels the upstream `ReadableStream` on abort or socket failure. Returns total bytes written.
 */
export async function streamResponseToWritable(
  response: Response,
  target: ChunkWritable,
  options: StreamResponseOptions = {},
): Promise<number> {
  if (options.signal?.aborted) {
    await response.body?.cancel(options.signal.reason).catch(() => undefined);
    throw abortError(options.signal);
  }
  let bytesWritten = 0;
  if (response.body) {
    for await (const raw of response.body) {
      if (options.signal?.aborted) {
        throw abortError(options.signal);
      }
      const chunk = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBufferLike);
      const ok = target.write(chunk);
      bytesWritten += chunk.byteLength;
      if (ok === false && typeof target.once === 'function') {
        await waitForDrain(target, options.signal);
      }
    }
  }
  if (options.end && typeof target.end === 'function') {
    target.end();
  }
  return bytesWritten;
}

/**
 * Convenience wrapper for streaming an HTML string via `new Response(html).body`
 * into a writable target with backpressure and optional abort support.
 */
export function streamHtmlToWritable(
  html: string,
  target: ChunkWritable,
  options: StreamResponseOptions = {},
): Promise<number> {
  return streamResponseToWritable(
    new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    target,
    options,
  );
}
