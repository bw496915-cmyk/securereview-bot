import { AUDIT_POLICIES, simulatePolicyOnCustomers } from '../audit/policy.ts';
import type { CsvRecord } from '../core/csv.ts';
import { readCustomerAuditRows } from './customer-audit-rows.ts';
import { optBool, toolPolicy } from './shared.ts';

export function queryAuditPolicy(
  store: { customerAuditRows: CsvRecord[] },
  input: Record<string, unknown> = {},
): Record<string, unknown> {
  const { policy } = toolPolicy({
    policyProfile: input.profile ?? input.policyProfile,
    policyOverrides: input.overrides ?? input.policyOverrides,
  });
  const simulate = optBool(input, 'simulate', true);
  return {
    policy,
    presets: Object.values(AUDIT_POLICIES).map((p) => ({
      id: p.id,
      label: p.label,
      description: p.description,
      tierCutoffs: p.tierCutoffs,
      wagerMinSeverity: p.wagerMinSeverity,
      wagerMinConfidence: p.wagerMinConfidence,
      sliceMinCount: p.sliceMinCount,
      winnerMinCount: p.winnerMinCount,
    })),
    precedence:
      'Explicit per-call arguments (tier, minSeverity, minConfidence, minCount, limit) take precedence over policy defaults; policy profile/overrides take precedence over built-in defaults (balanced).',
    basisNotes: [
      'Tiers here are triage priority for manual customer review, never proof of wrongdoing.',
      'customer_base uses policy tierCutoffs on auditScore for tier filters, counts, and policyTier fields.',
      'wager_issues uses policy wagerMinSeverity/wagerMinConfidence only when the caller did not pass them.',
      'slice_analytics and winners use policy sliceMinCount/winnerMinCount defaults when minCount is omitted.',
    ],
    simulation: simulate ? simulatePolicyOnCustomers(store.customerAuditRows, policy) : null,
  };
}

export async function loadAndQueryAuditPolicy(
  outDir: string,
  input: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const simulate = optBool(input, 'simulate', true);
  if (!simulate) {
    return queryAuditPolicy({ customerAuditRows: [] }, input);
  }
  const slice = await readCustomerAuditRows(outDir, { includeSummary: false });
  return queryAuditPolicy(slice, input);
}
