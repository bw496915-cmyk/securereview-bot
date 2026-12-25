import { describe, expect, test } from 'bun:test';

import {
  array,
  assertCommands,
  assertProperty,
  boolean,
  constant,
  constantFrom,
  createRng,
  integer,
  jsonValue,
  map,
  type ModelCommand,
  oneof,
  record,
  string,
  stringFromAlphabet,
  tuple,
  uint8Array,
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
  });

  test('assertProperty passes valid invariants and reports seed + run on failure', () => {
    assertProperty(
      [integer({ min: -50, max: 50 }), integer({ min: -50, max: 50 })],
      (a, b) => {
        expect(a + b).toBe(b + a);
      },
      { numRuns: 40, seed: 0x2026 },
    );

    let caught: Error | null = null;
    try {
      assertProperty(
        [integer({ min: 0, max: 100 }), uint8Array({ maxLength: 8 })],
        (n, _bytes) => {
          if (n > 80) throw new Error('boom');
        },
        { numRuns: 100, seed: 0xbeef },
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toContain('seed=0xbeef');
    expect(caught?.message).toContain('run=');
    expect(caught?.message).toContain('boom');
    expect(caught?.message).toContain('Uint8Array(');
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
