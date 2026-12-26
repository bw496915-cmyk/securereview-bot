import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildSourceCoverage } from '../audit/source-coverage.ts';
import { HAS_AUDIT_SNAPSHOT, loadTestStore } from '../test-support/test-store.ts';
import {
  BOT_COMMANDS,
  BOT_DESCRIPTION,
  BOT_SHORT_DESCRIPTION,
  routeBotCallback,
  routeBotMessage,
} from './audit-handlers.ts';
import { chunkMessage } from './audit-telegram.ts';
import {
  classifyAuditQuestion,
  groupCommandRequiresAdmin,
  isGroupQaQuestion,
  parseGroupDomain,
  recordGroupQuestion,
  resolveDomainHint,
  shouldHandleGroupMessage,
  upsertConnectedGroup,
} from './group-qa.ts';
import { loadAuditBotStore, normalizeDomainsRollup, parseCsvRecords } from './store.ts';
import { createMiniAppFetchHandler, verifyTelegramInitData } from './webapp.ts';

describe('Telegram audit bot & Mini App', () => {
  test('parses quoted CSV records, chunks messages, and verifies Telegram initData HMAC', () => {
    const parsed = parseCsvRecords('a,b\r\n"hello, ""world""",42\r\n');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.a).toBe('hello, "world"');
    expect(parsed[0]?.b).toBe('42');

    const longText = Array.from(
      { length: 120 },
      (_, i) => `Line ${i}: xxxxxxxxxxxxxxxxxxxxxxxxxx`,
    ).join('\n');
    const chunks = chunkMessage(longText, 500);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((c) => c.length <= 500)).toBe(true);

    const token = '123456:TEST_TOKEN';
    const dataCheck = 'auth_date=1700000000\nquery_id=AAHdF6IQ\nuser={"id":42}';
    const secret = new Bun.CryptoHasher('sha256', 'WebAppData').update(token).digest();
    const hash = new Bun.CryptoHasher('sha256', secret).update(dataCheck).digest('hex');
    const validInit = `auth_date=1700000000&query_id=AAHdF6IQ&user=${encodeURIComponent('{"id":42}')}&hash=${hash}`;
    expect(verifyTelegramInitData(validInit, token)).toBe(true);
    expect(verifyTelegramInitData(validInit + '0', token)).toBe(false);
  });

  test.skipIf(!HAS_AUDIT_SNAPSHOT)(
    'routes all core + extended commands, web_app deep links, compare, digest, and watchlist',
    async () => {
      const store = await loadTestStore();
      const ctx = { miniAppUrl: 'https://example.trycloudflare.com', watchlist: ['TOWN111'] };
      expect(store.ppmSharps.length).toBeGreaterThan(0);
      expect(store.ppmCoBetChains.length).toBeGreaterThan(0);

      const start = routeBotMessage('/start', store, ctx);
      expect(start.text).toContain('Betting Integrity &amp; Pricing Audit');
      expect(start.replyMarkup?.inline_keyboard[0]?.[0]?.web_app?.url).toBe(
        'https://example.trycloudflare.com/',
      );

      const app = routeBotMessage('/app', store, ctx);
      expect(app.replyMarkup?.inline_keyboard.length).toBe(4);

      const firstChainId = store.ppmCoBetChains[0]?.chainId ?? '';
      const emmRingId =
        store.linkageClusters.find((c) => (c.members ?? '').split(';').includes('EMM102'))
          ?.clusterId ??
        store.linkageClusters[0]?.clusterId ??
        '';
      expect(firstChainId).toMatch(/^PPM-CHAIN-(?:[A-Z0-9_]+-[A-F0-9]{4}|\d+)$/);
      expect(emmRingId).toMatch(/^RING-(?:[A-Z0-9_]+-[A-F0-9]{4}|\d+)$/);

      const digest = routeBotMessage('/digest', store, ctx);
      expect(digest.text).toContain('Executive Security &amp; Sharp Action Digest');
      expect(digest.text).toContain(firstChainId);

      const cmp = routeBotMessage('/compare TOWN102 TOWN108', store, ctx);
      expect(cmp.text).toContain('Head-to-Head Account Comparison');
      expect(cmp.text).toContain('66.56.60.67');

      const wl = routeBotMessage('/watchlist', store, ctx);
      expect(wl.text).toContain('TOWN111');
      expect(routeBotMessage('/watch TD114', store, ctx).watchlistAction).toEqual({
        op: 'add',
        id: 'TD114',
      });
      expect(routeBotMessage('/unwatch TD114', store, ctx).watchlistAction).toEqual({
        op: 'remove',
        id: 'TD114',
      });

      const summary = routeBotMessage('/summary', store, ctx);
      expect(summary.text).toContain('gsLive Live/In-Play Book');
      expect(summary.text).toContain('PPM Cross-Platform');

      const player = routeBotMessage('/player TOWN111', store, ctx);
      expect(player.text).toContain('TOWN111');
      expect(player.text).toContain('KFLATS69');
      expect(player.text).toContain('Co-Bet &amp; IP Links');
      expect(player.replyMarkup?.inline_keyboard[0]?.[0]?.web_app?.url).toContain('player=TOWN111');

      expect(routeBotMessage('TOWN102', store, ctx).text).toContain('Unified Profile');
      expect(routeBotMessage('66.56.60.67', store, ctx).text).toContain('TOWN102');
      expect(routeBotMessage('KFLATS69', store, ctx).text).toContain('Agent Profile');
      expect(routeBotMessage('197770021', store, ctx).text).toContain('PPM Event');

      const dossier = routeBotMessage('/dossier TOWN111', store, ctx);
      expect(dossier.documents?.length).toBeGreaterThanOrEqual(1);
      expect(dossier.documents?.[0]?.path).toContain('TOWN111.html');

      expect(routeBotMessage('/alerts', store, ctx).text).toContain('gsLive Winning-Player Alerts');
      expect(routeBotMessage('/ppm ev', store, ctx).text).toContain('PPM Sharp');
      expect(routeBotMessage('/chains', store, ctx).text).toContain(firstChainId);
      expect(routeBotMessage('/cobet before', store, ctx).text).toContain('BEFORE');
      expect(routeBotMessage('/plays TOWN111', store, ctx).text).toContain(
        'Play-by-Play Co-Bet Evidence',
      );
      expect(routeBotMessage('/ip', store, ctx).text).toContain('66.56.60.67');
      expect(routeBotMessage('/agent FRANK', store, ctx).text).toContain('FRANK');
      expect(routeBotMessage('/issues', store, ctx).text).toContain('Deterministic Audit Issues');
      expect(routeBotMessage('/ev', store, ctx).text).toContain('+EV Leakage');
      expect(routeBotMessage('/recon', store, ctx).text).toContain('Reconciliation Root-Cause');
      expect(routeBotMessage('/settlement', store, ctx).text).toContain('Settlement Oracle');
      expect(routeBotMessage('/patterns', store, ctx).text).toContain('Behavioral Archetypes');

      const exp = routeBotMessage('/export ppm-chains', store, ctx);
      expect(exp.documents?.[0]?.path).toContain('ppm_cobet_chains.csv');

      const auditCmd = routeBotMessage('/runaudit', store, ctx);
      expect(auditCmd.triggerAuditRun).toBe(true);

      const cb = routeBotCallback('player:TD114', store, ctx);
      expect(cb.text).toContain('TD114');
      expect(cb.text).toContain('76.32.180.177');

      const emm = routeBotMessage('/player EMM102', store, ctx);
      const emmFlagged = emm.text.includes('Why Flagged');
      if (emmFlagged) {
        expect(emm.text).toContain('Hit HIGH screen');
        expect(emm.text).toContain('AGENT_TESTMA9');
        expect(emm.text).toContain('428916');
        expect(emm.text).toContain('Recommended Action');
        expect(emm.text).toContain('Top gsLive Winning Tickets');
      } else {
        // Live snapshots can legitimately leave EMM102 unflagged after fail-closed
        // coverage suppression or routine data refresh; keep the profile contract.
        expect(emm.text).toContain('EMM102');
        expect(emm.text).toContain('Unified Profile');
      }

      const emmTix = routeBotCallback('tickets:EMM102', store, ctx);
      expect(emmTix.text).toContain('Ticket &amp; Leg Evidence');
      if (emmFlagged) {
        expect(emmTix.text).toContain('[3] 2-WAY');
      } else {
        expect(emmTix.text).toContain('No per-ticket evidence rows stored');
      }

      // Validate Telegram Bot API command & description constraints
      expect(BOT_COMMANDS.length).toBeGreaterThanOrEqual(30);
      expect(BOT_COMMANDS.length).toBeLessThanOrEqual(100);
      for (const cmd of BOT_COMMANDS) {
        expect(cmd.command).toMatch(/^[a-z0-9_]{1,32}$/);
        expect(cmd.description.length).toBeGreaterThanOrEqual(3);
        expect(cmd.description.length).toBeLessThanOrEqual(256);
      }
      expect(BOT_SHORT_DESCRIPTION.length).toBeLessThanOrEqual(120);
      expect(BOT_DESCRIPTION.length).toBeLessThanOrEqual(512);

      // Trader remediation actions, profile asymmetries, betlogs, microstructure, forensics, markets, models, search & collect
      const actions = routeBotMessage('/actions immediate', store, ctx);
      expect(actions.text).toContain('Trader Collar &amp; Hold-Delay Remediation Queue');
      expect(actions.text).toContain(emmRingId);

      const asym = routeBotMessage('/asymmetry', store, ctx);
      expect(asym.text).toContain('Cross-Platform gsLive ↔ PPM Profile &amp; Throttle Asymmetries');
      expect(store.asymmetries.length).toBeGreaterThan(0);

      expect(routeBotMessage('/betlogs', store, ctx).text).toContain(
        'Betlog Metadata, Risk Profiles',
      );
      expect(routeBotMessage('/betlogs profiles', store, ctx).text).toContain(
        'Risk Profile Template Audit',
      );
      expect(routeBotMessage('/betlogs delays', store, ctx).text).toContain(
        'Live Hold / Bot-Delay Audit',
      );
      expect(routeBotMessage('/betlogs slices', store, ctx).text).toContain(
        'Betlog Special Slices',
      );
      expect(routeBotMessage('/betlogs events', store, ctx).text).toContain('Deep Betlog');

      expect(routeBotMessage('/micro', store, ctx).text).toContain('Execution Microstructure');
      expect(routeBotMessage('/forensics EMM102', store, ctx).text).toContain('Deep Forensics');
      expect(routeBotMessage('/markets 6', store, ctx).text).toContain('Market Registry');
      expect(routeBotMessage('/clusters', store, ctx).text).toContain(
        'Multi-Issue Event Incident Clusters',
      );
      expect(routeBotMessage('/clv', store, ctx).text).toContain('Price Movement Proxy');
      expect(routeBotMessage('/replay', store, ctx).text).toContain(
        'Chronological Walk-Forward Replay',
      );
      expect(routeBotMessage('/predictions', store, ctx).text).toContain(
        'Predictive Holdout Backtests',
      );
      expect(routeBotMessage('/collect EMM102 G440', store, ctx).text).toContain(
        'gsliveCollectPlayerDeep',
      );
      expect(routeBotMessage(`/search ${emmRingId}`, store, ctx).text).toContain(emmRingId);
      expect(routeBotMessage(emmRingId, store, ctx).text).toContain(emmRingId);
      expect(
        routeBotMessage('/status', store, { ...ctx, chatId: 12345, subscribed: true }).text,
      ).toContain('12345');
      expect(routeBotMessage('/subscribe', store, ctx).subscriptionAction).toBe('subscribe');
      expect(routeBotMessage('/unsubscribe', store, ctx).subscriptionAction).toBe('unsubscribe');
      expect(routeBotMessage('/export actions', store, ctx).documents?.[0]?.path).toContain(
        'trader_action_queue.csv',
      );
      expect(routeBotMessage('/export asymmetry', store, ctx).documents?.[0]?.path).toContain(
        'cross_platform_profile_asymmetry.csv',
      );
      expect(
        routeBotMessage('/export run_summary.json', store, ctx).documents?.[0]?.path,
      ).toContain('run_summary.json');

      // Dedicated gsLive & gsBuilder domain commands and aliases
      const gsLive = routeBotMessage('/gslive', store, ctx);
      expect(gsLive.text).toContain('gsLive Live (In-Play) Domain');
      expect(gsLive.text).toContain('https://plive.sportswidgets.pro');
      expect(routeBotMessage('/gslive issues', store, ctx).text).toContain(
        'gsLive Issues by Rule Code',
      );

      const gsBuilder = routeBotMessage('/gsbuilder', store, ctx);
      expect(gsBuilder.text).toContain('gsBuilder (Props, Parlays &amp; PPM) Domain');
      expect(gsBuilder.text).toContain('https://ppm.sportswidgets.pro');
      expect(routeBotMessage('/gsbuilder ev', store, ctx).text).toContain('PPM Sharp');
      expect(routeBotMessage('/issues gsbuilder', store, ctx).text).toContain(
        'gsBuilder (PPM) Issues by Rule Code',
      );
      expect(
        routeBotMessage('/export gsbuilder-chains', store, ctx).documents?.[0]?.path,
      ).toContain('ppm_cobet_chains.csv');
      expect(app.replyMarkup?.inline_keyboard[0]?.[1]?.web_app?.url).toContain('domain=gslive');
      expect(app.replyMarkup?.inline_keyboard[0]?.[2]?.web_app?.url).toContain('domain=gsbuilder');

      // Group Q&A, natural-language questions, and group connect/disconnect flows
      const askWhy = routeBotMessage('/ask why was EMM102 flagged?', store, {
        ...ctx,
        botUsername: 'securereview_bot',
      });
      expect(askWhy.text).toContain('EMM102');
      expect(askWhy.text).toContain(emmFlagged ? 'Why Flagged' : 'Screening Verdict');

      const askCompare = routeBotMessage('compare TOWN102 vs TOWN108', store, ctx);
      expect(askCompare.text).toContain('Head-to-Head Account Comparison');

      expect(classifyAuditQuestion('who shares IP 66.56.60.67?', store).command).toBe('ip');
      expect(classifyAuditQuestion('top gsbuilder +EV markets', store).command).toBe('ev');
      expect(classifyAuditQuestion('what actions should traders take?', store).command).toBe(
        'actions',
      );

      const grpGuide = routeBotMessage('/group', store, {
        ...ctx,
        botUsername: 'securereview_bot',
        canReadAllGroupMessages: false,
      });
      expect(grpGuide.text).toContain('https://t.me/securereview_bot?startgroup=audit_qa');
      expect(grpGuide.replyMarkup?.inline_keyboard[0]?.[0]?.url).toBe(
        'https://t.me/securereview_bot?startgroup=audit_qa',
      );

      const grpConn = routeBotMessage('/connect open', store, {
        ...ctx,
        chatId: -100123456,
        chatType: 'supergroup',
        chatTitle: 'Audit Q&A Room',
      });
      expect(grpConn.groupAction).toEqual({ op: 'connect', mode: 'open' });
      expect(grpConn.text).toContain('Connected Group: Audit Q&amp;A Room');

      const grpDisc = routeBotMessage('/disconnect', store, {
        ...ctx,
        chatId: -100123456,
        chatType: 'supergroup',
        chatTitle: 'Audit Q&A Room',
      });
      expect(grpDisc.groupAction).toEqual({ op: 'disconnect' });

      // Group message gating: ignores normal banter, answers questions/mentions/commands/entities
      expect(
        shouldHandleGroupMessage({
          text: 'good morning everyone',
          chatType: 'supergroup',
          botUsername: 'securereview_bot',
          qaMode: 'open',
          store,
        }),
      ).toBe(false);
      expect(
        shouldHandleGroupMessage({
          text: 'why was EMM102 flagged?',
          chatType: 'supergroup',
          botUsername: 'securereview_bot',
          qaMode: 'open',
          store,
        }),
      ).toBe(true);
      expect(
        shouldHandleGroupMessage({
          text: 'EMM102',
          chatType: 'supergroup',
          botUsername: 'securereview_bot',
          qaMode: 'open',
          store,
        }),
      ).toBe(true);
      expect(
        shouldHandleGroupMessage({
          text: '@securereview_bot summary',
          chatType: 'supergroup',
          botUsername: 'securereview_bot',
          qaMode: 'mentions',
          store,
        }),
      ).toBe(true);
    },
  );

  test.skipIf(!HAS_AUDIT_SNAPSHOT)(
    'supports group Q&A admin guards, default domains, settings cards, and activity stats',
    async () => {
      const store = await loadTestStore();
      const groupCtx = {
        miniAppUrl: 'https://example.trycloudflare.com',
        chatId: -100123456,
        chatType: 'supergroup',
        chatTitle: 'Audit Q&A Room',
        botUsername: 'securereview_bot',
      };

      const deniedDomain = routeBotMessage('/domain gsbuilder', store, {
        ...groupCtx,
        groupAdmin: false,
      });
      expect(deniedDomain.text).toContain('Only Telegram group admins');
      expect(deniedDomain.groupAction).toBeUndefined();
      expect(
        routeBotMessage('/connect open', store, { ...groupCtx, groupAdmin: false }).groupAction,
      ).toBeUndefined();
      expect(
        routeBotMessage('/disconnect', store, { ...groupCtx, groupAdmin: false }).groupAction,
      ).toBeUndefined();

      const domainSet = routeBotMessage('/domain gsbuilder', store, {
        ...groupCtx,
        groupAdmin: true,
      });
      expect(domainSet.groupAction).toEqual({ op: 'domain', defaultDomain: 'gsbuilder' });
      expect(domainSet.text).toContain('Default Domain Set');

      const domainInfo = routeBotMessage('/domain', store, {
        ...groupCtx,
        groupAdmin: true,
        defaultDomain: 'gsbuilder',
      });
      expect(domainInfo.text).toContain('gsbuilder');
      expect(
        routeBotMessage('/domain nonsense', store, { ...groupCtx, groupAdmin: true }).groupAction,
      ).toBeUndefined();

      const oneGroup = upsertConnectedGroup([], {
        chatId: -100123456,
        title: 'Audit Q&A Room',
        chatType: 'supergroup',
        qaMode: 'open',
        defaultDomain: 'gsbuilder',
        questionCount: 0,
      });
      expect(oneGroup[0]?.defaultDomain).toBe('gsbuilder');
      const withQuestion = recordGroupQuestion(oneGroup, -100123456, 'alice');
      expect(withQuestion[0]?.questionCount).toBe(1);
      expect(withQuestion[0]?.lastQuestionBy).toBe('alice');

      const groupPanel = routeBotMessage('/group', store, {
        ...groupCtx,
        connectedGroups: oneGroup,
        subscribed: true,
      });
      expect(groupPanel.text).toContain("This group's Q&amp;A settings");
      expect(groupPanel.text).toContain('Questions answered');
      expect(
        groupPanel.replyMarkup?.inline_keyboard.some((row) =>
          row.some((b) => b.callback_data === 'cmd:domain gsbuilder'),
        ),
      ).toBe(true);

      const gsDefault = routeBotMessage('/ask summary', store, {
        ...groupCtx,
        defaultDomain: 'gslive',
      });
      expect(gsDefault.text).toContain('[🟢 gsLive]');
      expect(gsDefault.text).toContain('gsLive Live (In-Play) Domain');

      const builderDefault = routeBotMessage('top alerts', store, {
        ...groupCtx,
        defaultDomain: 'gsbuilder',
      });
      expect(builderDefault.text).toContain('[🟣 gsBuilder]');
      expect(builderDefault.text).toContain('gsBuilder (Props, Parlays &amp; PPM) Domain');

      expect(parseGroupDomain('builder')).toBe('gsbuilder');
      expect(parseGroupDomain('bogus')).toBeNull();
      expect(resolveDomainHint(undefined, 'gslive')).toBe('gslive');
      expect(resolveDomainHint('gsbuilder', 'gslive')).toBe('gsbuilder');
      expect(groupCommandRequiresAdmin('/connect open')).toBe(true);
      expect(groupCommandRequiresAdmin('/ask why')).toBe(false);
      expect(groupCommandRequiresAdmin('cmd:domain gsbuilder')).toBe(true);
      expect(groupCommandRequiresAdmin('cmd:summary')).toBe(false);
      expect(isGroupQaQuestion('/ask why was EMM102 flagged?')).toBe(true);
      expect(isGroupQaQuestion('/gslive')).toBe(false);
      expect(isGroupQaQuestion('why was EMM102 flagged?')).toBe(true);
    },
  );

  test('normalizes domain rollups with safe defaults and fallback metrics', async () => {
    expect(normalizeDomainsRollup(null)).toBeNull();
    expect(normalizeDomainsRollup({ gslive: {} })).toBeNull();
    const parsed = normalizeDomainsRollup({
      gslive: { tickets: 42, scoredPlayers: 7, settlementCoverageRate: 0.9 },
      gsbuilder: { legs: 99, sharpCandidates: 3 },
    });
    expect(parsed?.gslive.id).toBe('gslive');
    expect(parsed?.gslive.managerToolsOrigin).toBe('https://plive.sportswidgets.pro');
    expect(parsed?.gslive.tickets).toBe(42);
    expect(parsed?.gslive.scoredPlayers).toBe(7);
    expect(parsed?.gslive.settlementCoverageRate).toBe(0.9);
    expect(parsed?.gsbuilder.managerToolsOrigin).toBe('https://ppm.sportswidgets.pro');
    expect(parsed?.gsbuilder.legs).toBe(99);
    expect(parsed?.gsbuilder.sharpCandidates).toBe(3);
    expect(parsed?.gsbuilder.issues).toBe(0);

    if (HAS_AUDIT_SNAPSHOT) {
      const store = await loadTestStore();
      expect(store.snapshotUpdatedAt).toBeTruthy();
      expect(store.domainsSummary.gslive.id).toBe('gslive');
      expect(store.domainsSummary.gsbuilder.id).toBe('gsbuilder');
    }
  });

  test.skipIf(!HAS_AUDIT_SNAPSHOT)(
    'serves Mini App HTML, JSON APIs, watchlist CRUD, and static reports safely',
    async () => {
      const store = await loadTestStore();
      let watched = ['TOWN111'];
      const handler = createMiniAppFetchHandler({
        allowUnauthenticated: true,
        getStore: () => store,
        getWatchlist: () => watched,
        addWatch: (id) => {
          watched = [...new Set([...watched, id.toUpperCase()])];
          return Promise.resolve(watched);
        },
        removeWatch: (id) => {
          watched = watched.filter((x) => x !== id.toUpperCase());
          return Promise.resolve(watched);
        },
        runAuditAndReload: () => Promise.resolve(),
      });

      const htmlRes = await handler(new Request('http://localhost/'));
      expect(htmlRes.status).toBe(200);
      const miniHtml = await htmlRes.text();
      expect(miniHtml).toContain('telegram-web-app.js');
      expect(miniHtml).toContain('Domain Catalog');
      expect(miniHtml).toContain('/api/domains');

      const healthRes = await handler(new Request('http://localhost/api/health'));
      const healthJson = (await healthRes.json()) as {
        ok: boolean;
        loadedAt: string;
        updatedAt: string;
        ppmDossiers: number;
        stale: boolean;
        dataStatus: 'fresh' | 'missing' | 'stale';
        freshness: { coherent: boolean };
      };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.updatedAt).toBeTruthy();
      expect(healthJson.loadedAt).toBeTruthy();
      expect(typeof healthJson.stale).toBe('boolean');
      expect(['fresh', 'missing', 'stale']).toContain(healthJson.dataStatus);
      expect(typeof healthJson.freshness.coherent).toBe('boolean');

      const domainsRes = await handler(new Request('http://localhost/api/domains'));
      expect(domainsRes.status).toBe(200);
      const domainsJson = (await domainsRes.json()) as {
        updatedAt: string;
        tabs: string[];
        domains: {
          id: string;
          label: string;
          managerToolsOrigin: string;
          views: { id: string; command: string; tab?: string }[];
          stats: { id: string };
        }[];
      };
      expect(domainsJson.updatedAt).toBeTruthy();
      expect(domainsJson.tabs).toEqual(['overview', 'chains', 'profiles', 'search', 'ev']);
      expect(domainsJson.domains).toHaveLength(3);
      expect(domainsJson.domains[0]?.id).toBe('gslive');
      expect(domainsJson.domains[0]?.stats.id).toBe('gslive');
      expect(domainsJson.domains[0]?.views.some((v) => v.command === '/gslive alerts')).toBe(true);
      expect(domainsJson.domains[1]?.id).toBe('gsbuilder');
      expect(domainsJson.domains[1]?.managerToolsOrigin).toBe('https://ppm.sportswidgets.pro');
      expect(domainsJson.domains[1]?.views.some((v) => v.command === '/gsbuilder ev')).toBe(true);
      expect(domainsJson.domains[2]?.id).toBe('fantasy402');
      expect(domainsJson.domains[2]?.managerToolsOrigin).toBe('https://fantasy402.com');

      const sumRes = await handler(new Request('http://localhost/api/summary'));
      const sumJson = (await sumRes.json()) as {
        updatedAt: string;
        ppmDossiers: number;
        gsBuilderDossiers: number;
        chainsCount: number;
        domains: {
          gslive: { id: string; managerToolsOrigin: string };
          gsbuilder: { id: string; managerToolsOrigin: string };
        };
      };
      expect(sumJson.updatedAt).toBeTruthy();
      expect(sumJson.ppmDossiers).toBeGreaterThan(0);
      expect(sumJson.gsBuilderDossiers).toBe(sumJson.ppmDossiers);
      expect(sumJson.chainsCount).toBeGreaterThan(0);
      expect(sumJson.domains.gslive.id).toBe('gslive');
      expect(sumJson.domains.gslive.managerToolsOrigin).toBe('https://plive.sportswidgets.pro');
      expect(sumJson.domains.gsbuilder.id).toBe('gsbuilder');
      expect(sumJson.domains.gsbuilder.managerToolsOrigin).toBe('https://ppm.sportswidgets.pro');

      const bldProfRes = await handler(
        new Request('http://localhost/api/profiles?source=gsbuilder'),
      );
      expect(bldProfRes.status).toBe(200);
      expect(((await bldProfRes.json()) as { total: number }).total).toBeGreaterThan(0);

      const bldIssRes = await handler(new Request('http://localhost/api/issues?source=gsbuilder'));
      expect(bldIssRes.status).toBe(200);
      expect(((await bldIssRes.json()) as { source: string }).source).toBe('gsbuilder');

      const pRes = await handler(new Request('http://localhost/api/player/TOWN111'));
      expect(pRes.status).toBe(200);
      const pJson = (await pRes.json()) as {
        playerId: string;
        ppmDossierUrl: string;
        gsBuilderDossierUrl: string;
        domainsActive: string[];
        gsbuilder: Record<string, string> | null;
        managerToolsUrls: { gslive: string; gsbuilder: string };
        coBetLinks: unknown[];
        whyFlagged: { isFlagged: boolean; reasons: unknown[] };
      };
      expect(pJson.playerId).toBe('TOWN111');
      expect(pJson.ppmDossierUrl).toContain('TOWN111.html');
      expect(pJson.gsBuilderDossierUrl).toContain('/reports/gsbuilder-dossiers/TOWN111.html');
      expect(pJson.domainsActive).toContain('gsbuilder');
      expect(pJson.gsbuilder).not.toBeNull();
      expect(pJson.managerToolsUrls.gslive).toStartWith('https://plive.sportswidgets.pro');
      expect(pJson.managerToolsUrls.gsbuilder).toStartWith('https://ppm.sportswidgets.pro');
      expect(pJson.coBetLinks.length).toBeGreaterThan(0);
      expect(pJson.whyFlagged.isFlagged).toBe(true);
      expect(pJson.whyFlagged.reasons.length).toBeGreaterThan(0);

      const emmApi = await handler(new Request('http://localhost/api/player/EMM102'));
      expect(emmApi.status).toBe(200);
      const emmJson = (await emmApi.json()) as {
        whyFlagged: { isFlagged: boolean; headline: string; reasons: unknown[] };
        traderAction: { targetId: string } | null;
        gsEdges: unknown[];
      };
      const expectedEmmRingId =
        store.linkageClusters.find((c) => (c.members ?? '').split(';').includes('EMM102'))
          ?.clusterId ?? '';
      if (expectedEmmRingId) {
        expect(emmJson.whyFlagged.isFlagged).toBe(true);
        expect(emmJson.whyFlagged.headline).toContain(expectedEmmRingId);
        expect(emmJson.traderAction?.targetId).toBe(expectedEmmRingId);
        expect(emmJson.gsEdges.length).toBe(2);
      } else {
        // Ring membership can disappear on a refreshed snapshot; the endpoint contract still holds.
        expect(typeof emmJson.whyFlagged.isFlagged).toBe('boolean');
        expect(Array.isArray(emmJson.gsEdges)).toBe(true);
      }

      const ipRes = await handler(new Request('http://localhost/api/ip?q=66.56.60.67'));
      const ipJson = (await ipRes.json()) as { ppmDedicated: unknown[] };
      expect(ipJson.ppmDedicated.length).toBeGreaterThan(0);

      const addRes = await handler(
        new Request('http://localhost/api/watchlist', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'TD114' }),
        }),
      );
      expect(((await addRes.json()) as { watchlist: string[] }).watchlist).toContain('TD114');

      const repRes = await handler(
        new Request('http://localhost/reports/ppm-dossiers/TOWN111.html'),
      );
      expect(repRes.status).toBe(200);

      const bldRepRes = await handler(
        new Request('http://localhost/reports/gsbuilder-dossiers/TOWN111.html'),
      );
      expect(bldRepRes.status).toBe(200);

      const actRes = await handler(new Request('http://localhost/api/actions?urgency=immediate'));
      expect(actRes.status).toBe(200);
      expect(((await actRes.json()) as { total: number }).total).toBeGreaterThan(0);

      const asyRes = await handler(new Request('http://localhost/api/asymmetry'));
      expect(asyRes.status).toBe(200);
      expect(((await asyRes.json()) as { total: number }).total).toBeGreaterThan(0);

      const betRes = await handler(new Request('http://localhost/api/betlogs'));
      expect(betRes.status).toBe(200);

      const micRes = await handler(new Request('http://localhost/api/micro'));
      expect(micRes.status).toBe(200);

      const travRes = await handler(new Request('http://localhost/reports/../../package.json'));
      expect(travRes.status).toBe(404);
    },
  );

  test('routes /clv as unavailable when unmeasured and surfaces D/C/M grounding on /summary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-bot-grounding-'));
    try {
      const store = await loadAuditBotStore(dir);
      const nowIso = '2026-12-25T00:00:00.000Z';
      const nowMs = Date.parse(nowIso);

      // Case 1: unmeasured CLV + stale sourceCoverage
      store.clvSummary = { snapshots: 0, matchedLegs: 0, coverageRate: 0, averageClv: 0 };
      store.runSummary = {
        generatedAt: nowIso,
        reconciliationGatePassed: true,
        sourceCoverage: buildSourceCoverage({
          nowMs,
          gsLive: {
            logTimes: ['2026-12-20T00:00:00.000Z'],
            priceSnapshots: 0,
            eventLogs: 0,
            betLogs: 0,
            activityLogs: 0,
            systemPlayers: 0,
            collectorBundles: 0,
          },
          customerPatterns: { generatedAt: '2026-12-20T00:00:00.000Z', windowDays: 14 },
        }),
      };

      const clvUnmeasured = routeBotMessage('/clv', store);
      expect(clvUnmeasured.text).toContain('Avg CLV: <b>unavailable (proxy only)</b>');
      expect(clvUnmeasured.text).not.toContain('Avg CLV: <b>0.0%</b>');
      expect(clvUnmeasured.text).not.toContain('undefined');

      const summaryStale = routeBotMessage('/summary', store);
      expect(summaryStale.text).toContain('<b>🧭 Grounding &amp; Verification (D/C/M)</b>');
      expect(summaryStale.text).toContain('Monotonicity (M)=blocked');
      expect(summaryStale.text).toContain('scoring suppressed');
      expect(summaryStale.text).not.toContain('undefined');

      // Case 2: measured CLV
      store.clvSummary = { snapshots: 20, matchedLegs: 12, coverageRate: 0.24, averageClv: 0.015 };
      store.runSummary = {
        generatedAt: nowIso,
        reconciliationGatePassed: true,
        sourceCoverage: buildSourceCoverage({
          nowMs,
          gsLive: {
            logTimes: ['2026-12-24T23:50:00.000Z'],
            priceSnapshots: 20,
            eventLogs: 5,
            betLogs: 1,
            activityLogs: 0,
            systemPlayers: 0,
            collectorBundles: 1,
          },
        }),
      };

      const clvMeasured = routeBotMessage('/clv', store);
      expect(clvMeasured.text).toContain('Avg CLV: <b>1.5%</b>');
      expect(clvMeasured.text).not.toContain('unavailable');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('/api/health fails closed when sourceCoverage is absent and exposes groundingAccounting on /api/health and /api/summary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-health-grounding-'));
    try {
      const store = await loadAuditBotStore(dir);
      // Coherent artifact file without sourceCoverage must NOT certify dataStatus as fresh.
      await Bun.write(join(dir, 'run_summary.json'), JSON.stringify({ tickets: 1 }));
      store.outDir = dir;
      store.runSummary = { tickets: 1 };

      const handler = createMiniAppFetchHandler({
        apiKey: 'test-key',
        getStore: () => store,
        getWatchlist: () => [],
        addWatch: () => Promise.resolve([]),
        removeWatch: () => Promise.resolve([]),
        runAuditAndReload: async () => {},
      });

      const healthRes = await handler(
        new Request('http://localhost/api/health', { headers: { 'x-api-key': 'test-key' } }),
      );
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        dataStatus: string;
        stale: boolean;
        coherent: boolean;
        groundingAccounting: {
          schemaVersion: number;
          faces: { monotonicity: { status: string; sourceCoverageStatus: string } };
        };
      };
      expect(health.dataStatus).toBe('missing');
      expect(health.stale).toBe(true);
      expect(health.coherent).toBe(false);
      expect(health.groundingAccounting.schemaVersion).toBe(1);
      expect(health.groundingAccounting.faces.monotonicity.status).toBe('blocked');
      expect(health.groundingAccounting.faces.monotonicity.sourceCoverageStatus).toBe(
        'unavailable',
      );

      const summaryRes = await handler(
        new Request('http://localhost/api/summary', { headers: { 'x-api-key': 'test-key' } }),
      );
      expect(summaryRes.status).toBe(200);
      const summary = (await summaryRes.json()) as {
        groundingAccounting: { schemaVersion: number; overallStatus: string };
      };
      expect(summary.groundingAccounting.schemaVersion).toBe(1);
      expect(summary.groundingAccounting.overallStatus).toBe('blocked');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('POST /api/fantasy402/refresh fails closed with 503 when FANTASY402_ALLOW_LIVE is unset', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audit-f402-paused-route-'));
    try {
      const store = await loadAuditBotStore(dir);
      let refreshCalled = false;
      const handler = createMiniAppFetchHandler({
        apiKey: 'test-key',
        getStore: () => store,
        getWatchlist: () => [],
        addWatch: () => Promise.resolve([]),
        removeWatch: () => Promise.resolve([]),
        runAuditAndReload: async () => {},
        refreshFantasy402: () => {
          refreshCalled = true;
          return Promise.resolve(true);
        },
      });
      const res = await handler(
        new Request('http://localhost/api/fantasy402/refresh', {
          method: 'POST',
          headers: { 'x-api-key': 'test-key' },
        }),
      );
      expect(res.status).toBe(503);
      const body = (await res.json()) as { ok: boolean; paused: boolean; refreshed: boolean };
      expect(body.ok).toBe(false);
      expect(body.paused).toBe(true);
      expect(body.refreshed).toBe(false);
      expect(refreshCalled).toBe(false);

      const custRes = await handler(
        new Request('http://localhost/api/customers/refresh', {
          method: 'POST',
          headers: { 'x-api-key': 'test-key' },
        }),
      );
      expect(custRes.status).toBe(503);
      const custBody = (await custRes.json()) as {
        ok: boolean;
        paused: boolean;
        refreshed: boolean;
      };
      expect(custBody.ok).toBe(false);
      expect(custBody.paused).toBe(true);
      expect(custBody.refreshed).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
