import { round2 } from '../math.ts';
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

function ppmChannel(player: { qualificationChannels: string }): string {
  const first = player.qualificationChannels
    .split(';')
    .map((s) => s.trim())
    .find(Boolean);
  return first || 'model_ev';
}

const gsbuilderCustomer: DomainCustomerHooks = {
  presence: (row) => row.inGsBuilder === 'true',
  severity: (row) => (row.ppmSeverity || 'none').toLowerCase(),
  activity: (row) => ({
    activity: num(row.ppmLegs),
    exposure: num(row.ppmProfit),
    flags: 'posEvLegs=' + num(row.ppmPosEvLegs),
  }),
  settledDataAvailable: true,
  note: 'PPM leg-level win/profit/EV screen; corroborated with customer-patterns when available.',
};

export const gsbuilderAdapter = {
  spec: {
    id: 'gsbuilder',
    platform: 'ganchrow',
    platformFlavor: 'prematch',
    emoji: '🟣',
    label: 'gsBuilder',
    shortLabel: 'gsBuilder',
    longLabel: 'gsBuilder (Props & Parlays / PPM)',
    description:
      'Pre-match props, same-game parlays, bookmaker +EV leakage, co-betting chains & dedicated IP cross-ref',
    managerToolsHost: 'ppm.sportswidgets.pro',
    managerToolsOrigin: 'https://ppm.sportswidgets.pro',
    managerToolsUrl: 'https://ppm.sportswidgets.pro/manager-tools/',
    upstreamProduct: 'LinePros Props & SGP',
    bundlePrefix: 'gsbuilder-audit-bundle-',
    legacyBundlePrefixes: ['ppm-audit-bundle-', 'gsbuilder-player-deep-'],
    dossierDir: 'gsbuilder-dossiers',
    aliases: [
      'gsbuilder',
      'gs-builder',
      'gs_builder',
      'builder',
      'ppm',
      'prematch',
      'props-sgp',
      'props & sgp',
      'linepros props & sgp',
      'linepros props-sgp',
      'ppm.sportswidgets.pro',
    ],
    channelLabel: 'gsBuilder PPM legs',
    settledDataAvailable: true,
    auditNote:
      'PPM leg-level win/profit/EV screen; corroborated with customer-patterns when available.',
  },
  branding: {
    mode: 'dark',
    accent: '#a855f7',
    surface: '#1b0d30',
    badgeBg: '#3b0764',
    badgeText: '#e9d5ff',
    textOnAccent: '#090214',
    text: '#e9edf5',
    muted: '#a5b3c7',
    shortTag: 'PREMATCH',
    wordmark: 'gsBuilder',
    rasterLogoSource: 'icon-svg',
    tagline: 'PPM props, parlays & +EV qualification channels',
    iconSvg:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 3 7.5 12 12l9-4.5L12 3Z"/><path d="M3 12.5 12 17l9-4.5"/><path d="M3 17.5 12 22l9-4.5"/></svg>',
  },
  views: [
    {
      id: 'overview',
      label: 'Domain Rollup',
      command: '/gsbuilder',
      description: 'Props/parlays volume, sharp candidates, chains and issues',
      tab: 'overview',
    },
    {
      id: 'ev',
      label: '+EV Leakage',
      command: '/gsbuilder ev',
      description: 'Bookmaker +EV leaking markets & events',
      tab: 'ev',
    },
    {
      id: 'profiles',
      label: 'Sharp Profiles',
      command: '/ppm high|medium|low|watch|profit|burst|linked|overlap',
      description: 'Filterable gsBuilder sharp dossier profiles',
      tab: 'profiles',
    },
    {
      id: 'chains',
      label: 'Firing Chains',
      command: '/gsbuilder chains',
      description: 'Firing-order syndicate chains & rings',
      tab: 'chains',
    },
    {
      id: 'cobet',
      label: 'Co-Bet Evidence',
      command: '/gsbuilder cobet',
      description: 'Lead/lag co-betting pairs and matching plays',
      tab: 'chains',
    },
    {
      id: 'issues',
      label: 'Deterministic Issues',
      command: '/gsbuilder issues',
      description: 'gsBuilder/PPM rule-code data quality issues',
      tab: 'ev',
    },
  ],
  rollupKeys: [
    'legs',
    'tickets',
    'players',
    'overlapPlayers',
    'gsliveFlaggedOverlap',
    'positiveEvLegs',
    'sharpCandidates',
    'coBetLinks',
    'dedicatedIpLinks',
    'issues',
  ],
  bot: {
    commandAliases: ['gsbuilder', 'builder'],
    commandDescription: 'gsBuilder (props, parlays & PPM) domain rollup & links',
    rollupTitle: 'gsBuilder (Props, Parlays & PPM) Domain',
    questionHintPattern: /\b(gsbuilder|gs-builder|gs_builder|builder|ppm|prematch|props?)\b/i,
    subviewsHint: '/gsbuilder ev|medium|low|linked|chains|cobet|issues (alias /builder)',
  },
  miniApp: {
    dossierIndexPath: '/reports/gsbuilder-dossiers/index.html',
    chipLabel: 'gsBuilder (PPM)',
    metrics: [
      { key: 'legs', label: 'legs', format: 'count' },
      { key: 'tickets', label: 'tickets', format: 'count' },
      { key: 'players', label: 'players', format: 'count' },
      { key: 'sharpCandidates', label: 'sharp candidates', format: 'count' },
      { key: 'positiveEvLegs', label: '+EV legs', format: 'count' },
      { key: 'issues', label: 'issues', format: 'count' },
      { key: 'coBetLinks', label: 'co-bet links', format: 'count' },
      { key: 'dedicatedIpLinks', label: 'dedicated IP', format: 'count' },
    ],
  },
  customer: gsbuilderCustomer,
  extractCandidates: (context) => {
    if (!context.ppmReport) return [];
    return context.ppmReport.sharpPlayers
      .filter((player) => normalizeSeverity(player.severity) !== 'none')
      .map((player) => ({
        playerId: player.playerId,
        agent: player.agent,
        channel: ppmChannel(player),
        source: 'gsBuilder PPM screen',
        severity: normalizeSeverity(player.severity),
        score: round2(Math.max(player.winZ, player.profitZ, player.evAlphaZ)),
        scoreKind: 'ppm_signal_z',
        settledData: 'true',
        tickets: player.tickets,
        legs: player.legs,
        riskUsd: round2(player.risk),
        profitUsd: round2(player.profit),
        roi: Number.isFinite(player.roi) ? round2(player.roi) : null,
        openRiskUsd: 0,
        flags: player.qualificationChannels,
        evidence:
          'winZ=' +
          round2(player.winZ) +
          ';profitZ=' +
          round2(player.profitZ) +
          ';evAlphaZ=' +
          round2(player.evAlphaZ) +
          ';positiveEvLegs=' +
          player.positiveEvLegs,
      }));
  },
  rollup: (context) => {
    const summary = context.ppmReport?.summary;
    return {
      legs: summary?.legs ?? 0,
      tickets: summary?.tickets ?? 0,
      players: summary?.players ?? 0,
      overlapPlayers: summary?.gsliveOverlapPlayers ?? 0,
      gsliveFlaggedOverlap: summary?.gsliveFlaggedOverlap ?? 0,
      positiveEvLegs: summary?.positiveEvLegs ?? 0,
      sharpCandidates: summary?.sharpCandidates ?? 0,
      coBetLinks: summary?.coBetLinks ?? 0,
      dedicatedIpLinks: summary?.dedicatedIpLinks ?? 0,
      issues: summary?.issues ?? 0,
    };
  },
  snapshotRollup: (context) => ({
    legs: recordNumber(context.ppmSummary, 'legs'),
    tickets: recordNumber(context.ppmSummary, 'tickets'),
    players: recordNumber(context.ppmSummary, 'players'),
    overlapPlayers: recordNumber(context.ppmSummary, 'gsliveOverlapPlayers'),
    gsliveFlaggedOverlap: recordNumber(context.ppmSummary, 'gsliveFlaggedOverlap'),
    positiveEvLegs: recordNumber(context.ppmSummary, 'positiveEvLegs'),
    sharpCandidates: context.ppmSharpCount,
    coBetLinks: context.ppmCoBetLinkCount,
    dedicatedIpLinks: context.ppmDedicatedIpLinkCount,
    issues: recordNumber(context.ppmSummary, 'issues'),
  }),
} as const satisfies DomainAdapter<'gsbuilder'>;
