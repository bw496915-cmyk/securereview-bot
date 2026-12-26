import { describe, expect, test } from 'bun:test';

import {
  array,
  assertAsyncProperty,
  assertCommands,
  assertProperty,
  boolean,
  constant,
  constantFrom,
  createRng,
  filter,
  float,
  integer,
  jsonValue,
  map,
  type ModelCommand,
  oneof,
  option,
  record,
  string,
  stringFromAlphabet,
  tuple,
  uint8Array,
  uniqueArray,
} from './prop-test.ts';

describe('prop-test zero-dependency helper', () => {
  test('createRng is deterministic per seed, diverges across seeds, and validates int bounds', () => {
    const a = createRng(0x1234_5678);
    const b = createRng(0x1234_5678);
    const c = createRng(0x8765_4321);

    const seqA = Array.from({ length: 12 }, () => a.nextUint32());
    const seqB = Array.from({ length: 12 }, () => b.nextUint32());
    const seqC = Array.from({ length: 12 }, () => c.nextUint32());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);

    const zeroA = createRng(0);
    const zeroB = createRng(0);
    expect(zeroA.nextUint32()).toBe(zeroB.nextUint32());

    const rng = createRng(42);
    for (let i = 0; i < 50; i += 1) {
      const value = rng.int(-3, 7);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(-3);
      expect(value).toBeLessThanOrEqual(7);
    }
    expect(rng.int(5, 5)).toBe(5);
    expect(() => rng.int(5, 4)).toThrow(RangeError);
    expect(() => rng.int(1.5, 4)).toThrow(RangeError);
    expect(() => rng.int(1, 4.5)).toThrow(RangeError);
    expect(rng.nextFloat()).toBeGreaterThanOrEqual(0);
    expect(rng.nextFloat()).toBeLessThan(1);
    const forked = rng.fork();
    expect(typeof forked.bool()).toBe('boolean');
  });

  test('combinators honor bounds, shapes, and safe JSON value invariants', () => {
    const rng = createRng(0xabc123);
    const alphabet = 'abc123_ ';
    const fromAlpha = stringFromAlphabet(alphabet, { minLength: 2, maxLength: 10 });
    const bytesArb = uint8Array({ minLength: 0, maxLength: 32 });
    const combined = tuple(
      constant('ok'),
      constantFrom('x', 'y', 'z'),
      boolean(),
      integer({ min: 0, max: 5 }),
      map(integer({ min: 1, max: 3 }), (n) => n * 10),
      oneof(constant('left'), constant('right')),
      record({ flag: boolean(), items: array(integer({ min: 0, max: 9 }), { maxLength: 3 }) }),
    );
    const jsonArb = jsonValue(3);
    const strArb = string({ maxLength: 24 });

    for (let i = 0; i < 100; i += 1) {
      const s = fromAlpha.generate(rng);
      expect(s.length).toBeGreaterThanOrEqual(2);
      expect(s.length).toBeLessThanOrEqual(10);
      expect(/^[abc123_ ]+$/.test(s)).toBe(true);

      const bytes = bytesArb.generate(rng);
      expect(bytes).toBeInstanceOf(Uint8Array);
      expect(bytes.byteLength).toBeLessThanOrEqual(32);

      const rawStr = strArb.generate(rng);
      expect(rawStr.length).toBeLessThanOrEqual(24);

      const [tag, choice, boolVal, small, scaled, side, rec] = combined.generate(rng);
      expect(tag).toBe('ok');
      expect(['x', 'y', 'z']).toContain(choice);
      expect(typeof boolVal).toBe('boolean');
      expect(small).toBeGreaterThanOrEqual(0);
      expect(small).toBeLessThanOrEqual(5);
      expect([10, 20, 30]).toContain(scaled);
      expect(['left', 'right']).toContain(side);
      expect(typeof rec.flag).toBe('boolean');
      expect(rec.items.length).toBeLessThanOrEqual(3);

      const val = jsonArb.generate(rng);
      expect(Object.is(val, -0)).toBe(false);
      const serialized = JSON.stringify(val);
      expect(typeof serialized).toBe('string');
      expect(JSON.parse(serialized) as unknown).toEqual(val);
    }

    expect(() => stringFromAlphabet('')).toThrow(RangeError);
    expect(() => integer({ min: 10, max: 5 })).toThrow(RangeError);
    expect(() => float({ min: Number.NaN, max: 1 })).toThrow(RangeError);
    expect(() => option(integer(), { freq: 0 })).toThrow(RangeError);
  });

  test('float, option, filter, and uniqueArray satisfy invariants on generation and shrinking', () => {
    const rng = createRng(0x4242);
    const fltArb = float({ min: -5, max: 5 });
    for (let i = 0; i < 60; i += 1) {
      const f = fltArb.generate(rng);
      expect(Number.isFinite(f)).toBe(true);
      expect(Object.is(f, -0)).toBe(false);
      expect(f).toBeGreaterThanOrEqual(-5);
      expect(f).toBeLessThanOrEqual(5);
    }
    expect([...(fltArb.shrink?.(3.75) ?? [])]).toContain(0);

    const optArb = option(integer({ min: 1, max: 20 }), { nil: null, freq: 2 });
    const seenNull = { yes: false, no: false };
    for (let i = 0; i < 40; i += 1) {
      const v = optArb.generate(rng);
      if (v === null) seenNull.yes = true;
      else seenNull.no = true;
    }
    expect(seenNull).toEqual({ yes: true, no: true });
    expect([...(optArb.shrink?.(10) ?? [])][0]).toBeNull();

    const evenArb = filter(integer({ min: 0, max: 100 }), (n) => n % 2 === 0);
    for (let i = 0; i < 40; i += 1) {
      expect(evenArb.generate(rng) % 2).toBe(0);
    }
    for (const shrunk of evenArb.shrink?.(44) ?? []) {
      expect(shrunk % 2).toBe(0);
    }
    expect(() => filter(constant(1), (n) => n === 2, 10).generate(rng)).toThrow(
      'could not satisfy predicate',
    );

    const uniqArb = uniqueArray(integer({ min: 0, max: 20 }), { minLength: 2, maxLength: 5 });
    for (let i = 0; i < 40; i += 1) {
      const items = uniqArb.generate(rng);
      expect(items.length).toBeGreaterThanOrEqual(2);
      expect(items.length).toBeLessThanOrEqual(5);
      expect(new Set(items).size).toBe(items.length);
    }
    for (const shrunk of uniqArb.shrink?.([5, 10, 15]) ?? []) {
      expect(new Set(shrunk).size).toBe(shrunk.length);
    }
    expect(() => uniqueArray(constant(1), { minLength: 2, maxLength: 3 }).generate(rng)).toThrow(
      'could not generate 2 unique items',
    );
  });

  test('assertProperty passes valid invariants and shrinks failing inputs to minimal counterexamples', () => {
    assertProperty(
      [integer({ min: -50, max: 50 }), integer({ min: -50, max: 50 })],
      (a, b) => {
        expect(a + b).toBe(b + a);
      },
      { numRuns: 40, seed: 0x2026 },
    );

    let intErr: Error | null = null;
    try {
      assertProperty(
        [integer({ min: 0, max: 100 }), uint8Array({ maxLength: 8 })],
        (n, _bytes) => {
          if (n > 80) throw new Error('boom');
        },
        { numRuns: 100, seed: 0xbeef },
      );
    } catch (error) {
      intErr = error as Error;
    }
    expect(intErr).toBeInstanceOf(Error);
    expect(intErr?.message).toContain('seed=0xbeef');
    expect(intErr?.message).toContain('run=');
    expect(intErr?.message).toContain('shrunk=');
    expect(intErr?.message).toContain('boom');
    expect(intErr?.message).toContain('Inputs: [81, Uint8Array(0)]');

    let strErr: Error | null = null;
    try {
      assertProperty(
        [string({ maxLength: 20 })],
        (s) => {
          if (s.length >= 3) throw new Error('too long');
        },
        { numRuns: 50, seed: 0x777 },
      );
    } catch (error) {
      strErr = error as Error;
    }
    expect(strErr?.message).toContain('Inputs: ["aaa"]');

    let recErr: Error | null = null;
    try {
      assertProperty(
        [
          tuple(
            record({
              count: integer({ min: 0, max: 50 }),
              list: array(integer({ min: 0, max: 10 })),
            }),
            jsonValue(2),
          ),
        ],
        ([rec]) => {
          if (rec.count >= 10) throw new Error('overflow');
        },
        { numRuns: 100, seed: 0x999 },
      );
    } catch (error) {
      recErr = error as Error;
    }
    expect(recErr?.message).toContain('[{"count":10,"list":[]},null]');
  });

  test('assertAsyncProperty passes valid async checks and shrinks failing async counterexamples', async () => {
    await assertAsyncProperty(
      [integer({ min: 0, max: 20 })],
      async (n) => {
        await Promise.resolve();
        expect(n).toBeGreaterThanOrEqual(0);
      },
      { numRuns: 20, seed: 0x55 },
    );

    let caught: Error | null = null;
    try {
      await assertAsyncProperty(
        [integer({ min: 0, max: 100 })],
        async (n) => {
          await Promise.resolve();
          if (n >= 25) throw new Error('async fail');
        },
        { numRuns: 50, seed: 0xabc },
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toContain('async fail');
    expect(caught?.message).toContain('Inputs: [25]');
  });

  test('assertCommands respects check preconditions and shrinks failing sequences', () => {
    type Model = { count: number };
    type Real = { count: number };

    const incArb = constant<ModelCommand<Model, Real>>({
      check: (model) => model.count < 5,
      run(model, real) {
        model.count += 1;
        real.count += 1;
        if (real.count >= 2) {
          throw new Error('limit reached');
        }
      },
      toString: () => 'inc',
    });

    const noopArb = constant<ModelCommand<Model, Real>>({
      check: () => true,
      run() {
        // intentional no-op to exercise shrinking
      },
      toString: () => 'noop',
    });

    let caught: Error | null = null;
    try {
      assertCommands([incArb, noopArb], () => ({ model: { count: 0 }, real: { count: 0 } }), {
        numRuns: 50,
        seed: 0x1337,
        maxCommands: 12,
      });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toContain('seed=0x1337');
    expect(caught?.message).toContain('limit reached');
    expect(caught?.message).toContain('Commands: [inc -> inc]');
  });
});
