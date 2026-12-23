import type { AuditOptions } from './types.ts';

export const AUDIT_DEFAULTS = {
  minTicketsForPlayer: 10,
  minTicketsForMarket: 20,
} as const;

export function createAuditOptions(
  input: Partial<AuditOptions> & Pick<AuditOptions, 'dataDir' | 'outDir'>,
): AuditOptions {
  return {
    ...input,
    minTicketsForPlayer: input.minTicketsForPlayer ?? AUDIT_DEFAULTS.minTicketsForPlayer,
    minTicketsForMarket: input.minTicketsForMarket ?? AUDIT_DEFAULTS.minTicketsForMarket,
  };
}
