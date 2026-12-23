import { describe, expect, test } from 'bun:test';

import { streamResponseToWritable } from './stream-response.ts';

describe('streamResponseToWritable (Response.body async iteration)', () => {
  test('streams multi-chunk HTML response body via for-await and calls end() when requested', async () => {
    const encoder = new TextEncoder();
    const parts = ['<!doctype html><html>', '<body>hello ', 'stream</body></html>'];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const p of parts) controller.enqueue(encoder.encode(p));
        controller.close();
      },
    });
    const chunks: Uint8Array[] = [];
    let ended = false;
    const total = await streamResponseToWritable(
      new Response(stream),
      {
        write(chunk) {
          chunks.push(chunk);
        },
        end() {
          ended = true;
        },
      },
      { end: true },
    );
    expect(ended).toBe(true);
    expect(chunks.length).toBe(parts.length);
    const joined = Buffer.concat(chunks).toString('utf8');
    expect(joined).toBe(parts.join(''));
    expect(total).toBe(Buffer.byteLength(parts.join(''), 'utf8'));
  });

  test('handles null/empty body cleanly without throwing', async () => {
    const chunks: Uint8Array[] = [];
    const total = await streamResponseToWritable(new Response(null, { status: 204 }), {
      write(chunk) {
        chunks.push(chunk);
      },
    });
    expect(total).toBe(0);
    expect(chunks).toEqual([]);
  });
});
