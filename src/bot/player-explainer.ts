import type { AuditDomainId } from '../audit/domains.ts';
import { getF402FlagCounts } from '../audit/fantasy402.ts';
import type { AuditBotStore, CsvRecord } from './store.ts';

export interface FlagReasonItem {
  category:
    | 'rule'
    | 'stats'
    | 'execution'
    | 'ring'
    | 'ppm'
    | 'gsbuilder'
    | 'fantasy402'
    | 'action'
    | 'unflagged';
  domain?: AuditDomainId | 'cross';
  label: string;
  detail: string;
}

export interface CustomerFlagBreakdown {
  isFlagged: boolean;
  gsFlagged: boolean;
  ppmFlagged: boolean;
  gsBuilderFlagged: boolean;
  f402Flagged: boolean;
  activeDomains: AuditDomainId[];
  headline: string;
  reasons: FlagReasonItem[];
  gsFlagLabels: string[];
  ppmChannelLabels: string[];
  patternHighlights: string[];
  ringCluster: CsvRecord | null;
  collarGroup: CsvRecord | null;
  traderAction: CsvRecord | null;
  asymmetry: CsvRecord | null;
  gsEdges: CsvRecord[];
  ppmLinks: CsvRecord[];
  shadowPeer: CsvRecord | null;
}

const GS_FLAG_LABELS: Record<string, string> = {
  win_rate_above_break_even: 'Win rate significantly above odds-implied break-even (Win Z ≥ 2.0)',
  profit_above_break_even: 'Net profit significantly above odds-implied variance (Profit Z ≥ 2.0)',
  high_roi: 'High ROI (≥ 15% over ≥ 10 tickets)',
  persistent_win_streak: 'Sustained winning run (CUSUM win ratio ≥ 3.0)',
  persistent_profit_streak: 'Sustained profit accumulation (CUSUM profit ratio ≥ 3.0)',
  single_win_dependent:
    'Single-win dependent (top ticket accounts for >75% of net profit on ≥5 tickets)',
  low_sample_hot_start: 'Hot start on small sample (4–9 tickets with Z ≥ 3.5)',
  non_profitable: 'Net non-profitable over window',
  statistical_screen: 'Passed statistical anomaly screen',
};

const PPM_CHANNEL_LABELS: Record<string, string> = {
  stat_edge: 'Statistical edge (high Win/Profit/EV-Alpha Z or CUSUM on ≥10 legs)',
  near_threshold_z: 'Near-threshold statistical edge (Z ≥ 2.0, profitable ex-top)',
  low_leg_high_z: 'High-Z burst on 5–9 legs (profitable ex-top)',
  high_persistent_profit: 'High persistent profit (≥$1,000 profit, ≥$750 ex-top, ≥15% ROI)',
  ev_hunter: 'Positive Bookmaker-EV hunter (consistently picking +EV lines)',
  gslive_flagged_overlap: 'Cross-platform overlap (already flagged low/med/high on gsLive)',
  syndicate_linked_peer: 'Syndicate-linked co-bet / dedicated-IP peer of a flagged sharp',
};

const PATTERN_LABELS: Record<string, string> = {
  live_only: '100% live in-play',
  limit_maxer: 'Limit maxer (hits offered cap)',
  to_win_sizer: 'To-win fractional sizer',
  alt_line_specialist: 'Alt-line specialist',
  same_event_stacker: 'Same-event stacker',
  burst_bettor: 'Hourly burst bettor',
  flat_staker: 'Disciplined flat staker',
  hot_streak: 'Hot win streak',
  market_concentrated: 'Market-concentrated',
  sport_concentrated: 'Sport-concentrated',
  league_concentrated: 'League-concentrated',
  positive_line_mover: 'Beats line movement',
  ring_member: 'Syndicate ring member',
  collar_circumvention: 'Collar circumvention risk',
  group_linked: 'Shared flagged user group',
  dedicated_ip_linked: 'Dedicated IP linked',
  shared_ip_linked: 'Shared IP linked',
  sync_cobettor: 'Synchronized co-bettor',
  shadow_ring_peer: 'Unflagged shadow ring peer',
  suspected_bot: 'Suspected bot',
  single_win_dependent: 'Single-win dependent',
  parlay_heavy: 'Parlay-heavy',
  longshot_hunter: 'Longshot hunter',
  favorite_bettor: 'Favorite bettor',
  stake_concentrated: 'Stake-concentrated',
  stake_escalation: 'Stake escalation',
  high_velocity: 'High velocity',
};

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function money(v: number): string {
  const abs = Math.abs(Math.round(v)).toLocaleString('en-US');
  return (v < 0 ? '-$' : '$') + abs;
}

function moneySigned(v: number): string {
  if (v > 0.005) return '+' + money(v);
  if (v < -0.005) return money(v);
  return '$0';
}

function pct(v: number): string {
  return (v * 100).toFixed(1) + '%';
}

function fmtOddsChance(p: number): string {
  if (!(p > 0) || p >= 0.05) return '';
  const oneIn = Math.round(1 / p);
  if (oneIn < 20) return '';
  return ` (~1 in ${oneIn.toLocaleString('en-US')} by luck)`;
}

export function describeGsSignal(signal: string): string {
  switch (signal) {
    case 'multi_account_ring':
      return 'Dedicated IP + same agent + handle family';
    case 'same_agent_dedicated_ip':
      return 'Dedicated IP + same agent';
    case 'dedicated_ip_bridge':
      return 'Shared dedicated residential/office IP';
    case 'agent_handle_family':
      return 'Same agent + matching handle stem';
    case 'flagged_user_group':
      return 'Both flagged in same user group';
    case 'same_user_group':
      return 'Shared user group';
    case 'synchronized_cobetting':
      return 'Synchronized co-betting (≤180s)';
    case 'relay_ip_overlap':
      return 'Shared relay/NAT IP';
    default:
      return signal.replaceAll('_', ' ');
  }
}

export function buildCustomerFlagBreakdown(
  store: AuditBotStore,
  rawPlayerId: string,
): CustomerFlagBreakdown {
  const q = rawPlayerId.trim().toUpperCase();
  const gs = store.gsPlayerById.get(q);
  const stat = store.gsStatById?.get(q);
  const foren = store.gsForensicById.get(q);
  const pat = store.gsPatternById.get(q);
  const micro = store.gsMicroById?.get(q);
  const betlog = store.gsBetlogById?.get(q);
  const linkage = store.gsLinkageById?.get(q);
  const ppm = store.ppmPlayerById.get(q);
  const f402 = store.fantasy402PlayerById.get(q);
  const traderAction = store.traderActionByPlayer?.get(q) ?? null;
  const asymmetry = store.asymmetryByPlayer?.get(q) ?? null;

  const ringId = (pat?.ringClusterId || micro?.ringClusterId || betlog?.ringClusterId || '')
    .trim()
    .toUpperCase();
  const ringCluster = ringId
    ? (store.linkageClusterById?.get(ringId) ??
      store.linkageClusters.find((c) => (c.clusterId ?? '').trim().toUpperCase() === ringId) ??
      null)
    : null;
  const collarGroup = ringId
    ? (store.collarGroupById?.get(ringId) ??
      store.collarGroups?.find((g) => (g.groupId ?? '').trim().toUpperCase() === ringId) ??
      null)
    : null;
  const gsEdges = store.linkageEdges.filter(
    (e) => (e.playerA ?? '').toUpperCase() === q || (e.playerB ?? '').toUpperCase() === q,
  );
  const ppmLinks = store.ppmCoBetLinks.filter(
    (r) =>
      (r.sharpPlayerId ?? '').toUpperCase() === q || (r.peerPlayerId ?? '').toUpperCase() === q,
  );
  const shadowPeer =
    store.linkageShadowPeers.find((s) => (s.playerId ?? '').toUpperCase() === q) ?? null;

  const gsSev = (gs?.severity ?? 'none').toLowerCase();
  const ppmSev = (ppm?.severity ?? 'none').toLowerCase();
  // Match playerAlerts semantics: 'watch' is exploratory context, not a statistical flag.
  const gsFlagged = Boolean(gs && (gsSev === 'low' || gsSev === 'medium' || gsSev === 'high'));
  const ppmFlagged = Boolean(ppm && (ppmSev === 'low' || ppmSev === 'medium' || ppmSev === 'high'));
  const fCounts = f402
    ? getF402FlagCounts({
        flagsCount: f402.flagsCount,
        customerFlagsCount: f402.customerFlagsCount,
        contextFlagsCount: f402.contextFlagsCount,
        flagRules: f402.flagRules,
      })
    : { customer: 0, context: 0 };
  const f402FlagCount = fCounts.customer;
  const f402ContextCount = fCounts.context;
  const f402Flagged = f402FlagCount > 0;
  const isFlagged = gsFlagged || ppmFlagged || f402Flagged;

  const reasons: FlagReasonItem[] = [];

  // 1. gsLive flagging rule & statistical proof
  const gsFlagsRaw = (gs?.flags ?? '').split(';').filter(Boolean);
  const gsFlagLabels = gsFlagsRaw
    .filter((f) => f !== 'statistical_screen')
    .map((f) => GS_FLAG_LABELS[f] ?? f.replaceAll('_', ' '));

  if (gs && gsFlagged) {
    const tickets = num(gs.tickets);
    const wins = num(gs.wins);
    const expWins = num(gs.expectedWins);
    const winZ = num(gs.winZ);
    const profitZ = num(gs.profitZ);
    const maxZ = Math.max(winZ, profitZ);
    const winQ = num(gs.winQ);
    const profitQ = num(gs.profitQ);
    const minQ = Math.min(winQ || 1, profitQ || 1);
    const cusumW = num(gs.cusumWinRatio);
    const cusumP = num(gs.cusumProfitRatio);
    const maxCusum = Math.max(cusumW, cusumP);
    const profit = num(gs.profit);
    const roi = num(gs.roi);
    const avgOdds = num(gs.avgOdds);

    let ruleText = '';
    if (gsSev === 'high') {
      ruleText = `Hit HIGH screen: max Z ${maxZ.toFixed(2)} ≥ 3.50, BH FDR q ${minQ.toFixed(3)} ≤ 0.25, ${tickets} tickets ≥ 20, profitable ${moneySigned(profit)}`;
    } else if (gsSev === 'medium') {
      if (maxZ >= 3 && minQ <= 0.25) {
        ruleText = `Hit MEDIUM screen: max Z ${maxZ.toFixed(2)} ≥ 3.00 & BH FDR q ${minQ.toFixed(3)} ≤ 0.25 (${tickets} tickets, ${moneySigned(profit)})`;
      } else {
        ruleText = `Hit MEDIUM screen: sustained CUSUM ${maxCusum.toFixed(2)} ≥ 3.80 with max Z ${maxZ.toFixed(2)} ≥ 2.50 (${moneySigned(profit)})`;
      }
    } else if (gsSev === 'low') {
      ruleText =
        maxZ >= 2.5
          ? `Hit LOW screen: max Z ${maxZ.toFixed(2)} ≥ 2.50 (${tickets} tickets, ${moneySigned(profit)})`
          : `Hit LOW screen: CUSUM ${maxCusum.toFixed(2)} ≥ 3.00 (${tickets} tickets, ${moneySigned(profit)})`;
    } else if (gsSev === 'watch') {
      ruleText = `WATCH hot-start context (NOT counted in flagged alerts): max Z ${maxZ.toFixed(2)} on ${tickets} tickets below minimum sample (${moneySigned(profit)})`;
    }
    if (ruleText) {
      reasons.push({
        category: 'rule',
        domain: 'gslive',
        label: `gsLive [${gsSev.toUpperCase()}] trigger`,
        detail: ruleText,
      });
    }

    const actualWinRate = tickets > 0 ? wins / tickets : 0;
    const expWinRate = tickets > 0 ? expWins / tickets : 0;
    const exactP = stat ? num(stat.exactWinP) : num(gs.winP);
    const ciPart =
      stat && num(stat.bootstrapIterations) > 0
        ? ` · 95% ROI CI [${pct(num(stat.roiCiLow))}, ${pct(num(stat.roiCiHigh))}]`
        : '';
    reasons.push({
      category: 'stats',
      label: 'Beat odds-implied expectation',
      detail: `Won ${wins}/${tickets} (${pct(actualWinRate)}) vs ${expWins.toFixed(1)} expected (${pct(expWinRate)}) at ${avgOdds.toFixed(2)} avg odds · ${pct(roi)} ROI · exact p=${exactP < 0.001 ? exactP.toExponential(2) : exactP.toFixed(4)}${fmtOddsChance(exactP)}${ciPart}`,
    });

    const exTop = foren ? num(foren.profitExcludingTopWin) : profit - Math.max(0, num(gs.maxWin));
    const topShare = foren ? num(foren.topWinShare) : profit > 0 ? num(gs.maxWin) / profit : 0;
    const streak = foren ? num(foren.longestWinStreak) : 0;
    if (gsFlagsRaw.includes('single_win_dependent')) {
      reasons.push({
        category: 'stats',
        label: 'Single-win caveat',
        detail: `Top ticket (${money(num(gs.maxWin))}) is ${pct(topShare)} of profit; ex-top win is ${moneySigned(exTop)}`,
      });
    } else if (maxCusum >= 3 || exTop > 0) {
      reasons.push({
        category: 'stats',
        label: maxCusum >= 3 ? 'Sustained streak, not 1 lucky hit' : 'Broad edge across tickets',
        detail: `Still ${moneySigned(exTop)} excluding top ${money(num(gs.maxWin))} win (${pct(topShare)} share)${maxCusum >= 3 ? ` · CUSUM ${maxCusum.toFixed(2)} ≥ 3.00` : ''}${streak >= 4 ? ` · ${streak}W max streak` : ''}`,
      });
    }
  }

  // 2. PPM flagging channels & proof
  const ppmChannelsRaw = (ppm?.qualificationChannels ?? '').split(';').filter(Boolean);
  const ppmChannelLabels = ppmChannelsRaw.map(
    (c) => PPM_CHANNEL_LABELS[c] ?? c.replaceAll('_', ' '),
  );

  if (ppm && ppmFlagged) {
    const chDetail = ppmChannelsRaw.length ? ppmChannelsRaw.map((c) => c).join(', ') : ppmSev;
    const parts: string[] = [];
    if (num(ppm.winZ) >= 2 || num(ppm.profitZ) >= 2 || num(ppm.evAlphaZ) >= 2) {
      parts.push(
        `Win Z ${num(ppm.winZ).toFixed(2)}, Profit Z ${num(ppm.profitZ).toFixed(2)}, EV-Alpha Z ${num(ppm.evAlphaZ).toFixed(2)}`,
      );
    }
    if (num(ppm.positiveEvLegs) > 0) {
      parts.push(
        `${ppm.positiveEvLegs} +EV legs (${pct(num(ppm.positiveEvShare))}), Book EV ${moneySigned(num(ppm.evSum))}`,
      );
    }
    parts.push(
      `Profit ${moneySigned(num(ppm.profit))} (ex-top ${moneySigned(num(ppm.profitExTopLeg))})`,
    );
    reasons.push({
      category: 'ppm',
      domain: 'gsbuilder',
      label: `gsBuilder (PPM) [${ppmSev.toUpperCase()}] (${chDetail})`,
      detail: parts.join(' · '),
    });
  }

  // 2b. Fantasy402 rule flags & cross-domain writer bridge signals
  if (f402 && (f402Flagged || f402ContextCount > 0 || num(f402.crossWriterWagers) > 0)) {
    const f402Bits: string[] = [];
    f402Bits.push(
      `${f402.wagers} open tickets · open risk ${money(num(f402.openRisk))} · to-win ${money(num(f402.toWin))}`,
    );
    if (num(f402.alertWriterWagers) > 0 || num(f402.blockedWriterWagers) > 0) {
      f402Bits.push(
        `ALERT writer ${f402.alertWriterWagers || 0} / BLOCKED writer ${f402.blockedWriterWagers || 0} tix`,
      );
    }
    if (num(f402.crossWriterWagers) > 0) {
      f402Bits.push(
        `cross-domain writer bridge: ${f402.gsliveWriterWagers} gsLive / ${f402.gsbuilderWriterWagers} gsBuilder tickets`,
      );
    }
    if (f402.flagRules) {
      f402Bits.push(`rules: ${(f402.flagRules ?? '').replaceAll(';', ', ')}`);
    }
    reasons.push({
      category: 'fantasy402',
      domain: 'fantasy402',
      label: f402Flagged
        ? `Fantasy402 customer-targeted rule flags (${f402FlagCount})`
        : f402ContextCount > 0
          ? 'Fantasy402 market-flow context only (not customer-targeted)'
          : 'Fantasy402 cross-domain activity',
      detail: f402Bits.join(' · '),
    });
  }

  // 3. Execution / collar / betlog telemetry signals (only when gsLive-flagged or meaningful execution anomaly)
  const hasMeaningfulExec =
    gsFlagged ||
    (micro && num(micro.sharpExecutionScore) >= 40) ||
    (betlog &&
      (betlog.profileSwitched === 'true' ||
        num(betlog.suppRejectedLegs) > 0 ||
        num(betlog.regradeClawbackLegs) > 0));
  if (hasMeaningfulExec && (micro || betlog)) {
    const execBits: string[] = [];
    if (micro) {
      const sharpScore = num(micro.sharpExecutionScore);
      const maxLimShare = num(micro.maxLimitShare);
      const maxLimTix = num(micro.maxLimitTickets);
      const tix = num(micro.tickets);
      if (maxLimShare >= 0.4 && tix > 0) {
        execBits.push(
          `max-limit hammering ${pct(maxLimShare)} (${maxLimTix}/${tix} at ${money(num(micro.avgOfferedLimit))} cap)`,
        );
      }
      if (num(micro.toWinSizingShare) >= 0.25) {
        execBits.push(`${pct(num(micro.toWinSizingShare))} to-win sizing`);
      }
      if (num(micro.altLineShare) >= 0.15) {
        execBits.push(`${pct(num(micro.altLineShare))} alt-lines`);
      }
      if (num(micro.lateGameLiveShare) >= 0.35) {
        execBits.push(
          `${pct(num(micro.lateGameLiveShare))} late-game live (med ${num(micro.medianLiveElapsedMin).toFixed(0)}m)`,
        );
      }
      if (sharpScore >= 60 && execBits.length > 0) {
        execBits.unshift(`Sharp execution ${sharpScore}/100`);
      }
    }
    if (betlog) {
      if (betlog.profileKind === 'agent_template' && isFlagged) {
        execBits.push(`on generic ${betlog.primaryProfile} template (no PLAYER_* cap)`);
      } else if (betlog.profileSwitched === 'true') {
        execBits.push(`profile switched (${betlog.allProfiles})`);
      }
      if (betlog.throttleStatus === 'unthrottled_sharp') {
        execBits.push(`unthrottled ${betlog.maxDelaySec}s hold`);
      } else if (num(betlog.maxDelaySec) >= 7) {
        execBits.push(`hold delay ${betlog.minDelaySec}s–${betlog.maxDelaySec}s`);
      }
      if (num(betlog.suppRejectedLegs) > 0) {
        execBits.push(`${betlog.suppRejectedLegs} danger-zone rejected`);
      }
      if (num(betlog.regradeClawbackLegs) > 0) {
        execBits.push(`${betlog.regradeClawbackLegs} regrades`);
      }
    }
    if (execBits.length > 0) {
      reasons.push({
        category: 'execution',
        label: 'Sharp execution & risk controls',
        detail: execBits.join(' · '),
      });
    }
  }

  // 4. Syndicate ring / shared IP / user-group / co-bet linkage
  if (ringCluster || gsEdges.length > 0 || ppmLinks.length > 0) {
    const netBits: string[] = [];
    if (ringCluster) {
      const members = (ringCluster.members ?? '').split(';').filter(Boolean);
      netBits.push(
        `${ringCluster.clusterId}: ${ringCluster.label} (${members.join(', ')} · combined ${moneySigned(num(ringCluster.combinedProfit))})`,
      );
      if (collarGroup && num(collarGroup.syntheticEffectiveLimit) > 0) {
        netBits.push(
          `synthetic limit ${money(num(collarGroup.syntheticEffectiveLimit))} (${collarGroup.accountCount}×${money(num(collarGroup.perAccountAvgLimit))})`,
        );
      }
    } else if (gsEdges.length > 0) {
      const peers = gsEdges.slice(0, 3).map((e) => {
        const other = (e.playerA ?? '').toUpperCase() === q ? e.playerB : e.playerA;
        return `${other} (${describeGsSignal(e.primarySignal ?? '')})`;
      });
      netBits.push(`gsLive linked to ${peers.join(', ')}`);
    }
    if (linkage) {
      if (num(linkage.sameGroupFlaggedPeerCount) > 0 && linkage.sameGroupIds) {
        netBits.push(
          `group ${linkage.sameGroupIds} shared with ${linkage.sameGroupFlaggedPeerCount} flagged peers (${(linkage.sameGroupFlaggedPeers ?? '').replaceAll(';', ', ')})`,
        );
      }
      if (num(linkage.dedicatedIpPeerCount) > 0) {
        netBits.push(
          `dedicated IP shared with ${(linkage.dedicatedIpPeers ?? '').replaceAll(';', ', ')}`,
        );
      }
      if (num(linkage.syncCoBetPeerCount) > 0) {
        netBits.push(`sync co-bets with ${(linkage.syncCoBetPeers ?? '').replaceAll(';', ', ')}`);
      }
    }
    if (ppmLinks.length > 0) {
      const dedCount = ppmLinks.filter((r) => Boolean(r.dedicatedSharedIps)).length;
      netBits.push(
        `${ppmLinks.length} gsBuilder co-bet/IP link${ppmLinks.length === 1 ? '' : 's'}${dedCount > 0 ? ` (${dedCount} dedicated IP)` : ''}`,
      );
    }
    if (netBits.length > 0) {
      reasons.push({
        category: 'ring',
        label: 'Syndicate / network linkage',
        detail: netBits.join(' · '),
      });
    }
  }

  // 5. If NOT flagged on either platform, explain why clearly
  if (!isFlagged) {
    const unflaggedNotes: string[] = [];
    if (gs) {
      const tickets = num(gs.tickets);
      const profit = num(gs.profit);
      const maxZ = Math.max(num(gs.winZ), num(gs.profitZ));
      const cusum = Math.max(num(gs.cusumWinRatio), num(gs.cusumProfitRatio));
      if (gsSev === 'watch') {
        unflaggedNotes.push(
          `gsLive WATCH hot-start context (${tickets} tickets below flag sample minimum, max Z ${maxZ.toFixed(2)}) — watch is not a flag`,
        );
      } else if (profit <= 0) {
        unflaggedNotes.push(`gsLive net ${moneySigned(profit)} (non-profitable)`);
      } else {
        unflaggedNotes.push(
          `gsLive unflagged (severity ${gsSev}): ${tickets} tickets, max Z ${maxZ.toFixed(2)}, CUSUM ${cusum.toFixed(2)}`,
        );
      }
    }
    if (ppm) {
      unflaggedNotes.push(
        ppmSev === 'watch'
          ? `gsBuilder (PPM) WATCH context (${ppm.legs} legs, ${moneySigned(num(ppm.profit))}) — watch is not a flag`
          : `gsBuilder (PPM) unflagged (${ppm.legs} legs, ${moneySigned(num(ppm.profit))}, max Z ${Math.max(num(ppm.winZ), num(ppm.profitZ)).toFixed(2)}, ${ppm.positiveEvLegs} +EV legs)`,
      );
    }
    if (shadowPeer) {
      unflaggedNotes.push(
        `⚠️ Unflagged shadow peer linked to ${(shadowPeer.linkedFlaggedPlayers ?? '').replaceAll(';', ', ')}${shadowPeer.sharedDedicatedIps ? ' via IP ' + shadowPeer.sharedDedicatedIps : ''}`,
      );
    }
    reasons.push({
      category: 'unflagged',
      label: 'Not statistically flagged',
      detail: unflaggedNotes.join(' · ') || 'No anomaly thresholds triggered',
    });
  }

  // Pattern highlights
  const patternHighlights: string[] = [];
  if (pat?.patterns) {
    for (const p of pat.patterns.split(';').filter(Boolean)) {
      if (p === 'same_event_stacker' && num(pat.maxEventStack) > 0) {
        patternHighlights.push(`same-event stacker (max ${pat.maxEventStack}/game)`);
      } else if (p === 'burst_bettor' && num(pat.maxTicketsInHour) > 0) {
        patternHighlights.push(`burst bettor (${pat.maxTicketsInHour}/hr)`);
      } else {
        patternHighlights.push(PATTERN_LABELS[p] ?? p.replaceAll('_', ' '));
      }
    }
  }

  // Build concise headline
  const activeDomains: AuditDomainId[] = [];
  if (gs) activeDomains.push('gslive');
  if (ppm) activeDomains.push('gsbuilder');
  if (f402) activeDomains.push('fantasy402');
  const headlineParts: string[] = [];
  if (gsFlagged) headlineParts.push(`gsLive ${gsSev.toUpperCase()}`);
  if (ppmFlagged) headlineParts.push(`gsBuilder ${ppmSev.toUpperCase()}`);
  if (f402Flagged)
    headlineParts.push(`Fantasy402 ${f402FlagCount} flag${f402FlagCount === 1 ? '' : 's'}`);
  if (ringCluster) headlineParts.push(`Ring ${ringCluster.clusterId}`);
  else if (shadowPeer) headlineParts.push('Shadow Ring Peer');
  const watchParts: string[] = [];
  if (gsSev === 'watch') watchParts.push('gsLive WATCH');
  if (ppmSev === 'watch') watchParts.push('gsBuilder WATCH');
  const headline =
    headlineParts.length > 0
      ? [...headlineParts, ...watchParts.map((w) => w + ' (context)')].join(' · ')
      : watchParts.length > 0
        ? `Unflagged (${watchParts.join(' / ')} context only)`
        : 'Unflagged';

  return {
    isFlagged,
    gsFlagged,
    ppmFlagged,
    gsBuilderFlagged: ppmFlagged,
    f402Flagged,
    activeDomains,
    headline,
    reasons,
    gsFlagLabels,
    ppmChannelLabels,
    patternHighlights,
    ringCluster,
    collarGroup,
    traderAction,
    asymmetry,
    gsEdges,
    ppmLinks,
    shadowPeer,
  };
}
