/**
 * Zero-dependency seeded property-testing helper backed by xoshiro128** (seeded via splitmix32).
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
}

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface PropertyOptions {
  numRuns?: number;
  seed?: number;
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
const MAX_SHRINK_ATTEMPTS = 200;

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

const ZLIB_HEADERS: readonly (readonly [number, number])[] = [
  [0x78, 0x9c],
  [0x78, 0x01],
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

export function constant<T>(value: T): Arbitrary<T> {
  return { generate: () => value };
}

export function constantFrom<T>(...values: readonly [T, ...T[]]): Arbitrary<T> {
  return { generate: (rng) => rng.pick(values) };
}

export function boolean(): Arbitrary<boolean> {
  return { generate: (rng) => rng.bool() };
}

export function integer(bounds: { min?: number; max?: number } = {}): Arbitrary<number> {
  const min = bounds.min ?? -0x8000_0000;
  const max = bounds.max ?? 0x7fff_ffff;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
    throw new RangeError(`Invalid integer bounds [${String(min)}, ${String(max)}]`);
  }
  return { generate: (rng) => rng.int(min, max) };
}

export function map<A, B>(arb: Arbitrary<A>, fn: (value: A) => B): Arbitrary<B> {
  return { generate: (rng) => fn(arb.generate(rng)) };
}

export function tuple<T extends readonly Arbitrary<unknown>[]>(
  ...arbs: T
): Arbitrary<{ [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never }> {
  return {
    generate: (rng) =>
      arbs.map((arb) => arb.generate(rng)) as {
        [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never;
      },
  };
}

export function oneof<T>(...arbs: readonly [Arbitrary<T>, ...Arbitrary<T>[]]): Arbitrary<T> {
  return { generate: (rng) => rng.pick(arbs).generate(rng) };
}

export function record<T extends Record<string, Arbitrary<unknown>>>(
  shape: T,
): Arbitrary<{ [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never }> {
  const entries = Object.entries(shape);
  return {
    generate: (rng) => {
      const out: Record<string, unknown> = {};
      for (const [key, arb] of entries) {
        out[key] = arb.generate(rng);
      }
      return out as { [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never };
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
      const len = rng.int(minLength, maxLength);
      const out: T[] = [];
      for (let i = 0; i < len; i += 1) {
        out.push(arb.generate(rng));
      }
      return out;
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
  return {
    generate: (rng) => {
      const len = rng.int(minLength, maxLength);
      let out = '';
      for (let i = 0; i < len; i += 1) {
        const idx = rng.int(0, alphabet.length - 1);
        out += alphabet[idx] ?? '';
      }
      return out;
    },
  };
}

export function string(opts: { minLength?: number; maxLength?: number } = {}): Arbitrary<string> {
  const minLength = opts.minLength ?? 0;
  const maxLength = opts.maxLength ?? 32;
  return {
    generate: (rng) => {
      const len = rng.int(minLength, maxLength);
      if (len === 0) return '';
      const mode = rng.int(0, 9);
      if (mode === 0 && minLength === 0) return '';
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
  };
}

export function uint8Array(
  opts: { minLength?: number; maxLength?: number } = {},
): Arbitrary<Uint8Array> {
  const minLength = opts.minLength ?? 0;
  const maxLength = opts.maxLength ?? 64;
  return {
    generate: (rng) => {
      const len = rng.int(minLength, maxLength);
      const out = new Uint8Array(len);
      let start = 0;
      if (len >= 2 && rng.int(0, 4) === 0) {
        const header = ZLIB_HEADERS[rng.int(0, ZLIB_HEADERS.length - 1)]!;
        out[0] = header[0];
        out[1] = header[1];
        start = 2;
      }
      for (let i = start; i < len; i += 1) {
        out[i] = rng.int(0, 255);
      }
      return out;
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
      return val === 0 ? 0 : val;
    }
    default:
      return string({ maxLength: 16 }).generate(rng);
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
  return { generate: (rng) => generate(rng, maxDepth) };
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

export function assertProperty<T extends readonly unknown[]>(
  arbs: { [K in keyof T]: Arbitrary<T[K]> },
  predicate: (...args: T) => void,
  options: PropertyOptions = {},
): void {
  const numRuns = options.numRuns ?? DEFAULT_NUM_RUNS;
  const seed = options.seed ?? DEFAULT_SEED;
  const rng = createRng(seed);

  for (let run = 0; run < numRuns; run += 1) {
    const runRng = rng.fork();
    const values = arbs.map((arb) => arb.generate(runRng)) as unknown as T;
    try {
      predicate(...values);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const formatted = values.map((v) => formatInputValue(v)).join(', ');
      throw new Error(
        `Property failed after ${run + 1} run(s) (seed=0x${(seed >>> 0).toString(16)}, run=${run}): ${detail}\nInputs: [${formatted}]`,
        { cause: error },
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
): { commands: ModelCommand<Model, Real>[]; error: unknown } {
  let current = initialExecuted;
  let currentError = initialError;
  let attempts = 0;

  while (current.length > 1 && attempts < MAX_SHRINK_ATTEMPTS) {
    let shrunk = false;

    // Try removing contiguous chunks first to converge quickly.
    for (let chunk = Math.floor(current.length / 2); chunk >= 1; chunk = Math.floor(chunk / 2)) {
      for (
        let start = 0;
        start < current.length && attempts < MAX_SHRINK_ATTEMPTS;
        start += chunk
      ) {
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
      const minimized = shrinkCommands(outcome.executed, outcome.error, setup);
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
