export interface ChunkWritable {
  write(chunk: Uint8Array): unknown;
  end?(): unknown;
  once?(event: 'drain', listener: () => void): unknown;
}

export interface StreamResponseOptions {
  end?: boolean;
  signal?: AbortSignal;
}

function waitForDrain(target: ChunkWritable, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Stream aborted'));
      return;
    }
    const onDrain = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Stream aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    target.once?.('drain', onDrain);
  });
}

/**
 * Streams a Web `Response` body into any Node-style writable target (such as `node:http`'s
 * `ServerResponse`) using Bun 1.5 native `for await (const chunk of response.body)` iteration.
 * Honors `write() === false` backpressure when `target.once('drain', ...)` is available and
 * supports optional `AbortSignal` cancellation. Returns total bytes written.
 */
export async function streamResponseToWritable(
  response: Response,
  target: ChunkWritable,
  options: StreamResponseOptions = {},
): Promise<number> {
  let bytesWritten = 0;
  if (response.body) {
    for await (const raw of response.body) {
      if (options.signal?.aborted) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new Error('Stream aborted');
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
