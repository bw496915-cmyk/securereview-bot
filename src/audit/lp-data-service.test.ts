import { describe, expect, test } from 'bun:test';
import { deflateRawSync, deflateSync } from 'node:zlib';

import * as fc from 'fast-check';

import {
  applyLpJsonPatch,
  buildLpDataRoomName,
  buildLpEventCoefficientRoom,
  buildLpEventCoefficientRooms,
  buildLpSubscribeRequests,
  classifyLpTopicEnvelope,
  createLpGetCacheGuard,
  decodeLpDataLineSet,
  decodeLpFrame,
  encodeLpDataLineSet,
  getAuditDomainForLpFlavor,
  hasLpLastFullHashDivergence,
  isLpJsonPatchOp,
  isLpTopicCacheEntryExpired,
  isLpTopicEnvelope,
  type JsonPatchOp,
  LP_DATA_SERVICE_CLIENT_EMITS,
  LP_DATA_SERVICE_CONNECTION_STATES,
  LP_DATA_SERVICE_CONTRACT,
  LP_DATA_SERVICE_DEFAULT_MAX_FRAME_BYTES,
  LP_DATA_SERVICE_ENDPOINTS,
  LP_DATA_SERVICE_LOCAL_EVENTS,
  LP_DATA_SERVICE_PROVIDER_EVENTS,
  LP_DATA_SERVICE_ROOM_CONTRACTS,
  LP_DATA_SERVICE_ROOM_ENTITIES,
  LP_DATA_SERVICE_SOCKET_ACK_EVENTS,
  LP_DATA_SERVICE_SOCKET_IGNORED_EVENTS,
  LP_DATA_SERVICE_SOCKET_IO_OPTIONS,
  LP_DATA_SERVICE_SOCKET_LIFECYCLE_EVENTS,
  LP_DATA_SERVICE_SOCKET_SERVER_EVENTS,
  LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT,
  LP_DATA_SERVICE_WORKER_COMMANDS,
  LP_DATA_SERVICE_WORKER_EVENTS,
  LP_DATA_SERVICE_WORKER_LOCAL_EVENTS,
  LpDataServiceTopicCache,
  LpFrameDecodeError,
  LpJsonPatchError,
  type LpJsonPatchErrorCode,
  type LpLocalEventTargetEvent,
  type LpSocketClientEvent,
  type LpSocketServerEvent,
  type LpTopicEnvelope,
  type LpWorkerEvent,
  parseLpDataRoom,
  resolveLpSubscribedRooms,
  resolveLpTopicBasePayload,
} from './lp-data-service.ts';

describe('lp-data-service vendor protocol contract', () => {
  test('records connection hosts, socket options and exact event namespace', () => {
    expect(LP_DATA_SERVICE_ENDPOINTS).toEqual({
      production: 'wss://pandora.ganchrow.com',
      staging: 'wss://spandora.ganchrow.com',
      development: 'ws://localhost:3000',
    });
    expect(LP_DATA_SERVICE_SOCKET_IO_OPTIONS).toEqual({
      transports: ['websocket'],
      reconnectionAttempts: 5,
      namespace: '/',
    });
    expect(LP_DATA_SERVICE_CLIENT_EMITS).toEqual(['subscribe', 'unsubscribe', 'getCache']);
    expect(LP_DATA_SERVICE_SOCKET_LIFECYCLE_EVENTS).toEqual([
      'connect',
      'connect_error',
      'disconnect',
      'error',
      'exception',
    ]);
    expect(LP_DATA_SERVICE_SOCKET_ACK_EVENTS).toEqual(['subscribed', 'unsubscribed']);
    expect(LP_DATA_SERVICE_LOCAL_EVENTS).toEqual([
      'eventFromServer',
      'exception',
      'subscribed',
      'unsubscribed',
    ]);
    expect(LP_DATA_SERVICE_WORKER_COMMANDS).toEqual([
      'init',
      'subscribe',
      'unsubscribe',
      'ping',
      'setContext',
      'setWorkerConfiguration',
      'subscribeToEvents',
      'unsubscribeFromEvents',
      'updateContext',
      'getCache',
    ]);
    expect(LP_DATA_SERVICE_WORKER_EVENTS).toContain('initialized');
    expect(LP_DATA_SERVICE_WORKER_EVENTS).toContain('contextUpdated');
    expect(LP_DATA_SERVICE_PROVIDER_EVENTS).toEqual([
      'connected',
      'disconnected',
      'error',
      'exception',
      'eventFromServer',
      'subscribed',
      'unsubscribed',
    ]);
    expect(LP_DATA_SERVICE_CONNECTION_STATES).toEqual([
      'connected',
      'connecting',
      'disconnected',
      'error',
    ]);
  });

  test('defines all 18 room templates, dependencies, and the cache/patch policy', () => {
    expect(LP_DATA_SERVICE_ROOM_ENTITIES).toHaveLength(18);
    expect(LP_DATA_SERVICE_ROOM_CONTRACTS.activeCircle).toEqual({
      template: '{flavor}.activeCircle.{groupId}',
      dependencies: ['flavor', 'groupId'],
    });
    expect(LP_DATA_SERVICE_ROOM_CONTRACTS.circle).toEqual({
      template: '{flavor}.circle.{partnerId}',
      dependencies: ['flavor', 'partnerId'],
    });
    expect(LP_DATA_SERVICE_ROOM_CONTRACTS.translations).toEqual({
      template: 'all.translations',
      dependencies: [],
    });
    expect(LP_DATA_SERVICE_ROOM_CONTRACTS.eventCoefficients).toEqual({
      template: '{flavor}.{flow}.{lineset}.eventCoefficients.{eventId}',
      dependencies: ['flavor', 'flow', 'lineset', 'eventId'],
    });
    expect(LP_DATA_SERVICE_ROOM_CONTRACTS.eventData).toEqual({
      template: '{flavor}.{flow}.{lineset}.eventData',
      dependencies: ['flavor', 'flow', 'lineset'],
    });
    expect(LP_DATA_SERVICE_ROOM_CONTRACTS.partnerPreferences).toEqual({
      template: '{flavor}.partnerPreferences.{partnerId}',
      dependencies: ['flavor', 'partnerId'],
    });
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.ttlMs).toBe(43_200_000);
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.maxEntries).toBe(1_000);
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.cleanupIntervalMs).toBe(1_800_000);
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.maxInFlightGetCachePerRoom).toBe(1);
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.patchFailurePolicy).toContain('getCache([room])');
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.staleTimestampPolicy).toContain('cached payload');
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.patchMutationHazard).toContain('mutates');
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.partialPatchRecoveryPolicy).toContain('clone');
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.partialPatchRecoveryPolicy).toContain('stale');
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.partialPatchRecoveryPolicy).toContain(
      'half-patched',
    );
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.lfhDivergencePolicy).toContain('lastFullHash');
    expect(LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.getCacheStormGuard).toContain('1 per room');
  });

  test('builds and parses flavor and flow room names with the vendor lineset encoding', () => {
    expect(buildLpDataRoomName('activeCircle', { flavor: 'prematch', groupId: '11869' })).toBe(
      'prematch.activeCircle.11869',
    );
    expect(buildLpDataRoomName('translations', {})).toBe('all.translations');
    expect(() => buildLpDataRoomName('activeCircle', { flavor: 'prematch' })).toThrow(
      'context.groupId',
    );

    const lineset = 'main_line';
    const encoded = encodeLpDataLineSet(lineset);
    expect(encoded).toBe(btoa(btoa('MAIN LINE')));
    expect(encodeLpDataLineSet('mixed_Case Set')).toBe(btoa(btoa('MIXED CASE SET')));
    expect(decodeLpDataLineSet(encoded)).toBe(lineset);
    expect(decodeLpDataLineSet(encodeLpDataLineSet('mixed_Case Set'))).toBe('mixed_case_set');
    expect(decodeLpDataLineSet('not-base64!!')).toBe('not-base64!!');

    const room = buildLpEventCoefficientRoom({
      flavor: 'prematch',
      flow: 'manager-tools',
      lineset,
      eventId: 'EV-42',
    });
    expect(room).toBe(`prematch.manager-tools.${encoded}.eventCoefficients.EV-42`);
    expect(parseLpDataRoom(room)).toMatchObject({
      scope: 'flow',
      flavor: 'prematch',
      flow: 'manager-tools',
      lineset: encoded,
      entity: 'eventCoefficients',
      id: 'EV-42',
    });
    expect(parseLpDataRoom(room, { alreadyEncoded: true })).toMatchObject({
      lineset,
      entity: 'eventCoefficients',
      id: 'EV-42',
    });

    const eventDataRoom = buildLpDataRoomName('eventData', {
      flavor: 'prematch',
      flow: 'manager-tools',
      lineset,
    });
    expect(eventDataRoom).toBe(`prematch.manager-tools.${encoded}.eventData`);
    expect(parseLpDataRoom(eventDataRoom)).toEqual({
      scope: 'flow',
      flavor: 'prematch',
      flow: 'manager-tools',
      lineset: encoded,
      entity: 'eventData',
      id: null,
    });
    expect(parseLpDataRoom(eventDataRoom, { alreadyEncoded: true })).toMatchObject({
      lineset,
      entity: 'eventData',
      id: null,
    });

    expect(parseLpDataRoom('prematch.sportPeriod')).toEqual({
      scope: 'flavor',
      flavor: 'prematch',
      entity: 'sportPeriod',
      id: null,
    });
    expect(parseLpDataRoom('prematch.activeCircle.11869')).toEqual({
      scope: 'flavor',
      flavor: 'prematch',
      entity: 'activeCircle',
      id: '11869',
    });
    expect(parseLpDataRoom('all.translations')).toEqual({
      scope: 'flavor',
      flavor: 'all',
      entity: 'translations',
      id: null,
    });
    expect(parseLpDataRoom('prematch.unknownEntity.1')).toBeNull();
    expect(parseLpDataRoom('single')).toBeNull();
    expect(parseLpDataRoom('only.two.many.segments.here')).toBeNull();
  });

  test('builds event subscription rooms and maps flavor to existing audit adapters', () => {
    const context = { flavor: 'live' as const, flow: 'manager-tools', lineset: 'main' };
    expect(buildLpEventCoefficientRooms(['A', 'B'], context)).toEqual([
      buildLpEventCoefficientRoom({ ...context, eventId: 'A' }),
      buildLpEventCoefficientRoom({ ...context, eventId: 'B' }),
    ]);
    expect(buildLpEventCoefficientRooms([], context)).toEqual([]);
    expect(getAuditDomainForLpFlavor('live')).toBe('gslive');
    expect(getAuditDomainForLpFlavor('prematch')).toBe('gsbuilder');
  });

  test('exports the typed envelope surface for binary topic JSON', () => {
    const patch = [{ op: 'replace' as const, path: '/ok', value: false }];
    const envelope: LpTopicEnvelope<{ ok: boolean }> = {
      ti: { t: 1, lfh: 'lfh', h: 'h' },
      isDiff: true,
      payload: patch,
      parsedPayload: { ok: true },
    };
    expect(envelope.payload).toEqual(patch);

    expect(isLpTopicEnvelope(envelope)).toBe(true);
    expect(isLpTopicEnvelope(null)).toBe(false);
    expect(isLpTopicEnvelope([])).toBe(false);
    expect(isLpTopicEnvelope({ isDiff: 'yes' })).toBe(false);
    expect(isLpTopicEnvelope({ ti: { t: 'later' } })).toBe(false);
    expect(classifyLpTopicEnvelope(envelope)).toBe('diff');
    expect(classifyLpTopicEnvelope({ isDiff: false })).toBe('snapshot');
    expect(resolveLpTopicBasePayload(envelope)).toEqual(patch);
    expect(resolveLpTopicBasePayload({ parsedPayload: { ok: true } })).toEqual({ ok: true });
    expect(resolveLpTopicBasePayload({ ti: { t: 5 } })).toEqual({ ti: { t: 5 } });

    expect(isLpJsonPatchOp({ op: 'replace', path: '/ok', value: false })).toBe(true);
    expect(isLpJsonPatchOp({ op: 'move', from: '/a', path: '/b' })).toBe(true);
    expect(isLpJsonPatchOp({ op: 'noop', path: '/ok' })).toBe(false);
    expect(isLpJsonPatchOp({ op: 'add' })).toBe(false);
    expect(isLpJsonPatchOp('add')).toBe(false);
  });

  test('records ignored topic-handler events, subscribe payloads and gsLiveCfg link', () => {
    expect(LP_DATA_SERVICE_SOCKET_IGNORED_EVENTS).toEqual([
      'exception',
      'connect',
      'connect_error',
      'disconnect',
      'subscribed',
      'unsubscribed',
      'error',
    ]);
    expect(LP_DATA_SERVICE_CONTRACT.gsLiveCfg.source.constantCount).toBe(53);
    expect(LP_DATA_SERVICE_CONTRACT.gsLiveCfg.environment.FLAVOR).toBe('prematch');
    expect(LP_DATA_SERVICE_CONTRACT.gsLiveCfg.environment.PARTNER_ID).toBe('118');

    expect(buildLpSubscribeRequests(['room1', 'room2'])).toEqual([
      { roomName: 'room1', lastHash: null },
      { roomName: 'room2', lastHash: null },
    ]);
    expect(
      buildLpSubscribeRequests(['room1', 'room2'], (roomName) =>
        roomName === 'room1' ? 'hash1' : undefined,
      ),
    ).toEqual([
      { roomName: 'room1', lastHash: 'hash1' },
      { roomName: 'room2', lastHash: null },
    ]);
    expect(resolveLpSubscribedRooms(['room1', { roomName: 'room2' }, 'room1'])).toEqual([
      'room1',
      'room2',
    ]);
  });

  test('separates Socket.IO wire events from worker and local EventTarget events', () => {
    const clientEvents: readonly LpSocketClientEvent[] = LP_DATA_SERVICE_CLIENT_EMITS;
    const serverEvents: readonly LpSocketServerEvent[] = LP_DATA_SERVICE_SOCKET_SERVER_EVENTS;
    const workerEvents: readonly LpWorkerEvent[] = LP_DATA_SERVICE_WORKER_EVENTS;
    const workerLocalEvents: readonly LpWorkerEvent[] = LP_DATA_SERVICE_WORKER_LOCAL_EVENTS;
    const localEvents: readonly LpLocalEventTargetEvent[] = LP_DATA_SERVICE_LOCAL_EVENTS;

    expect(clientEvents).toEqual(['subscribe', 'unsubscribe', 'getCache']);
    expect(serverEvents).toEqual([
      'connect',
      'connect_error',
      'disconnect',
      'error',
      'exception',
      'subscribed',
      'unsubscribed',
    ]);
    expect(workerEvents).toContain('eventFromServer');
    expect(workerLocalEvents).toEqual(['eventFromServer', 'exception']);
    expect(localEvents).toContain('eventFromServer');
    expect(LP_DATA_SERVICE_SOCKET_SERVER_EVENTS as readonly string[]).not.toContain(
      'eventFromServer',
    );
    expect(LP_DATA_SERVICE_CLIENT_EMITS as readonly string[]).not.toContain('eventFromServer');
    expect(LP_DATA_SERVICE_CLIENT_EMITS as readonly string[]).not.toContain('exception');
    expect(LP_DATA_SERVICE_CONTRACT.workerLocalEvents).toEqual(['eventFromServer', 'exception']);
  });

  test('guards lfh divergence and coalesces in-flight getCache refetches per room', () => {
    expect(hasLpLastFullHashDivergence('lfh-a', 'lfh-b')).toBe(true);
    expect(hasLpLastFullHashDivergence('lfh-a', 'lfh-a')).toBe(false);
    expect(hasLpLastFullHashDivergence(undefined, 'lfh-b')).toBe(false);
    expect(hasLpLastFullHashDivergence('lfh-a', undefined)).toBe(false);
    expect(hasLpLastFullHashDivergence('', 'lfh-b')).toBe(false);

    const guard = createLpGetCacheGuard();
    expect(guard.request('room1')).toBe(true);
    expect(guard.request('room1')).toBe(false);
    expect(guard.inFlightCount('room1')).toBe(1);
    expect(guard.request('room2')).toBe(true);
    guard.resolve('room1');
    expect(guard.inFlightCount('room1')).toBe(0);
    expect(guard.request('room1')).toBe(true);
    guard.clear();
    expect(guard.inFlightCount('room1')).toBe(0);
    expect(guard.inFlightCount('room2')).toBe(0);

    const twoShot = createLpGetCacheGuard(2);
    expect(twoShot.request('room1')).toBe(true);
    expect(twoShot.request('room1')).toBe(true);
    expect(twoShot.request('room1')).toBe(false);
    twoShot.resolve('room1');
    expect(twoShot.inFlightCount('room1')).toBe(1);
    expect(() => createLpGetCacheGuard(0)).toThrow(RangeError);
    expect(() => createLpGetCacheGuard(1.5)).toThrow(RangeError);
  });
});

const LP_PROPERTY_SEED = 0x5ec02e01;

describe('lp-data-service command-model cache invariants', () => {
  test('property: randomized single-room command sequences preserve cache invariants', async () => {
    const ROOM = 'model-room';
    const TTL = 100;
    type Model = {
      now: number;
      hasEntry: boolean;
      timestamp: number | null;
      lastFullHash: string | null;
      payload: unknown;
      expiresAt: number | null;
      inFlight: number;
      getCacheCount: number;
    };
    type Real = { cache: LpDataServiceTopicCache };

    const initialState = (): Model => ({
      now: 0,
      hasEntry: false,
      timestamp: null,
      lastFullHash: null,
      payload: undefined,
      expiresAt: null,
      inFlight: 0,
      getCacheCount: 0,
    });
    const createReal = (): Real => ({ cache: new LpDataServiceTopicCache({ ttlMs: TTL }) });
    const expireModel = (model: Model): void => {
      if (model.hasEntry && model.expiresAt !== null && model.now >= model.expiresAt) {
        model.hasEntry = false;
        model.timestamp = null;
        model.lastFullHash = null;
        model.payload = undefined;
        model.expiresAt = null;
      }
    };
    const assertInvariants = (model: Model, real: Real): void => {
      const cache = real.cache;
      const inFlight = cache.inFlightGetCacheCount(ROOM);
      expect(inFlight === 0 || inFlight === 1).toBe(true);
      expect(inFlight).toBe(model.inFlight);
      expect(cache.now).toBe(model.now);
      expect(cache.getCacheEmissions.length).toBe(model.getCacheCount);
      const entry = cache.getEntry(ROOM);
      expect(cache.size).toBeLessThanOrEqual(1_000);
      expect(cache.size).toBe(model.hasEntry ? 1 : 0);
      if (!model.hasEntry) {
        expect(entry).toBeUndefined();
        return;
      }
      expect(entry).toBeDefined();
      expect(entry!.timestamp).toBe(model.timestamp);
      expect(entry!.lastFullHash).toBe(model.lastFullHash);
      expect(entry!.expiresAt).toBe(model.expiresAt);
      expect(entry!.payload).toEqual(model.payload);
    };

    const lfhArb = fc.constantFrom('lfh-a', 'lfh-b', null);
    const snapshotArb: fc.Arbitrary<fc.Command<Model, Real>> = fc
      .tuple(fc.integer({ min: 0, max: 30 }), lfhArb, fc.integer({ min: 0, max: 100 }))
      .map(([t, lfh, value]) => ({
        check: () => true,
        run(model, real) {
          expireModel(model);
          const payload = { counter: value };
          const stale = model.hasEntry && model.timestamp !== null && t < model.timestamp;
          const result = real.cache.ingest(ROOM, {
            ti: { t, ...(lfh === null ? {} : { lfh }) },
            isDiff: false,
            payload,
          });
          if (stale) {
            expect(result.status).toBe('stale-ignored');
          } else {
            expect(result.status).toBe('snapshot');
            model.hasEntry = true;
            model.timestamp = t;
            model.lastFullHash = lfh;
            model.payload = payload;
            model.expiresAt = t + TTL;
          }
          expect(result.getCacheRequested).toBe(false);
          expireModel(model);
          assertInvariants(model, real);
        },
        toString: () => `snapshot(t=${t}, lfh=${String(lfh)}, v=${value})`,
      }));

    const diffArb: fc.Arbitrary<fc.Command<Model, Real>> = fc
      .tuple(fc.integer({ min: 0, max: 30 }), lfhArb, fc.integer({ min: 0, max: 100 }))
      .map(([t, lfh, value]) => ({
        check: (model) => model.hasEntry,
        run(model, real) {
          expireModel(model);
          const before = structuredClone(model.payload);
          const diverges = hasLpLastFullHashDivergence(model.lastFullHash, lfh);
          const stale = model.timestamp !== null && t < model.timestamp;
          const result = real.cache.ingest(ROOM, {
            ti: { t, ...(lfh === null ? {} : { lfh }) },
            isDiff: true,
            payload: [{ op: 'replace', path: '/counter', value }],
          });
          if (diverges) {
            expect(result.status).toBe('diff-refetch');
            expect(real.cache.get(ROOM)).toEqual(before);
            const shouldEmit = model.inFlight < 1;
            expect(result.getCacheRequested).toBe(shouldEmit);
            if (shouldEmit) {
              model.inFlight = 1;
              model.getCacheCount++;
            }
          } else if (stale) {
            expect(result.status).toBe('stale-ignored');
            expect(real.cache.get(ROOM)).toEqual(before);
            expect(result.getCacheRequested).toBe(false);
          } else {
            expect(result.status).toBe('diff-patched');
            model.payload = { counter: value };
            model.timestamp = t;
            model.lastFullHash = lfh ?? model.lastFullHash;
            model.expiresAt = t + TTL;
            expect(result.getCacheRequested).toBe(false);
          }
          expireModel(model);
          assertInvariants(model, real);
        },
        toString: () => `diff(t=${t}, lfh=${String(lfh)}, v=${value})`,
      }));

    const reconnectArb: fc.Arbitrary<fc.Command<Model, Real>> = fc.constant({
      check: () => true,
      run(model, real) {
        real.cache.reconnect();
        model.inFlight = 0;
        assertInvariants(model, real);
      },
      toString: () => 'reconnect',
    } satisfies fc.Command<Model, Real>);

    const advanceArb: fc.Arbitrary<fc.Command<Model, Real>> = fc
      .integer({ min: 0, max: 120 })
      .map((ms) => ({
        check: () => true,
        run(model, real) {
          real.cache.advanceClock(ms);
          model.now += ms;
          expireModel(model);
          assertInvariants(model, real);
        },
        toString: () => `advanceClock(${ms})`,
      }));

    const triggerArb: fc.Arbitrary<fc.Command<Model, Real>> = fc.constant({
      check: () => true,
      run(model, real) {
        const expected = model.inFlight < 1;
        expect(real.cache.triggerGetCache(ROOM)).toBe(expected);
        if (expected) {
          model.inFlight = 1;
          model.getCacheCount++;
        }
        assertInvariants(model, real);
      },
      toString: () => 'triggerGetCache',
    } satisfies fc.Command<Model, Real>);

    await fc.assert(
      fc.property(
        fc.commands([snapshotArb, diffArb, reconnectArb, advanceArb, triggerArb], {
          maxCommands: 30,
        }),
        (commands) => {
          fc.modelRun(() => ({ model: initialState(), real: createReal() }), commands);
        },
      ),
      { numRuns: 100, seed: LP_PROPERTY_SEED },
    );
  });
});

const LP_PROPERTY_NUM_RUNS = 150;
const LP_SNAPSHOT_TTL_MS = LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.ttlMs;
const LP_ENCODED_MAIN_LINE = btoa(btoa('MAIN LINE'));
const LP_ENCODED_BK2_MAIN = btoa(btoa('BK2 MAIN'));

const LP_LINESET_FIXTURES = [
  { label: 'main line', plain: 'main_line', normalized: 'main_line' },
  { label: 'BK2 main', plain: 'bk2_main', normalized: 'bk2_main' },
  { label: 'mixed case and spaces', plain: 'Mixed Case Set', normalized: 'mixed_case_set' },
] as const;

const LP_ROOM_FIXTURES = [
  {
    label: 'two-segment translations',
    room: 'all.translations',
    expected: { scope: 'flavor', flavor: 'all', entity: 'translations', id: null },
  },
  {
    label: 'two-segment countries',
    room: 'prematch.countries',
    expected: { scope: 'flavor', flavor: 'prematch', entity: 'countries', id: null },
  },
  {
    label: 'three-segment circle',
    room: 'live.circle.118',
    expected: { scope: 'flavor', flavor: 'live', entity: 'circle', id: '118' },
  },
  {
    label: 'four-segment eventData',
    room: `prematch.manager-tools.${LP_ENCODED_MAIN_LINE}.eventData`,
    expected: {
      scope: 'flow',
      flavor: 'prematch',
      flow: 'manager-tools',
      lineset: LP_ENCODED_MAIN_LINE,
      entity: 'eventData',
      id: null,
    },
  },
  {
    label: 'five-segment eventCoefficients',
    room: `live.manager-tools.${LP_ENCODED_BK2_MAIN}.eventCoefficients.123456`,
    expected: {
      scope: 'flow',
      flavor: 'live',
      flow: 'manager-tools',
      lineset: LP_ENCODED_BK2_MAIN,
      entity: 'eventCoefficients',
      id: '123456',
    },
  },
  { label: 'empty room', room: '', expected: null },
  { label: 'single segment', room: 'onlyone', expected: null },
  { label: 'six segments', room: 'a.b.c.d.e.f', expected: null },
  {
    label: 'invalid base64 falls back to raw lineset (vendor behavior)',
    room: 'live.manager-tools.!!!not-base64!!!.eventData',
    expected: {
      scope: 'flow',
      flavor: 'live',
      flow: 'manager-tools',
      lineset: '!!!not-base64!!!',
      entity: 'eventData',
      id: null,
    },
  },
  { label: 'empty flavor segment', room: 'live..eventData', expected: null },
  {
    label: 'too many segments for eventCoefficients',
    room: 'live.manager-tools.foo.bar.eventCoefficients.1',
    expected: null,
  },
] as const;

const LP_PATCH_FIXTURES: readonly {
  label: string;
  base: unknown;
  patch: readonly JsonPatchOp[];
  expected?: unknown;
  errorCode?: LpJsonPatchErrorCode;
}[] = [
  {
    label: '__proto__ pollution path is rejected',
    base: {},
    patch: [{ op: 'add', path: '/__proto__/polluted', value: true }],
    errorCode: 'unsafe-path',
  },
  {
    label: 'constructor.prototype pollution path is rejected',
    base: {},
    patch: [{ op: 'add', path: '/constructor/prototype/polluted', value: true }],
    errorCode: 'unsafe-path',
  },
  {
    label: 'RFC 6901 escaped keys are resolved',
    base: { markets: { 'a/b~c': 1 } },
    patch: [{ op: 'replace', path: '/markets/a~1b~0c', value: 2 }],
    expected: { markets: { 'a/b~c': 2 } },
  },
  {
    label: 'out-of-bounds array index is rejected',
    base: { legs: [1, 2] },
    patch: [{ op: 'replace', path: '/legs/999999', value: 3 }],
    errorCode: 'invalid-index',
  },
  {
    label: 'dash append on an object is rejected',
    base: { legs: {} },
    patch: [{ op: 'add', path: '/legs/-', value: 1 }],
    errorCode: 'invalid-index',
  },
  {
    label: 'earlier successful ops roll back when the final test op fails',
    base: { a: 1, b: [1, 2] },
    patch: [
      { op: 'replace', path: '/a', value: 2 },
      { op: 'add', path: '/b/-', value: 3 },
      { op: 'test', path: '/a', value: 1 },
    ],
    errorCode: 'test-failed',
  },
];

const LP_ENVELOPE_FIXTURES: readonly {
  label: string;
  envelope: LpTopicEnvelope;
  status: 'snapshot';
  payload: unknown;
  timestamp: number | null;
}[] = [
  {
    label: 'ti omitted',
    envelope: { isDiff: false, payload: { ok: true } },
    status: 'snapshot',
    payload: { ok: true },
    timestamp: null,
  },
  {
    label: 'ti.t = 0',
    envelope: { ti: { t: 0 }, isDiff: false, payload: { zero: true } },
    status: 'snapshot',
    payload: { zero: true },
    timestamp: 0,
  },
  {
    label: 'ti.t = Number.MAX_SAFE_INTEGER',
    envelope: {
      ti: { t: Number.MAX_SAFE_INTEGER },
      isDiff: false,
      payload: { big: true },
    },
    status: 'snapshot',
    payload: { big: true },
    timestamp: Number.MAX_SAFE_INTEGER,
  },
  {
    label: 'isDiff with no prior cache entry falls back to snapshot',
    envelope: { ti: { t: 5, lfh: 'lfh-x' }, isDiff: true, payload: { base: true } },
    status: 'snapshot',
    payload: { base: true },
    timestamp: 5,
  },
  {
    label: 'payload undefined falls back to parsedPayload',
    envelope: { isDiff: false, parsedPayload: { ok: true } },
    status: 'snapshot',
    payload: { ok: true },
    timestamp: null,
  },
];

function captureLpDecodeError(bytes: Uint8Array): LpFrameDecodeError {
  try {
    decodeLpFrame(bytes, { maxBytes: LP_DATA_SERVICE_DEFAULT_MAX_FRAME_BYTES });
  } catch (error) {
    expect(error).toBeInstanceOf(LpFrameDecodeError);
    return error as LpFrameDecodeError;
  }
  throw new Error('Expected decodeLpFrame to throw');
}

describe('lp-data-service deterministic fixtures and property tests', () => {
  test('room and lineset fixtures cover all segment shapes and malformed input', () => {
    for (const fixture of LP_LINESET_FIXTURES) {
      const encoded = encodeLpDataLineSet(fixture.plain);
      expect(decodeLpDataLineSet(encoded)).toBe(fixture.normalized);
    }
    for (const fixture of LP_ROOM_FIXTURES) {
      expect(parseLpDataRoom(fixture.room)).toEqual(fixture.expected);
    }
    const mainEventData = parseLpDataRoom(
      `prematch.manager-tools.${LP_ENCODED_MAIN_LINE}.eventData`,
      { alreadyEncoded: true },
    );
    expect(mainEventData?.scope === 'flow' ? mainEventData.lineset : null).toBe('main_line');
    const invalidBase64EventData = parseLpDataRoom(
      'live.manager-tools.!!!not-base64!!!.eventData',
      { alreadyEncoded: true },
    );
    expect(invalidBase64EventData?.scope === 'flow' ? invalidBase64EventData.lineset : null).toBe(
      '!!!not-base64!!!',
    );
  });

  test('JSON Patch fixtures are atomic and reject unsafe/invalid paths', () => {
    for (const fixture of LP_PATCH_FIXTURES) {
      const before = structuredClone(fixture.base);
      if (fixture.errorCode !== undefined) {
        try {
          applyLpJsonPatch(fixture.base, fixture.patch);
          throw new Error(`Expected ${fixture.label} to fail`);
        } catch (error) {
          expect(error).toBeInstanceOf(LpJsonPatchError);
          expect((error as LpJsonPatchError).code).toBe(fixture.errorCode);
        }
        expect(fixture.base).toEqual(before);
      } else {
        expect(applyLpJsonPatch(fixture.base, fixture.patch)).toEqual(fixture.expected);
        expect(fixture.base).toEqual(before);
      }
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test('envelope and clock boundary fixtures are deterministic', () => {
    for (const fixture of LP_ENVELOPE_FIXTURES) {
      const cache = new LpDataServiceTopicCache();
      const result = cache.ingest('room-fixture', fixture.envelope);
      expect(result.status).toBe(fixture.status);
      expect(result.getCacheRequested).toBe(false);
      expect(cache.get('room-fixture')).toEqual(fixture.payload);
      expect(cache.getEntry('room-fixture')?.timestamp).toBe(fixture.timestamp);
    }

    const cache = new LpDataServiceTopicCache({ ttlMs: LP_SNAPSHOT_TTL_MS });
    cache.advanceClock(0);
    cache.ingest('clock-room', { ti: { t: 0 }, isDiff: false, payload: { ok: true } });
    const entry = cache.getEntry('clock-room')!;
    const expiresAt = entry.expiresAt!;
    expect(expiresAt).toBe(LP_SNAPSHOT_TTL_MS);
    expect(isLpTopicCacheEntryExpired(entry, expiresAt - 1)).toBe(false);
    expect(isLpTopicCacheEntryExpired(entry, expiresAt)).toBe(true);
    expect(isLpTopicCacheEntryExpired(entry, expiresAt + 1)).toBe(true);
    cache.advanceClock(LP_SNAPSHOT_TTL_MS - 1);
    expect(cache.get('clock-room')).toEqual({ ok: true });
    cache.advanceClock(1);
    expect(cache.get('clock-room')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  test('property: lineset round-trip and parser totality', async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9_ ]{1,64}$/u), fc.string(), (lineset, rawRoom) => {
        expect(decodeLpDataLineSet(encodeLpDataLineSet(lineset))).toBe(
          lineset.toLowerCase().replaceAll(' ', '_'),
        );
        const parsed = parseLpDataRoom(rawRoom);
        if (parsed !== null) {
          expect(parsed.scope === 'flavor' || parsed.scope === 'flow').toBe(true);
          expect(typeof parsed.entity).toBe('string');
          if (parsed.scope === 'flow') expect(typeof parsed.lineset).toBe('string');
        }
        expect(() => parseLpDataRoom(rawRoom, { alreadyEncoded: true })).not.toThrow();
      }),
      { numRuns: LP_PROPERTY_NUM_RUNS, seed: LP_PROPERTY_SEED + 1 },
    );
  });

  test('property: failing multi-op diffs are atomic and getCache is coalesced', async () => {
    const validOpArb = fc.oneof(
      fc.record({
        op: fc.constant('replace' as const),
        path: fc.constant('/value'),
        value: fc.jsonValue(),
      }),
      fc.record({
        op: fc.constant('replace' as const),
        path: fc.constant('/nested/flag'),
        value: fc.boolean(),
      }),
      fc.record({
        op: fc.constant('add' as const),
        path: fc.constant('/list/-'),
        value: fc.integer(),
      }),
    );
    const baseArb = fc.record({
      value: fc.jsonValue(),
      nested: fc.record({ flag: fc.boolean() }),
      list: fc.array(fc.integer(), { minLength: 1, maxLength: 4 }),
    });
    await fc.assert(
      fc.property(
        baseArb,
        fc.array(validOpArb, { minLength: 1, maxLength: 3 }),
        (base, validOps) => {
          const cache = new LpDataServiceTopicCache();
          const room = 'atomic-room';
          cache.ingest(room, {
            ti: { t: 1, lfh: 'lfh-base' },
            isDiff: false,
            payload: base,
          });
          const before = structuredClone(base);
          const patch = [
            ...validOps,
            { op: 'test' as const, path: '/missing_key_for_test', value: true },
          ];
          for (let attempt = 0; attempt < 3; attempt++) {
            const result = cache.ingest(room, {
              ti: { t: 2, lfh: 'lfh-base' },
              isDiff: true,
              payload: patch,
            });
            expect(result.status).toBe('diff-refetch');
            expect(result.getCacheRequested).toBe(attempt === 0);
            expect(cache.get(room)).toEqual(before);
            expect(cache.getCacheEmissions).toEqual([['atomic-room']]);
          }
          expect(cache.inFlightGetCacheCount(room)).toBe(1);
        },
      ),
      { numRuns: LP_PROPERTY_NUM_RUNS, seed: LP_PROPERTY_SEED + 2 },
    );
  });

  test('property: decodeLpFrame is fail-closed for arbitrary binary frames', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 4096 }), (bytes) => {
        let decoded: LpTopicEnvelope | null = null;
        let error: unknown = null;
        try {
          decoded = decodeLpFrame(bytes, {
            maxBytes: LP_DATA_SERVICE_DEFAULT_MAX_FRAME_BYTES,
          });
        } catch (caught) {
          error = caught;
        }
        if (error !== null) {
          expect(error).toBeInstanceOf(LpFrameDecodeError);
          expect((error as LpFrameDecodeError).code.length).toBeGreaterThan(0);
        } else {
          expect(isLpTopicEnvelope(decoded)).toBe(true);
        }
      }),
      { numRuns: LP_PROPERTY_NUM_RUNS, seed: LP_PROPERTY_SEED + 3 },
    );
  });

  test('decodeLpFrame rejects malformed frames, invalid UTF-8/JSON, and a zero-filled bomb', () => {
    expect(captureLpDecodeError(new Uint8Array()).code).toBe('inflate-failed');
    expect(captureLpDecodeError(new Uint8Array([0x78, 0x9c, 0x01])).code).toBe('inflate-failed');
    expect(captureLpDecodeError(deflateSync(new Uint8Array([0xff, 0xfe]))).code).toBe(
      'invalid-utf8',
    );
    expect(captureLpDecodeError(deflateRawSync(new Uint8Array([0xff, 0xfe]))).code).toBe(
      'invalid-utf8',
    );
    for (const json of ['null', '42', '"str"']) {
      expect(captureLpDecodeError(deflateRawSync(new TextEncoder().encode(json))).code).toBe(
        'invalid-envelope',
      );
    }
    expect(captureLpDecodeError(deflateRawSync(new TextEncoder().encode('{not json'))).code).toBe(
      'invalid-json',
    );
    expect(captureLpDecodeError(deflateRawSync(new TextEncoder().encode('[]'))).code).toBe(
      'invalid-envelope',
    );

    const compressedBomb = deflateSync(new Uint8Array(2 * 1024 * 1024));
    expect(compressedBomb.byteLength).toBeLessThan(8 * 1024);
    expect(captureLpDecodeError(compressedBomb).code).toBe('inflated-too-large');

    const validJson = JSON.stringify({
      ti: { t: 0, lfh: 'lfh', h: 'hash' },
      isDiff: false,
      payload: { ok: true },
    });
    expect(decodeLpFrame(deflateSync(new TextEncoder().encode(validJson)))).toEqual({
      ti: { t: 0, lfh: 'lfh', h: 'hash' },
      isDiff: false,
      payload: { ok: true },
    });
    expect(decodeLpFrame(deflateRawSync(new TextEncoder().encode(validJson)))).toEqual({
      ti: { t: 0, lfh: 'lfh', h: 'hash' },
      isDiff: false,
      payload: { ok: true },
    });
    expect(
      captureLpDecodeError(new Uint8Array(LP_DATA_SERVICE_DEFAULT_MAX_FRAME_BYTES + 1)).code,
    ).toBe('frame-too-large');
  });
});
