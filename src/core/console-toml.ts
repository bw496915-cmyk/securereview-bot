/**
 * TOML formatting helpers built on Bun 1.5's native `Bun.TOML.stringify`.
 * - asToml() wraps a TOML document so `console.log` prints it raw via Bun.inspect.custom.
 * - logToml() writes directly without touching global objects (AOT-friendly).
 * - installConsoleToml() opts into `console.toml(...)` routed through `console.log`.
 */
const INSPECT: unique symbol = Symbol.for('nodejs.util.inspect.custom');

export interface TomlOptions {
  /** Optional comment header (`# label`) prepended above the TOML document. */
  label?: string;
}

export interface TomlDocument {
  toString(): string;
  readonly [INSPECT]: () => string;
}

declare global {
  interface Console {
    toml(value: Record<string, unknown>, labelOrOptions?: string | TomlOptions): void;
  }
}

function normalizeOptions(labelOrOptions?: string | TomlOptions): TomlOptions {
  if (typeof labelOrOptions === 'string') return { label: labelOrOptions };
  return labelOrOptions ?? {};
}

/** TOML has no null literal: omit null/undefined properties recursively before stringify. */
function stripNil(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === null || v === undefined) continue;
    out[k] = Array.isArray(v)
      ? v.filter((x) => x !== null && x !== undefined)
      : typeof v === 'object'
        ? stripNil(v as Record<string, unknown>)
        : v;
  }
  return out;
}

function serializeToml(value: Record<string, unknown>, options: TomlOptions): string {
  const body = Bun.TOML.stringify(stripNil(value)).trimEnd();
  return options.label ? `# ${options.label}\n${body}` : body;
}

export function asToml(value: Record<string, unknown>, options: TomlOptions = {}): TomlDocument {
  const text = serializeToml(value, options);
  return {
    toString: () => text,
    [INSPECT]: () => text,
  };
}

export function logToml(
  value: Record<string, unknown>,
  labelOrOptions?: string | TomlOptions,
): void {
  console.log(serializeToml(value, normalizeOptions(labelOrOptions)));
}

const consoleTomlMethod = (
  value: Record<string, unknown>,
  labelOrOptions?: string | TomlOptions,
): void => {
  logToml(value, labelOrOptions);
};

/** Installs console.toml idempotently. Returns a disposer restoring the previous console state. */
export function installConsoleToml(): () => void {
  const prior = (console as Partial<Console>).toml;
  if (prior === consoleTomlMethod) return () => undefined;
  console.toml = consoleTomlMethod;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (console.toml !== consoleTomlMethod) return;
    if (prior) console.toml = prior;
    else delete (console as Partial<Console>).toml;
  };
}
