import { policyFromToolInput } from '../audit/policy.ts';
import type { AuditBotStore } from '../bot/store.ts';
import { AuditToolInputError, type SeverityLabel } from './types.ts';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function optStr(
  args: Record<string, unknown>,
  key: string,
  maxLength = 200,
): string | undefined {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new AuditToolInputError(`"${key}" must be a string`);
  }
  const text = String(raw).trim();
  if (text.length > maxLength) {
    throw new AuditToolInputError(`"${key}" exceeds ${maxLength} characters`);
  }
  return text || undefined;
}

export function optStringArray(
  args: Record<string, unknown>,
  key: string,
  maxItems = 100,
  maxLength = 200,
): string[] | undefined {
  const raw = args[key];
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new AuditToolInputError(`"${key}" must be an array of strings`);
  }
  if (raw.length > maxItems) {
    throw new AuditToolInputError(`"${key}" exceeds ${maxItems} items`);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' && typeof item !== 'number') {
      throw new AuditToolInputError(`"${key}" entries must be strings`);
    }
    const text = String(item).trim();
    if (!text) throw new AuditToolInputError(`"${key}" entries must be non-empty`);
    if (text.length > maxLength) {
      throw new AuditToolInputError(`"${key}" entry exceeds ${maxLength} characters`);
    }
    out.push(text);
  }
  return out;
}

export function optEnum(
  args: Record<string, unknown>,
  key: string,
  allowed: readonly string[],
  fallback: string,
): string {
  const raw = optStr(args, key, 60);
  if (!raw) return fallback;
  const lower = raw.toLowerCase();
  const match = allowed.find((candidate) => candidate.toLowerCase() === lower);
  if (!match) {
    throw new AuditToolInputError(`"${key}" must be one of: ${allowed.join(', ')}`);
  }
  return match;
}

export function optNum(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number | undefined,
): number | undefined {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new AuditToolInputError(`"${key}" must be a number between ${min} and ${max}`);
  }
  return n;
}

export function toolPolicy(input: Record<string, unknown>) {
  try {
    return policyFromToolInput(input);
  } catch (err) {
    throw new AuditToolInputError(err instanceof Error ? err.message : String(err));
  }
}

export function optInt(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = optNum(args, key, min, max, fallback) ?? fallback;
  if (!Number.isInteger(n)) {
    throw new AuditToolInputError(`"${key}" must be an integer between ${min} and ${max}`);
  }
  return n;
}

export function optBool(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true') return true;
    if (s === 'false') return false;
  }
  throw new AuditToolInputError(`"${key}" must be a boolean`);
}

export function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

export function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function splitTokens(value: unknown): string[] {
  return str(value)
    .split(/[;,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function uniqueNonEmpty(values: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    const s = str(v).trim();
    if (!s) continue;
    const key = s.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

export function agentForPlayer(store: AuditBotStore, playerId: string): string {
  const upper = playerId.trim().toUpperCase();
  if (!upper) return '';
  const fromGs = store.gsPlayerById.get(upper)?.agent;
  if (fromGs) return fromGs;
  const fromPpm = store.ppmPlayerById.get(upper)?.agent;
  if (fromPpm) return fromPpm;
  const fromF402 = store.fantasy402PlayerById.get(upper)?.agent;
  if (fromF402) return fromF402;
  return store.customerAuditById.get(upper)?.agent ?? '';
}

export function toSeverityLabel(raw: unknown, fallback: SeverityLabel = 'low'): SeverityLabel {
  const s = str(raw).trim().toLowerCase();
  if (s === 'critical' || s === 'high' || s === 'medium' || s === 'low' || s === 'info') return s;
  if (s === 'watch') return 'low';
  return fallback;
}

export function primitiveMetrics(
  raw: unknown,
  extra: Record<string, string | number | null> = {},
): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = { ...extra };
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isPlainObject(parsed)) {
        let added = 0;
        for (const [k, v] of Object.entries(parsed)) {
          if (added >= 12) break;
          if (typeof v === 'string' || typeof v === 'number') {
            out[k] =
              typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10000) / 10000 : v;
            added += 1;
          } else if (typeof v === 'boolean') {
            out[k] = String(v);
            added += 1;
          }
        }
      }
    } catch {
      // Ignore malformed embedded evidence JSON — base columns remain authoritative.
    }
  }
  return out;
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}
