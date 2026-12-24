/**
 * Verified logic contracts for lazy Manager Tools component bundles.
 *
 * Source: live /manager-tools/assets/components/<name>/<hashed>.min.js files
 * (the same files cached under scratch/audits/plive/recon/components).
 * Every bundle ends with sourceMappingURL=<file>.min.js.map, but the .map files are
 * neither present in the workspace nor served by the live host (HTTP 404), so these
 * contracts were extracted by auditing the minified bundles directly.
 */

export interface ManagerToolsComponentLogicContract {
  readonly component: string;
  readonly bundleFile: string;
  readonly sourceMapFile: string;
  readonly sourceMapStatus: 'referenced-not-served';
  readonly modules: readonly string[];
  readonly endpoints: readonly string[];
  readonly actions: readonly string[];
  readonly rules: readonly string[];
}

export const MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS: readonly ManagerToolsComponentLogicContract[] =
  [
    {
      component: 'usersList',
      bundleFile: 'usersList-30a60a1161.min.js',
      sourceMapFile: 'usersList-30a60a1161.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['users-list', 'users-list-controller'],
      endpoints: [
        'GET /manager-tools/usersList/ (search params + includeSubAgents)',
        'GET /manager-tools/agents/index.php?name=<agent>',
      ],
      actions: [],
      rules: [
        'Grid fields: username (Player), agent, groupName (Profile), kind (Profile kind), groupId (profile edit target).',
        'Player link -> users/find; Last Bets -> events/bet-history; View profile -> users/profiles?groupId=; Player Report -> reports/users with filterText=username&filterKind=player.',
        'Search type maps to groupNames | userNames | agentNames; includeSubAgents is only shown/used for agent search.',
        'partnerUserId is a link query parameter derived from username, not a row field on the usersList response.',
      ],
    },
    {
      component: 'blockManager',
      bundleFile: 'blockManager-269355f127.min.js',
      sourceMapFile: 'blockManager-269355f127.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: [
        'agent-selector-controller',
        'block-manager',
        'block-manager-controller',
        'block-section',
        'block-section-with-group',
      ],
      endpoints: [
        'GET /manager-tools/agents/?name=<agent>',
        'GET /manager-tools/block/?group=<groupId>',
        'POST /manager-tools/block/?group=<groupId>',
        'POST /manager-tools/groups/',
      ],
      actions: ['save group then save block payload'],
      rules: [
        'Kill-switch payload is { group, sports, leagues, events, markets, marketTypeCategories }.',
        'Sections are populated from eventsMetadata.sports + syntheticSports, eventsMetadata.leagues, eventsMetadata.events, and marketTemplatesById categories.',
        'Group save happens first; the returned group id is assigned to the block payload before POST /block/.',
        'Boolean group flags are normalized with Boolean(Number(value)): hideNotStarted, hideHalftime, allowHalftimeOnly, limitsIncludeGraded, maxBetsAreRisk, sgpParlayOnly, parlayOnly, enableParlays, allowLeverage, blockCashouts, blockAsians, autoBlockBots, ignoreCircles, blockBetBuilder.',
        'Numeric decimal inputs are rounded to 5 decimals for comparison; lineSet null is normalized; unchanged fields are not sent.',
        'Agent selector builds the agent hierarchy and reports duplicate agents, multiple roots, missing agents, and cycles; Apply to sub-agents copies saved bot-delay rules.',
        'Player groups are treated as player kind; custom and line-type groups are restricted for agent admins.',
      ],
    },
    {
      component: 'groupSle',
      bundleFile: 'groupSle-ab2cd06fb1.min.js',
      sourceMapFile: 'groupSle-ab2cd06fb1.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['group-sle-manager', 'group-sle-controller'],
      endpoints: [
        'GET /manager-tools/groups/ { group, withSle:true }',
        'POST /manager-tools/groups/ { group, onlySle:true, sle, id }',
      ],
      actions: ['bulk edit', 'clone market', 'copy market', 'paste market'],
      rules: [
        'SLE row type is sliced (type.slice(0,-1)) to derive the id field and +sleId is applied as the numeric market/league/event identifier.',
        'Boolean SLE fields accept only [0,1]: enableParlays, hideNotStarted, hideHalftime, limitsIncludeGraded, maxBetsAreRisk, blockBetBuilder, allowLeverage, allowHalftimeOnly.',
        'maxSpreadTotalParlayRatio validation is only !isNaN(value); pointBuyingLimit and sgpLiveBetMaxParlay must be >= 0.',
        'figureFix, blockEventBeforeStartTime, figureShade, externalLimitRatio, alternateLimitRatio, maxFigure and overroundShade accept numeric values including 0; default positive fields require Number(value) > 0.',
        'minAllowedOdd and maxAllowedOdd are entered in US odds and converted to decimal via shared.us2dec before storage.',
        'League rows map to sportId through metadata league metadata; bulk edit intersects shared values across selected markets.',
      ],
    },
    {
      component: 'lineSets',
      bundleFile: 'lineSet-9c4ddde369.min.js',
      sourceMapFile: 'lineSet-9c4ddde369.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['line-set-requestor', 'line-set-controller'],
      endpoints: [
        'GET /manager-tools/lineSets/index.php',
        'POST /manager-tools/lineSets/index.php { lineSet }',
        'PUT /manager-tools/lineSets/index.php { lineSet, store }',
      ],
      actions: ['addLineSet', 'saveLineSetBaalmStore', 'getBaalmLineSets'],
      rules: [
        'Rows are built from managerTools.lineSets and joined to GET results by exact lineSet match; each row renders lineSet, editable store, read-only linkedTo, and Save.',
        'Adding a line set posts { lineSet } and rejects duplicates after normalize(value)=trim().toLowerCase().replace(/[_ ]/g,"-") against both existing lineSets and existing store names.',
        'Saving a mapping puts { lineSet, store } to the same endpoint; result messages auto-remove after 2 seconds.',
        'The component interpolates the saved store value into innerHTML and writes server error text with innerHTML, so unescaped server/store values are a DOM-XSS risk; sanitize or use textContent.',
      ],
    },
    {
      component: 'vigViewer',
      bundleFile: 'vigViewer-d9e8845057.min.js',
      sourceMapFile: 'vigViewer-d9e8845057.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['vig-viewer', 'vig-viewer-controller'],
      endpoints: [
        'GET /manager-tools/vigs/ { groupId }',
        'POST /manager-tools/vigs/ { groupId, vigs }',
      ],
      actions: ['copy vigs modal', 'Excel export'],
      rules: [
        'Vig values are stored as decimal 0..1, with string sentinels DEFAULT and BLOCKED (or * for BLOCKED).',
        'Display/input uses US odds via shared.vig2us / shared.us2vig; DEFAULT maps to null in entry conversion, BLOCKED maps to 1.',
        'Accepted raw values in the grid setter are empty string or decimal 0..1; US input is converted before validation.',
        'vigViewer contains no SGP, parlay, overround or correlation calculation; overroundShade is a separate Group SLE field.',
      ],
    },
    {
      component: 'ticker',
      bundleFile: 'ticker-bbbf386a8f.min.js',
      sourceMapFile: 'ticker-bbbf386a8f.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: [
        'ticker',
        'ticker-connector',
        'ticker-controller',
        'wager-counter',
        'html5-notifier',
      ],
      endpoints: [
        'POST <tickerUrl>/login',
        'GET <tickerUrl>/subscribe?player_rating=>=0&types=noop&types=wagers[&subscribeOnly=true]',
      ],
      actions: ['EventSource data callback -> addWagerData(wagers)'],
      rules: [
        'ticker-connector authenticates via POST /login, opens EventSource withCredentials, and emits e.wagers to observer.addWagerData; tickerController/tickerConnector are not exported as window.managerTools globals.',
        'subscribeOnly=true is appended only when flavor is live and showPendingWagers is false.',
        'Rows are filtered with !row.isSynthetic and Date.now() - row.accepted_time < 15552000 ms (4.32 hours).',
        'accepted_time is milliseconds in ticker rows. wager_number, rotation, side, figure, limit_ratio, results, feed_source, wagertype, hasManualLine and misc.{player,xRate,offer_id,betGroupId,eventId,team1,team2,scores,groupName,wagertypeDescription} are used by columns/alerts.',
        'New-bet row class window is 20s; large=200 and very-large=500 house risk using Math.min(...results) / -(misc.xRate || 1).',
        'Manual-line highlight is hasManualLine or wagertype === 1155; player highlight matches misc.player.',
        'Wager counter notifies at 30 wagers / 120s per classifier [rotation, misc.offer_id, side].join(":"), capped at 10 concurrent browser notifications.',
      ],
    },
    {
      component: 'ungradedExotics',
      bundleFile: 'ungradedExotics-059a462263.min.js',
      sourceMapFile: 'ungradedExotics-059a462263.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['ungraded-exotics-controller', 'ungraded-exotics', 'outcomes', 'modal contents'],
      endpoints: [
        'GET /manager-tools/ungradedExotics/ { eventId }',
        'POST /manager-tools/ungradedExotics/',
        'POST /manager-tools/ungradedExotics/deadHeat/',
        'GET/POST /manager-tools/ungradedExotics/contests/',
        'POST /manager-tools/ungradedExotics/results/',
        'POST /manager-tools/ungradedExotics/playerPropResults/',
        'POST /manager-tools/ungradedExotics/matchupListWinners/',
        'GET /manager-tools/ungradedExotics/completeList/',
        'POST /manager-tools/ungradedExotics/overs/',
      ],
      actions: [
        'dead heat',
        'contest winners',
        'exotic results',
        'player prop results',
        'matchup list winners',
        'overs',
      ],
      rules: [
        'Manual grading is modal-driven per market type: stats/results, overs, single-outcome offering lists, ranked contests, player props, and dead heat.',
        'Contest winners require unique rank/player assignments; dead-heat inputs gather one value per grading input.',
        'The controller computes contest/player-prop display figures with shared extractBinaryStoredFigure and [87,633] scaling (10 vs 100).',
        'The bundle dispatches POST endpoints only after operator modal submission; it contains no automatic correlation-aware settlement engine.',
      ],
    },
    {
      component: 'lastBets',
      bundleFile: 'lastBets-b3ef607525.min.js',
      sourceMapFile: 'lastBets-b3ef607525.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['last-bets-requestor', 'last-bets-controller'],
      endpoints: ['POST /manager-tools/ajax.php { betIds, action:"getBetLogEntries" }'],
      actions: ['getBetLogEntries'],
      rules: [
        'Controller receives bets/groups JSON from host attributes; it is a last-bets/history and manual-log viewer, not a syndicate detector.',
        'Graded totals include rows with betState >= BET_STATE_COMPLETE; pending totals use BET_STATE_PENDING.',
        'Pending state ignores date filters (explicit UI note).',
        'EV totals are adjusted by -ev * bet / evRisk when evRisk is present.',
        'timeUntilScore is visible only for live flavor and only when the first bet row contains that field.',
      ],
    },
    {
      component: 'liveEvents',
      bundleFile: 'liveEvents-2f8bec425e.min.js',
      sourceMapFile: 'liveEvents-2f8bec425e.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: [
        'live-events-controller',
        'live-events',
        'regrade-modal-content',
        'manage-market-modal-content',
        'event-log-modal-content',
      ],
      endpoints: ['GET/POST /manager-tools/liveEvents/'],
      actions: [
        'finished',
        'finished-no-results',
        'blocked-markets',
        'finish-event',
        'inactivate-event',
        'unfinish-event',
        'cancel-event',
        'regrade-event',
        'ungrade-event',
        'toggle-halftime',
        'add-message',
        'show-log',
        'event-coefficients',
        'block-event',
        'block-events',
        'save-scores',
      ],
      rules: [
        'Event state labels map to bettable, not-bettable, almost-over, blocked, admin-blocked, finished and none classes.',
        'setEventActive posts action=unfinish-event (same action as unfinishEvent).',
        'bulk block uses { eventIds, state, action:"block-events" }; single block uses { eventId, state, action:"block-event" }.',
        'coefficients are requested on demand with POST { eventId, action:"event-coefficients" }; scores save with { eventId, scores, isFinished, action:"save-scores" }.',
      ],
    },
    {
      component: 'ticketWriter',
      bundleFile: 'ticketWriter-f61ba30d2e.min.js',
      sourceMapFile: 'ticketWriter-f61ba30d2e.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['ticker-writer-controller', 'ticket-writer-requestor'],
      endpoints: [
        'GET /live?logout=true&skin=ticket-writer&admin=true (iframe)',
        'GET /manager-tools/ticketWriter/index.php { partnerUser }',
        'GET /manager-tools/users/index.php { action:"getPartnerUserBalances", partnerUser }',
      ],
      actions: [
        'postMessage add-old-lines-wager',
        'admin-freeze-coefficients',
        'show-db-rotation',
        'customer login/logout',
        'cashout/request-cashout',
        'accept/bet-rejection-approved',
      ],
      rules: [
        'Manual ticket creation is embedded in the ticket-writer iframe; the outer component forwards postMessage events rather than exposing a direct create-wager REST call.',
        'Player selection exchanges a fast-login authentication link and loads balance/wager-limit data; it polls player info every 30s while active.',
        'Freeze Coefficients checkbox posts admin-freeze-coefficients to the iframe; Show DB Rotation posts show-db-rotation.',
        'Line selection converts US prices to decimal and posts add-old-lines-wager with event/market/odds/figure/team metadata.',
        'Featured-bet creation reads the iframe bet slip and opens users/featured-bets with showOn ALL, PARLAY-HUB or BOOST-HUB.',
      ],
    },
    {
      component: 'ewLines',
      bundleFile: 'ewLines-391a2a5003.min.js',
      sourceMapFile: 'ewLines-391a2a5003.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['ew-lines-controller', 'ew-lines'],
      endpoints: [
        'GET /manager-tools/eventsWarehouse/getBooks.php',
        'GET /manager-tools/eventsWarehouse/getLines.php (betId or eventId+periods+marketTypes+bookIds+wagerTypeIds+bookNames)',
      ],
      actions: [],
      rules: [
        'Event warehouse / eventual-winner lines screen; filters include market types, period codes and books.',
        'Market filter pins team 2 total, team 1 total, 3 way, 2 way, total and spread to the top of the list.',
        'getLines supports lookup by betId or by eventId plus JSON-encoded arrays of periods/marketTypes/bookIds/wagerTypeIds/bookNames.',
        'updateTime is Unix seconds and is multiplied by 1000 for display.',
      ],
    },
    {
      component: 'lp-data-service',
      bundleFile: 'assets/vendor/lp-data-service/dist/lib/lp-data-service.iife.js',
      sourceMapFile: 'lp-data-service.iife.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['window.lpDataService.LpDataService'],
      endpoints: [
        'WebSocket production wss://pandora.ganchrow.com',
        'WebSocket staging wss://spandora.ganchrow.com',
        'WebSocket development ws://localhost:3000',
      ],
      actions: ['subscribe', 'unsubscribe', 'getCache', 'rfc6902.applyPatch'],
      rules: [
        'Socket.IO client uses transports:["websocket"] and reconnectionAttempts:5.',
        'EVENT_COEFFICIENTS = "eventCoefficients" uses topic template {flavor}.{flow}.{lineset}.eventCoefficients.{eventId}.',
        'EVENT_DATA uses {flavor}.{flow}.{lineset}.eventData; other rooms cover circles, featured/free bets, profiles, periods, app version and translations.',
        'Socket.IO client emits subscribe (string[] or Array<{roomName,lastHash}>), unsubscribe and getCache; lifecycle events are connect, connect_error, disconnect, error and exception; subscribed/unsubscribed are acks; room topics arrive via socket.onAny. eventFromServer and exception are client EventTarget re-emissions, not Socket.IO events.',
        'Binary topic payloads inflate and parse as UTF-8 JSON matching LpTopicEnvelope {ti?:{t?,lfh?,h?},isDiff?,payload?:T|JsonPatchOp[],parsedPayload?:T}; full snapshots load on cache miss or !isDiff.',
        'Diffs are applied with rfc6902 only when isDiff is set and cached topicInfo.timestamp <= ti.t; stale cached timestamps return cached data without patching; diff errors emit getCache([room]) and return cached payload.',
        'Cache TTL is 43200000 ms with max 1000 entries and cleanup every 1800000 ms; outgoing lineset uses btoa(btoa(upper-case, underscores to spaces)); parse alreadyEncoded decodes atob(atob(...)) and falls back raw.',
        'rfc6902.applyPatch mutates the cached payload in place: earlier ops remain applied when a later op fails. Consumers must clone before patching or mark the room stale during recovery, and never serve a half-patched object while getCache([room]) is pending.',
        'Base-snapshot divergence check: cached timestamp > ti.t can miss a dropped full frame after reconnect; when ti.lfh and cached.lastFullHash are both present and differ, request a full getCache([room]). Bound in-flight getCache refetches to 1 per room (coalesce duplicates) to avoid a refetch storm.',
        'Worker commands: init, subscribe, unsubscribe, ping, setContext, setWorkerConfiguration, subscribeToEvents, unsubscribeFromEvents, updateContext, getCache. subscribeToEvents/unsubscribeFromEvents always build eventCoefficients rooms from worker context + eventId; updateContext only supports eventCoefficients subscriptions with an event ID.',
        'The Manager Tools app initializes LpDataService through React hooks when window.lpDataService is loaded; the main bundle contains no literal eventCoefficients subscription, so coefficient consumers need verification separately.',
      ],
    },
    {
      component: 'unremittable',
      bundleFile: 'unremittable-83fa50271b.min.js',
      sourceMapFile: 'unremittable-83fa50271b.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['unremittable-controller', 'unremittable'],
      endpoints: [
        'GET /manager-tools/unremittable/',
        'POST /manager-tools/unremittable/ { action, betIds }',
      ],
      actions: ['retry', 'delete', 'pause'],
      rules: [
        'Flattens JSON row.betDetails onto each row via Object.assign before grid binding.',
        'retryAfter <= nowSec displays "queued"; retryAfter >= 2147483647 (INT32_MAX) displays "paused".',
        'Tracks requestsToPartner retry count plus betAmount and resultAmount.',
      ],
    },
    {
      component: 'lines',
      bundleFile: 'lines-7b2c4dd6a5.min.js',
      sourceMapFile: 'lines-7b2c4dd6a5.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['lines', 'lines-blob', 'line-row', 'lines-controller'],
      endpoints: [
        'GET /live/lines?before=<ts>&store=<lineSetObfuscated>',
        'Link /live/#!/event/<rotation>',
      ],
      actions: [],
      rules: [
        'Registers custom element <old-lines>.',
        'Consumes managerTools.lineSetObfuscated as the store query parameter on /live/lines.',
        'Groups snapshots into collapsible rotation blobs with ignoreoe, ignoreBreaks, and ignoreFuture filters.',
      ],
    },
    {
      component: 'circleTemplateList',
      bundleFile: 'circleTemplateList-6ff40d0e7d.min.js',
      sourceMapFile: 'circleTemplateList-6ff40d0e7d.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['circle-template-requestor', 'circle-template-list'],
      endpoints: [
        'GET /manager-tools/circleTemplates/index.php',
        'POST /manager-tools/circleTemplates/index.php',
        'PUT /manager-tools/circleTemplates/index.php',
        'DELETE /manager-tools/circleTemplates/index.php',
      ],
      actions: ['apply', 'remove'],
      rules: [
        'Registers <circle-template-list>.',
        'Manages per-period/per-market circlePercents templates.',
        'POST { action: "apply", circleTemplateName, groupIds, eventIds } applies templates to groups/events; DELETE { action: "remove", eventIds } removes them.',
      ],
    },
    {
      component: 'circleTemplateEditor',
      bundleFile: 'circleTemplateEditor-bb8f62c799.min.js',
      sourceMapFile: 'circleTemplateEditor-bb8f62c799.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['circle-template-editor'],
      endpoints: [],
      actions: [],
      rules: [
        'Registers <circle-template-editor> extending slepm-controller with editable market columns (delegates HTTP to circle-template-requestor).',
        'Clamps numeric circlePercents values to [0, 1] via boundMinMax (Math.max(Math.min(Number(v), 1), 0)), clearing blanks/NaN to undefined.',
      ],
    },
    {
      component: 'circleTemplateApplier',
      bundleFile: 'circleTemplateApplier-1e6cbfe6a9.min.js',
      sourceMapFile: 'circleTemplateApplier-1e6cbfe6a9.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['circle-template-applier'],
      endpoints: [],
      actions: [],
      rules: [
        'Registers <circle-template-applier> (delegates HTTP to circle-template-requestor).',
        'Reads circleTemplateName and comma-separated eventIds element attributes to bulk-apply a saved circle template across selected groups and events.',
      ],
    },
    {
      component: 'freeBets',
      bundleFile: 'freeBets-1cfed47651.min.js',
      sourceMapFile: 'freeBets-1cfed47651.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['free-bets-requestor', 'free-bets-controller'],
      endpoints: [
        'GET /manager-tools/freeBets/index.php?partnerId=&includeExpired=true',
        'POST /manager-tools/freeBets/index.php?partnerId=',
      ],
      actions: ['disable', 'edit', 'enable'],
      rules: [
        'Registers <free-bets>.',
        'Manages partner-scoped free-bet campaigns with Min/Max Odds, Min/Max Parlay Size, Boost Token %, and Expiration date.',
        'Links out to assignees, expired assignees, and assignment flows.',
      ],
    },
    {
      component: 'freeBetEditor',
      bundleFile: 'freeBetEditor-9b588036ad.min.js',
      sourceMapFile: 'freeBetEditor-9b588036ad.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['free-bet-editor'],
      endpoints: [],
      actions: [],
      rules: [
        'Registers <free-bet-editor> extending slepm-controller with non-editable columns (delegates HTTP to free-bets-requestor).',
        'Enforces min/max bounds on odds and parlay size fields and toggles dual-state expiration date/time controls via tri-state-checkbox.',
      ],
    },
    {
      component: 'freeBetsUserList',
      bundleFile: 'freeBetsUserListRequestor-e619388a3c.min.js',
      sourceMapFile: 'freeBetsUserListRequestor-e619388a3c.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['free-bets-user-list-requestor', 'free-bets-user-list'],
      endpoints: [
        'GET /manager-tools/freeBets/users/index.php',
        'POST /manager-tools/freeBets/users/index.php?freeBetId=',
        'PUT /manager-tools/freeBets/users/index.php',
        'DELETE /manager-tools/freeBets/users/index.php',
        'GET /manager-tools/usersList/index.php',
        'GET /manager-tools/agents/index.php',
      ],
      actions: [],
      rules: [
        'Registers <free-bets-user-list>, <free-bets-by-user>, and <free-bets-expired-assignees>.',
        'Columns include userFreeBetId, groupName, playerId, username, freeBetName, value, maxPremiumRate (Boost Token %), used, receivedDate, and expirationDate.',
      ],
    },
    {
      component: 'featuredBets',
      bundleFile: 'featuredBets-4154f9070c.min.js',
      sourceMapFile: 'featuredBets-4154f9070c.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['featured-bets-controller', 'featured-bets-requestor'],
      endpoints: ['GET /manager-tools/featuredBets/', 'POST /manager-tools/featuredBets/'],
      actions: ['disable'],
      rules: [
        'Registers <featured-bets>.',
        'Lists curated/boosted featured bets with Name, Priority (upstream header typo "Prority"), Legs, Show on, Premium, Price, Limit, Max Wager Count, Max Liability, and Start/End time.',
        'Disables via POST { featuredBet: { featuredBetId }, action: "disable" }.',
      ],
    },
    {
      component: 'featuredBetEditor',
      bundleFile: 'featuredBetEditor-ecbf06e593.min.js',
      sourceMapFile: 'featuredBetEditor-ecbf06e593.min.js.map',
      sourceMapStatus: 'referenced-not-served',
      modules: ['featured-bet-editor'],
      endpoints: [],
      actions: [],
      rules: [
        'Registers <featured-bet-editor> (delegates HTTP to featured-bets-requestor and live-events).',
        'Loads active events via live-events.getEvents() to compose multi-leg featured bets, configure boost premiums/caps, and assign blockedGroups.',
      ],
    },
  ];

const SLE_BOOLEAN_FIELDS = new Set([
  'enableParlays',
  'hideNotStarted',
  'hideHalftime',
  'limitsIncludeGraded',
  'maxBetsAreRisk',
  'blockBetBuilder',
  'allowLeverage',
  'allowHalftimeOnly',
]);

const SLE_NUMERIC_ZERO_ALLOWED = new Set([
  'figureFix',
  'blockEventBeforeStartTime',
  'figureShade',
  'externalLimitRatio',
  'alternateLimitRatio',
  'maxFigure',
  'overroundShade',
]);

/** Mirrors Group SLE controller isValidValue(field, value) validation. */
export function isValidManagerToolsGroupSleValue(field: string, value: unknown): boolean {
  if (SLE_BOOLEAN_FIELDS.has(field)) return [0, 1].includes(Number(value));
  if (field === 'maxSpreadTotalParlayRatio') return !Number.isNaN(Number(value));
  if (field === 'pointBuyingLimit' || field === 'sgpLiveBetMaxParlay') return Number(value) >= 0;
  if (SLE_NUMERIC_ZERO_ALLOWED.has(field)) {
    const numeric = Number(value);
    return Boolean(numeric) || numeric === 0;
  }
  return Number(value) > 0;
}

/** Mirrors lineSets normalize(): trim, lowercase, underscore/space -> hyphen. */
export function normalizeManagerToolsLineSetName(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/[_ ]/g, '-') : '';
}

function managerToolsStoreName(row: unknown): string {
  if (typeof row === 'string') return row;
  if (typeof row === 'object' && row !== null && 'store' in row) {
    const store = (row as { store?: unknown }).store;
    return typeof store === 'string' ? store : '';
  }
  return '';
}

/**
 * Mirrors lineSets lineSetOrStoreAlreadyExists(): checks normalized candidate
 * against both managerTools.lineSets and BAALM store rows.
 */
export function findManagerToolsLineSetConflict(
  candidate: unknown,
  lineSets: readonly unknown[] = [],
  stores: readonly unknown[] = [],
): 'line_set' | 'store' | null {
  const normalized = normalizeManagerToolsLineSetName(candidate);
  if (!normalized) return null;
  if (lineSets.some((entry) => normalizeManagerToolsLineSetName(entry) === normalized)) {
    return 'line_set';
  }
  if (
    stores.some(
      (entry) => normalizeManagerToolsLineSetName(managerToolsStoreName(entry)) === normalized,
    )
  ) {
    return 'store';
  }
  return null;
}

/**
 * Mirrors shared.us2vig: absolute US odds rounded to one decimal, >= 100.
 * Returns null for invalid/unsupported input.
 */
export function managerToolsUsOddsToVig(value: unknown): number | null {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  const rounded = Math.round(10 * Math.abs(numeric)) / 10;
  if (rounded < 100) return null;
  const vig = 0.5 - 50 / rounded;
  return Number.isFinite(vig) ? vig : null;
}

/** Mirrors shared.vig2us: decimal vig in [0,1) -> US-style price. */
export function managerToolsVigToUsOdds(value: unknown): number | null {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric >= 1) return null;
  const denominator = 2 * numeric - 1;
  if (denominator === 0) return null;
  const us = Math.round(1000 / denominator) / 10;
  return Number.isFinite(us) ? us : null;
}

/**
 * Mirrors circle-template-editor marketValueSetter/boundMinMax:
 * blank or non-finite values clear to undefined; numeric values clamp to [0, 1].
 */
export function clampManagerToolsCirclePercent(value: unknown): number | undefined {
  if (value === '' || value === null || value === undefined) return undefined;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return undefined;
  return Math.max(Math.min(numeric, 1), 0);
}
