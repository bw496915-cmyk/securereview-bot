import { describe, expect, test } from 'bun:test';

import { loadMiniAppFixtureStore } from '../test-support/test-store.ts';
import { WAGER_SIGNAL_CATALOG } from './audit-tool-definitions.ts';
import { callAuditTool } from './audit-tools.ts';
import { buildBetlogMetaReport } from './betlog-meta.ts';
import { auditTicket, runDeterministicAudits } from './checks.ts';
import {
  assignPpmChainIds,
  assignRingClusterIds,
  buildPpmAgentClusterId,
  buildPpmChainId,
  buildRingClusterId,
  extractPpmChainId,
  extractRingClusterId,
  isPpmChainId,
  isRingClusterId,
  isRingOrChainId,
} from './cluster-id.ts';
import { buildClvReport, buildPriceMovementProxy } from './clv.ts';
import { toCsv } from './csv.ts';
import {
  AUDIT_DOMAINS,
  detectDomainFromHostOrFlavor,
  managerToolsBetHistoryUrl,
  normalizeAuditDomain,
  normalizeAuditDomainFilter,
} from './domains.ts';
import { buildAgentSummary, buildPlayerEvidence } from './evidence.ts';
import {
  checkAcceptLatencyAnomalies,
  checkCashoutBounds,
  checkDuplicateLegsInTicket,
  checkDuplicateTicketNumbers,
  checkExtremeOddsMovement,
  checkManualGradingAndInterventions,
  checkPendingWithSettlementData,
  checkStraightResultMismatch,
  checkSupplementalAndFeedSignals,
  checkTimestampOrderAnomalies,
  checkWinToLossRegrade,
} from './extra-checks.ts';
import {
  buildAccountLinkage,
  buildOddsBucketBreakdown,
  buildPlayerForensics,
} from './forensics.ts';
import { buildDashboardHtml, buildDossierHtml } from './html.ts';
import { buildLinkageReport, classifySharedIp, extractHandleStem } from './linkage.ts';
import { loadInput } from './load.ts';
import { buildMarketRegistry, resolveMarketRule } from './market-registry.ts';
import { benjaminiHochberg, normalCdf, upperTailP } from './math.ts';
import { buildMicrostructureReport } from './microstructure.ts';
import { buildMarketContext, normalizeTickets } from './normalize.ts';
import {
  buildPatternArchetypes,
  buildPatternCatalog,
  buildPatternCooccurrence,
  buildPlayerPatterns,
} from './patterns.ts';
import { buildPpmDossierHtml, buildPpmDossierIndexHtml } from './ppm-html.ts';
import { americanToDecimal, buildPpmReport, parsePpmCsvText } from './ppm.ts';
import { runSnapshotPredictions } from './predictor.ts';
import { reconcilePlayerReport } from './reconcile.ts';
import { diagnoseReconciliation } from './reconciliation-diagnostics.ts';
import { runReplay } from './replay.ts';
import { scoreMarketSegments, scorePlayers } from './scoring.ts';
import { runSettlementOracle } from './settlement-oracle.ts';
import {
  bootstrapRoiCi,
  buildPlayerStatistics,
  exactPoissonBinomialUpperTail,
} from './statistics.ts';
import { reconcileSummaryReport } from './summary-reconciliation.ts';
import type { AuditOptions, EventRecord, RawBet, ReportingMetadata } from './types.ts';

const metadata: ReportingMetadata = {
  currency: 'USD',
  marketTemplatesById: {
    '5': { description: 'Total', category: 'Main Lines' },
    '6': { description: 'Spread', category: 'Main Lines' },
  },
  eventsMetadata: {
    sports: { '1': { n: 'Soccer' }, '2': { n: 'Basketball' } },
  },
};

const events: EventRecord[] = [
  { eventId: 'E1', sport: 'Soccer', league: 'Test League', isMajorLeague: false },
  { eventId: 'E2', sport: 'Basketball', league: 'Test League', isMajorLeague: false },
  { eventId: 'E3', sport: 'Hockey', league: 'NHL', isMajorLeague: true },
  { eventId: 'E4', sport: 'Basketball', league: 'COLLEGE BASKETBALL', isMajorLeague: true },
  { eventId: 'E5', sport: 'Football', league: 'NFL', isMajorLeague: true },
  { eventId: 'E6', sport: 'Golf', league: 'GOLF', isMajorLeague: true },
];
const eventMap = new Map(events.map((event) => [event.eventId, event]));

function rawBet(overrides: Partial<RawBet> = {}): RawBet {
  return {
    id: 'leg-1',
    betGroupId: 'ticket-1',
    sequenceNumber: '1',
    partnerUserID: 'PLAYER1',
    userID: '1001',
    profile: 'PLAYER_PLAYER1',
    agent: 'AGENT1',
    sID: '1',
    lID: '10',
    eID: 'E1',
    team1: 'Home',
    team2: 'Away',
    period: 'm',
    bet: '100',
    betDetails: JSON.stringify({ m: 5, k: 1 }),
    fVal: '2',
    fVal_new: '2',
    isWin: '1',
    logTime: '1797138000',
    eventStartTime: '1797138000',
    state: '2',
    calcTime: '1797138100',
    resultTime: '1797138100',
    currency: 'USD',
    ticketNumber: 'T100',
    result: '100',
    reversedCredit: null,
    rrSizeMap: '1',
    betGroupFinalOdds: '2',
    betGroupToWin: '100',
    type: '0',
    betGroupResult: '100',
    marketTypeCategory: 'Main Lines',
    freeBetDetails: null,
    ifBet: null,
    teaserName: null,
    openParlay: null,
    openSpots: null,
    ...overrides,
  };
}

function normalized(raw: RawBet[]) {
  return normalizeTickets(raw, buildMarketContext(metadata, eventMap));
}

const options: AuditOptions = {
  dataDir: 'unused',
  outDir: 'unused',
  minTicketsForPlayer: 10,
  minTicketsForMarket: 20,
};

describe('math helpers', () => {
  test('normal CDF and upper tail', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(upperTailP(0)).toBeCloseTo(0.5, 6);
    expect(upperTailP(-5)).toBeGreaterThan(0.999999);
    expect(upperTailP(Number.NaN)).toBe(1);
  });

  test('Benjamini-Hochberg q-values preserve order and clamp', () => {
    const q = benjaminiHochberg([0.01, 0.04, 0.03, 0.5]);
    expect(q[0]).toBeCloseTo(0.04, 6);
    expect(q[1]).toBeCloseTo(0.053333, 5);
    expect(q[3]).toBeCloseTo(0.5, 6);
    expect(benjaminiHochberg([])).toEqual([]);
  });
});

describe('normalization and deterministic audits', () => {
  test('normalizes a clean straight ticket', () => {
    const [ticket] = normalized([rawBet()]);
    expect(ticket).toBeDefined();
    if (!ticket) return;
    expect(ticket.settlement).toBe('win');
    expect(ticket.oddsProduct).toBe(2);
    expect(ticket.payoutDelta).toBe(0);
    expect(ticket.legs[0]?.marketName).toBe('TOTAL');
    expect(ticket.legs[0]?.sportGroup).toBe('SOCCER');
    expect(auditTicket(ticket, eventMap)).toEqual([]);
  });

  test('flags payout arithmetic mismatch', () => {
    const [ticket] = normalized([rawBet({ betGroupToWin: '80' })]);
    if (!ticket) throw new Error('missing ticket');
    const codes = auditTicket(ticket, eventMap).map((item) => item.code);
    expect(codes).toContain('TO_WIN_MISMATCH');
  });

  test('flags invalid settled price and negative payout', () => {
    const [ticket] = normalized([
      rawBet({
        bet: '102',
        betGroupFinalOdds: '0',
        betGroupToWin: '-102',
        betGroupResult: '0',
        isWin: '-2',
      }),
    ]);
    if (!ticket) throw new Error('missing ticket');
    const codes = auditTicket(ticket, eventMap).map((item) => item.code);
    expect(codes).toContain('INVALID_PRICE_OR_PAYOUT');
  });

  test('allows half-win settlement on a straight bet', () => {
    const [ticket] = normalized([
      rawBet({ betGroupToWin: '80', betGroupResult: '40', result: '40', isWin: '1' }),
    ]);
    if (!ticket) throw new Error('missing ticket');
    expect(ticket.settlement).toBe('partial');
    expect(auditTicket(ticket, eventMap).map((item) => item.code)).not.toContain(
      'SETTLEMENT_CONTRADICTION',
    );
  });

  test('flags a straight settlement contradicting isWin', () => {
    const [ticket] = normalized([
      rawBet({ betGroupToWin: '80', betGroupResult: '50', result: '50', isWin: '0' }),
    ]);
    if (!ticket) throw new Error('missing ticket');
    const codes = auditTicket(ticket, eventMap).map((item) => item.code);
    expect(codes).toContain('SETTLEMENT_CONTRADICTION');
  });

  test('audits a parlay with inconsistent leg outcome and result', () => {
    const leg1 = rawBet({
      id: 'leg-1',
      sequenceNumber: '1',
      type: '1',
      eID: 'E1',
      betGroupFinalOdds: '4',
      betGroupToWin: '300',
      betGroupResult: '-100',
      isWin: '1',
      result: '100',
    });
    const leg2 = rawBet({
      id: 'leg-2',
      sequenceNumber: '2',
      type: '1',
      eID: 'E2',
      sID: '2',
      betDetails: JSON.stringify({ m: 6, k: 2 }),
      betGroupFinalOdds: '4',
      betGroupToWin: '300',
      betGroupResult: '-100',
      isWin: '1',
      result: '100',
    });
    const [ticket] = normalized([leg1, leg2]);
    if (!ticket) throw new Error('missing ticket');
    const codes = auditTicket(ticket, eventMap).map((item) => item.code);
    expect(codes).toContain('SETTLEMENT_CONTRADICTION');
  });

  test('flags odds product mismatch and field inconsistency', () => {
    const leg1 = rawBet({
      id: 'leg-1',
      sequenceNumber: '1',
      type: '1',
      betGroupFinalOdds: '5',
      betGroupToWin: '400',
      betGroupResult: '400',
      bet: '100',
    });
    const leg2 = rawBet({
      id: 'leg-2',
      sequenceNumber: '2',
      type: '1',
      eID: 'E2',
      sID: '2',
      bet: '101',
      betDetails: JSON.stringify({ m: 6, k: 2 }),
      betGroupFinalOdds: '5',
      betGroupToWin: '400',
      betGroupResult: '400',
    });
    const [ticket] = normalized([leg1, leg2]);
    if (!ticket) throw new Error('missing ticket');
    const codes = auditTicket(ticket, eventMap).map((item) => item.code);
    expect(codes).toContain('ODDS_PRODUCT_MISMATCH');
    expect(codes).toContain('INCONSISTENT_TICKET_FIELDS');
  });

  test('runDeterministicAudits aggregates issues', () => {
    const issues = runDeterministicAudits(
      normalized([rawBet({ betGroupFinalOdds: '0', betGroupToWin: '-100' })]),
      eventMap,
    );
    expect(issues.length).toBeGreaterThan(0);
  });

  test('computes exact combinatorial round-robin odds without false odds-product mismatch', () => {
    const odds = ['6.42376', '2.47239', '2.00486', '2.90336'];
    const legs = odds.map((value, idx) =>
      rawBet({
        id: 'rr-leg-' + idx,
        betGroupId: 'rr-ticket',
        sequenceNumber: String(idx + 1),
        type: '1',
        rrSizeMap: '4',
        eID: idx % 2 === 0 ? 'E1' : 'E2',
        fVal: value,
        fVal_new: value,
        bet: '100',
        betGroupFinalOdds: '32.4339',
        betGroupToWin: '3143.39',
        betGroupResult: '-100',
        isWin: '0',
      }),
    );
    const [ticket] = normalized(legs);
    if (!ticket) throw new Error('missing round-robin ticket');
    expect(ticket.oddsProduct).toBeCloseTo(32.4339, 3);
    expect(auditTicket(ticket, eventMap).map((item) => item.code)).not.toContain(
      'ODDS_PRODUCT_MISMATCH',
    );
  });
});

describe('extended deterministic checks', () => {
  test('flags straight leg result differing from ticket result', () => {
    const [ticket] = normalized([rawBet({ betGroupResult: '100', result: '50', isWin: '1' })]);
    if (!ticket) throw new Error('missing ticket');
    const codes = checkStraightResultMismatch(ticket).map((item) => item.code);
    expect(codes).toContain('STRAIGHT_RESULT_MISMATCH');
  });

  test('flags duplicate ticket numbers across groups', () => {
    const tickets = normalized([
      rawBet({ id: 'leg-a', betGroupId: 'ticket-a', ticketNumber: 'T-DUP' }),
      rawBet({ id: 'leg-b', betGroupId: 'ticket-b', ticketNumber: 'T-DUP' }),
    ]);
    const issues = checkDuplicateTicketNumbers(tickets);
    expect(issues).toHaveLength(2);
    expect(issues[0]?.code).toBe('DUPLICATE_TICKET_NUMBER');
  });

  test('flags duplicate event-market-period legs in one ticket', () => {
    const leg1 = rawBet({
      id: 'leg-1',
      sequenceNumber: '1',
      type: '1',
      betGroupFinalOdds: '4',
      betGroupToWin: '300',
      betGroupResult: '300',
    });
    const leg2 = rawBet({
      id: 'leg-2',
      sequenceNumber: '2',
      type: '1',
      betGroupFinalOdds: '4',
      betGroupToWin: '300',
      betGroupResult: '300',
    });
    const [ticket] = normalized([leg1, leg2]);
    if (!ticket) throw new Error('missing ticket');
    const codes = checkDuplicateLegsInTicket(ticket).map((item) => item.code);
    expect(codes).toContain('DUPLICATE_LEG_IN_TICKET');
  });

  test('flags extreme opening-to-final odds movement', () => {
    const [ticket] = normalized([
      rawBet({
        fVal: '2',
        fVal_new: '5',
        betGroupFinalOdds: '5',
        betGroupToWin: '400',
        betGroupResult: '400',
      }),
    ]);
    if (!ticket) throw new Error('missing ticket');
    const codes = checkExtremeOddsMovement(ticket).map((item) => item.code);
    expect(codes).toContain('EXTREME_ODDS_MOVEMENT');
  });

  test('flags win-to-loss regrades, manual interventions, timestamp order, pending settlement data, and cashout bounds', () => {
    const [regraded] = normalized([
      rawBet({
        bet: '100',
        betGroupToWin: '150',
        betGroupResult: '-100',
        result: '-100',
        isWin: '0',
        reversedCredit: '250',
        eventResult: 'manually graded',
        manualLogExists: '1',
      }),
    ]);
    if (!regraded) throw new Error('missing regraded');
    expect(checkWinToLossRegrade(regraded).map((i) => i.code)).toContain('WIN_TO_LOSS_REGRADE');
    const manualCodes = checkManualGradingAndInterventions(regraded).map((i) => i.code);
    expect(manualCodes).toContain('MANUALLY_GRADED_SETTLEMENT');
    expect(manualCodes).toContain('MANUAL_LOG_INTERVENTION');

    const [timeBad] = normalized([
      rawBet({
        logTime: '1797139000',
        eventStartTime: '1797138500',
        resultTime: '1797138200',
        calcTime: '1797138200',
      }),
    ]);
    if (!timeBad) throw new Error('missing timeBad');
    const timeCodes = checkTimestampOrderAnomalies(timeBad).map((i) => i.code);
    expect(timeCodes).toContain('BET_LOGGED_AFTER_RESULT');
    expect(timeCodes).toContain('SETTLED_BEFORE_EVENT_START');

    const [pendingDirty] = normalized([
      rawBet({
        state: '1',
        betGroupResult: '-90',
        calcTime: '1797140000',
      }),
    ]);
    if (!pendingDirty) throw new Error('missing pendingDirty');
    expect(checkPendingWithSettlementData(pendingDirty).map((i) => i.code)).toContain(
      'PENDING_WITH_SETTLEMENT_DATA',
    );

    const [badCashout] = normalized([
      rawBet({
        state: '3',
        bet: '100',
        betGroupToWin: '100',
        betGroupResult: '150',
      }),
    ]);
    if (!badCashout) throw new Error('missing badCashout');
    expect(checkCashoutBounds(badCashout).map((i) => i.code)).toContain(
      'CASHOUT_RESULT_OUT_OF_RANGE',
    );
  });

  test('flags MANUAL_LINE_WAGER for hasManualLine=true or wagertype=1155 and categorizes under other_flags', async () => {
    const [manualFlag, manualType, normal] = normalized([
      rawBet({
        id: 'leg-manual-flag',
        betGroupId: 'ticket-manual-flag',
        ticketNumber: 'TM1',
        hasManualLine: true,
      }),
      rawBet({
        id: 'leg-manual-type',
        betGroupId: 'ticket-manual-type',
        ticketNumber: 'TM2',
        wagertype: '1155',
      }),
      rawBet({
        id: 'leg-normal',
        betGroupId: 'ticket-normal',
        ticketNumber: 'TN1',
        hasManualLine: false,
        wagertype: '100',
      }),
    ]);
    if (!manualFlag || !manualType || !normal) throw new Error('missing tickets');
    expect(checkSupplementalAndFeedSignals(manualFlag).map((i) => i.code)).toContain(
      'MANUAL_LINE_WAGER',
    );
    expect(checkSupplementalAndFeedSignals(manualType).map((i) => i.code)).toContain(
      'MANUAL_LINE_WAGER',
    );
    expect(checkSupplementalAndFeedSignals(normal).map((i) => i.code)).not.toContain(
      'MANUAL_LINE_WAGER',
    );
    expect(WAGER_SIGNAL_CATALOG.MANUAL_LINE_WAGER?.label).toContain('Manual');

    const baseStore = await loadMiniAppFixtureStore();
    const issueRecords = checkSupplementalAndFeedSignals(manualType).map((item) =>
      Object.fromEntries(Object.entries(item).map(([k, v]) => [k, String(v ?? '')])),
    );
    const res = (await callAuditTool(
      'wager_issues',
      { code: 'MANUAL_LINE_WAGER' },
      {
        store: {
          ...baseStore,
          issues: issueRecords,
        },
      },
    )) as { findings?: Array<{ code: string; category: string }> };
    expect(res.findings?.[0]).toMatchObject({
      code: 'MANUAL_LINE_WAGER',
      category: 'other_flags',
    });
  });
});

describe('winning-player and market scoring', () => {
  function makeHistory(wins: number, losses: number): RawBet[] {
    const rows: RawBet[] = [];
    for (let i = 0; i < wins + losses; i += 1) {
      const won = i < wins;
      rows.push(
        rawBet({
          id: 'leg-' + i,
          betGroupId: 'ticket-' + i,
          ticketNumber: 'T' + i,
          eID: i === 0 ? 'E1' : 'SOC-' + i,
          isWin: won ? '1' : '0',
          betGroupResult: won ? '100' : '-100',
          result: won ? '100' : '-100',
        }),
      );
    }
    return rows;
  }

  test('screens a persistently profitable player', () => {
    const scores = scorePlayers(normalized(makeHistory(17, 3)), options);
    expect(scores).toHaveLength(1);
    const score = scores[0];
    expect(score?.wins).toBe(17);
    expect(score?.profit).toBe(1400);
    expect(score?.winZ).toBeGreaterThan(3);
    expect(score?.severity).not.toBe('none');
    expect(score?.cusumWinPeak).toBeGreaterThan(0);
    expect(score?.cusumWinRatio).toBeGreaterThan(0);
  });

  test('screens a market segment with excess wins', () => {
    const scores = scoreMarketSegments(normalized(makeHistory(17, 3)), options);
    expect(scores).toHaveLength(1);
    const score = scores[0];
    expect(score?.tickets).toBe(20);
    expect(score?.hold).toBeLessThan(0);
    expect(score?.winZ).toBeGreaterThan(3);
    expect(score?.severity).not.toBe('none');
  });

  test('ignores free bets and pending tickets while scoring settled reversed-credit losses', () => {
    const raw = [
      ...makeHistory(17, 3),
      rawBet({
        id: 'free-leg',
        betGroupId: 'free-ticket',
        freeBetDetails: '{"freeBetId":1}',
      }),
      rawBet({
        id: 'pending-leg',
        betGroupId: 'pending-ticket',
        state: '1',
        betGroupResult: '',
      }),
      rawBet({
        id: 'rev-loss-leg',
        betGroupId: 'rev-loss-ticket',
        isWin: '0',
        betGroupResult: '-100',
        result: '-100',
        reversedCredit: '100',
      }),
    ];
    const scores = scorePlayers(normalized(raw), options);
    expect(scores[0]?.tickets).toBe(21);
    expect(scores[0]?.losses).toBe(4);
  });
});

describe('evidence and agent rollup', () => {
  function history(wins: number, losses: number): RawBet[] {
    const rows: RawBet[] = [];
    for (let i = 0; i < wins + losses; i += 1) {
      const won = i < wins;
      rows.push(
        rawBet({
          id: 'leg-' + i,
          betGroupId: 'ticket-' + i,
          ticketNumber: 'T' + i,
          eID: i === 0 ? 'E1' : 'SOC-' + i,
          isWin: won ? '1' : '0',
          betGroupResult: won ? '100' : '-100',
          result: won ? '100' : '-100',
        }),
      );
    }
    return rows;
  }

  test('builds ticket evidence for flagged players', () => {
    const majorEvents: EventRecord[] = [
      { eventId: 'E1', sport: 'Football', league: 'NFL', isMajorLeague: true },
    ];
    const majorMap = new Map(majorEvents.map((event) => [event.eventId, event]));
    const tickets = normalizeTickets(history(17, 3), buildMarketContext(metadata, majorMap));
    expect(tickets[0]?.legs[0]?.sportGroup).toBe('NFL');
    expect(tickets[0]?.legs[0]?.sportName).toBe('FOOTBALL');
    expect(tickets[0]?.legs[0]?.leagueName).toBe('NFL');
    const scores = scorePlayers(tickets, options);
    const evidence = buildPlayerEvidence(tickets, scores);
    expect(evidence).toHaveLength(20);
    expect(evidence[0]?.playerId).toBe('PLAYER1');
    expect(evidence[0]?.expectedWinProb).toBeCloseTo(0.5, 6);
    expect(evidence[0]?.ticketSport).toBe('FOOTBALL');
    expect(evidence[0]?.ticketLeague).toBe('NFL');
    expect(evidence[0]?.ticketMarketId).toBe('5');
    expect(evidence[0]?.ticketMarket).toBe('TOTAL');
  });

  test('flags report reconciliation differences', () => {
    const tickets = normalized(history(17, 3));
    const result = reconcilePlayerReport(
      tickets,
      [
        {
          partnerUserId: 'PLAYER1',
          userId: '1001',
          agent: 'AGENT1',
          risk: 2000,
          bet: 2000,
          toWin: 2000,
          profit: -1000,
          wagerCount: 20,
          legCount: 20,
        },
      ],
      1797138000,
      1797138000,
    );
    expect(result.summary.mismatches).toBe(1);
    expect(result.rows[0]?.match).toBe(false);
    expect(result.rows[0]?.profitDiff).toBe(400);
  });

  test('matches report totals when a player reconciles on another timestamp basis', () => {
    const raw = history(17, 3).map((row) => ({
      ...row,
      eventStartTime: '1797000000',
      calcTime: '1797138000',
    }));
    const tickets = normalized(raw);
    const result = reconcilePlayerReport(
      tickets,
      [
        {
          partnerUserId: 'PLAYER1',
          userId: '1001',
          agent: 'AGENT1',
          risk: 2000,
          bet: 2000,
          toWin: 2000,
          profit: -1400,
          wagerCount: 20,
          legCount: 20,
        },
      ],
      1797138000,
      1797138000,
    );
    expect(result.summary.mismatches).toBe(0);
    expect(result.rows[0]?.match).toBe(true);
    expect(result.rows[0]?.note).toBe('timing_basis_matched:calcTime');
  });

  test('builds agent summary with flagged player count', () => {
    const tickets = normalized(history(17, 3));
    const scores = scorePlayers(tickets, options);
    const agents = buildAgentSummary(tickets, scores);
    expect(agents).toHaveLength(1);
    expect(agents[0]?.agent).toBe('AGENT1');
    expect(agents[0]?.flaggedPlayers).toBe(1);
    expect(agents[0]?.topFlaggedPlayer).toBe('PLAYER1');
  });
});

describe('deep forensics and diagnostics', () => {
  function history(wins: number, losses: number): RawBet[] {
    const rows: RawBet[] = [];
    for (let i = 0; i < wins + losses; i += 1) {
      const won = i < wins;
      rows.push(
        rawBet({
          id: 'leg-' + i,
          betGroupId: 'ticket-' + i,
          ticketNumber: 'T' + i,
          eID: i === 0 ? 'E1' : 'SOC-' + i,
          isWin: won ? '1' : '0',
          betGroupResult: won ? '100' : '-100',
          result: won ? '100' : '-100',
        }),
      );
    }
    return rows;
  }

  test('builds deep player forensic metrics', () => {
    const tickets = normalized(history(17, 3));
    const scores = scorePlayers(tickets, options);
    const rows = buildPlayerForensics(tickets, scores);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.profit).toBe(1400);
    expect(rows[0]?.profitExcludingTopWin).toBe(1300);
    expect(rows[0]?.longestWinStreak).toBeGreaterThan(0);
    expect(rows[0]?.stakeHhi).toBeCloseTo(0.05, 6);
  });

  test('builds odds bucket breakdown and linkage flags', () => {
    const rowsA = history(17, 3).map((row) => ({ ...row, userGroupId: 'GROUP1' }));
    const rowsB = history(17, 3).map((row) => ({
      ...row,
      id: 'b-' + row.id,
      betGroupId: 'b-' + row.betGroupId,
      ticketNumber: 'B' + row.ticketNumber,
      partnerUserID: 'PLAYER2',
      userId: '1002',
      agent: 'AGENT2',
      userGroupId: 'GROUP1',
    }));
    const tickets = normalized([...rowsA, ...rowsB]);
    const scores = scorePlayers(tickets, options);
    const buckets = buildOddsBucketBreakdown(tickets, scores);
    expect(buckets.some((row) => row.playerId === 'PLAYER1' && row.bucket === '1.5-2')).toBe(true);
    const linkage = buildAccountLinkage(tickets, scores);
    const first = linkage.find((row) => row.playerId === 'PLAYER1');
    expect(first?.sameGroupFlaggedPeers).toContain('PLAYER2');
    expect(first?.flags).toContain('multiple_flagged_same_user_group');
  });

  test('diagnoses reconciliation basis differences', () => {
    const tickets = normalized(history(17, 3));
    const rows = diagnoseReconciliation(
      tickets,
      [
        {
          partnerUserId: 'PLAYER1',
          userId: '1001',
          agent: 'AGENT1',
          risk: 2000,
          bet: 2000,
          toWin: 2000,
          profit: -1000,
          wagerCount: 20,
          legCount: 20,
        },
      ],
      1797138000,
      1797138000,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.causeHint).toBeTruthy();
  });

  test('computes exact Poisson-binomial tail and bootstrap ROI interval', () => {
    expect(exactPoissonBinomialUpperTail([0.5, 0.5], 2)).toBeCloseTo(0.25, 10);
    expect(exactPoissonBinomialUpperTail([0.5, 0.5], 1)).toBeCloseTo(0.75, 10);
    expect(exactPoissonBinomialUpperTail([0.5, 0.5], 0)).toBe(1);
    const ci = bootstrapRoiCi([100, 100, -100, 100, -100], [100, 100, 100, 100, 100], 200, 7);
    expect(ci.iterations).toBe(200);
    expect(ci.low).toBeLessThanOrEqual(ci.high);
  });

  test('builds exact player statistics', () => {
    const tickets = normalized(history(17, 3));
    const scores = scorePlayers(tickets, options);
    const stats = buildPlayerStatistics(tickets, scores, 10);
    expect(stats).toHaveLength(1);
    expect(stats[0]?.exactWinP).toBeCloseTo(0.001288, 5);
    expect(stats[0]?.exactWinQ).toBeLessThan(0.01);
    expect(stats[0]?.bootstrapIterations).toBe(500);
  });

  test('reconciles summary report segments', () => {
    const tickets = normalized(history(17, 3));
    const summaryRow = {
      sport: 'SOCCER',
      marketTypeCategory: 'MAIN LINES',
      wagerType: 'TOTAL',
      risk: 2000,
      bet: 2000,
      toWin: 2000,
      profit: -1400,
      wagerCount: 20,
      legCount: 20,
    };
    const ok = reconcileSummaryReport(tickets, [summaryRow], 1797138000, 1797138000);
    expect(ok.summary.mismatches).toBe(0);
    const bad = reconcileSummaryReport(
      tickets,
      [{ ...summaryRow, profit: -1000 }],
      1797138000,
      1797138000,
    );
    expect(bad.summary.mismatches).toBe(1);
    expect(bad.rows[0]?.match).toBe(false);
  });

  test('matches summary report segments on a non-primary timestamp basis', () => {
    const raw = history(17, 3).map((row) => ({
      ...row,
      eventStartTime: '1797000000',
      calcTime: '1797138000',
    }));
    const tickets = normalized(raw);
    const summaryRow = {
      sport: 'SOCCER',
      marketTypeCategory: 'MAIN LINES',
      wagerType: 'TOTAL',
      risk: 2000,
      bet: 2000,
      toWin: 2000,
      profit: -1400,
      wagerCount: 20,
      legCount: 20,
    };
    const result = reconcileSummaryReport(tickets, [summaryRow], 1797138000, 1797138000);
    expect(result.summary.mismatches).toBe(0);
    expect(result.rows[0]?.note).toBe('timing_basis_matched:calcTime');
  });

  test('extracts player behavior patterns and catalog', () => {
    const tickets = normalized(history(17, 3));
    const scores = scorePlayers(tickets, options);
    const patterns = buildPlayerPatterns(tickets, scores);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]?.tickets).toBe(20);
    expect(patterns[0]?.patterns).toContain('burst_bettor');
    const catalog = buildPatternCatalog(patterns);
    expect(catalog.some((row) => row.pattern === 'burst_bettor')).toBe(true);
  });

  test('runs chronological replay without lookahead and builds snapshots', () => {
    const base = 1797138000;
    const pastRows = history(9, 1).map((row) => ({
      ...row,
      logTime: String(base - 3600),
      calcTime: String(base - 3600),
      eventStartTime: String(base - 7200),
    }));
    const futureRows = history(5, 0).map((row, index) => ({
      ...row,
      id: 'future-' + index,
      betGroupId: 'future-ticket-' + index,
      ticketNumber: 'F' + index,
      logTime: String(base + 3600),
      calcTime: String(base + 7200),
      eventStartTime: String(base + 3600),
    }));
    const tickets = normalized([...pastRows, ...futureRows]);
    const replay = runReplay(tickets, {
      cutoffStart: base,
      cutoffEnd: base,
      horizonSeconds: 86400,
      minTickets: 5,
    });
    expect(replay.events).toHaveLength(1);
    expect(replay.alerts.length).toBeGreaterThan(0);
    expect(replay.alerts[0]?.futurePositive).toBe(1);
    expect(replay.snapshots.length).toBeGreaterThan(0);
  });

  test('trains a snapshot logistic model and emits predictions', () => {
    const base = 1797138000;
    const pastRows = history(9, 1).map((row) => ({
      ...row,
      logTime: String(base - 3600),
      calcTime: String(base - 3600),
      eventStartTime: String(base - 7200),
    }));
    const futureRows = history(5, 0).map((row, index) => ({
      ...row,
      id: 'future-' + index,
      betGroupId: 'future-ticket-' + index,
      ticketNumber: 'F' + index,
      logTime: String(base + 3600),
      calcTime: String(base + 7200),
      eventStartTime: String(base + 3600),
    }));
    const pastTickets = normalized(pastRows);
    const allTickets = normalized([...pastRows, ...futureRows]);
    const pastScores = scorePlayers(pastTickets, options);
    const patternRows = buildPlayerPatterns(pastTickets, pastScores);
    const replay = runReplay(allTickets, {
      cutoffStart: base,
      cutoffEnd: base,
      horizonSeconds: 86400,
      minTickets: 5,
    });
    const result = runSnapshotPredictions(replay.snapshots, patternRows, pastScores);
    expect(result.model.trainingInstances).toBeGreaterThan(0);
    expect(result.predictions).toHaveLength(1);
    expect(result.predictions[0]?.predictedPositiveProb).toBeGreaterThanOrEqual(0);
    expect(result.predictions[0]?.predictedPositiveProb).toBeLessThanOrEqual(1);
  });

  test('independently reconstructs settlement outcomes', () => {
    const [clean] = normalized([
      rawBet({
        betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
        eventResult: '2-1(1-0 1-1)',
        isWin: '1',
        state: '2',
        type: '0',
        marketTypeCategory: 'Main Lines',
      }),
    ]);
    if (!clean) throw new Error('missing ticket');
    const ok = runSettlementOracle([clean]);
    expect(ok.summary.covered).toBe(1);
    expect(ok.summary.mismatches).toBe(0);

    const [bad] = normalized([
      rawBet({
        betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
        eventResult: '2-1(1-0 1-1)',
        isWin: '0',
        state: '2',
        type: '0',
        marketTypeCategory: 'Main Lines',
      }),
    ]);
    if (!bad) throw new Error('missing ticket');
    const mismatch = runSettlementOracle([bad]);
    expect(mismatch.summary.mismatches).toBe(1);

    const [voided] = normalized([
      rawBet({ period: 'h1', eventResult: 'settled directly', isWin: '-2', state: '2', type: '0' }),
    ]);
    if (!voided) throw new Error('missing void ticket');
    const skipped = runSettlementOracle([voided]);
    expect(skipped.summary.skippedByReason.settled_directly).toBe(1);

    const [deadHeat] = normalized([
      rawBet({
        id: 'leg-dh',
        betGroupId: 'ticket-dh',
        eventResult: 'Dead Heat (2-way tie)',
        isWin: '1',
        state: '2',
        type: '0',
      }),
    ]);
    if (!deadHeat) throw new Error('missing dead heat ticket');
    const dhResult = runSettlementOracle([deadHeat]);
    expect(dhResult.summary.skippedByReason.dead_heat).toBe(1);
    expect(dhResult.summary.mismatches).toBe(0);
  });

  test('grades exact/anything-but, double chance, outrights and four-segment HT/FT correctly', () => {
    const exact = [
      rawBet({
        id: 'leg-exact-1',
        betGroupId: 'ticket-exact-1',
        betDetails: JSON.stringify({ m: 10, k: 3, sk: 1 }),
        eventResult: '2-1(1-0 1-1)',
        isWin: '1',
      }),
      rawBet({
        id: 'leg-exact-2',
        betGroupId: 'ticket-exact-2',
        betDetails: JSON.stringify({ m: 10, k: 3, sk: 2 }),
        eventResult: '2-1(1-0 1-1)',
        isWin: '0',
      }),
      rawBet({
        id: 'leg-exact-3',
        betGroupId: 'ticket-exact-3',
        betDetails: JSON.stringify({ m: 10, k: 2, sk: 2 }),
        eventResult: '2-1(1-0 1-1)',
        isWin: '1',
      }),
    ];
    const exactResult = runSettlementOracle(normalized(exact));
    expect(exactResult.summary.covered).toBe(3);
    expect(exactResult.summary.mismatches).toBe(0);

    const [doubleChance] = normalized([
      rawBet({
        id: 'leg-dc',
        betGroupId: 'ticket-dc',
        betDetails: JSON.stringify({ m: 2, k: 3, sk: 1 }),
        eventResult: '2-1(1-0 1-1)',
        isWin: '1',
      }),
    ]);
    if (!doubleChance) throw new Error('missing double chance');
    const dc = runSettlementOracle([doubleChance]);
    expect(dc.summary.covered).toBe(1);
    expect(dc.summary.mismatches).toBe(0);

    const [outright] = normalized([
      rawBet({
        id: 'leg-outright',
        betGroupId: 'ticket-outright',
        betDetails: JSON.stringify({ m: 30, k: 100, sk: 1 }),
        eventResult: 'in the money (1st place)',
        isWin: '1',
        marketTypeCategory: 'Outrights',
      }),
    ]);
    if (!outright) throw new Error('missing outright');
    const outrightResult = runSettlementOracle([outright]);
    expect(outrightResult.summary.covered).toBe(1);
    expect(outrightResult.summary.mismatches).toBe(0);

    const [htft] = normalized([
      rawBet({
        id: 'leg-htft',
        betGroupId: 'ticket-htft',
        betDetails: JSON.stringify({ m: 17, k: 1, sk: 1, d: '1/1' }),
        eventResult: '30-20(3-3 10-3 7-14 10-0)',
        isWin: '1',
        sID: '2',
        eID: 'E5',
      }),
    ]);
    if (!htft) throw new Error('missing htft');
    const htftResult = runSettlementOracle([htft]);
    expect(htftResult.summary.covered).toBe(1);
    expect(htftResult.summary.mismatches).toBe(0);

    const [h1Exact] = normalized([
      rawBet({
        id: 'leg-h1-exact',
        betGroupId: 'ticket-h1-exact',
        period: 'h1',
        betDetails: JSON.stringify({ m: 10, k: 1, sk: 1 }),
        eventResult: '(0-1 -)',
        isWin: '1',
      }),
    ]);
    if (!h1Exact) throw new Error('missing h1 exact');
    const h1 = runSettlementOracle([h1Exact]);
    expect(h1.summary.covered).toBe(1);
    expect(h1.summary.mismatches).toBe(0);

    const [voidMismatch] = normalized([
      rawBet({
        id: 'leg-void-mismatch',
        betGroupId: 'ticket-void-mismatch',
        betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
        eventResult: 'no action',
        isWin: '1',
      }),
    ]);
    if (!voidMismatch) throw new Error('missing void mismatch');
    const voidCheck = runSettlementOracle([voidMismatch]);
    expect(voidCheck.summary.mismatches).toBe(1);

    const [voidMatch] = normalized([
      rawBet({
        id: 'leg-void-match',
        betGroupId: 'ticket-void-match',
        eventResult: 'no action',
        isWin: '-2',
      }),
    ]);
    if (!voidMatch) throw new Error('missing void match');
    const voidOk = runSettlementOracle([voidMatch]);
    expect(voidOk.summary.covered).toBe(1);
    expect(voidOk.summary.mismatches).toBe(0);
  });

  test('reconstructs extended market kinds from domain metadata', () => {
    const cases = [
      rawBet({
        sID: '2',
        eID: 'E2',
        betDetails: JSON.stringify({ m: 7, k: 90.5, sk: 1 }),
        eventResult: '89-81(39-25 34-48 16-8)',
        isWin: '0',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-2',
        betGroupId: 'ticket-2',
        sID: '2',
        eID: 'E2',
        period: 's5',
        betDetails: JSON.stringify({ m: 17, k: 8, sk: 1, d: 'X/2' }),
        eventResult: '24-27(7-3 3-7 7-7 7-10)',
        isWin: '1',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-3',
        betGroupId: 'ticket-3',
        sID: '2',
        eID: 'E2',
        period: 'm',
        betDetails: JSON.stringify({ m: 448, k: 5, sk: 1, d: '21-30' }),
        eventResult: '13-10(0-0 7-3 3-7 3-0)',
        isWin: '1',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-4',
        betGroupId: 'ticket-4',
        sID: '2',
        eID: 'E2',
        period: 'm',
        betDetails: JSON.stringify({ m: 72, k: 2.5, sk: 1 }),
        eventResult: '1-2(4-6 7-5 3-6)',
        isWin: '1',
        state: '2',
        type: '0',
      }),
    ];
    const tickets = normalized(cases);
    const result = runSettlementOracle(tickets);
    expect(result.summary.covered).toBe(4);
    expect(result.summary.mismatches).toBe(0);
  });

  test('decodes exact margin, exact score, and winning-margin band keys', () => {
    const tickets = normalized([
      rawBet({
        sID: '2',
        eID: 'E2',
        betDetails: JSON.stringify({ m: 11, k: 1, sk: 1 }),
        eventResult: '1-2(1-2 0-0)',
        isWin: '1',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-16a',
        betGroupId: 'ticket-16a',
        sID: '2',
        eID: 'E2',
        betDetails: JSON.stringify({ m: 16, k: 393216, sk: 1 }),
        eventResult: '2-0(6-2 6-0)',
        isWin: '1',
        period: 's2',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-16b',
        betGroupId: 'ticket-16b',
        eID: 'E1',
        betDetails: JSON.stringify({ m: 16, k: 65536, sk: 1 }),
        eventResult: '2-2(0-0 1-0 0-1 1-0 0-1)',
        isWin: '1',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-60a',
        betGroupId: 'ticket-60a',
        sID: '2',
        eID: 'E2',
        betDetails: JSON.stringify({ m: 60, k: 65542, sk: 1 }),
        eventResult: '24-27(7-3 3-7 7-7 7-10)',
        isWin: '1',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-60b',
        betGroupId: 'ticket-60b',
        sID: '2',
        eID: 'E2',
        betDetails: JSON.stringify({ m: 60, k: -655372, sk: 1 }),
        eventResult: '(0-0 14-3 0-14 6-3 -)',
        isWin: '1',
        period: 'h1',
        state: '2',
        type: '0',
      }),
    ]);
    const result = runSettlementOracle(tickets);
    expect(result.summary.covered).toBe(5);
    expect(result.summary.mismatches).toBe(0);
  });

  test('applies sport-aware period aggregation for h1 markets', () => {
    const tickets = normalized([
      rawBet({
        id: 'leg-hockey',
        betGroupId: 'ticket-hockey',
        eID: 'E3',
        betDetails: JSON.stringify({ m: 1, k: 3, sk: '' }),
        eventResult: '(2-0 1-2 0-1 -)',
        isWin: '1',
        period: 'h1',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-college',
        betGroupId: 'ticket-college',
        eID: 'E4',
        betDetails: JSON.stringify({ m: 6, k: 1.5, sk: 2 }),
        eventResult: '(38-35 11-16 -)',
        isWin: '0',
        period: 'h1',
        state: '2',
        type: '0',
      }),
    ]);
    const result = runSettlementOracle(tickets);
    expect(result.summary.covered).toBe(2);
    expect(result.summary.mismatches).toBe(0);
  });

  test('applies adaptive h2 aggregation including overtime segments', () => {
    const tickets = normalized([
      rawBet({
        id: 'leg-h2-football',
        betGroupId: 'ticket-h2-football',
        eID: 'E5',
        betDetails: JSON.stringify({ m: 6, k: 10.5, sk: 2 }),
        eventResult: '35-33(0-0 14-3 0-14 6-3 15-13)',
        isWin: '0',
        period: 'h2',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-h2-halves',
        betGroupId: 'ticket-h2-halves',
        eID: 'E2',
        betDetails: JSON.stringify({ m: 6, k: 0, sk: 2 }),
        eventResult: '100-85(49-39 51-46)',
        isWin: '0',
        period: 'h2',
        state: '2',
        type: '0',
      }),
    ]);
    const result = runSettlementOracle(tickets);
    expect(result.summary.covered).toBe(2);
    expect(result.summary.mismatches).toBe(0);
  });

  test('settles quarter lines and signed golf scores', () => {
    const tickets = normalized([
      rawBet({
        id: 'leg-quarter',
        betGroupId: 'ticket-quarter',
        eID: 'E2',
        betDetails: JSON.stringify({ m: 5, k: 2.25, sk: 1 }),
        eventResult: '0-3(0-1 0-2)',
        isWin: '1',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-golf',
        betGroupId: 'ticket-golf',
        eID: 'E6',
        betDetails: JSON.stringify({ m: 3, k: 2, sk: '' }),
        eventResult: '0--6(0-0 0-0 0-0 0--6)',
        isWin: '1',
        period: 's4',
        state: '2',
        type: '0',
      }),
    ]);
    const result = runSettlementOracle(tickets);
    expect(result.summary.covered).toBe(2);
    expect(result.summary.mismatches).toBe(0);
  });

  test('applies quarter-line half settlement for totals and spreads', () => {
    const tickets = normalized([
      rawBet({
        id: 'leg-q-total-win',
        betGroupId: 'ticket-q-total-win',
        betDetails: JSON.stringify({ m: 5, k: 2.75, sk: 1 }),
        eventResult: '0-3(0-1 0-2)',
        isWin: '1',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-q-total-loss',
        betGroupId: 'ticket-q-total-loss',
        betDetails: JSON.stringify({ m: 5, k: 2.75, sk: 2 }),
        eventResult: '0-3(0-1 0-2)',
        isWin: '0',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-q-spread-win',
        betGroupId: 'ticket-q-spread-win',
        betDetails: JSON.stringify({ m: 6, k: 0.25, sk: 1 }),
        eventResult: '1-1(1-0 0-1)',
        isWin: '1',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-q-spread-loss',
        betGroupId: 'ticket-q-spread-loss',
        betDetails: JSON.stringify({ m: 6, k: -0.25, sk: 2 }),
        eventResult: '1-1(1-0 0-1)',
        isWin: '1',
        period: 'm',
        state: '2',
        type: '0',
      }),
    ]);
    const result = runSettlementOracle(tickets);
    expect(result.summary.covered).toBe(4);
    expect(result.summary.mismatches).toBe(0);
  });

  test('settles outright money-result tokens and void status markers', () => {
    const tickets = normalized([
      rawBet({
        id: 'leg-out-out',
        betGroupId: 'ticket-out-out',
        betDetails: JSON.stringify({ m: 30, k: 130480, sk: 1, d: 'Player' }),
        eventResult: 'out of the money',
        isWin: '0',
        period: 'm',
        state: '2',
        type: '0',
        marketTypeCategory: 'OUTRIGHTS',
      }),
      rawBet({
        id: 'leg-in-out',
        betGroupId: 'ticket-in-out',
        betDetails: JSON.stringify({ m: 30, k: 172471, sk: 1, d: 'Player' }),
        eventResult: 'in the money (1st place)',
        isWin: '1',
        period: 'm',
        state: '2',
        type: '0',
        marketTypeCategory: 'OUTRIGHTS',
      }),
      rawBet({
        id: 'leg-no-action',
        betGroupId: 'ticket-no-action',
        betDetails: JSON.stringify({ m: 5, k: 2.5, sk: 1 }),
        eventResult: 'no action',
        isWin: '-2',
        period: 'm',
        state: '2',
        type: '0',
      }),
      rawBet({
        id: 'leg-confirm-failed',
        betGroupId: 'ticket-confirm-failed',
        betDetails: JSON.stringify({ m: 6, k: 1.5, sk: 1 }),
        eventResult: 'Supplemental bet confirmation failed',
        isWin: '-2',
        period: 'm',
        state: '2',
        type: '0',
      }),
    ]);
    const result = runSettlementOracle(tickets);
    expect(result.summary.covered).toBe(4);
    expect(result.summary.mismatches).toBe(0);
    expect(result.summary.pushes).toBe(2);
  });

  test('settles total-point-band open-ended descriptors', () => {
    const tickets = normalized([
      rawBet({
        betDetails: JSON.stringify({ m: 448, k: 3, sk: 1, d: '71 Or More' }),
        eventResult: '30-24(7-7 10-3 3-7 10-7)',
        isWin: '0',
        period: 'm',
        state: '2',
        type: '0',
      }),
    ]);
    const result = runSettlementOracle(tickets);
    expect(result.summary.covered).toBe(1);
    expect(result.summary.mismatches).toBe(0);
  });

  test('computes CLV from snapshots and opening-to-accepted movement proxy', () => {
    const tickets = normalized([rawBet({ fVal: '1.5', fVal_new: '2', isWin: '1' })]);
    const clv = buildClvReport(tickets, [
      { betId: 'leg-1', closingOdds: 2.5, fairProb: 0.45, source: 'test' },
    ]);
    expect(clv.summary.matchedLegs).toBe(1);
    expect(clv.rows[0]?.clv).toBeCloseTo(-0.2, 6);
    expect(clv.rows[0]?.expectedValue).toBeCloseTo(-0.1, 6);

    const scores = scorePlayers(tickets, options);
    const movement = buildPriceMovementProxy(tickets, scores);
    expect(movement).toHaveLength(1);
    expect(movement[0]?.avgMovement).toBeCloseTo(1 / 3, 5);
    expect(movement[0]?.positiveMovementShare).toBe(1);
  });

  test('resolves domain market metadata into the registry', () => {
    const templates = {
      '5': {
        description: 'TOTAL',
        category: 'Main Lines',
        behavior: 5,
        isTotal: true,
        hasFigure: true,
      },
      '88': {
        description: 'TOTAL PLAYER RECEIVING YDS',
        category: 'Player Props',
        behavior: 74,
        isPlayerProp: true,
        hasFigure: true,
      },
      '999': {
        description: 'CUSTOM SPREAD',
        category: 'Main Lines',
        behavior: 6,
        isSpread: true,
        hasFigure: true,
      },
      '347': {
        description: '30 MINUTE RESULT',
        category: 'Game Props',
        behavior: 1,
        isMoneyLine: true,
        isThreeWay: true,
      },
    };
    expect(resolveMarketRule('5', templates['5']).ruleKey).toBe('total');
    expect(resolveMarketRule('88', templates['88']).requires).toBe('player_stat_feed');
    expect(resolveMarketRule('999', templates['999']).ruleKey).toBe('generic_spread');
    expect(resolveMarketRule('16', undefined).ruleKey).toBe('exact_score');
    expect(resolveMarketRule('12', undefined)).toMatchObject({
      ruleKey: 'exact_team_1_total',
      supported: true,
    });
    expect(resolveMarketRule('30', undefined)).toMatchObject({
      ruleKey: 'outright_winner',
      supported: true,
    });
    expect(resolveMarketRule('60', undefined).ruleKey).toBe('winning_margin_band');
    expect(resolveMarketRule('347', templates['347']).ruleKey).toBe(
      'period_or_component_three_way',
    );
    expect(resolveMarketRule('347', templates['347']).requires).toBe(
      'period_or_component_score_feed',
    );
    const built = buildMarketRegistry(templates, {
      '5': { legs: 10, covered: 8, matched: 8, mismatches: 0, skipped: 2 },
    });
    expect(built.summary.totalTemplates).toBe(4);
    expect(built.summary.observedMarkets).toBe(1);
    expect(built.summary.coveredLegs).toBe(8);
    expect(built.summary.byRuleFamily.total?.coveredLegs).toBe(8);
  });

  test('detects multi-signal rings, shadow peers, and isolates relay/CGNAT IPs', () => {
    expect(classifySharedIp('104.0.124.231', 4)).toBe('dedicated');
    expect(classifySharedIp('104.28.94.168', 2)).toBe('relay_or_nat');
    expect(classifySharedIp('172.58.48.60', 2)).toBe('relay_or_nat');
    expect(classifySharedIp('23.114.233.204', 8)).toBe('relay_or_nat');
    expect(extractHandleStem('BREN1023')).toBe('BREN');

    const flaggedBets = history(17, 3).map((row) => ({
      ...row,
      partnerUserID: 'BREN1023',
      agent: 'TOMO1',
      ipAddress: '104.0.124.231',
      userGroupId: '102580',
      bet: '100',
      betGroupToWin: '100',
      betDetails: JSON.stringify({ m: 5, k: 1, lim: 100, alt: true }),
    }));
    const shadowBets = history(5, 1).map((row) => ({
      ...row,
      id: 'sh-' + row.id,
      betGroupId: 'sh-' + row.betGroupId,
      ticketNumber: 'SH' + row.ticketNumber,
      partnerUserID: 'BREN1005',
      userID: '1005',
      agent: 'TOMO1',
      ipAddress: '104.0.124.231',
      userGroupId: '102580',
      bet: '100',
      betGroupToWin: '100',
      betDetails: JSON.stringify({ m: 5, k: 1, lim: 100 }),
    }));
    const relayPeerBets = history(4, 2).map((row, idx) => ({
      ...row,
      id: 'rl-' + row.id,
      betGroupId: 'rl-' + row.betGroupId,
      ticketNumber: 'RL' + row.ticketNumber,
      eID: 'RELAY-' + idx,
      partnerUserID: 'OTHER99',
      userID: '1099',
      agent: 'OTHER_AGENT',
      ipAddress: '104.28.94.168',
      userGroupId: '999999',
    }));
    const relayTouch = {
      ...flaggedBets[0]!,
      id: 'leg-relay',
      betGroupId: 'ticket-relay',
      ticketNumber: 'TRL',
      ipAddress: '104.28.94.168',
    };
    const tickets = normalized([...flaggedBets, relayTouch, ...shadowBets, ...relayPeerBets]);
    const scores = scorePlayers(tickets, options);
    const report = buildLinkageReport(tickets, scores, options.minTicketsForPlayer);

    expect(report.summary.clusters).toBe(1);
    expect(report.summary.dedicatedIpEdges).toBe(1);
    expect(report.summary.relayIpEdges).toBe(1);
    expect(report.clusters[0]?.members).toContain('BREN1023');
    expect(report.clusters[0]?.members).toContain('BREN1005');
    expect(report.clusters[0]?.members).not.toContain('OTHER99');
    expect(
      report.shadowPeers.some((s) => s.playerId === 'BREN1005' && s.role === 'profitable_shadow'),
    ).toBe(true);

    const accountLinkage = buildAccountLinkage(tickets, scores);
    const patterns = buildPlayerPatterns(tickets, scores, accountLinkage, report);
    const brenFlagged = patterns.find((p) => p.playerId === 'BREN1023');
    const brenShadow = patterns.find((p) => p.playerId === 'BREN1005');
    expect(brenFlagged?.archetype).toBe('syndicate_ring_member');
    expect(brenFlagged?.patterns).toContain('ring_member');
    expect(brenFlagged?.patterns).toContain('dedicated_ip_linked');
    expect(brenFlagged?.patterns).toContain('limit_maxer');
    expect(brenFlagged?.patterns).toContain('collar_circumvention');
    expect(brenFlagged?.patterns).toContain('alt_line_specialist');
    expect(brenShadow?.archetype).toBe('syndicate_ring_member');
    expect(brenShadow?.patterns).toContain('shadow_ring_peer');
    expect(brenShadow?.patterns).toContain('collar_circumvention');

    const micro = buildMicrostructureReport(tickets, scores, report);
    expect(micro.summary.collarEvasionRings).toBe(1);
    expect(micro.collarGroups[0]?.syntheticEffectiveLimit).toBe(200);
    const brenMicro = micro.players.find((p) => p.playerId === 'BREN1023');
    expect(brenMicro?.collarStatus).toBe('collar_evasion_ring');
    expect(brenMicro?.maxLimitShare).toBeGreaterThan(0.9);

    const catalog = buildPatternCatalog(patterns);
    const ringCat = catalog.find((c) => c.pattern === 'ring_member');
    expect(ringCat?.flaggedCount).toBe(1);
    expect(ringCat?.shadowRingCount).toBe(1);
    expect(ringCat?.alertLift).toBeGreaterThan(1);

    const archetypes = buildPatternArchetypes(patterns);
    expect(
      archetypes.some((a) => a.archetype === 'syndicate_ring_member' && a.shadowRingCount === 1),
    ).toBe(true);
    const cooccurrence = buildPatternCooccurrence(patterns);
    expect(
      cooccurrence.some(
        (c) => c.patternA === 'dedicated_ip_linked' && c.patternB === 'ring_member',
      ),
    ).toBe(true);
  });

  test('parses PPM calcTime CSVs, scores cross-platform players, and detects +EV and payout anomalies', () => {
    expect(americanToDecimal('-200')).toBeCloseTo(1.5, 4);
    expect(americanToDecimal('+150')).toBeCloseTo(2.5, 4);
    const csv = [
      '"Partner","Event Id","Player","Agent","Ticket","Bet Group","Sport / League","Event Details","Risk","To Win","Bet Time","Type","Id","Player Id","Profile","Result","EV","Bet price","Period","Market","Market Id","Side","Figure","Grade Time","State","Accept Type"',
      '"Buckeye 2","211987231"," PLAYER1  (AGENT1) ","AGENT1","1001","5001","Football / NFL","Game / Player TD Over 0.5","100","100","22:00:00 12/14/2026","parlay","9001","0","PLAYER_1","125","8.50","100","Game","Total Player Touchdowns","2630","1","0.5","23:55:00 12/14/2026","win","Accept if increase"',
    ].join('\n');
    const legs = parsePpmCsvText(csv);
    expect(legs).toHaveLength(1);
    expect(legs[0]?.playerId).toBe('PLAYER1');
    expect(legs[0]?.sport).toBe('FOOTBALL');
    expect(legs[0]?.league).toBe('NFL');
    expect(legs[0]?.marketId).toBe('2630');
    const report = buildPpmReport(legs, 1, scorePlayers(normalized([rawBet()]), options));
    expect(report.summary.legs).toBe(1);
    expect(report.summary.events).toBe(1);
    expect(report.summary.gsliveOverlapPlayers).toBe(1);
    expect(report.summary.positiveEvLegs).toBe(1);
    expect(report.players[0]?.topEventId).toBe('211987231');
    expect(report.players[0]?.topMarketKind).toBe('player_prop');
    expect(report.events[0]?.eventId).toBe('211987231');
    expect(report.events[0]?.topMarketKind).toBe('player_prop');
    expect(report.issues.map((i) => i.code)).toContain('PPM_PAYOUT_EXCEEDS_TO_WIN');
    expect(report.issues.map((i) => i.code)).toContain('PPM_HIGH_POSITIVE_EV_LEG');
    expect(report.issues[0]?.marketKind).toBe('player_prop');

    // Verify PPM sharp dossier generation, odds buckets, agent peer linkage, and HTML rendering
    const sharpCsvRows = [
      '"Partner","Event Id","Player","Agent","Ticket","Bet Group","Sport / League","Event Details","Risk","To Win","Bet Time","Type","Id","Player Id","Profile","Result","EV","Bet price","Period","Market","Market Id","Side","Figure","Grade Time","State","Accept Type"',
    ];
    for (let i = 0; i < 12; i += 1) {
      const won = i < 11;
      sharpCsvRows.push(
        `"Buckeye 2","211987${230 + (i % 3)}"," SHARP_PPM  (ANTEATER) ","ANTEATER","20${i}","60${i}","Football / NFL","49ers vs Chargers / Rec Yds Over 50.5","100","120","22:0${i % 10}:00 12/14/2026","parlay","91${i}","0","SHARP_PPM","${won ? '120' : '-100'}","${i < 3 ? '6.5' : '-2.0'}","120","Game","Total Player Receiving Yds","88","1","50.5","23:55:00 12/14/2026","${won ? 'win' : 'lose'}","Accept if increase"`,
      );
    }
    const sharpLegs = parsePpmCsvText(sharpCsvRows.join('\n'));
    const gsPeer = scorePlayers(
      normalized(
        history(17, 3).map((r) => ({ ...r, partnerUserID: 'AE119_0', agent: 'ANTEATER' })),
      ),
      options,
    );
    const sharpReport = buildPpmReport(sharpLegs, 1, gsPeer);
    expect(sharpReport.summary.dossierCount).toBe(1);
    expect(sharpReport.sharpPlayers).toHaveLength(1);
    expect(sharpReport.sharpPlayers[0]?.playerId).toBe('SHARP_PPM');
    expect(sharpReport.sharpPlayers[0]?.sameAgentPeers).toContain('AE119_0');
    expect(sharpReport.sharpPlayers[0]?.flags).toContain('same_agent_flagged_peer');
    expect(sharpReport.dossierLegs).toHaveLength(12);
    expect(sharpReport.oddsBuckets.length).toBeGreaterThan(0);

    const gsliveDossierSet = new Set(['AE119_0']);
    const indexHtml = buildPpmDossierIndexHtml(sharpReport, gsliveDossierSet);
    expect(indexHtml).toContain('SHARP_PPM');
    expect(indexHtml).toContain('gsBuilder Sharp Player Dossiers Showcase');
    expect(indexHtml).toContain('player_prop');

    const dossierHtml = buildPpmDossierHtml(
      sharpReport.sharpPlayers[0]!,
      sharpReport,
      gsliveDossierSet,
    );
    expect(dossierHtml).toContain('SHARP_PPM');
    expect(dossierHtml).toContain('211987230');
    expect(dossierHtml).toContain('88');
    expect(dossierHtml).toContain('player_prop');
    expect(dossierHtml).toContain('AE119_0');

    // Verify multi-channel PPM qualification catches low-leg bursts, +EV hunters, and gsLive-flagged overlaps
    const multiRows = [
      '"Partner","Event Id","Player","Agent","Ticket","Bet Group","Sport / League","Event Details","Risk","To Win","Bet Time","Type","Id","Player Id","Profile","Result","EV","Bet price","Period","Market","Market Id","Side","Figure","Grade Time","State","Accept Type"',
    ];
    // 1) Low-leg high-Z burst (6 legs, 5 wins @ +200)
    for (let i = 0; i < 6; i += 1) {
      const won = i < 5;
      multiRows.push(
        `"Buckeye 2","211987300"," BURST7  (FRANK) ","FRANK","30${i}","70${i}","Football / NFL","Game / TD","100","200","22:0${i}:00 12/14/2026","parlay","81${i}","0","BURST7","${won ? '200' : '-100'}","-2.0","200","Game","TD","2630","1","0.5","23:55:00 12/14/2026","${won ? 'win' : 'lose'}","Accept if increase"`,
      );
    }
    // 2) Net +EV hunter (4 legs with +$10 EV each, even if short-term losing)
    for (let i = 0; i < 4; i += 1) {
      multiRows.push(
        `"Buckeye 2","211987301"," EVHUNT  (CAKEJAKE) ","CAKEJAKE","40${i}","80${i}","Football / NFL","Game / Rec","100","100","22:1${i}:00 12/14/2026","parlay","82${i}","0","EVHUNT","${i === 0 ? '100' : '-100'}","10.0","100","Game","Rec","88","1","50.5","23:55:00 12/14/2026","${i === 0 ? 'win' : 'lose'}","Accept if increase"`,
      );
    }
    // 3) gsLive-flagged overlap with only 2 PPM legs
    for (let i = 0; i < 2; i += 1) {
      multiRows.push(
        `"Buckeye 2","211987302"," AE119_0  (ANTEATER) ","ANTEATER","50${i}","90${i}","Football / NFL","Game / Rec","50","50","22:2${i}:00 12/14/2026","parlay","83${i}","0","AE119_0","-50","-1.0","100","Game","Rec","88","1","50.5","23:55:00 12/14/2026","lose","Accept if increase"`,
      );
    }
    const multiReport = buildPpmReport(parsePpmCsvText(multiRows.join('\n')), 1, gsPeer);
    const burst = multiReport.sharpPlayers.find((p) => p.playerId === 'BURST7');
    const evh = multiReport.sharpPlayers.find((p) => p.playerId === 'EVHUNT');
    const gsOv = multiReport.sharpPlayers.find((p) => p.playerId === 'AE119_0');
    expect(burst?.qualificationChannels).toContain('low_leg_high_z');
    expect(evh?.qualificationChannels).toContain('ev_hunter');
    expect(gsOv?.qualificationChannels).toContain('gslive_flagged_overlap');

    // Verify matching-play lead/lag (before vs after) and IP cross-reference linkage
    const cobetRows = [
      ...multiRows,
      // Peer LEADER1 bets 25s BEFORE BURST7 on 3 exact plays
      '"Buckeye 2","211987300"," LEADER1  (FRANK) ","FRANK","601","951","Football / NFL","Game / TD","100","200","21:59:35 12/14/2026","parlay","851","0","LEADER1","200","-2.0","200","Game","TD","2630","1","0.5","23:55:00 12/14/2026","win","Accept if increase"',
      '"Buckeye 2","211987300"," FOLLOWER1  (OTHER) ","OTHER","602","952","Football / NFL","Game / TD","100","200","22:00:20 12/14/2026","parlay","852","0","FOLLOWER1","200","-2.0","200","Game","TD","2630","1","0.5","23:55:00 12/14/2026","win","Accept if increase"',
    ];
    const gsIpTickets = normalized([
      rawBet({
        partnerUserID: 'BURST7',
        agent: 'FRANK',
        ipAddress: '174.221.190.208',
        id: 'ip-1',
        betGroupId: 'ip-g1',
      }),
      rawBet({
        partnerUserID: 'LEADER1',
        agent: 'FRANK',
        ipAddress: '174.221.190.208',
        id: 'ip-2',
        betGroupId: 'ip-g2',
      }),
    ]);
    const cobetReport = buildPpmReport(
      parsePpmCsvText(cobetRows.join('\n')),
      1,
      gsPeer,
      {},
      null,
      gsIpTickets,
    );
    const leaderLink = cobetReport.coBetLinks?.find(
      (r) => r.sharpPlayerId === 'BURST7' && r.peerPlayerId === 'LEADER1',
    );
    expect(leaderLink).toBeDefined();
    expect(leaderLink?.timingRole).toBe('peer_before_leader');
    expect(leaderLink?.medianDeltaSec).toBe(-25);
    expect(leaderLink?.ipCrossRefStatus).toBe('dedicated_ip_match');
    expect(leaderLink?.dedicatedSharedIps).toContain('174.221.190.208');
    expect(leaderLink?.samePriceCount).toBe(1);
    expect(cobetReport.coBetEvidence?.length).toBeGreaterThan(0);
    expect(cobetReport.coBetEvidence?.[0]?.priceImpact).toBe('same_price');
    expect(cobetReport.coBetChains?.length).toBeGreaterThan(0);
    expect(
      cobetReport.sharpPlayers.some(
        (p) =>
          p.playerId === 'LEADER1' && p.qualificationChannels.includes('syndicate_linked_peer'),
      ),
    ).toBe(true);
    const showcaseHtml = buildPpmDossierIndexHtml(cobetReport, gsliveDossierSet);
    expect(showcaseHtml).toContain('Matching-Play Lead/Lag');
    expect(showcaseHtml).toContain('Directed Firing-Order Syndicate Chains');
    expect(showcaseHtml).toContain('Side-by-Side Play-by-Play Co-Bet Evidence Ledger');
    expect(showcaseHtml).toContain('174.221.190.208');
    const burstDossierHtml = buildPpmDossierHtml(
      cobetReport.sharpPlayers.find((p) => p.playerId === 'BURST7')!,
      cobetReport,
      gsliveDossierSet,
    );
    expect(burstDossierHtml).toContain('LEADER1');
    expect(burstDossierHtml).toContain('peer before (leader)');
    expect(burstDossierHtml).toContain('Play-by-play matching legs involving BURST7');
  });

  test('detects partial win-to-loss regrades, accept latency spikes/bypass, confirmation mismatch, timeUntilScore, and 50-col PPM anomalies', () => {
    const [partialRegrade] = normalized([
      rawBet({
        bet: '50',
        betGroupToWin: '93.456',
        betGroupResult: '-50',
        result: '-50',
        isWin: '0',
        reversedCredit: '83.333',
      }),
    ]);
    expect(checkWinToLossRegrade(partialRegrade!).map((i) => i.code)).toContain(
      'PARTIAL_WIN_TO_LOSS_REGRADE',
    );

    const [latencySpike] = normalized([
      rawBet({
        logTime: '1797220469',
        acceptTime: '2026-12-13 19:55:54.362',
        delay: '5',
      }),
    ]);
    expect(checkAcceptLatencyAnomalies(latencySpike!).map((i) => i.code)).toContain(
      'ACCEPT_LATENCY_SPIKE',
    );

    const [suppBad] = normalized([
      rawBet({
        supplementalConfirmation: JSON.stringify({ state: 'REJECTED' }),
        state: '2',
        isWin: '1',
        timeUntilScore: '8',
        adminUser: 'TRADER1',
      }),
    ]);
    const feedCodes = checkSupplementalAndFeedSignals(suppBad!).map((i) => i.code);
    expect(feedCodes).toContain('SUPPLEMENTAL_CONFIRMATION_MISMATCH');
    expect(feedCodes).toContain('LOW_TIME_UNTIL_SCORE');
    expect(feedCodes).toContain('ADMIN_MANUAL_INTERVENTION');

    const ppm50 = [
      '"Partner","Event Id","Player","Agent","Ticket","Bet Group","Sport / League","Event Details","Risk","To Win","Bet Time","Type","Id","Player Id","Profile","If bet","Then bet","Premium","Result","EV","Free bet","Sport (SportId)","League (LeagueId)","Bet price","Period","Market","Market Id","Side","Open Spots","Prop figure","Contestant","Figure","Wager Type Category","Bet Time (Day)","Bet Time (Month)","Bet Time (Hour)","Bet Time (Minutes)","Bet Time (Seconds)","Grade Time","State","Accept Type","IP Address","Featured Bet Id","Featured Bet Price","Disclaimer","Teaser Name","Admin User","Uncorrelated Odds","User Group Id","Delay"',
      '"Buckeye 2","210859261"," P_ANOM  (AG1) ","AG1","10901","17001","Basketball / NBA","Heat vs Bulls - Game / Prop","100","120","20:00:00 12/14/2026","parlay","50001","0","PROF","","","0.00","0","15.50","","Basketball","NBA","-400","Game","Spread","6","1","","","","","Main Lines","14","12","20","00","00","23:00:00 12/14/2026","cancel","Accept if increase","1.2.3.4","","","","","","+150","99","5"',
      '"Buckeye 2","210859261"," P_ANOM  (AG1) ","AG1","10902","17002","Basketball / NBA","Heat vs Bulls - Game / Prop","300","300","20:01:00 12/14/2026","straight","50002","0","PROF","","","0.00","0","12.00","","Basketball","NBA","+100","Game","Spread","6","1","","","","","Main Lines","14","12","20","01","00","23:00:00 12/14/2026","reject","Accept if increase","1.2.3.4","","","","","","","99","5"',
    ].join('\n');
    const parsed50 = parsePpmCsvText(ppm50);
    expect(parsed50[0]?.enriched50Col).toBe(true);
    expect(parsed50[0]?.uncorrelatedOdds).toBeCloseTo(2.5, 4);
    parsed50[0]!.isReversedCredit = true;
    const ppmRep = buildPpmReport(parsed50, 1, []);
    const ppmCodes = ppmRep.issues.map((i) => i.code);
    expect(ppmCodes).toContain('PPM_REVERSED_CREDIT_REGRADE');
    expect(ppmCodes).toContain('PPM_CANCELED_POSITIVE_EV');
    expect(ppmCodes).toContain('PPM_CORRELATED_ODDS_DIVERGENCE');
    expect(ppmCodes).toContain('PPM_REJECTED_HIGH_EV_OR_STAKE');
  });
});

describe('CSV writer', () => {
  test('quotes commas, quotes, and newlines', () => {
    const newline = 'x' + String.fromCharCode(10) + 'y';
    const rows = [{ name: 'A,B', note: 'He said "hi"', line: newline }];
    const csv = toCsv(['name', 'note', 'line'] as const, rows);
    expect(csv).toBe(
      'name,note,line\r\n"A,B","He said ""hi""","x' + String.fromCharCode(10) + 'y"\r\n',
    );
  });
});

describe('Betlog metadata, profile templates, bot-delays & deep bundle pull-in', () => {
  test('extracts rich betlog fields, detects profile switches & bot-delay elevations, ingests bundle logs, and renders #betlogs', async () => {
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');

    const dir = await mkdtemp(join(tmpdir(), 'betlog-meta-test-'));
    try {
      const bets: RawBet[] = [
        rawBet({
          id: 'b-switch-1',
          betGroupId: 'g-switch-1',
          partnerUserID: 'SHARP_SW',
          agent: 'AG_SW',
          profile: 'AGENT_TESTMA9',
          sID: '102',
          displaySportId: '2',
          eID: 'UNKNOWN_EV',
          logTime: '1797138005',
          eventStartTime: '1797130800',
          acceptTime: '2026-12-12 21:00:10.450',
          gradeTime: '2026-12-12 22:09:31.760',
          resultTime: '1797142171',
          calcTime: '1797142188',
          delay: '5',
          accept: '2',
          bet: '200',
          betGroupToWin: '200',
          betGroupResult: '200',
          result: '200',
          isWin: '1',
          betDetails: JSON.stringify({
            f: 'omega',
            k: 2.5,
            m: 5,
            sk: '1',
            lim: 200,
            lg: {
              m: 1,
              s: [
                [1, 2],
                [2, 3],
              ],
            },
            ms: 1,
          }),
          supplementalConfirmation: JSON.stringify({
            state: 'ACCEPTED',
            windowEndTime: 1797138030000,
          }),
        }),
        rawBet({
          id: 'b-switch-2',
          betGroupId: 'g-switch-2',
          partnerUserID: 'SHARP_SW',
          agent: 'AG_SW',
          profile: 'PLAYER_SHARP_SW',
          eID: 'E2',
          logTime: '1797148000',
          eventStartTime: '1797140000',
          acceptTime: '2026-12-12 23:47:02.100',
          delay: '20',
          accept: '1',
          bet: '100',
          betGroupToWin: '100',
          betGroupResult: '100',
          result: '100',
          isWin: '1',
          betDetails: JSON.stringify({ f: 'main', k: 1.5, m: 6, sk: '1', lim: 100 }),
        }),
        rawBet({
          id: 'b-rej-1',
          betGroupId: 'g-rej-1',
          partnerUserID: 'DANGER_P',
          agent: 'AG_SW',
          profile: 'AGENT_TESTMA9',
          eID: 'E1',
          logTime: '1797150000',
          eventStartTime: '1797145000',
          delay: '5',
          bet: '50',
          betGroupToWin: '50',
          betGroupResult: '0',
          result: '0',
          isWin: '-2',
          eventResult: 'Supplemental bet confirmation failed',
          supplementalConfirmation: JSON.stringify({
            state: 'REJECTED',
            windowEndTime: 1797150015000,
          }),
          freeBetDetails: JSON.stringify({
            freeBetId: 268,
            freeBetName: 'VIP Promo',
          }),
        }),
      ];

      const bundlePayload = {
        flavor: 'live',
        source: {
          collectorVersion: '2.0-deep',
          partnerId: 118,
          fromUnix: 1797130000,
          toUnix: 1797160000,
          dateFilterBy: 'calcTime,logTime,eventStartTime,resultTime',
          basisCounts: { calcTime: 2, logTime: 1 },
        },
        metadata,
        events,
        users: [],
        summary: [],
        bets,
        betLogs: {
          'b-switch-1': [
            {
              time: 1797138010,
              action: 'BET_ACCEPTED',
              admin: 'system',
              message: 'Accepted after 5.45s hold',
            },
          ],
        },
        eventLogs: {
          'b-switch-1': [
            {
              eventId: 'E2',
              marketId: '5',
              period: 'm',
              selection: '1',
              line: 2.5,
              odds: 1.85,
              timestamp: 1797138050,
              message: 'Line moved to 1.85',
            },
          ],
        },
        activityLog: {
          pages: [
            {
              rows: [
                {
                  id: 'act-1',
                  time: 1797145000,
                  admin: 'TRADER_J',
                  playerName: 'SHARP_SW',
                  actionLabel: 'Profile & Delay Updated',
                  summary: 'Moved account to custom profile and 20s bot delay',
                  changes: [{ field: 'delay', oldValue: 5, newValue: 20 }],
                },
              ],
            },
          ],
        },
        systemPlayers: [
          {
            userId: 1001,
            playerName: 'SHARP_SW',
            status: 'designated',
            score: 62,
            reasons: ['RING_STRONG'],
          },
        ],
      };

      await writeFile(
        join(dir, 'gslive-audit-bundle-2026-12-22.json'),
        JSON.stringify(bundlePayload),
      );
      const loaded = await loadInput(dir);

      expect(loaded.rawBets).toHaveLength(3);
      expect(Object.keys(loaded.betLogs)).toEqual(['b-switch-1']);
      expect(Object.keys(loaded.eventLogs)).toEqual(['b-switch-1']);
      expect(loaded.activityLog).toHaveLength(1);
      expect(loaded.systemPlayers).toHaveLength(1);
      expect(loaded.priceSnapshots).toHaveLength(1);
      expect(loaded.priceSnapshots[0]?.odds).toBe(1.85);

      const ctx = buildMarketContext(loaded.metadata, loaded.eventMap);
      const tickets = normalizeTickets(loaded.rawBets, ctx);
      const firstLeg = tickets.find((t) => t.ticketId === 'g-switch-1')?.legs[0];
      expect(firstLeg?.sportName).toBe('BASKETBALL'); // resolved via displaySportId="2" fallback!
      expect(firstLeg?.hasCorrelatedLegGroup).toBe(true);
      expect(firstLeg?.correlatedLegPairs).toBe(2);
      expect(firstLeg?.isMarketSet).toBe(true);
      expect(firstLeg?.supplementalConfirmationState).toBe('ACCEPTED');
      expect(firstLeg?.supplementalMarginSeconds).toBeCloseTo(19.55, 1);

      const freeLeg = tickets.find((t) => t.ticketId === 'g-rej-1')?.legs[0];
      expect(freeLeg?.freeBetId).toBe('268');
      expect(freeLeg?.freeBetName).toBe('VIP Promo');

      const scores = scorePlayers(tickets, {
        dataDir: dir,
        outDir: dir,
        minTicketsForPlayer: 1,
        minTicketsForMarket: 1,
      });
      // Force SHARP_SW to high alert so dossier & evidence render
      const sharpScore = scores.find((s) => s.playerId === 'SHARP_SW')!;
      sharpScore.severity = 'high';

      const ppmCsv = [
        '"Partner","Event Id","Player","Agent","Ticket","Bet Group","Sport / League","Event Details","Risk","To Win","Bet Time","Type","Id","Player Id","Profile","Result","EV","Bet price","Period","Market","Market Id","Side","Figure","Grade Time","State","Accept Type"',
        '"Buckeye 2","211987300"," SHARP_SW  (AG_SW) ","AG_SW","901","9901","Basketball / NBA","Heat vs Bulls - Game / Prop","100","150","21:59:10 12/14/2026","straight","7701","0","AGENT_PPM_SHEET","150","12.0","+150","Game","Total","5","1","210.5","23:55:00 12/14/2026","win","Accept if increase"',
        '"Buckeye 2","211987300"," SHARP_SW  (AG_SW) ","AG_SW","902","9902","Basketball / NBA","Heat vs Bulls - Game / Prop","100","150","22:01:10 12/14/2026","straight","7702","0","AGENT_PPM_SHEET","150","11.0","+150","Game","Total","5","1","210.5","23:55:00 12/14/2026","win","Accept if increase"',
        '"Buckeye 2","211987300"," SHARP_SW  (AG_SW) ","AG_SW","903","9903","Basketball / NBA","Heat vs Bulls - Game / Prop","100","150","22:03:10 12/14/2026","straight","7703","0","AGENT_PPM_SHEET","150","14.0","+150","Game","Total","5","1","210.5","23:55:00 12/14/2026","win","Accept if increase"',
      ].join('\n');
      const ppmRep = buildPpmReport(parsePpmCsvText(ppmCsv), 1, scores, {}, null, tickets);
      const microRep = buildMicrostructureReport(tickets, scores, undefined, ppmRep);
      const betlogReport = buildBetlogMetaReport(
        tickets,
        scores,
        loaded,
        undefined,
        ppmRep,
        microRep,
      );

      expect(betlogReport.summary.profileSwitchPlayers).toBe(1);
      expect(betlogReport.summary.elevatedBotDelayPlayers).toBe(1);
      expect(betlogReport.summary.heavyBotDelayPlayers).toBe(1);
      expect(betlogReport.summary.supplementalConfirmLegs).toBe(2);
      expect(betlogReport.summary.supplementalRejectedLegs).toBe(1);
      expect(betlogReport.summary.correlatedSgpLegs).toBe(1);
      expect(betlogReport.summary.marketSetLegs).toBe(1);
      expect(betlogReport.summary.nonOmegaFeedLegs).toBe(1);
      expect(betlogReport.summary.betLogTicketsLoaded).toBe(1);
      expect(betlogReport.summary.activityLogRowsLoaded).toBe(1);
      expect(betlogReport.summary.systemPlayersLoaded).toBe(1);
      expect(betlogReport.summary.crossPlatformAsymmetries).toBe(1);
      expect(betlogReport.asymmetries[0]?.asymmetryKind).toBe('gslive_throttled_ppm_open');
      expect(betlogReport.traderActions.length).toBeGreaterThanOrEqual(1);
      expect(betlogReport.traderActions[0]?.targetId).toBe('SHARP_SW');

      const sharpMeta = betlogReport.players.find((p) => p.playerId === 'SHARP_SW');
      expect(sharpMeta?.profileSwitched).toBe(true);
      expect(sharpMeta?.delayIncreased).toBe(true);
      expect(sharpMeta?.minDelaySec).toBe(5);
      expect(sharpMeta?.maxDelaySec).toBe(20);
      expect(sharpMeta?.throttleStatus).toBe('heavy_bot_delay');
      expect(sharpMeta?.systemPlayerStatus).toContain('designated:62[RING_STRONG]');

      const eventKinds = betlogReport.deepEvents.map((e) => e.eventKind);
      expect(eventKinds).toContain('BET_ACCEPTED');
      expect(eventKinds).toContain('Profile & Delay Updated');
      expect(eventKinds).toContain('SYSTEM_PLAYER_DESIGNATED');
      expect(eventKinds).toContain('TRADER_PROFILE_SWITCH');
      expect(eventKinds).toContain('BOT_DELAY_ELEVATION');
      expect(eventKinds).toContain('NON_OMEGA_FEED_EXECUTION');

      const evidence = buildPlayerEvidence(tickets, scores);
      const htmlData = {
        summary: {
          generatedAt: new Date().toISOString(),
          dataDir: dir,
          outDir: dir,
          inputFiles: {
            bets: [],
            events: 'bundle',
            metadata: 'bundle',
            bundles: ['bundle.json'],
            users: 'none',
            summary: 'none',
          },
          rawLegs: 3,
          duplicateLegsSkipped: 0,
          tickets: tickets.length,
          freeTickets: 1,
          settledTickets: tickets.length,
          scoredTickets: 2,
          scoredPlayers: scores.length,
          playerEvidenceRows: evidence.length,
          forensicRows: 1,
          oddsBucketRows: 1,
          accountLinkageRows: 1,
          reconciliationDiagnosticRows: 0,
          statisticsRows: 0,
          summaryReconciliationSegments: 0,
          summaryReconciliationMismatches: 0,
          summaryReconciliationProfitDiff: 0,
          summaryReconciliationLegDiff: 0,
          patternRows: 0,
          patternCatalogRows: 0,
          replayCutoffs: 0,
          replayAlertInstances: 0,
          replayObservableAlertInstances: 0,
          replaySnapshotRows: 0,
          predictionRows: 0,
          predictionBacktestInstances: 0,
          predictionBacktestAuc: 0,
          snapshotPredictionRows: 0,
          snapshotPredictionBacktestInstances: 0,
          snapshotPredictionBacktestAuc: 0,
          dossierCount: 1,
          agentCount: 1,
          deterministicIssues: 0,
          playerAlerts: 1,
          pricingExceptions: 0,
          analysisFrom: '2026-12-12T00:00:00.000Z',
          analysisTo: '2026-12-13T00:00:00.000Z',
          reportReconciliation: null,
          reconciliationGatePassed: true,
          settlementLegs: 0,
          settlementCovered: 0,
          settlementMismatches: 0,
          settlementCoverageRate: 0,
          clvSnapshots: 1,
          clvMatchedLegs: 0,
          clvCoverageRate: 0,
          clvAverage: 0,
          priceMovementRows: 0,
          registryTemplates: 0,
          registryObservedMarkets: 0,
          registrySupportedObservedMarkets: 0,
          registryUnsupportedObservedMarkets: 0,
          issueCounts: {},
        },
        issues: [],
        playerScores: scores,
        marketScores: [],
        playerEvidence: evidence,
        agentSummary: buildAgentSummary(tickets, scores),
        reconciliation: null,
        reconciliationDiagnostics: [],
        playerForensics: buildPlayerForensics(tickets, scores),
        oddsBuckets: buildOddsBucketBreakdown(tickets, scores),
        accountLinkage: buildAccountLinkage(tickets, scores),
        betlogMetaReport: betlogReport,
      };

      const dashHtml = buildDashboardHtml(htmlData);
      expect(dashHtml).toContain('id="betlogs"');
      expect(dashHtml).toContain('id="trader-actions"');
      expect(dashHtml).toContain('gslive_throttled_ppm_open');
      expect(dashHtml).toContain('gsliveCollectPlayerDeep');
      expect(dashHtml).toContain('<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,');
      expect(dashHtml).toContain('scroll-margin-top:var(--topbar-h,150px)');
      expect(dashHtml).toContain('ResizeObserver');
      expect(dashHtml).toContain("behavior: 'instant'");
      expect(dashHtml).toContain('TRADER_PROFILE_SWITCH');

      const dossierHtml = buildDossierHtml(sharpScore, htmlData, [sharpScore]);
      expect(dossierHtml).toContain('Trader Remediation Queue');
      expect(dossierHtml).toContain('data:image/svg+xml');
      expect(dossierHtml).toContain('Risk profile template');
      expect(dossierHtml).toContain('Hold / Meta');
      expect(dossierHtml).toContain('SWITCHED');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('gsLive & gsBuilder domain split', () => {
  test('normalizes domain aliases and routes Manager Tools URLs to distinct origins', () => {
    expect(AUDIT_DOMAINS.gslive.managerToolsOrigin).toBe('https://plive.sportswidgets.pro');
    expect(AUDIT_DOMAINS.gsbuilder.managerToolsOrigin).toBe('https://ppm.sportswidgets.pro');
    expect(normalizeAuditDomain('gslive')).toBe('gslive');
    expect(normalizeAuditDomain('plive')).toBe('gslive');
    expect(normalizeAuditDomain('gsbuilder')).toBe('gsbuilder');
    expect(normalizeAuditDomain('ppm')).toBe('gsbuilder');
    expect(normalizeAuditDomain('builder')).toBe('gsbuilder');
    expect(normalizeAuditDomainFilter('all')).toBe('all');
    expect(normalizeAuditDomainFilter('ppm')).toBe('gsbuilder');
    expect(detectDomainFromHostOrFlavor('https://plive.sportswidgets.pro')).toBe('gslive');
    expect(detectDomainFromHostOrFlavor('https://ppm.sportswidgets.pro')).toBe('gsbuilder');
    expect(detectDomainFromHostOrFlavor('prematch')).toBe('gsbuilder');
    expect(managerToolsBetHistoryUrl('gslive', { eventId: '123' })).toStartWith(
      'https://plive.sportswidgets.pro/manager-tools/#/events/bet-history?',
    );
    expect(managerToolsBetHistoryUrl('gsbuilder', { eventId: '123' })).toStartWith(
      'https://ppm.sportswidgets.pro/manager-tools/#/events/bet-history?',
    );
  });

  test('renders gsBuilder #linkage with Manager Tools deep-links and cross-domain filters', () => {
    const ppmCsv = [
      '"Partner","Event Id","Player","Agent","Ticket","Bet Group","Sport / League","Event Details","Risk","To Win","Bet Time","Type","Id","Player Id","Profile","Result","EV","Bet price","Period","Market","Market Id","Side","Figure","Grade Time","State","Accept Type"',
      '"Buckeye 2","211987300","SHARP1 (AG1)","AG1","901","9901","Basketball / NBA","Heat vs Bulls","200","400","21:59:10 12/14/2026","straight","7701","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","210.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987301","SHARP1 (AG1)","AG1","902","9902","Basketball / NBA","Knicks vs Nets","200","400","22:01:10 12/14/2026","straight","7702","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","211.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987302","SHARP1 (AG1)","AG1","903","9903","Basketball / NBA","Celtics vs Sixers","200","400","22:03:10 12/14/2026","straight","7703","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","212.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987303","SHARP1 (AG1)","AG1","904","9904","Basketball / NBA","Lakers vs Suns","200","400","22:05:10 12/14/2026","straight","7704","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","213.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987304","SHARP1 (AG1)","AG1","905","9905","Basketball / NBA","Bucks vs Cavs","200","400","22:07:10 12/14/2026","straight","7705","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","214.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987300","PEER1 (AG1)","AG1","911","9911","Basketball / NBA","Heat vs Bulls","200","400","21:59:25 12/14/2026","straight","7711","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","210.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987301","PEER1 (AG1)","AG1","912","9912","Basketball / NBA","Knicks vs Nets","200","400","22:01:25 12/14/2026","straight","7712","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","211.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987302","PEER1 (AG1)","AG1","913","9913","Basketball / NBA","Celtics vs Sixers","200","400","22:03:25 12/14/2026","straight","7713","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","212.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987303","PEER1 (AG1)","AG1","914","9914","Basketball / NBA","Lakers vs Suns","200","400","22:05:25 12/14/2026","straight","7714","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","213.5","23:55:00 12/14/2026","win","Accept"',
      '"Buckeye 2","211987304","PEER1 (AG1)","AG1","915","9915","Basketball / NBA","Bucks vs Cavs","200","400","22:07:25 12/14/2026","straight","7715","0","AGENT_PPM","400","25.0","+200","Game","Total","5","1","214.5","23:55:00 12/14/2026","win","Accept"',
    ].join('\n');
    const ppmRep = buildPpmReport(parsePpmCsvText(ppmCsv), 1, [], {});
    const idxHtml = buildPpmDossierIndexHtml(ppmRep, new Set(['SHARP1']));
    expect(idxHtml).toContain('gsBuilder (PPM) Matching-Play Lead/Lag');
    expect(idxHtml).toContain('https://ppm.sportswidgets.pro/manager-tools/#/events/bet-history?');
    expect(idxHtml).toContain('eventId=211987300');
    expect(idxHtml).toContain('data-filter-attr="data-domain"');
    expect(idxHtml).toContain('gsBuilder + gsLive (1)');
    expect(idxHtml).toContain('gsbuilder-cobet-ip-linkage.csv');
    const sharp = ppmRep.sharpPlayers.find((p) => p.playerId === 'SHARP1');
    expect(sharp).toBeDefined();
    if (sharp) {
      const dossierHtml = buildPpmDossierHtml(sharp, ppmRep, new Set(['SHARP1']));
      expect(dossierHtml).toContain('gsBuilder Dossiers');
      expect(dossierHtml).toContain('Peer gsBuilder P&amp;L');
      expect(dossierHtml).toContain(
        'https://ppm.sportswidgets.pro/manager-tools/#/events/bet-history?',
      );
      expect(dossierHtml).toContain('eventId=211987300');
    }
  });
});

describe('deterministic cluster and chain IDs', () => {
  test('generates order-invariant, content-derived ring IDs with readable anchors', () => {
    const crossGroupA = {
      agents: 'BELLO3;C-ROSS;MONSTER23;MOOSEM',
      userGroups: '428916;497288',
      dedicatedIps: '23.114.233.204',
      members: 'EMM102;MM1017;RMD100;CRNK85',
    };
    const crossGroupPermuted = {
      agents: ['MOOSEM', 'BELLO3', 'MONSTER23', 'C-ROSS'],
      userGroups: ['497288', '428916'],
      dedicatedIps: ['23.114.233.204'],
      members: ['CRNK85', 'RMD100', 'EMM102', 'MM1017'],
    };
    const sameAgent = {
      agents: 'CHEDDFAM',
      userGroups: '416543;428916',
      dedicatedIps: '72.132.172.48',
      members: 'CH2817;CF302',
    };
    const ipOnly = {
      agents: 'AG1;AG2',
      userGroups: '',
      dedicatedIps: '104.0.124.231',
      members: 'P1;P2',
    };

    const idA = buildRingClusterId(crossGroupA);
    const idAPerm = buildRingClusterId(crossGroupPermuted);
    const idSameAgent = buildRingClusterId(sameAgent);
    const idIpOnly = buildRingClusterId(ipOnly);

    expect(idA).toBe(idAPerm);
    expect(idA).toMatch(/^RING-GRP428916-[A-F0-9]{4}$/);
    expect(idSameAgent).toMatch(/^RING-CHEDDFAM-[A-F0-9]{4}$/);
    expect(idIpOnly).toMatch(/^RING-IP124_231-[A-F0-9]{4}$/);
    expect(('rng:' + idA).length).toBeLessThanOrEqual(64);

    // Array order reversal must assign the exact same ID to each cluster
    const fwd = assignRingClusterIds([crossGroupA, sameAgent]);
    const rev = assignRingClusterIds([sameAgent, crossGroupA]);
    expect(fwd[0]).toBe(rev[1]);
    expect(fwd[1]).toBe(rev[0]);

    // Collision between two disconnected rings in the same group resolves deterministically
    const twin1 = { agents: 'AG1;AG2', userGroups: '555000', dedicatedIps: '', members: 'A1;A2' };
    const twin2 = { agents: 'AG1;AG2', userGroups: '555000', dedicatedIps: '', members: 'B1;B2' };
    const twinFwd = assignRingClusterIds([twin1, twin2]);
    const twinRev = assignRingClusterIds([twin2, twin1]);
    expect(twinFwd[0]).not.toBe(twinFwd[1]);
    expect(twinFwd[0]).toBe(twinRev[1]);
    expect(twinFwd[1]).toBe(twinRev[0]);
  });

  test('generates order-invariant PPM chain and agent cluster IDs and parses new + legacy IDs', () => {
    const frankIp = {
      agents: 'FRANK',
      dedicatedIps: '72.197.206.51',
      sharedGroups: '492179;72105',
      members: 'J549547520;J549547528;J549547527',
    };
    const frankNoIp = {
      agents: 'FRANK',
      dedicatedIps: '',
      sharedGroups: '492179',
      members: 'J4617;J549547470',
    };
    const crossAgent = {
      agents: 'KFLATS69;DDELP9',
      dedicatedIps: '66.56.60.67',
      sharedGroups: '72874;277858',
      members: 'TOWN108;TOWN111;DDE15;TOWN102',
    };

    const id1 = buildPpmChainId(frankIp);
    const id2 = buildPpmChainId(frankNoIp);
    const id3 = buildPpmChainId(crossAgent);
    expect(id1).toMatch(/^PPM-CHAIN-FRANK-[A-F0-9]{4}$/);
    expect(id2).toMatch(/^PPM-CHAIN-FRANK-[A-F0-9]{4}$/);
    expect(id1).not.toBe(id2);
    expect(id3).toMatch(/^PPM-CHAIN-DDELP9-[A-F0-9]{4}$/);

    const batchFwd = assignPpmChainIds([frankIp, frankNoIp, crossAgent]);
    const batchRev = assignPpmChainIds([crossAgent, frankNoIp, frankIp]);
    expect(batchFwd[0]).toBe(batchRev[2]);
    expect(batchFwd[1]).toBe(batchRev[1]);
    expect(batchFwd[2]).toBe(batchRev[0]);

    expect(buildPpmAgentClusterId('KFLATS69')).toBe('PPM-AGENT-KFLATS69');
    expect(buildPpmAgentClusterId('C-ROSS')).toBe('PPM-AGENT-C_ROSS');

    expect(isRingClusterId(id1)).toBe(false);
    expect(isPpmChainId(id1)).toBe(true);
    expect(isRingOrChainId(id1)).toBe(true);
    expect(isRingOrChainId('PPM-AGENT-KFLATS69')).toBe(true);
    expect(isRingClusterId('RING-GRP428916-A1B2')).toBe(true);
    expect(isRingClusterId('RING-1')).toBe(true);
    expect(isPpmChainId('PPM-CHAIN-1')).toBe(true);
    expect(extractRingClusterId('inspect ring-grp428916-a1b2 please')).toBe('RING-GRP428916-A1B2');
    expect(extractPpmChainId('show ppm-chain-frank-0f9a details')).toBe('PPM-CHAIN-FRANK-0F9A');
  });
});
