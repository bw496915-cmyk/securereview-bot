import { toFiniteNumber } from '../../core/coerce.ts';
import { round2 } from '../math.ts';
import type { Fantasy402RollupMetrics } from '../types.ts';
import {
  type DomainAdapter,
  type DomainCandidateEvidence,
  type DomainCustomerHooks,
  recordNumber,
} from './types.ts';

function f402SeverityFromCounts(input: {
  flags: number;
  context: number;
  alert: number;
  blocked: number;
  crossWriter: number;
}): DomainCandidateEvidence['severity'] {
  if (input.blocked > 0 || input.flags >= 3) return 'high';
  if (input.flags > 0 || input.alert >= 3 || input.crossWriter >= 2) return 'medium';
  if (input.context > 0 || input.alert > 0 || input.crossWriter > 0) return 'watch';
  return 'none';
}

function f402Channel(player: {
  blockedWriterWagers: number;
  alertWriterWagers: number;
  crossWriterWagers: number;
  customerFlagsCount: number;
}): string {
  if (player.blockedWriterWagers > 0) return 'blocked_writer';
  if (player.alertWriterWagers > 0) return 'alert_writer';
  if (player.crossWriterWagers > 0) return 'cross_writer';
  if (player.customerFlagsCount > 0) return 'customer_flags';
  return 'context_flags';
}

const fantasy402Customer: DomainCustomerHooks = {
  presence: (row) => row.inF402Live === 'true',
  severity: (row) =>
    f402SeverityFromCounts({
      flags: toFiniteNumber(row.f402Flags),
      context: toFiniteNumber(row.f402ContextFlags),
      alert: toFiniteNumber(row.f402AlertWagers),
      blocked: toFiniteNumber(row.f402BlockedWagers),
      crossWriter: toFiniteNumber(row.f402CrossWriterWagers),
    }),
  activity: (row) => ({
    activity: toFiniteNumber(row.f402Wagers),
    exposure: toFiniteNumber(row.f402OpenRisk),
    flags: [
      row.f402Rules ? 'rules=' + row.f402Rules : '',
      'alert=' + toFiniteNumber(row.f402AlertWagers),
      'blocked=' + toFiniteNumber(row.f402BlockedWagers),
      'crossWriter=' + toFiniteNumber(row.f402CrossWriterWagers),
    ]
      .filter(Boolean)
      .join(';'),
  }),
  settledDataAvailable: false,
  note: 'Open ticker exposure and routing/integrity flags only; settled W/L is never fabricated.',
};

export const fantasy402Adapter = {
  spec: {
    id: 'fantasy402',
    platform: 'fantasy402',
    emoji: '🔵',
    label: 'Fantasy402',
    shortLabel: 'F402',
    longLabel: 'Fantasy402 (Buckeye PPH Book)',
    description:
      'Fantasy402 / Buckeye PPH live bet ticker, rule flags, pending liability, writer bridges & cross-domain player/agent overlap',
    managerToolsHost: 'fantasy402.com',
    managerToolsOrigin: 'https://fantasy402.com',
    managerToolsUrl: 'https://fantasy402.com/manager.html',
    upstreamProduct: 'Fantasy402 / Buckeye PPH',
    bundlePrefix: 'fantasy402-bundle-',
    legacyBundlePrefixes: ['f402-bundle-'],
    dossierDir: 'fantasy402',
    aliases: [
      'fantasy402',
      'f402',
      'buckeye',
      'buckeye pph',
      'buckeye-pph',
      'fantasy-402',
      'f402book',
      'fantasy402.com',
    ],
    channelLabel: 'Fantasy402 open ticker',
    settledDataAvailable: false,
    auditNote:
      'Open ticker exposure and routing/integrity flags only; settled W/L is never fabricated.',
  },
  playerUrl: (playerId: string) =>
    playerId.trim()
      ? 'https://fantasy402.com/manager.html?player=' + encodeURIComponent(playerId.trim())
      : 'https://fantasy402.com/manager.html',
  branding: {
    mode: 'dark',
    accent: '#3b82f6',
    surface: '#0a1d38',
    badgeBg: '#1e3a8a',
    badgeText: '#bfdbfe',
    textOnAccent: '#041126',
    text: '#e9edf5',
    muted: '#a5b3c7',
    shortTag: 'F402',
    wordmark: 'Fantasy402',
    rasterLogoSource: 'icon-svg',
    tagline: 'Buckeye live ticker, open liability & writer flow',
    iconSvg:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v5.5c0 4.6 3 8.5 7 9.5 4-1 7-4.9 7-9.5V6l-7-3Z"/><path d="M9 12l2 2 4-4.5"/></svg>',
  },
  views: [
    {
      id: 'overview',
      label: 'Domain Rollup',
      command: '/fantasy402',
      description: 'Live open risk, customers, flags, overlap and bridge health',
      tab: 'overview',
    },
    {
      id: 'wagers',
      label: 'Open Wagers',
      command: '/fantasy402 wagers',
      description: 'Live ticker wagers (filter by gslive, gsbuilder, or flagged)',
      tab: 'overview',
    },
    {
      id: 'flags',
      label: 'Rule Flags',
      command: '/fantasy402 flags',
      description: 'Opposite-side, clone, batch replay & velocity flags',
      tab: 'ev',
    },
    {
      id: 'pending',
      label: 'Pending Liability',
      command: '/fantasy402 pending',
      description: 'Open pending liability by sport and agent',
      tab: 'ev',
    },
    {
      id: 'links',
      label: 'Cross-Domain Links',
      command: '/fantasy402 links',
      description: 'Shared players, flagged overlaps & writer bridges with gsLive/gsBuilder',
      tab: 'chains',
    },
    {
      id: 'bridge',
      label: 'Bridge & R2 Health',
      command: '/fantasy402 bridge',
      description: 'Bridge jobs, reconciliation gates, R2 freshness & WebLog signals',
      tab: 'overview',
    },
  ],
  rollupKeys: [
    'wagers',
    'legs',
    'countedWagers',
    'openRisk',
    'customers',
    'agents',
    'flagsCount',
    'flaggedCustomers',
    'crossWriterWagers',
    'overlapGsLive',
    'overlapGsBuilder',
    'overlapPlayers',
    'crossDomainFlaggedPlayers',
    'pendingRisk',
    'pendingWagers',
    'bridgeJobsOk',
    'bridgeJobsTotal',
    'gatesPass',
    'gatesFail',
    'r2Fresh',
    'r2Total',
    'siblingLinkCustomers',
  ],
  bot: {
    commandAliases: ['fantasy402', 'f402'],
    commandDescription: 'Fantasy402 (Buckeye) rollup, flags & cross-domain links',
    rollupTitle: 'Fantasy402 (Buckeye PPH) Domain',
    questionHintPattern: /\b(fantasy\s?402|fantasy-402|f402|buckeye|f402book)\b/i,
    subviewsHint: '/fantasy402 wagers|flags|pending|links|bridge (alias /f402)',
  },
  miniApp: {
    dossierIndexPath: '/reports/fantasy402/index.html',
    chipLabel: 'Fantasy402',
    metrics: [
      { key: 'openRisk', label: 'open risk ($)', format: 'count' },
      { key: 'countedWagers', label: 'counted wagers', format: 'count' },
      { key: 'customers', label: 'customers', format: 'count' },
      { key: 'flagsCount', label: 'flags', format: 'count' },
      { key: 'overlapPlayers', label: '3-way overlap', format: 'count' },
      { key: 'crossWriterWagers', label: 'cross-domain wagers', format: 'count' },
      { key: 'crossDomainFlaggedPlayers', label: 'cross-flagged', format: 'count' },
      { key: 'pendingRisk', label: 'pending risk ($)', format: 'count' },
    ],
  },
  customer: fantasy402Customer,
  extractCandidates: (context) => {
    if (!context.fantasy402Report) return [];
    const rows: DomainCandidateEvidence[] = [];
    for (const player of context.fantasy402Report.players) {
      const severity = f402SeverityFromCounts({
        flags: player.customerFlagsCount,
        context: player.contextFlagsCount,
        alert: player.alertWriterWagers,
        blocked: player.blockedWriterWagers,
        crossWriter: player.crossWriterWagers,
      });
      if (severity === 'none') continue;
      const riskPoints =
        player.customerFlagsCount * 10 +
        player.alertWriterWagers * 2 +
        player.blockedWriterWagers * 5 +
        player.contextFlagsCount * 2 +
        player.crossWriterWagers * 2;
      rows.push({
        playerId: player.playerId,
        agent: player.agent,
        channel: f402Channel(player),
        source: 'Fantasy402 risk / routing flags (open-only)',
        severity,
        score: riskPoints,
        scoreKind: 'f402_risk_points',
        settledData: 'false',
        tickets: 0,
        legs: player.legsCount,
        riskUsd: 0,
        profitUsd: 0,
        roi: null,
        openRiskUsd: round2(player.openRisk),
        flags: player.flagRules,
        evidence:
          'wagers=' +
          player.wagers +
          ';openRisk=' +
          round2(player.openRisk) +
          ';alert=' +
          player.alertWriterWagers +
          ';blocked=' +
          player.blockedWriterWagers +
          ';crossWriter=' +
          player.crossWriterWagers +
          ';crossDomainSeverity=' +
          player.crossDomainSeverity,
      });
    }
    return rows;
  },
  rollup: (context) => {
    const s = context.fantasy402Report?.summary;
    return {
      wagers: s?.wagers ?? 0,
      legs: s?.legs ?? 0,
      countedWagers: s?.countedWagers ?? 0,
      openRisk: s?.openRisk ?? 0,
      customers: s?.customers ?? 0,
      agents: s?.agents ?? 0,
      flagsCount: s?.flagsCount ?? 0,
      flaggedCustomers: s?.flaggedCustomers ?? 0,
      crossWriterWagers: s?.crossWriterWagers ?? 0,
      overlapGsLive: s?.overlapGsLive ?? 0,
      overlapGsBuilder: s?.overlapGsBuilder ?? 0,
      overlapPlayers: s?.overlapPlayers ?? 0,
      crossDomainFlaggedPlayers: s?.crossDomainFlaggedPlayers ?? 0,
      pendingRisk: s?.pendingRisk ?? 0,
      pendingWagers: s?.pendingWagers ?? 0,
      bridgeJobsOk: s?.bridgeJobsOk ?? 0,
      bridgeJobsTotal: s?.bridgeJobsTotal ?? 0,
      gatesPass: s?.gatesPass ?? 0,
      gatesFail: s?.gatesFail ?? 0,
      r2Fresh: s?.r2Fresh ?? 0,
      r2Total: s?.r2Total ?? 0,
      siblingLinkCustomers: s?.siblingLinkCustomers ?? 0,
    };
  },
  snapshotRollup: (context) => {
    const s = context.fantasy402Summary ?? {};
    return {
      wagers: recordNumber(s, 'wagers'),
      legs: recordNumber(s, 'legs'),
      countedWagers: recordNumber(s, 'countedWagers'),
      openRisk: recordNumber(s, 'openRisk'),
      customers: recordNumber(s, 'customers'),
      agents: recordNumber(s, 'agents'),
      flagsCount: recordNumber(s, 'flagsCount'),
      flaggedCustomers: recordNumber(s, 'flaggedCustomers'),
      crossWriterWagers: recordNumber(s, 'crossWriterWagers'),
      overlapGsLive: recordNumber(s, 'overlapGsLive'),
      overlapGsBuilder: recordNumber(s, 'overlapGsBuilder'),
      overlapPlayers: recordNumber(s, 'overlapPlayers'),
      crossDomainFlaggedPlayers: recordNumber(s, 'crossDomainFlaggedPlayers'),
      pendingRisk: recordNumber(s, 'pendingRisk'),
      pendingWagers: recordNumber(s, 'pendingWagers'),
      bridgeJobsOk: recordNumber(s, 'bridgeJobsOk'),
      bridgeJobsTotal: recordNumber(s, 'bridgeJobsTotal'),
      gatesPass: recordNumber(s, 'gatesPass'),
      gatesFail: recordNumber(s, 'gatesFail'),
      r2Fresh: recordNumber(s, 'r2Fresh'),
      r2Total: recordNumber(s, 'r2Total'),
      siblingLinkCustomers: recordNumber(s, 'siblingLinkCustomers'),
    };
  },
} as const satisfies DomainAdapter<'fantasy402', Fantasy402RollupMetrics>;
