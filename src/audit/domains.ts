// @domain-adapter-imports:start
import { gsliveAdapter } from './domain-adapters/gslive.ts';
import { gsbuilderAdapter } from './domain-adapters/gsbuilder.ts';
import { fantasy402Adapter } from './domain-adapters/fantasy402.ts';
// @domain-adapter-imports:end
import {
  AUDIT_DOMAIN_TABS,
  type DomainBranding,
  type HexColor,
  type ResolvedDomainBranding,
  type AuditDomainMetricSpec,
  type AuditDomainSpec,
  type AuditDomainTab,
  type AuditDomainViewSpec,
  type DomainAdapter,
  type DomainBotSpec,
  type DomainMiniAppSpec,
  type DomainRollupContext,
  type DomainSnapshotContext,
} from './domain-adapters/types.ts';
import type { AuditDomainRollup } from './types.ts';

export { AUDIT_DOMAIN_TABS, isHexColor } from './domain-adapters/types.ts';
export type { DomainBranding, HexColor, ResolvedDomainBranding };
export type {
  AuditDomainMetricSpec,
  AuditDomainSpec,
  AuditDomainTab,
  AuditDomainViewSpec,
  DomainAdapter,
  DomainBotSpec,
  DomainMiniAppSpec,
  DomainRollupContext,
  DomainSnapshotContext,
};

export const AUDIT_DOMAIN_ADAPTERS = {
  // @domain-adapters:start
  gslive: gsliveAdapter,
  gsbuilder: gsbuilderAdapter,
  fantasy402: fantasy402Adapter,
  // @domain-adapters:end
} as const satisfies Record<string, DomainAdapter>;

export type AuditDomainId = keyof typeof AUDIT_DOMAIN_ADAPTERS;
export type AuditDomainFilter = AuditDomainId | 'all';

export const AUDIT_DOMAIN_ADAPTER_LIST = Object.values(
  AUDIT_DOMAIN_ADAPTERS,
) as readonly DomainAdapter<AuditDomainId>[];

export const AUDIT_DOMAINS = Object.fromEntries(
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => [adapter.spec.id, adapter.spec]),
) as Readonly<Record<AuditDomainId, AuditDomainSpec<AuditDomainId>>>;

export const AUDIT_DOMAIN_LIST: readonly AuditDomainSpec<AuditDomainId>[] =
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => adapter.spec);

export function resolveDomainBranding(adapter: DomainAdapter): ResolvedDomainBranding {
  const b = adapter.branding;
  return {
    ...b,
    domain: adapter.spec.id,
    emoji: adapter.spec.emoji,
    label: adapter.spec.label,
    shortLabel: adapter.spec.shortLabel,
    chipLabel: adapter.miniApp.chipLabel,
    cssGradient: 'linear-gradient(135deg, ' + b.accent + ' 0%, ' + b.badgeBg + ' 100%)',
    cssVars: {
      '--domain-accent': b.accent,
      '--domain-surface': b.surface,
      '--domain-badge-bg': b.badgeBg,
      '--domain-badge-text': b.badgeText,
      '--domain-on-accent': b.textOnAccent,
    },
  };
}

export const AUDIT_DOMAIN_BRANDING: Readonly<Record<AuditDomainId, ResolvedDomainBranding>> =
  Object.fromEntries(
    AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => [adapter.spec.id, resolveDomainBranding(adapter)]),
  ) as Record<AuditDomainId, ResolvedDomainBranding>;

export function getDomainBranding(value: string): ResolvedDomainBranding | null {
  const id = normalizeAuditDomain(value);
  return id ? (AUDIT_DOMAIN_BRANDING[id] ?? null) : null;
}

export const AUDIT_DOMAIN_SVG: Readonly<Record<AuditDomainId, string>> = {
  gslive:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12h4l2.5-6.5L13 18.5 16 11l2 1h4"/><circle cx="19.5" cy="5.5" r="2" fill="currentColor" stroke="none"/></svg>',
  gsbuilder:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 3 7.5 12 12l9-4.5L12 3Z"/><path d="M3 12.5 12 17l9-4.5"/><path d="M3 17.5 12 22l9-4.5"/></svg>',
  fantasy402:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v5.5c0 4.6 3 8.5 7 9.5 4-1 7-4.9 7-9.5V6l-7-3Z"/><path d="M9 12l2 2 4-4.5"/></svg>',
};

export function renderDomainIcon(
  domain: string,
  size: 12 | 16 | 18 | 64 = 16,
  className = 'domain-icon',
): string {
  const id = normalizeAuditDomain(domain);
  if (!id) return '';
  return AUDIT_DOMAIN_SVG[id].replace(
    '<svg ',
    `<svg width="${size}" height="${size}" class="${className}" `,
  );
}

export const AUDIT_DOMAIN_VIEWS = Object.fromEntries(
  AUDIT_DOMAIN_ADAPTER_LIST.map((adapter) => [adapter.spec.id, adapter.views]),
) as Readonly<Record<AuditDomainId, readonly AuditDomainViewSpec[]>>;

export function isAuditDomainId(value: unknown): value is AuditDomainId {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(AUDIT_DOMAIN_ADAPTERS, value)
  );
}

export function getDomainAdapter(id: string): DomainAdapter<AuditDomainId> | undefined {
  return AUDIT_DOMAIN_ADAPTER_LIST.find((adapter) => adapter.spec.id === id);
}

export function getDomainAdapterByCommand(
  command: string,
): DomainAdapter<AuditDomainId> | undefined {
  const clean = command.trim().toLowerCase();
  if (!clean) return undefined;
  return AUDIT_DOMAIN_ADAPTER_LIST.find(
    (adapter) => adapter.spec.id === clean || adapter.bot.commandAliases.includes(clean),
  );
}

export function normalizeAuditDomain(input: string | null | undefined): AuditDomainId | null {
  const clean = (input ?? '').trim().toLowerCase();
  if (!clean) return null;
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    if (adapter.spec.id === clean || adapter.spec.aliases.includes(clean)) {
      return adapter.spec.id;
    }
  }
  return null;
}

export function normalizeAuditDomainFilter(
  input: string | null | undefined,
  fallback: AuditDomainFilter = 'all',
): AuditDomainFilter {
  const clean = (input ?? '').trim().toLowerCase();
  if (
    !clean ||
    clean === 'all' ||
    clean === 'both' ||
    clean === 'combined' ||
    clean === 'unified'
  ) {
    return 'all';
  }
  return normalizeAuditDomain(clean) ?? fallback;
}

export function detectDomainInText(text: string): AuditDomainId | undefined {
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    if (adapter.bot.questionHintPattern?.test(text)) return adapter.spec.id;
  }
  return undefined;
}

export function detectDomainFromHostOrFlavor(
  value: string | null | undefined,
  fallback: AuditDomainId = AUDIT_DOMAIN_LIST[0]!.id,
): AuditDomainId {
  const text = (value ?? '').trim().toLowerCase();
  if (!text) return fallback;
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    const spec = adapter.spec;
    const candidates = [spec.id, spec.managerToolsHost.toLowerCase(), ...spec.aliases];
    if (candidates.some((candidate) => candidate && text.includes(candidate))) {
      return spec.id;
    }
  }
  return fallback;
}

export function buildDomainRollups(context: DomainRollupContext): AuditDomainRollup {
  const rollups: Record<string, AuditDomainRollup[string]> = {};
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    rollups[adapter.spec.id] = {
      id: adapter.spec.id,
      label: adapter.spec.label,
      managerToolsOrigin: adapter.spec.managerToolsOrigin,
      ...adapter.rollup(context),
    };
  }
  return rollups as AuditDomainRollup;
}

export function buildSnapshotDomainRollups(context: DomainSnapshotContext): AuditDomainRollup {
  const rollups: Record<string, AuditDomainRollup[string]> = {};
  for (const adapter of AUDIT_DOMAIN_ADAPTER_LIST) {
    rollups[adapter.spec.id] = {
      id: adapter.spec.id,
      label: adapter.spec.label,
      managerToolsOrigin: adapter.spec.managerToolsOrigin,
      ...adapter.snapshotRollup(context),
    };
  }
  return rollups as AuditDomainRollup;
}

export function managerToolsBetHistoryUrl(
  domain: AuditDomainId,
  params: {
    from?: number;
    to?: number;
    toTime?: number;
    dateFilterBy?: string;
    eventId?: string;
    betGroupId?: string;
    partnerUserId?: string;
  } = {},
): string {
  const adapter = getDomainAdapter(domain);
  if (adapter?.playerUrl) {
    return adapter.playerUrl(params.partnerUserId ?? '');
  }
  const base = AUDIT_DOMAINS[domain].managerToolsUrl + '#/events/bet-history';
  const qs = new URLSearchParams();
  qs.set('minVolume', '0');
  qs.set('maxTimeUntilScore', '0');
  if (params.from !== undefined) qs.set('from', String(Math.floor(params.from)));
  if (params.to !== undefined) qs.set('to', String(Math.floor(params.to)));
  qs.set('toTime', String(params.toTime ?? 86399));
  qs.set('dateFilterBy', params.dateFilterBy ?? 'calcTime');
  if (params.eventId) qs.set('eventId', params.eventId);
  if (params.betGroupId) qs.set('betGroupId', params.betGroupId);
  if (params.partnerUserId) qs.set('partnerUserId', params.partnerUserId);
  return base + '?' + qs.toString();
}

export { AUDIT_DOMAIN_TABS as AUDIT_DOMAIN_TABS_LIST };
