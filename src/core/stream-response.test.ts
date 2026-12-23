import { describe, expect, test } from 'bun:test';

import { streamHtmlToWritable, streamResponseToWritable } from './stream-response.ts';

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

  test('waits for drain backpressure when write() returns false and supports streamHtmlToWritable', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('first-'));
        controller.enqueue(encoder.encode('second'));
        controller.close();
      },
    });
    const out: string[] = [];
    let drainWaits = 0;
    const total = await streamResponseToWritable(new Response(stream), {
      write(chunk) {
        out.push(Buffer.from(chunk).toString('utf8'));
        return out.length === 1 ? false : true;
      },
      once(event, listener) {
        if (event === 'drain') {
          drainWaits += 1;
          queueMicrotask(listener);
        }
      },
    });
    expect(drainWaits).toBe(1);
    expect(out.join('')).toBe('first-second');
    expect(total).toBe(12);

    const htmlChunks: Uint8Array[] = [];
    const htmlBytes = await streamHtmlToWritable('<h1>hi</h1>', {
      write(chunk) {
        htmlChunks.push(chunk);
      },
    });
    expect(Buffer.concat(htmlChunks).toString('utf8')).toBe('<h1>hi</h1>');
    expect(htmlBytes).toBe(11);
  });

  test('aborts cleanly when AbortSignal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(
      streamHtmlToWritable('<p>never</p>', { write: () => true }, { signal: controller.signal }),
    ).rejects.toThrow('cancelled');
  });
});
