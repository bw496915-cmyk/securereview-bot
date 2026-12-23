import { isScorableTicket } from '../scoring.ts';
import { type DomainAdapter, recordNumber } from './types.ts';

export const gsliveAdapter = {
  spec: {
    id: 'gslive',
    emoji: '🟢',
    label: 'gsLive',
    shortLabel: 'gsLive',
    longLabel: 'gsLive (Live / In-Play)',
    description:
      'Live in-play sportsbook tickets, settlement oracle, reconciliation, linkage rings & execution microstructure',
    managerToolsHost: 'plive.sportswidgets.pro',
    managerToolsOrigin: 'https://plive.sportswidgets.pro',
    managerToolsUrl: 'https://plive.sportswidgets.pro/manager-tools/',
    bundlePrefix: 'gslive-audit-bundle-',
    legacyBundlePrefixes: ['gslive-player-deep-'],
    dossierDir: 'dossiers',
    aliases: ['gslive', 'gs-live', 'gs_live', 'live', 'plive'],
  },
  branding: {
    mode: 'dark',
    accent: '#22c55e',
    surface: '#0b2a1c',
    badgeBg: '#14532d',
    badgeText: '#bbf7d0',
    textOnAccent: '#052e16',
    shortTag: 'LIVE',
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
  rollup: (context) => ({
    tickets: context.tickets.length,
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
  snapshotRollup: (context) => ({
    tickets: recordNumber(context.runSummary, 'tickets'),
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
  }),
} as const satisfies DomainAdapter<'gslive'>;
