/**
 * Zero-dependency seeded property-testing helper backed by xoshiro128** (seeded via splitmix32)
 * with boundary biasing, value shrinking, async property support, and stateful command shrinking.
 */

export interface SeededRng {
  nextUint32(): number;
  nextFloat(): number;
  int(min: number, max: number): number;
  bool(): boolean;
  pick<T>(values: readonly [T, ...T[]]): T;
  fork(): SeededRng;
}

export interface Arbitrary<T> {
  generate(rng: SeededRng): T;
  shrink?(value: T): Iterable<T>;
}

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface PropertyOptions {
  numRuns?: number;
  seed?: number;
  maxShrinks?: number;
}

export interface ModelCommand<Model, Real> {
  check(model: Readonly<Model>): boolean;
  run(model: Model, real: Real): void;
  toString(): string;
}

export interface CommandPropertyOptions extends PropertyOptions {
  maxCommands?: number;
}

const DEFAULT_SEED = 0x5eed_cafe;
const DEFAULT_NUM_RUNS = 100;
const DEFAULT_MAX_COMMANDS = 30;
const DEFAULT_MAX_SHRINKS = 200;

const SAFE_OBJECT_KEYS: readonly [string, ...string[]] = [
  'a',
  'b',
  'c',
  'k',
  'key',
  'value',
  'flag',
  'list',
  'nested',
  'id',
  'name',
  'a/b',
  'x~y',
  'empty',
];

const ASCII_PRINTABLE =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-./~!:;?,@#%^&*()[]{}=+<>"\'\\|`';

const EXTRA_CHARS: readonly string[] = [
  '\n',
  '\t',
  '\0',
  '\u001b',
  '\u00e9',
  '\u00f1',
  '\u03b1',
  '\u2022',
  '\u2603',
  '\u4e2d',
];

const DELIMITER_STRINGS: readonly [string, ...string[]] = ['.', 'a..b', 'a/b~c', '/', '~', ' '];

const ARCHIVE_HEADERS: readonly (readonly [number, number])[] = [
  [0x78, 0x9c],
  [0x78, 0x01],
  [0x1f, 0x8b],
];

function rotl32(value: number, shift: number): number {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function nextSplitMix32(state: { value: number }): number {
  state.value = (state.value + 0x9e37_79b9) >>> 0;
  let z = state.value;
  z = Math.imul(z ^ (z >>> 16), 0x85eb_ca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2_ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function createRng(seed: number): SeededRng {
  const sm = { value: seed >>> 0 };
  let s0 = nextSplitMix32(sm);
  let s1 = nextSplitMix32(sm);
  let s2 = nextSplitMix32(sm);
  let s3 = nextSplitMix32(sm);
  if (s0 === 0 && s1 === 0 && s2 === 0 && s3 === 0) {
    s0 = 0x9e37_79b9;
  }

  const nextUint32 = (): number => {
    const result = Math.imul(rotl32(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl32(s3, 11);
    return result;
  };

  const nextFloat = (): number => nextUint32() / 0x1_0000_0000;

  const int = (min: number, max: number): number => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
      throw new RangeError(`Invalid integer range [${String(min)}, ${String(max)}]`);
    }
    const span = max - min + 1;
    if (span === 1) return min;
    if (span === 0x1_0000_0000) return min + nextUint32();
    if (span < 0x1_0000_0000) {
      const limit = Math.floor(0x1_0000_0000 / span) * span;
      let r = nextUint32();
      while (r >= limit) {
        r = nextUint32();
      }
      return min + (r % span);
    }
    return min + Math.floor(nextFloat() * span);
  };

  const bool = (): boolean => (nextUint32() & 1) === 1;

  const pick = <T>(values: readonly [T, ...T[]]): T => {
    const idx = int(0, values.length - 1);
    return values[idx] as T;
  };

  const fork = (): SeededRng => createRng(nextUint32());

  return { nextUint32, nextFloat, int, bool, pick, fork };
}

function shouldBiasBoundary(rng: SeededRng): boolean {
  return rng.int(0, 99) < 15;
}

function* shrinkIntegerToward(value: number, target: number): Iterable<number> {
  if (value === target) return;
  yield target;
  let current = value;
  const seen = new Set<number>([value, target]);
  while (current !== target) {
    const diff = current - target;
    const half = diff > 0 ? Math.trunc(diff / 2) : Math.trunc(diff / 2);
    const candidate = normalizeZero(target + half);
    if (seen.has(candidate)) break;
    seen.add(candidate);
    yield candidate;
    current = candidate;
  }
  const step = value > target ? value - 1 : value + 1;
  if (!seen.has(step)) yield normalizeZero(step);
}

function* shrinkFloatToward(value: number, target: number): Iterable<number> {
  if (value === target) return;
  const seen = new Set<number>([value]);
  const emit = (candidate: number): number | null => {
    const clean = normalizeZero(candidate);
    if (!Number.isFinite(clean) || seen.has(clean)) return null;
    seen.add(clean);
    return clean;
  };

  const t = emit(target);
  if (t !== null) yield t;

  const truncated = emit(Math.trunc(value));
  if (truncated !== null) yield truncated;

  let current = value;
  for (let i = 0; i < 16; i += 1) {
    const mid = (current + target) / 2;
    const rounded = Math.round(mid * 100) / 100;
    const next = emit(rounded);
    if (next === null) break;
    yield next;
    current = next;
  }
}

function* shrinkSequenceIndices(len: number, minLen: number): Iterable<[number, number]> {
  if (len <= minLen) return;
  for (let chunk = Math.floor((len - minLen) / 2); chunk >= 1; chunk = Math.floor(chunk / 2)) {
    for (let start = 0; start + chunk <= len; start += chunk) {
      if (len - chunk >= minLen) {
        yield [start, start + chunk];
      }
    }
  }
  if (len - 1 >= minLen) {
    for (let i = 0; i < len; i += 1) {
      yield [i, i + 1];
    }
  }
}

function* shrinkStringValue(
  value: string,
  minLength: number,
  minimalChar: string,
): Iterable<string> {
  const seen = new Set<string>([value]);
  if (minLength === 0 && value.length > 0) {
    seen.add('');
    yield '';
  }
  for (const [start, end] of shrinkSequenceIndices(value.length, minLength)) {
    const candidate = value.slice(0, start) + value.slice(end);
    if (!seen.has(candidate)) {
      seen.add(candidate);
      yield candidate;
    }
  }
  if (minimalChar.length === 1) {
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] !== minimalChar) {
        const candidate = value.slice(0, i) + minimalChar + value.slice(i + 1);
        if (!seen.has(candidate)) {
          seen.add(candidate);
          yield candidate;
        }
      }
    }
  }
}

export function constant<T>(value: T): Arbitrary<T> {
  return { generate: () => value };
}

export function constantFrom<T>(...values: readonly [T, ...T[]]): Arbitrary<T> {
  return {
    generate: (rng) => rng.pick(values),
    *shrink(value) {
      const first = values[0];
      if (!Object.is(value, first)) {
        yield first;
      }
    },
  };
}

export function boolean(): Arbitrary<boolean> {
  return {
    generate: (rng) => rng.bool(),
    *shrink(value) {
      if (value) yield false;
    },
  };
}

export function integer(bounds: { min?: number; max?: number } = {}): Arbitrary<number> {
  const min = bounds.min ?? -0x8000_0000;
  const max = bounds.max ?? 0x7fff_ffff;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
    throw new RangeError(`Invalid integer bounds [${String(min)}, ${String(max)}]`);
  }
  const target = min <= 0 && max >= 0 ? 0 : min > 0 ? min : max;
  const boundaryCandidates = [min, max, 0, -1, 1].filter((n) => n >= min && n <= max);
  const boundaries = Array.from(new Set(boundaryCandidates)) as [number, ...number[]];

  return {
    generate: (rng) => (shouldBiasBoundary(rng) ? rng.pick(boundaries) : rng.int(min, max)),
    shrink: (value) => shrinkIntegerToward(value, target),
  };
}

export function float(bounds: { min?: number; max?: number } = {}): Arbitrary<number> {
  const min = bounds.min ?? -10_000;
  const max = bounds.max ?? 10_000;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    throw new RangeError(`Invalid float bounds [${String(min)}, ${String(max)}]`);
  }
  const target = min <= 0 && max >= 0 ? 0 : min > 0 ? min : max;
  const boundaryCandidates = [min, max, 0, -1, 1, 0.5, -0.5]
    .filter((n) => n >= min && n <= max)
    .map((n) => normalizeZero(n));
  const boundaries = Array.from(new Set(boundaryCandidates)) as [number, ...number[]];

  return {
    generate(rng) {
      if (shouldBiasBoundary(rng)) return rng.pick(boundaries);
      const raw = min + rng.nextFloat() * (max - min);
      return normalizeZero(Math.min(max, Math.max(min, raw)));
    },
    *shrink(value) {
      for (const candidate of shrinkFloatToward(value, target)) {
        if (candidate >= min && candidate <= max) {
          yield candidate;
        }
      }
    },
  };
}

export function map<A, B>(arb: Arbitrary<A>, fn: (value: A) => B): Arbitrary<B> {
  return { generate: (rng) => fn(arb.generate(rng)) };
}

export function tuple<T extends readonly Arbitrary<unknown>[]>(
  ...arbs: T
): Arbitrary<{ [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never }> {
  type Out = { [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never };
  return {
    generate: (rng) => arbs.map((arb) => arb.generate(rng)) as Out,
    *shrink(value) {
      for (let i = 0; i < arbs.length; i += 1) {
        const arb = arbs[i];
        if (!arb?.shrink) continue;
        for (const candidate of arb.shrink(value[i])) {
          const next: unknown[] = [...value];
          next[i] = candidate;
          yield next as Out;
        }
      }
    },
  };
}

export function oneof<T>(...arbs: readonly [Arbitrary<T>, ...Arbitrary<T>[]]): Arbitrary<T> {
  return {
    generate: (rng) => rng.pick(arbs).generate(rng),
    *shrink(value) {
      for (const arb of arbs) {
        if (!arb.shrink) continue;
        for (const candidate of arb.shrink(value)) {
          yield candidate;
        }
      }
    },
  };
}

export function option<T, N = null>(
  arb: Arbitrary<T>,
  opts: { nil?: N; freq?: number } = {},
): Arbitrary<T | N> {
  const nilValue = (opts.nil !== undefined ? opts.nil : null) as N;
  const freq = opts.freq ?? 5;
  if (!Number.isInteger(freq) || freq < 1) {
    throw new RangeError(`Invalid option frequency ${String(freq)}`);
  }
  return {
    generate: (rng) => (rng.int(0, freq) === 0 ? nilValue : arb.generate(rng)),
    *shrink(value) {
      if (Object.is(value, nilValue)) return;
      yield nilValue;
      if (arb.shrink) {
        for (const candidate of arb.shrink(value as T)) {
          yield candidate;
        }
      }
    },
  };
}

export function filter<T>(
  arb: Arbitrary<T>,
  predicate: (value: T) => boolean,
  maxAttempts = 100,
): Arbitrary<T> {
  return {
    generate(rng) {
      for (let i = 0; i < maxAttempts; i += 1) {
        const candidate = arb.generate(rng);
        if (predicate(candidate)) return candidate;
      }
      throw new Error(`filter() could not satisfy predicate within ${maxAttempts} attempts`);
    },
    *shrink(value) {
      if (!arb.shrink) return;
      for (const candidate of arb.shrink(value)) {
        if (predicate(candidate)) yield candidate;
      }
    },
  };
}

export function record<T extends Record<string, Arbitrary<unknown>>>(
  shape: T,
): Arbitrary<{ [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never }> {
  type Out = { [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never };
  const entries = Object.entries(shape);
  return {
    generate: (rng) => {
      const out: Record<string, unknown> = {};
      for (const [key, arb] of entries) {
        out[key] = arb.generate(rng);
      }
      return out as Out;
    },
    *shrink(value) {
      for (const [key, arb] of entries) {
        if (!arb.shrink) continue;
        const current = (value as Record<string, unknown>)[key];
        for (const candidate of arb.shrink(current)) {
          yield { ...value, [key]: candidate };
        }
      }
    },
  };
}

export function array<T>(
  arb: Arbitrary<T>,
  opts: { minLength?: number; maxLength?: number } = {},
): Arbitrary<T[]> {
  const minLength = opts.minLength ?? 0;
  const maxLength = opts.maxLength ?? 10;
  return {
    generate: (rng) => {
      const len = shouldBiasBoundary(rng)
        ? rng.bool()
          ? minLength
          : maxLength
        : rng.int(minLength, maxLength);
      const out: T[] = [];
      for (let i = 0; i < len; i += 1) {
        out.push(arb.generate(rng));
      }
      return out;
    },
    *shrink(value) {
      if (minLength === 0 && value.length > 0) {
        yield [];
      }
      for (const [start, end] of shrinkSequenceIndices(value.length, minLength)) {
        yield [...value.slice(0, start), ...value.slice(end)];
      }
      if (arb.shrink) {
        for (let i = 0; i < value.length; i += 1) {
          for (const candidate of arb.shrink(value[i] as T)) {
            const next = [...value];
            next[i] = candidate;
            yield next;
          }
        }
      }
    },
  };
}

export function uniqueArray<T>(
  arb: Arbitrary<T>,
  opts: {
    minLength?: number;
    maxLength?: number;
    key?: (value: T) => unknown;
    maxAttempts?: number;
  } = {},
): Arbitrary<T[]> {
  const minLength = opts.minLength ?? 0;
  const maxLength = opts.maxLength ?? 10;
  const keyFn = opts.key ?? ((value: T) => value);
  const maxAttempts = opts.maxAttempts ?? 100;

  const isUnique = (items: readonly T[]): boolean => {
    const seen = new Set<unknown>();
    for (const item of items) {
      const k = keyFn(item);
      if (seen.has(k)) return false;
      seen.add(k);
    }
    return true;
  };

  return {
    generate(rng) {
      const targetLen = shouldBiasBoundary(rng)
        ? rng.bool()
          ? minLength
          : maxLength
        : rng.int(minLength, maxLength);
      const out: T[] = [];
      const seen = new Set<unknown>();
      let attempts = 0;
      while (out.length < targetLen && attempts < maxAttempts) {
        attempts += 1;
        const item = arb.generate(rng);
        const k = keyFn(item);
        if (!seen.has(k)) {
          seen.add(k);
          out.push(item);
        }
      }
      if (out.length < minLength) {
        throw new Error(
          `uniqueArray() could not generate ${minLength} unique items within ${maxAttempts} attempts`,
        );
      }
      return out;
    },
    *shrink(value) {
      if (minLength === 0 && value.length > 0) {
        yield [];
      }
      for (const [start, end] of shrinkSequenceIndices(value.length, minLength)) {
        yield [...value.slice(0, start), ...value.slice(end)];
      }
      if (arb.shrink) {
        for (let i = 0; i < value.length; i += 1) {
          for (const candidate of arb.shrink(value[i] as T)) {
            const next = [...value];
            next[i] = candidate;
            if (isUnique(next)) yield next;
          }
        }
      }
    },
  };
}

export function stringFromAlphabet(
  alphabet: string,
  opts: { minLength?: number; maxLength?: number } = {},
): Arbitrary<string> {
  if (alphabet.length === 0) {
    throw new RangeError('stringFromAlphabet requires a non-empty alphabet');
  }
  const minLength = opts.minLength ?? 0;
  const maxLength = opts.maxLength ?? 32;
  const minimalChar = alphabet[0] ?? '';
  return {
    generate: (rng) => {
      const len = shouldBiasBoundary(rng)
        ? rng.bool()
          ? minLength
          : Math.min(maxLength, Math.max(minLength, 1))
        : rng.int(minLength, maxLength);
      let out = '';
      for (let i = 0; i < len; i += 1) {
        const idx = rng.int(0, alphabet.length - 1);
        out += alphabet[idx] ?? '';
      }
      return out;
    },
    shrink: (value) => shrinkStringValue(value, minLength, minimalChar),
  };
}

export function string(opts: { minLength?: number; maxLength?: number } = {}): Arbitrary<string> {
  const minLength = opts.minLength ?? 0;
  const maxLength = opts.maxLength ?? 32;
  return {
    generate: (rng) => {
      if (shouldBiasBoundary(rng)) {
        const choice = rng.int(0, 2);
        if (choice === 0 && minLength === 0) return '';
        if (choice === 1 && maxLength >= 1 && minLength <= 1) {
          return ASCII_PRINTABLE[rng.int(0, ASCII_PRINTABLE.length - 1)] ?? 'a';
        }
        const delimiter = rng.pick(DELIMITER_STRINGS);
        if (delimiter.length >= minLength && delimiter.length <= maxLength) {
          return delimiter;
        }
      }
      const len = rng.int(minLength, maxLength);
      if (len === 0) return '';
      let out = '';
      for (let i = 0; i < len; i += 1) {
        const roll = rng.int(0, 9);
        if (roll < 7) {
          out += ASCII_PRINTABLE[rng.int(0, ASCII_PRINTABLE.length - 1)] ?? '';
        } else if (roll < 9) {
          out += EXTRA_CHARS[rng.int(0, EXTRA_CHARS.length - 1)] ?? '';
        } else {
          out += String.fromCharCode(rng.int(0x0020, 0x07ff));
        }
      }
      return out;
    },
    shrink: (value) => shrinkStringValue(value, minLength, 'a'),
  };
}

export function uint8Array(
  opts: { minLength?: number; maxLength?: number } = {},
): Arbitrary<Uint8Array> {
  const minLength = opts.minLength ?? 0;
  const maxLength = opts.maxLength ?? 64;
  return {
    generate: (rng) => {
      let len: number;
      if (shouldBiasBoundary(rng)) {
        const choice = rng.int(0, 2);
        if (choice === 0) len = minLength;
        else if (choice === 1) len = Math.min(maxLength, Math.max(minLength, 1));
        else len = rng.int(minLength, maxLength);
      } else {
        len = rng.int(minLength, maxLength);
      }
      const out = new Uint8Array(len);
      let start = 0;
      if (len >= 2 && rng.int(0, 4) === 0) {
        const header = ARCHIVE_HEADERS[rng.int(0, ARCHIVE_HEADERS.length - 1)]!;
        out[0] = header[0];
        out[1] = header[1];
        start = 2;
      }
      for (let i = start; i < len; i += 1) {
        out[i] = rng.int(0, 255);
      }
      return out;
    },
    *shrink(value) {
      if (minLength === 0 && value.byteLength > 0) {
        yield new Uint8Array(0);
      }
      for (const [start, end] of shrinkSequenceIndices(value.byteLength, minLength)) {
        const next = new Uint8Array(value.byteLength - (end - start));
        next.set(value.subarray(0, start), 0);
        next.set(value.subarray(end), start);
        yield next;
      }
      for (let i = 0; i < value.byteLength; i += 1) {
        if ((value[i] ?? 0) !== 0) {
          const next = value.slice();
          next[i] = 0;
          yield next;
        }
      }
    },
  };
}

function generateJsonPrimitive(rng: SeededRng): JsonValue {
  switch (rng.int(0, 4)) {
    case 0:
      return null;
    case 1:
      return rng.bool();
    case 2:
      return rng.int(-10_000, 10_000);
    case 3: {
      const val = rng.int(-10_000, 10_000) / 100;
      return normalizeZero(val);
    }
    default:
      return string({ maxLength: 16 }).generate(rng);
  }
}

function* shrinkJsonValue(value: JsonValue): Iterable<JsonValue> {
  if (value === null) return;
  if (typeof value === 'boolean') {
    if (value) yield false;
    yield null;
    return;
  }
  if (typeof value === 'number') {
    yield null;
    if (Number.isInteger(value)) {
      yield* shrinkIntegerToward(value, 0);
    } else {
      yield* shrinkFloatToward(value, 0);
    }
    return;
  }
  if (typeof value === 'string') {
    yield null;
    yield* shrinkStringValue(value, 0, 'a');
    return;
  }
  if (Array.isArray(value)) {
    yield null;
    yield 0;
    yield '';
    if (value.length > 0) yield [];
    for (const [start, end] of shrinkSequenceIndices(value.length, 0)) {
      yield [...value.slice(0, start), ...value.slice(end)];
    }
    for (let i = 0; i < value.length; i += 1) {
      for (const candidate of shrinkJsonValue(value[i] as JsonValue)) {
        const next = [...value];
        next[i] = candidate;
        yield next;
      }
    }
    return;
  }
  const keys = Object.keys(value);
  yield null;
  yield 0;
  yield '';
  if (keys.length > 0) yield {};
  for (let i = 0; i < keys.length; i += 1) {
    const without: Record<string, JsonValue> = {};
    for (let j = 0; j < keys.length; j += 1) {
      if (j !== i) {
        const other = keys[j]!;
        without[other] = value[other] as JsonValue;
      }
    }
    yield without;
  }
  for (const key of keys) {
    for (const candidate of shrinkJsonValue(value[key] as JsonValue)) {
      yield { ...value, [key]: candidate };
    }
  }
}

export function jsonValue(maxDepth = 3): Arbitrary<JsonValue> {
  const generate = (rng: SeededRng, depth: number): JsonValue => {
    if (depth <= 0) return generateJsonPrimitive(rng);
    const kind = rng.int(0, 7);
    if (kind <= 4) return generateJsonPrimitive(rng);
    if (kind === 5) {
      const len = rng.int(0, 4);
      const out: JsonValue[] = [];
      for (let i = 0; i < len; i += 1) {
        out.push(generate(rng, depth - 1));
      }
      return out;
    }
    const len = rng.int(0, 4);
    const out: Record<string, JsonValue> = {};
    for (let i = 0; i < len; i += 1) {
      const key = rng.pick(SAFE_OBJECT_KEYS);
      out[key] = generate(rng, depth - 1);
    }
    return out;
  };
  return {
    generate: (rng) => generate(rng, maxDepth),
    shrink: shrinkJsonValue,
  };
}

function formatInputValue(value: unknown): string {
  if (value instanceof Uint8Array) {
    return `Uint8Array(${value.byteLength})`;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function shrinkTupleValues<T extends readonly unknown[]>(
  arbs: { [K in keyof T]: Arbitrary<T[K]> },
  initialValues: T,
  initialError: unknown,
  predicate: (...args: T) => void,
  maxShrinks: number,
): { values: T; error: unknown; steps: number } {
  let currentValues = initialValues;
  let currentError = initialError;
  let attempts = 0;
  let steps = 0;

  while (attempts < maxShrinks) {
    let improved = false;
    for (let i = 0; i < arbs.length && attempts < maxShrinks; i += 1) {
      const arb = arbs[i];
      if (!arb?.shrink) continue;
      for (const candidate of arb.shrink(currentValues[i])) {
        if (attempts >= maxShrinks) break;
        attempts += 1;
        const nextRaw: unknown[] = [...currentValues];
        nextRaw[i] = candidate;
        const nextValues = nextRaw as unknown as T;
        try {
          predicate(...nextValues);
        } catch (error) {
          currentValues = nextValues;
          currentError = error;
          steps += 1;
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
    if (!improved) break;
  }

  return { values: currentValues, error: currentError, steps };
}

async function shrinkTupleValuesAsync<T extends readonly unknown[]>(
  arbs: { [K in keyof T]: Arbitrary<T[K]> },
  initialValues: T,
  initialError: unknown,
  predicate: (...args: T) => Promise<void> | void,
  maxShrinks: number,
): Promise<{ values: T; error: unknown; steps: number }> {
  let currentValues = initialValues;
  let currentError = initialError;
  let attempts = 0;
  let steps = 0;

  while (attempts < maxShrinks) {
    let improved = false;
    for (let i = 0; i < arbs.length && attempts < maxShrinks; i += 1) {
      const arb = arbs[i];
      if (!arb?.shrink) continue;
      for (const candidate of arb.shrink(currentValues[i])) {
        if (attempts >= maxShrinks) break;
        attempts += 1;
        const nextRaw: unknown[] = [...currentValues];
        nextRaw[i] = candidate;
        const nextValues = nextRaw as unknown as T;
        try {
          await predicate(...nextValues);
        } catch (error) {
          currentValues = nextValues;
          currentError = error;
          steps += 1;
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
    if (!improved) break;
  }

  return { values: currentValues, error: currentError, steps };
}

export function assertProperty<T extends readonly unknown[]>(
  arbs: { [K in keyof T]: Arbitrary<T[K]> },
  predicate: (...args: T) => void,
  options: PropertyOptions = {},
): void {
  const numRuns = options.numRuns ?? DEFAULT_NUM_RUNS;
  const seed = options.seed ?? DEFAULT_SEED;
  const maxShrinks = options.maxShrinks ?? DEFAULT_MAX_SHRINKS;
  const rng = createRng(seed);

  for (let run = 0; run < numRuns; run += 1) {
    const runRng = rng.fork();
    const values = arbs.map((arb) => arb.generate(runRng)) as unknown as T;
    let caught: { failed: true; error: unknown } | null = null;
    try {
      predicate(...values);
    } catch (error) {
      caught = { failed: true, error };
    }
    if (caught) {
      const shrunk = shrinkTupleValues(arbs, values, caught.error, predicate, maxShrinks);
      const detail = shrunk.error instanceof Error ? shrunk.error.message : String(shrunk.error);
      const formatted = shrunk.values.map((v) => formatInputValue(v)).join(', ');
      throw new Error(
        `Property failed after ${run + 1} run(s) (seed=0x${(seed >>> 0).toString(16)}, run=${run}, shrunk=${shrunk.steps}): ${detail}\nInputs: [${formatted}]`,
        { cause: shrunk.error },
      );
    }
  }
}

export async function assertAsyncProperty<T extends readonly unknown[]>(
  arbs: { [K in keyof T]: Arbitrary<T[K]> },
  predicate: (...args: T) => Promise<void> | void,
  options: PropertyOptions = {},
): Promise<void> {
  const numRuns = options.numRuns ?? DEFAULT_NUM_RUNS;
  const seed = options.seed ?? DEFAULT_SEED;
  const maxShrinks = options.maxShrinks ?? DEFAULT_MAX_SHRINKS;
  const rng = createRng(seed);

  for (let run = 0; run < numRuns; run += 1) {
    const runRng = rng.fork();
    const values = arbs.map((arb) => arb.generate(runRng)) as unknown as T;
    let caught: { failed: true; error: unknown } | null = null;
    try {
      await predicate(...values);
    } catch (error) {
      caught = { failed: true, error };
    }
    if (caught) {
      const shrunk = await shrinkTupleValuesAsync(
        arbs,
        values,
        caught.error,
        predicate,
        maxShrinks,
      );
      const detail = shrunk.error instanceof Error ? shrunk.error.message : String(shrunk.error);
      const formatted = shrunk.values.map((v) => formatInputValue(v)).join(', ');
      throw new Error(
        `Property failed after ${run + 1} run(s) (seed=0x${(seed >>> 0).toString(16)}, run=${run}, shrunk=${shrunk.steps}): ${detail}\nInputs: [${formatted}]`,
        { cause: shrunk.error },
      );
    }
  }
}

function executeCommands<Model, Real>(
  commands: readonly ModelCommand<Model, Real>[],
  setup: () => { model: Model; real: Real },
): { failed: boolean; executed: ModelCommand<Model, Real>[]; error: unknown } {
  const { model, real } = setup();
  const executed: ModelCommand<Model, Real>[] = [];
  for (const cmd of commands) {
    if (!cmd.check(model)) continue;
    executed.push(cmd);
    try {
      cmd.run(model, real);
    } catch (error) {
      return { failed: true, executed, error };
    }
  }
  return { failed: false, executed, error: undefined };
}

function shrinkCommands<Model, Real>(
  initialExecuted: ModelCommand<Model, Real>[],
  initialError: unknown,
  setup: () => { model: Model; real: Real },
  maxShrinks: number,
): { commands: ModelCommand<Model, Real>[]; error: unknown } {
  let current = initialExecuted;
  let currentError = initialError;
  let attempts = 0;

  while (current.length > 1 && attempts < maxShrinks) {
    let shrunk = false;

    for (let chunk = Math.floor(current.length / 2); chunk >= 1; chunk = Math.floor(chunk / 2)) {
      for (let start = 0; start < current.length && attempts < maxShrinks; start += chunk) {
        const candidate = [...current.slice(0, start), ...current.slice(start + chunk)];
        if (candidate.length === 0) continue;
        attempts += 1;
        const outcome = executeCommands(candidate, setup);
        if (outcome.failed) {
          current = outcome.executed;
          currentError = outcome.error;
          shrunk = true;
          break;
        }
      }
      if (shrunk) break;
    }

    if (!shrunk) break;
  }

  return { commands: current, error: currentError };
}

export function assertCommands<Model, Real>(
  commandArbs: readonly [
    Arbitrary<ModelCommand<Model, Real>>,
    ...Arbitrary<ModelCommand<Model, Real>>[],
  ],
  setup: () => { model: Model; real: Real },
  options: CommandPropertyOptions = {},
): void {
  const numRuns = options.numRuns ?? DEFAULT_NUM_RUNS;
  const seed = options.seed ?? DEFAULT_SEED;
  const maxCommands = options.maxCommands ?? DEFAULT_MAX_COMMANDS;
  const maxShrinks = options.maxShrinks ?? DEFAULT_MAX_SHRINKS;
  const rng = createRng(seed);

  for (let run = 0; run < numRuns; run += 1) {
    const runRng = rng.fork();
    const len = runRng.int(1, maxCommands);
    const candidates: ModelCommand<Model, Real>[] = [];
    for (let i = 0; i < len; i += 1) {
      candidates.push(runRng.pick(commandArbs).generate(runRng));
    }

    const outcome = executeCommands(candidates, setup);
    if (outcome.failed) {
      const minimized = shrinkCommands(outcome.executed, outcome.error, setup, maxShrinks);
      const detail =
        minimized.error instanceof Error ? minimized.error.message : String(minimized.error);
      const trace = minimized.commands.map((cmd) => cmd.toString()).join(' -> ');
      throw new Error(
        `Command property failed after ${run + 1} run(s) (seed=0x${(seed >>> 0).toString(16)}, run=${run}, shrunk=${minimized.commands.length}/${outcome.executed.length}): ${detail}\nCommands: [${trace}]`,
        { cause: minimized.error },
      );
    }
  }
}
