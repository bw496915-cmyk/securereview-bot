import { isPlainRecord } from '../../core/coerce.ts';
import { round2 } from '../math.ts';
import { isScorableTicket } from '../scoring.ts';
import {
  type DomainAdapter,
  type DomainCandidateEvidence,
  type DomainCustomerHooks,
  recordNumber,
} from './types.ts';

function num(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function normalizeSeverity(value: string | undefined | null): DomainCandidateEvidence['severity'] {
  const s = (value ?? 'none').toLowerCase();
  if (s === 'high' || s === 'medium' || s === 'low' || s === 'watch') return s;
  return 'none';
}

const gsliveCustomer: DomainCustomerHooks = {
  presence: (row) => row.inGsLive === 'true',
  severity: (row) => (row.gsSeverity || 'none').toLowerCase(),
  activity: (row) => ({
    activity: num(row.gsTickets),
    exposure: num(row.gsProfit),
    flags:
      'throttle=' +
      (row.gsThrottle || 'n/a') +
      ';profileSwitched=' +
      (row.gsProfileSwitched || 'false'),
  }),
  settledDataAvailable: true,
  note: 'Settled ticket-level win/profit Z-score and CUSUM screen with BH-FDR control.',
};

export const gsliveAdapter = {
  spec: {
    id: 'gslive',
    platform: 'ganchrow',
    platformFlavor: 'live',
    emoji: '🟢',
    label: 'gsLive',
    shortLabel: 'gsLive',
    longLabel: 'gsLive (Live / In-Play)',
    description:
      'Live in-play sportsbook tickets, settlement oracle, reconciliation, linkage rings & execution microstructure',
    managerToolsHost: 'plive.sportswidgets.pro',
    managerToolsOrigin: 'https://plive.sportswidgets.pro',
    managerToolsUrl: 'https://plive.sportswidgets.pro/manager-tools/',
    upstreamProduct: 'LinePros Live',
    bundlePrefix: 'gslive-audit-bundle-',
    legacyBundlePrefixes: ['gslive-player-deep-'],
    dossierDir: 'dossiers',
    aliases: [
      'gslive',
      'gs-live',
      'gs_live',
      'live',
      'plive',
      'linepros live',
      'linepros-live',
      'plive.sportswidgets.pro',
    ],
    channelLabel: 'gsLive tickets',
    settledDataAvailable: true,
    auditNote: 'Settled ticket-level win/profit Z-score and CUSUM screen with BH-FDR control.',
  },
  branding: {
    mode: 'dark',
    accent: '#22c55e',
    surface: '#0b2a1c',
    badgeBg: '#14532d',
    badgeText: '#bbf7d0',
    textOnAccent: '#052e16',
    text: '#e9edf5',
    muted: '#8f9bb0',
    shortTag: 'LIVE',
    wordmark: 'gsLive',
    rasterLogoSource: 'icon-svg',
    tagline: 'In-play execution, latency & settlement integrity',
    iconSvg:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12h4l2.5-6.5L13 18.5 16 11l2 1h4"/><circle cx="19.5" cy="5.5" r="2" fill="currentColor" stroke="none"/></svg>',
  },
  views: [
    {
      id: 'overview',
      label: 'Domain Rollup',
      command: '/gslive',
      description: 'Live tickets, players, alerts, issues and settlement coverage',
      tab: 'overview',
    },
    {
      id: 'alerts',
      label: 'Live Alerts',
      command: '/gslive alerts',
      description: 'Winning-player anomalies & watch list (high|medium|low|watch)',
      tab: 'profiles',
    },
    {
      id: 'issues',
      label: 'Deterministic Issues',
      command: '/gslive issues',
      description: 'gsLive rule-code data quality issues',
      tab: 'ev',
    },
    {
      id: 'recon',
      label: 'Reconciliation',
      command: '/gslive recon',
      description: 'Reconciliation mismatches & basis diagnostics',
      tab: 'ev',
    },
    {
      id: 'settlement',
      label: 'Settlement Oracle',
      command: '/gslive settlement',
      description: 'Settlement oracle coverage & grading checks',
      tab: 'ev',
    },
    {
      id: 'pricing',
      label: 'Pricing Exceptions',
      command: '/gslive pricing',
      description: 'Market pricing exceptions and hold anomalies',
      tab: 'ev',
    },
  ],
  rollupKeys: [
    'tickets',
    'legs',
    'settledTickets',
    'scoredTickets',
    'scoredPlayers',
    'playerAlerts',
    'dossierCount',
    'deterministicIssues',
    'pricingExceptions',
    'linkageClusters',
    'settlementCoverageRate',
    'settlementMismatches',
  ],
  bot: {
    commandAliases: ['gslive', 'live'],
    commandDescription: 'gsLive Live (in-play) domain rollup & links',
    rollupTitle: 'gsLive Live (In-Play) Domain',
    questionHintPattern: /\b(gslive|gs-live|gs_live|plive|in-?play)\b/i,
    subviewsHint: '/gslive alerts|issues|recon|settlement|pricing',
  },
  miniApp: {
    dossierIndexPath: '/reports/dossiers/index.html',
    chipLabel: 'gsLive (plive)',
    metrics: [
      { key: 'tickets', label: 'tickets', format: 'count' },
      { key: 'scoredPlayers', label: 'scored players', format: 'count' },
      { key: 'playerAlerts', label: 'alerts', format: 'count' },
      { key: 'deterministicIssues', label: 'issues', format: 'count' },
      { key: 'settlementCoverageRate', label: 'settlement', format: 'percent' },
      { key: 'pricingExceptions', label: 'pricing exceptions', format: 'count' },
    ],
  },
  customer: gsliveCustomer,
  extractCandidates: (context) =>
    context.playerScores
      .filter((score) => normalizeSeverity(score.severity) !== 'none')
      .map((score) => ({
        playerId: score.playerId,
        agent: score.agent,
        channel: 'tickets',
        source: 'gsLive statistical screen',
        severity: normalizeSeverity(score.severity),
        score: round2(Math.max(score.winZ, score.profitZ)),
        scoreKind: 'statistical_z',
        settledData: 'true',
        tickets: score.tickets,
        legs: 0,
        riskUsd: round2(score.risk),
        profitUsd: round2(score.profit),
        roi: Number.isFinite(score.roi) ? round2(score.roi) : null,
        openRiskUsd: 0,
        flags: score.flags,
        evidence:
          'winZ=' +
          round2(score.winZ) +
          ';profitZ=' +
          round2(score.profitZ) +
          ';winQ=' +
          score.winQ +
          ';profitQ=' +
          score.profitQ,
      })),
  rollup: (context) => ({
    tickets: context.tickets.length,
    legs: context.tickets.reduce((sum, ticket) => sum + ticket.legs.length, 0),
    settledTickets: context.tickets.filter(
      (ticket) =>
        ticket.settlement === 'win' ||
        ticket.settlement === 'loss' ||
        ticket.settlement === 'push' ||
        ticket.settlement === 'partial' ||
        ticket.settlement === 'cashout',
    ).length,
    scoredTickets: context.tickets.filter(isScorableTicket).length,
    scoredPlayers: context.playerScores.length,
    playerAlerts: context.playerScores.filter(
      (score) =>
        score.severity === 'high' || score.severity === 'medium' || score.severity === 'low',
    ).length,
    dossierCount: context.dossierCount,
    deterministicIssues: context.issues.length,
    pricingExceptions: context.marketScores.filter((score) => score.severity !== 'none').length,
    linkageClusters: context.linkageReport.summary.clusters,
    settlementCoverageRate: context.settlementSummary.coverageRate,
    settlementMismatches: context.settlementSummary.mismatches,
  }),
  snapshotRollup: (context) => {
    const domainsRec = isPlainRecord(context.runSummary.domains)
      ? context.runSummary.domains
      : null;
    const gsLiveRec = domainsRec && isPlainRecord(domainsRec.gslive) ? domainsRec.gslive : null;
    const explicitLegs =
      gsLiveRec && typeof gsLiveRec.legs === 'number' && Number.isFinite(gsLiveRec.legs)
        ? gsLiveRec.legs
        : null;
    return {
      tickets: recordNumber(context.runSummary, 'tickets'),
      legs: explicitLegs ?? recordNumber(context.runSummary, 'rawLegs'),
      settledTickets: recordNumber(context.runSummary, 'settledTickets'),
      scoredTickets: recordNumber(context.runSummary, 'scoredTickets'),
      scoredPlayers: recordNumber(context.runSummary, 'scoredPlayers'),
      playerAlerts: recordNumber(context.runSummary, 'playerAlerts'),
      dossierCount: recordNumber(context.runSummary, 'dossierCount'),
      deterministicIssues: recordNumber(context.runSummary, 'deterministicIssues'),
      pricingExceptions: recordNumber(context.runSummary, 'pricingExceptions'),
      linkageClusters: context.linkageClusterCount,
      settlementCoverageRate: recordNumber(context.settlementSummary, 'coverageRate'),
      settlementMismatches: recordNumber(context.settlementSummary, 'mismatches'),
    };
  },
} as const satisfies DomainAdapter<'gslive'>;
