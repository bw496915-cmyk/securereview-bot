import { expect, type SnapshotPrinter, type SnapshotSerializer } from 'bun:test';

const SENSITIVE_KEY_RE =
  /(?:cookie|authorization|password|secret|token|api[-_]?key|sessionid|gssession|pfeed|x-gsid|x-gs-session|managertoolscookie|miniappapikey)$/i;
const HOME_PATH_RE = /(?:[A-Za-z]:\\Users\\[^\\]+|\/Users\/[^/]+|\/home\/[^/]+)/g;
const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g;
const LONG_HEX_RE = /\b[a-f0-9]{32,}\b/gi;

export interface SnapshotScrubOptions {
  /** Replace ISO-8601 timestamps with `<TIMESTAMP>` (default true). */
  scrubTimestamps?: boolean;
  /** Replace absolute home/profile directory prefixes with `<HOME>` (default true). */
  scrubHomePaths?: boolean;
  /** Replace long hex digests/tokens with `<HEX>` (default true). */
  scrubHex?: boolean;
  /** Redact values under secret-looking keys (default true). */
  redactSecrets?: boolean;
}

export const DEFAULT_SNAPSHOT_SCRUB_OPTIONS: Required<SnapshotScrubOptions> = {
  scrubTimestamps: true,
  scrubHomePaths: true,
  scrubHex: true,
  redactSecrets: true,
};

export class SnapshotSafeValue {
  readonly value: unknown;
  readonly options: Required<SnapshotScrubOptions>;

  constructor(value: unknown, options: SnapshotScrubOptions = {}) {
    this.value = value;
    this.options = {
      scrubTimestamps: options.scrubTimestamps ?? DEFAULT_SNAPSHOT_SCRUB_OPTIONS.scrubTimestamps,
      scrubHomePaths: options.scrubHomePaths ?? DEFAULT_SNAPSHOT_SCRUB_OPTIONS.scrubHomePaths,
      scrubHex: options.scrubHex ?? DEFAULT_SNAPSHOT_SCRUB_OPTIONS.scrubHex,
      redactSecrets: options.redactSecrets ?? DEFAULT_SNAPSHOT_SCRUB_OPTIONS.redactSecrets,
    };
  }
}

/** Wraps a value so Bun snapshots print it with volatile paths/timestamps/secrets normalized. */
export function snapshotSafe<T>(value: T, options: SnapshotScrubOptions = {}): SnapshotSafeValue {
  return new SnapshotSafeValue(value, options);
}

function scrubString(text: string, options: Required<SnapshotScrubOptions>): string {
  let out = text;
  if (options.scrubHomePaths) out = out.replace(HOME_PATH_RE, '<HOME>');
  if (options.scrubTimestamps) out = out.replace(ISO_TIMESTAMP_RE, '<TIMESTAMP>');
  if (options.scrubHex) out = out.replace(LONG_HEX_RE, '<HEX>');
  return out;
}

export function scrubSnapshotValue(
  value: unknown,
  options: Required<SnapshotScrubOptions> = DEFAULT_SNAPSHOT_SCRUB_OPTIONS,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (typeof value === 'string') return scrubString(value, options);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof SnapshotSafeValue) {
    // Nested wrappers keep their own scrub options (e.g. one inner field preserving timestamps).
    return scrubSnapshotValue(value.value, value.options, seen);
  }
  if (value instanceof Date) {
    return options.scrubTimestamps ? '<TIMESTAMP>' : value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubString(value.message, options),
    };
  }
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => scrubSnapshotValue(item, options, seen));
  }
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value.entries()].map(([key, item]) => {
        const keyText = String(key);
        if (options.redactSecrets && SENSITIVE_KEY_RE.test(keyText)) {
          return [keyText, '[REDACTED]'];
        }
        return [keyText, scrubSnapshotValue(item, options, seen)];
      }),
    );
  }
  if (value instanceof Set) {
    return [...value].map((item) => scrubSnapshotValue(item, options, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (options.redactSecrets && SENSITIVE_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = scrubSnapshotValue(item, options, seen);
    }
  }
  return out;
}

/**
 * Prints a wrapped snapshot value through Bun's SnapshotPrinter with the active pretty-format
 * config, indentation, depth and refs.
 */
export function printAuditSnapshotValue(
  value: SnapshotSafeValue,
  config: Parameters<SnapshotPrinter>[1],
  indentation: string,
  depth: number,
  refs: unknown[],
  printer: SnapshotPrinter,
): string {
  const scrubbed = scrubSnapshotValue(value.value, value.options);
  return printer(scrubbed, config, indentation, depth, refs);
}

export const auditSnapshotSerializer: SnapshotSerializer = {
  test(value): value is SnapshotSafeValue {
    return value instanceof SnapshotSafeValue;
  },
  serialize(value: SnapshotSafeValue, config, indentation, depth, refs, printer) {
    return printAuditSnapshotValue(value, config, indentation, depth, refs, printer);
  },
};

const INSTALLED_KEY = Symbol.for('securereview.auditSnapshotSerializerInstalled');

export function installAuditSnapshotSerializer(): void {
  const globalState = globalThis as typeof globalThis & { [INSTALLED_KEY]?: boolean };
  if (globalState[INSTALLED_KEY]) return;
  expect.addSnapshotSerializer(auditSnapshotSerializer);
  globalState[INSTALLED_KEY] = true;
}

// Registering at module load makes this file work both as a bunfig [test].preload script and when
// imported directly by a test file.
installAuditSnapshotSerializer();
