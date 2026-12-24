import { normalizeAuditDomain } from '../audit/domains.ts';
import {
  type BotCommandFlagSpec,
  type BotCommandGroupId,
  type BotCommandSpec,
  getBotCommandSpec,
  getBotFlagSpecByName,
  getBotFlagSpecByShort,
  resolveBotCommand,
} from './commands.ts';

export type BotFlagValue = string | number | boolean;

export interface ParsedBotCommand {
  /** Original trimmed input. */
  readonly raw: string;
  /** Command token as typed, lowercased, without slash or @mention. */
  readonly requestedCommand: string;
  /** Canonical command when known; otherwise the requested lowercased token. */
  readonly command: string;
  readonly spec?: BotCommandSpec;
  readonly group?: BotCommandGroupId;
  /** Original argument text after the command token, preserved for legacy handlers. */
  readonly arg: string;
  /** Non-flag tokens after flag extraction and legacy pass-through. */
  readonly positionals: string[];
  readonly flags: Readonly<Record<string, BotFlagValue>>;
  readonly errors: readonly string[];
}

function normalizeLongFlagName(raw: string): string {
  return raw.trim().toLowerCase().replaceAll('_', '-');
}

function booleanValue(raw: string): boolean | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return null;
}

function nextValueToken(
  tokens: readonly string[],
  index: number,
): { value: string | undefined; consumed: number } {
  const next = tokens[index + 1];
  if (next === undefined) return { value: undefined, consumed: 0 };
  if (next === '--') return { value: undefined, consumed: 0 };
  if (next.startsWith('--')) return { value: undefined, consumed: 0 };
  if (next.length > 1 && next.startsWith('-') && getBotFlagSpecByShort(next[1]!) !== undefined) {
    return { value: undefined, consumed: 0 };
  }
  return { value: next, consumed: 1 };
}

function applyFlag(
  spec: BotCommandFlagSpec,
  inlineValue: string | undefined,
  hasInlineValue: boolean,
  tokens: readonly string[],
  index: number,
  flags: Record<string, BotFlagValue>,
  errors: string[],
): number {
  if (spec.type === 'boolean') {
    if (!hasInlineValue) {
      flags[spec.name] = true;
      return 0;
    }
    const parsed = booleanValue(inlineValue ?? '');
    if (parsed === null) {
      errors.push('Flag --' + spec.name + ' expects true or false');
      return 0;
    }
    flags[spec.name] = parsed;
    return 0;
  }

  let rawValue = hasInlineValue ? inlineValue : undefined;
  let consumed = 0;
  if (!hasInlineValue) {
    const next = nextValueToken(tokens, index);
    rawValue = next.value;
    consumed = next.consumed;
  }
  if (rawValue === undefined || rawValue === '') {
    errors.push('Flag --' + spec.name + ' requires a value');
    return consumed;
  }

  if (spec.type === 'integer') {
    const numeric = Number(rawValue);
    if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) {
      errors.push('Flag --' + spec.name + ' expects an integer');
      return consumed;
    }
    if (spec.min !== undefined && numeric < spec.min) {
      errors.push('Flag --' + spec.name + ' must be >= ' + spec.min);
      return consumed;
    }
    if (spec.max !== undefined && numeric > spec.max) {
      errors.push('Flag --' + spec.name + ' must be <= ' + spec.max);
      return consumed;
    }
    flags[spec.name] = numeric;
    return consumed;
  }

  if (spec.type === 'domain') {
    const normalized = rawValue.trim().toLowerCase();
    if (normalized === 'all' || normalized === 'cross-domain') {
      flags[spec.name] = normalized;
      return consumed;
    }
    const canonical = normalizeAuditDomain(normalized);
    if (!canonical) {
      errors.push(
        'Flag --' +
          spec.name +
          ' must be one of: ' +
          (spec.values ?? []).join(', ') +
          ' (registry aliases accepted)',
      );
      return consumed;
    }
    flags[spec.name] = canonical;
    return consumed;
  }

  if (spec.type === 'enum') {
    const normalized = rawValue.trim().toLowerCase();
    const match = (spec.values ?? []).find((value) => value.toLowerCase() === normalized);
    if (!match) {
      errors.push('Flag --' + spec.name + ' must be one of: ' + (spec.values ?? []).join(', '));
      return consumed;
    }
    flags[spec.name] = match;
    return consumed;
  }

  flags[spec.name] = rawValue;
  return consumed;
}

/**
 * Parses a Telegram slash command without executing it.
 *
 * - Resolves aliases and domain commands to their canonical command.
 * - Extracts a small standard flag vocabulary with long/short forms.
 * - Leaves legacy positional tokens and key=value tokens untouched.
 * - Preserves the original argument text in `arg` for existing handlers.
 */
export function parseBotCommandLine(text: string): ParsedBotCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;

  const firstWhitespace = trimmed.search(/\s/);
  const head = firstWhitespace >= 0 ? trimmed.slice(0, firstWhitespace) : trimmed;
  const rawArg = firstWhitespace >= 0 ? trimmed.slice(firstWhitespace + 1).trim() : '';

  const commandToken = head.slice(1);
  const mentionAt = commandToken.indexOf('@');
  const requestedCommand = (
    mentionAt >= 0 ? commandToken.slice(0, mentionAt) : commandToken
  ).toLowerCase();
  if (!requestedCommand) return null;

  const canonical = resolveBotCommand(requestedCommand) ?? requestedCommand;
  const spec = getBotCommandSpec(canonical);
  const tokens = rawArg ? rawArg.split(/\s+/) : [];
  const positionals: string[] = [];
  const flags: Record<string, BotFlagValue> = {};
  const errors: string[] = [];

  let endOfFlags = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (endOfFlags) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      endOfFlags = true;
      continue;
    }

    if (token.startsWith('--') && token.length > 2) {
      const equalsAt = token.indexOf('=');
      const rawName = equalsAt >= 0 ? token.slice(2, equalsAt) : token.slice(2);
      const name = normalizeLongFlagName(rawName);
      const specForFlag = getBotFlagSpecByName(name);
      if (!specForFlag) {
        errors.push('Unknown flag --' + name);
        positionals.push(token);
        continue;
      }
      const hasInlineValue = equalsAt >= 0;
      const inlineValue = hasInlineValue ? token.slice(equalsAt + 1) : undefined;
      index += applyFlag(specForFlag, inlineValue, hasInlineValue, tokens, index, flags, errors);
      continue;
    }

    if (token.startsWith('-') && token.length > 1) {
      const body = token.slice(1);
      const short = body[0]!;
      const specForFlag = getBotFlagSpecByShort(short);
      if (!specForFlag) {
        errors.push('Unknown flag -' + short);
        positionals.push(token);
        continue;
      }
      if (body.length > 1 && body[1] !== '=' && specForFlag.type === 'boolean') {
        errors.push('Short boolean flags cannot be combined: -' + body);
        positionals.push(token);
        continue;
      }
      const hasInlineValue = body.length > 1;
      const inlineValue = body.length > 1 ? body.slice(body[1] === '=' ? 2 : 1) : undefined;
      index += applyFlag(specForFlag, inlineValue, hasInlineValue, tokens, index, flags, errors);
      continue;
    }

    positionals.push(token);
  }

  return {
    raw: trimmed,
    requestedCommand,
    command: canonical,
    spec,
    group: spec?.group,
    arg: rawArg,
    positionals,
    flags,
    errors,
  };
}
