export interface ChunkWritable {
  write(chunk: Uint8Array): unknown;
  end?(): unknown;
}

/**
 * Streams a Web `Response` body into any Node-style writable target (such as `node:http`'s
 * `ServerResponse`) using Bun 1.5 native `for await (const chunk of response.body)` iteration.
 * Returns total bytes written.
 */
export async function streamResponseToWritable(
  response: Response,
  target: ChunkWritable,
  options: { end?: boolean } = {},
): Promise<number> {
  let bytesWritten = 0;
  if (response.body) {
    for await (const raw of response.body) {
      const chunk = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBufferLike);
      target.write(chunk);
      bytesWritten += chunk.byteLength;
    }
  }
  if (options.end && typeof target.end === 'function') {
    target.end();
  }
  return bytesWritten;
}
