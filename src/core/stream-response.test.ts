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
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        canceled = true;
      },
    });
    await expect(
      streamResponseToWritable(
        new Response(stream),
        { write: () => true },
        { signal: controller.signal },
      ),
    ).rejects.toThrow('cancelled');
    expect(canceled).toBe(true);
  });

  test('cleans up listeners and rejects on mid-drain abort, close, or error', async () => {
    const makeTarget = (
      onBackpressure: (emit: (event: 'drain' | 'close' | 'error', err?: unknown) => void) => void,
    ) => {
      const listeners = new Map<string, Set<(err?: unknown) => void>>();
      const emit = (event: 'drain' | 'close' | 'error', err?: unknown) => {
        const set = listeners.get(event);
        if (!set) return;
        for (const fn of Array.from(set)) {
          set.delete(fn);
          fn(err);
        }
      };
      return {
        listeners,
        emit,
        write() {
          queueMicrotask(() => onBackpressure(emit));
          return false;
        },
        once(event: 'drain' | 'close' | 'error', fn: (err?: unknown) => void) {
          let set = listeners.get(event);
          if (!set) {
            set = new Set();
            listeners.set(event, set);
          }
          set.add(fn);
        },
        off(event: 'drain' | 'close' | 'error', fn: (err?: unknown) => void) {
          listeners.get(event)?.delete(fn);
        },
      };
    };

    const makeStream = (onCancel: () => void) =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('chunk-1'));
          c.enqueue(new TextEncoder().encode('chunk-2'));
          c.close();
        },
        cancel: onCancel,
      });

    // Mid-drain abort cleans up all socket listeners and cancels upstream stream
    let abortedCancel = false;
    const ac = new AbortController();
    const tAbort = makeTarget(() => ac.abort(new Error('mid-drain-abort')));
    await expect(
      streamResponseToWritable(new Response(makeStream(() => (abortedCancel = true))), tAbort, {
        signal: ac.signal,
      }),
    ).rejects.toThrow('mid-drain-abort');
    expect(abortedCancel).toBe(true);
    expect([...tAbort.listeners.values()].every((s) => s.size === 0)).toBe(true);

    // Writable close before drain rejects instead of hanging
    const tClose = makeTarget((emit) => emit('close'));
    await expect(
      streamResponseToWritable(new Response(makeStream(() => undefined)), tClose),
    ).rejects.toThrow('Writable closed before drain');
    expect([...tClose.listeners.values()].every((s) => s.size === 0)).toBe(true);

    // Writable error before drain propagates error and cleans up listeners
    const tErr = makeTarget((emit) => emit('error', new Error('EPIPE')));
    await expect(
      streamResponseToWritable(new Response(makeStream(() => undefined)), tErr),
    ).rejects.toThrow('EPIPE');
    expect([...tErr.listeners.values()].every((s) => s.size === 0)).toBe(true);
  });
});
