import { inflateRawSync, inflateSync } from 'node:zlib';

import type { PlatformFlavor } from './domain-adapters/types.ts';
import { AUDIT_DOMAIN_ADAPTER_LIST, type AuditDomainId } from './domains.ts';
import { GSLIVECFG_PREMATCH_PUBLIC_CONTRACT } from './gs-live-cfg.ts';

/**
 * Verified static contract for the Manager Tools lp-data-service vendor bundle.
 *
 * Scope: transport/protocol facts only; no credentials, session values, or
 * upstream data are embedded here. Room/topic payloads are binary Socket.IO
 * arguments that inflate to UTF-8 JSON matching LpTopicEnvelope.
 */

export interface LpTopicInfo {
  t?: number;
  lfh?: string;
  h?: string;
}

export type LpJsonPatchOperation = 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test';

export interface JsonPatchOp {
  op: LpJsonPatchOperation;
  path: string;
  value?: unknown;
  from?: string;
}

export interface LpTopicEnvelope<T = unknown> {
  ti?: LpTopicInfo;
  isDiff?: boolean;
  payload?: T | JsonPatchOp[];
  parsedPayload?: T;
}

export type LpTopicCacheStatus =
  'fresh' | 'snapshot' | 'stale-ignored' | 'diff-patched' | 'diff-refetch';

export type LpFrameDecodeErrorCode =
  | 'invalid-input'
  | 'frame-too-large'
  | 'inflate-failed'
  | 'inflated-too-large'
  | 'invalid-utf8'
  | 'invalid-json'
  | 'invalid-envelope';

export class LpFrameDecodeError extends Error {
  readonly code: LpFrameDecodeErrorCode;

  constructor(code: LpFrameDecodeErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'LpFrameDecodeError';
    this.code = code;
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

export interface LpFrameDecodeOptions {
  readonly maxBytes?: number;
}

export const LP_DATA_SERVICE_DEFAULT_MAX_FRAME_BYTES = 256 * 1024;

export const LP_DATA_SERVICE_ENDPOINTS = {
  production: 'wss://pandora.ganchrow.com',
  staging: 'wss://spandora.ganchrow.com',
  development: 'ws://localhost:3000',
} as const;

export type LpDataServiceEnvironment = keyof typeof LP_DATA_SERVICE_ENDPOINTS;

export const LP_DATA_SERVICE_SOCKET_IO_OPTIONS = {
  transports: ['websocket'],
  reconnectionAttempts: 5,
  namespace: '/',
} as const;

export const LP_DATA_SERVICE_PROVIDERS = ['websocket', 'http', 'diffusion'] as const;
export type LpDataServiceProvider = (typeof LP_DATA_SERVICE_PROVIDERS)[number];
export const LP_DATA_SERVICE_ACTIVE_PROVIDER: LpDataServiceProvider = 'websocket';
export const LP_DATA_SERVICE_HTTP_ORIGIN_TEMPLATE = 'https://p{flavor}.ganchrow.com';

export const LP_DATA_SERVICE_CLIENT_EMITS = ['subscribe', 'unsubscribe', 'getCache'] as const;
export type LpSocketClientEvent = (typeof LP_DATA_SERVICE_CLIENT_EMITS)[number];
/** Back-compat alias for `LpSocketClientEvent` (client -> server wire events only). */
export type LpDataServiceClientEmit = LpSocketClientEvent;

export const LP_DATA_SERVICE_SOCKET_LIFECYCLE_EVENTS = [
  'connect',
  'connect_error',
  'disconnect',
  'error',
  'exception',
] as const;
export const LP_DATA_SERVICE_SOCKET_ACK_EVENTS = ['subscribed', 'unsubscribed'] as const;
export const LP_DATA_SERVICE_SOCKET_SERVER_EVENTS = [
  ...LP_DATA_SERVICE_SOCKET_LIFECYCLE_EVENTS,
  ...LP_DATA_SERVICE_SOCKET_ACK_EVENTS,
] as const;
export type LpSocketServerLifecycleEvent = (typeof LP_DATA_SERVICE_SOCKET_LIFECYCLE_EVENTS)[number];
export type LpSocketServerAckEvent = (typeof LP_DATA_SERVICE_SOCKET_ACK_EVENTS)[number];
export type LpSocketServerEvent = (typeof LP_DATA_SERVICE_SOCKET_SERVER_EVENTS)[number];

/**
 * Client-side EventTarget re-emissions. `eventFromServer` and `exception`
 * (plus subscribed/unsubscribed) are NOT Socket.IO wire events; keep them out
 * of `LpSocketClientEvent` / `LpSocketServerEvent`.
 */
export const LP_DATA_SERVICE_LOCAL_EVENTS = [
  'eventFromServer',
  'exception',
  'subscribed',
  'unsubscribed',
] as const;
export type LpLocalEventTargetEvent = (typeof LP_DATA_SERVICE_LOCAL_EVENTS)[number];
export const LP_DATA_SERVICE_TOPIC_DELIVERY = 'socket.onAny' as const;

export const LP_DATA_SERVICE_WORKER_COMMANDS = [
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
] as const;
export type LpWorkerCommand = (typeof LP_DATA_SERVICE_WORKER_COMMANDS)[number];
export const LP_DATA_SERVICE_WORKER_EVENTS = [
  'initialized',
  'connected',
  'disconnected',
  'error',
  'contextUpdated',
  'eventFromServer',
  'exception',
] as const;
export type LpWorkerEvent = (typeof LP_DATA_SERVICE_WORKER_EVENTS)[number];
export const LP_DATA_SERVICE_WORKER_LOCAL_EVENTS = [
  'eventFromServer',
  'exception',
] as const satisfies readonly LpWorkerEvent[];
export const LP_DATA_SERVICE_PROVIDER_EVENTS = [
  'connected',
  'disconnected',
  'error',
  'exception',
  'eventFromServer',
  'subscribed',
  'unsubscribed',
] as const;
export type LpProviderEvent = (typeof LP_DATA_SERVICE_PROVIDER_EVENTS)[number];
export const LP_DATA_SERVICE_CONNECTION_STATES = [
  'connected',
  'connecting',
  'disconnected',
  'error',
] as const;
export type LpConnectionState = (typeof LP_DATA_SERVICE_CONNECTION_STATES)[number];

export type LpRoomDependency =
  'flavor' | 'flow' | 'lineset' | 'eventId' | 'groupId' | 'partnerId' | 'userId';

export const LP_DATA_SERVICE_ROOM_CONTRACTS = {
  activeCircle: {
    template: '{flavor}.activeCircle.{groupId}',
    dependencies: ['flavor', 'groupId'],
  },
  circle: { template: '{flavor}.circle.{partnerId}', dependencies: ['flavor', 'partnerId'] },
  featuredBet: {
    template: '{flavor}.featuredBet.{partnerId}',
    dependencies: ['flavor', 'partnerId'],
  },
  freeBet: { template: '{flavor}.freeBet.{partnerId}', dependencies: ['flavor', 'partnerId'] },
  groupProfile: {
    template: '{flavor}.groupProfile.{groupId}',
    dependencies: ['flavor', 'groupId'],
  },
  fixedParlay: {
    template: '{flavor}.fixedParlay.{partnerId}',
    dependencies: ['flavor', 'partnerId'],
  },
  userFreeBet: {
    template: '{flavor}.userFreeBet.{userId}',
    dependencies: ['flavor', 'userId'],
  },
  userProfile: {
    template: '{flavor}.userProfile.{partnerId}',
    dependencies: ['flavor', 'partnerId'],
  },
  sportPeriod: { template: '{flavor}.sportPeriod', dependencies: ['flavor'] },
  appVersion: { template: '{flavor}.appVersion', dependencies: ['flavor'] },
  translations: { template: 'all.translations', dependencies: [] },
  eventCoefficients: {
    template: '{flavor}.{flow}.{lineset}.eventCoefficients.{eventId}',
    dependencies: ['flavor', 'flow', 'lineset', 'eventId'],
  },
  eventData: {
    template: '{flavor}.{flow}.{lineset}.eventData',
    dependencies: ['flavor', 'flow', 'lineset'],
  },
  countries: { template: '{flavor}.countries', dependencies: ['flavor'] },
  leagues: { template: '{flavor}.leagues', dependencies: ['flavor'] },
  sports: { template: '{flavor}.sports', dependencies: ['flavor'] },
  wagerTypes: { template: '{flavor}.wagerTypes', dependencies: ['flavor'] },
  partnerPreferences: {
    template: '{flavor}.partnerPreferences.{partnerId}',
    dependencies: ['flavor', 'partnerId'],
  },
} as const satisfies Record<
  string,
  { readonly template: string; readonly dependencies: readonly LpRoomDependency[] }
>;

export type LpDataServiceRoomEntity = keyof typeof LP_DATA_SERVICE_ROOM_CONTRACTS;

export const LP_DATA_SERVICE_ROOM_ENTITIES = Object.keys(
  LP_DATA_SERVICE_ROOM_CONTRACTS,
) as readonly LpDataServiceRoomEntity[];

export const LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT = {
  ttlMs: 43_200_000,
  maxEntries: 1_000,
  cleanupIntervalMs: 1_800_000,
  maxInFlightGetCachePerRoom: 1,
  snapshotSource:
    'missing cache entry OR isDiff is not true; payload = payload ?? parsedPayload ?? envelope',
  diffSource: 'isDiff === true with a cached entry; rfc6902.applyPatch(cachedPayload, payload)',
  staleTimestampPolicy:
    'cached topicInfo.timestamp > ti.t => return cached payload (ignore update)',
  patchFailurePolicy: 'log errors, emit getCache([room]), return cached payload pending refetch',
  patchMutationHazard:
    'rfc6902.applyPatch mutates cachedPayload sequentially; if a later operation fails, earlier operations are already applied to the cached object',
  partialPatchRecoveryPolicy:
    'never expose a half-patched object during recovery: clone cachedPayload before patching, or mark the cached entry stale and block reads until getCache([room]) resolves',
  lfhDivergencePolicy:
    'timestamp comparison alone can miss a dropped full frame after reconnect; when both cached.lastFullHash and ti.lfh are present and differ, treat the base snapshot as stale and request getCache([room])',
  getCacheStormGuard:
    'bound in-flight getCache([room]) refetches to 1 per room and coalesce/ignore duplicate triggers until the pending refetch resolves',
  topicInfoMapping: 'timestamp=ti.t, lastFullHash=ti.lfh, hash=ti.h',
  expiresAt: 'ti.t + 43_200_000 ms',
} as const;

export const LP_DATA_SERVICE_SOCKET_IGNORED_EVENTS = [
  'exception',
  'connect',
  'connect_error',
  'disconnect',
  'subscribed',
  'unsubscribed',
  'error',
] as const;

export const LP_DATA_SERVICE_CONTRACT = {
  endpoints: LP_DATA_SERVICE_ENDPOINTS,
  socketIoOptions: LP_DATA_SERVICE_SOCKET_IO_OPTIONS,
  providers: LP_DATA_SERVICE_PROVIDERS,
  activeProvider: LP_DATA_SERVICE_ACTIVE_PROVIDER,
  httpOriginTemplate: LP_DATA_SERVICE_HTTP_ORIGIN_TEMPLATE,
  clientEmits: LP_DATA_SERVICE_CLIENT_EMITS,
  socketClientEvents: LP_DATA_SERVICE_CLIENT_EMITS,
  socketLifecycleEvents: LP_DATA_SERVICE_SOCKET_LIFECYCLE_EVENTS,
  socketAckEvents: LP_DATA_SERVICE_SOCKET_ACK_EVENTS,
  socketServerEvents: LP_DATA_SERVICE_SOCKET_SERVER_EVENTS,
  socketIgnoredEvents: LP_DATA_SERVICE_SOCKET_IGNORED_EVENTS,
  localEvents: LP_DATA_SERVICE_LOCAL_EVENTS,
  topicDelivery: LP_DATA_SERVICE_TOPIC_DELIVERY,
  workerCommands: LP_DATA_SERVICE_WORKER_COMMANDS,
  workerEvents: LP_DATA_SERVICE_WORKER_EVENTS,
  workerLocalEvents: LP_DATA_SERVICE_WORKER_LOCAL_EVENTS,
  providerEvents: LP_DATA_SERVICE_PROVIDER_EVENTS,
  connectionStates: LP_DATA_SERVICE_CONNECTION_STATES,
  roomContracts: LP_DATA_SERVICE_ROOM_CONTRACTS,
  topicCache: LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT,
  gsLiveCfg: GSLIVECFG_PREMATCH_PUBLIC_CONTRACT,
} as const;

export interface LpDataRoomContext {
  readonly flavor?: PlatformFlavor;
  readonly flow?: string;
  readonly lineset?: string;
  readonly eventId?: string;
  readonly groupId?: string;
  readonly partnerId?: string;
  readonly userId?: string;
}

export type ParsedLpDataRoom =
  | {
      readonly scope: 'flavor';
      readonly flavor: string;
      readonly entity: LpDataServiceRoomEntity;
      readonly id: string | null;
    }
  | {
      readonly scope: 'flow';
      readonly flavor: string;
      readonly flow: string;
      readonly lineset: string;
      readonly entity: LpDataServiceRoomEntity;
      readonly id: string | null;
    };

function isLpDataServiceRoomEntity(value: string): value is LpDataServiceRoomEntity {
  return Object.hasOwn(LP_DATA_SERVICE_ROOM_CONTRACTS, value);
}

/**
 * Vendor room-name line-set encoding: btoa(btoa(upper-case with underscores
 * replaced by spaces)). Decoding applies atob(atob(...)) and falls back to the
 * raw segment on malformed input.
 */
export function encodeLpDataLineSet(lineset: string): string {
  return btoa(btoa(lineset.toUpperCase().replaceAll('_', ' ')));
}

export function decodeLpDataLineSet(encoded: string): string {
  try {
    return atob(atob(encoded)).toLowerCase().replaceAll(' ', '_');
  } catch {
    return encoded;
  }
}

export function parseLpDataRoom(
  roomName: string,
  options: { readonly alreadyEncoded?: boolean } = {},
): ParsedLpDataRoom | null {
  const segments = roomName.split('.');
  if (segments.length === 2 || segments.length === 3) {
    const [flavor, entity, id] = segments;
    if (!flavor || !entity || !isLpDataServiceRoomEntity(entity)) return null;
    return { scope: 'flavor', flavor, entity, id: id ?? null };
  }
  if (segments.length === 4 || segments.length === 5) {
    const [flavor, flow, rawLineset, entity, id] = segments;
    if (!flavor || !flow || !rawLineset || !entity || !isLpDataServiceRoomEntity(entity)) {
      return null;
    }
    return {
      scope: 'flow',
      flavor,
      flow,
      lineset: options.alreadyEncoded ? decodeLpDataLineSet(rawLineset) : rawLineset,
      entity,
      id: id ?? null,
    };
  }
  return null;
}

export function buildLpDataRoomName(
  entity: LpDataServiceRoomEntity,
  context: LpDataRoomContext,
  options: { readonly alreadyEncoded?: boolean } = {},
): string {
  const contract = LP_DATA_SERVICE_ROOM_CONTRACTS[entity];
  const values = new Map<LpRoomDependency, string>();
  for (const dependency of contract.dependencies as readonly LpRoomDependency[]) {
    const raw = context[dependency];
    if (raw === undefined || raw === '') {
      throw new Error(`LP data-service room "${entity}" requires context.${dependency}`);
    }
    values.set(
      dependency,
      dependency === 'lineset' && options.alreadyEncoded !== true ? encodeLpDataLineSet(raw) : raw,
    );
  }
  return contract.template.replace(/\{(\w+)\}/gu, (_match, key: string) => {
    const value = values.get(key as LpRoomDependency);
    if (value === undefined) throw new Error(`LP data-service room "${entity}" is missing ${key}`);
    return value;
  });
}

export function buildLpEventCoefficientRoom(
  context: LpDataRoomContext & { readonly eventId: string },
): string {
  return buildLpDataRoomName('eventCoefficients', context);
}

/** subscribeToEvents/unsubscribeFromEvents always build EVENT_COEFFICIENTS rooms. */
export function buildLpEventCoefficientRooms(
  eventIds: readonly string[],
  context: Omit<LpDataRoomContext, 'eventId'>,
): string[] {
  return eventIds.map((eventId) => buildLpEventCoefficientRoom({ ...context, eventId }));
}

/**
 * LpDataService flavor -> existing audit domain registry mapping.
 * Only Ganchrow domains carry these platformFlavor values today.
 */
export function getAuditDomainForLpFlavor(flavor: PlatformFlavor): AuditDomainId {
  const match = AUDIT_DOMAIN_ADAPTER_LIST.find(
    (adapter) => adapter.spec.platform === 'ganchrow' && adapter.spec.platformFlavor === flavor,
  );
  if (!match) throw new Error(`No audit domain is registered for LP flavor "${flavor}"`);
  return match.spec.id;
}

const LP_JSON_PATCH_OPS = ['add', 'remove', 'replace', 'move', 'copy', 'test'] as const;

export type LpTopicUpdateMode = 'snapshot' | 'diff';

export function isLpJsonPatchOp(value: unknown): value is JsonPatchOp {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.op === 'string' &&
    (LP_JSON_PATCH_OPS as readonly string[]).includes(rec.op) &&
    typeof rec.path === 'string'
  );
}

export function isLpTopicEnvelope(value: unknown): value is LpTopicEnvelope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.isDiff !== undefined && typeof rec.isDiff !== 'boolean') return false;
  if (rec.ti !== undefined) {
    if (typeof rec.ti !== 'object' || rec.ti === null || Array.isArray(rec.ti)) return false;
    const ti = rec.ti as Record<string, unknown>;
    if (ti.t !== undefined && typeof ti.t !== 'number') return false;
    if (ti.lfh !== undefined && typeof ti.lfh !== 'string') return false;
    if (ti.h !== undefined && typeof ti.h !== 'string') return false;
  }
  return true;
}

export function classifyLpTopicEnvelope(envelope: LpTopicEnvelope): LpTopicUpdateMode {
  return envelope.isDiff === true ? 'diff' : 'snapshot';
}

/** Mirrors vendor payload fallback: payload ?? parsedPayload ?? envelope. */
export function resolveLpTopicBasePayload<T>(
  envelope: LpTopicEnvelope<T>,
): T | readonly JsonPatchOp[] | LpTopicEnvelope<T> {
  if (envelope.payload !== undefined) return envelope.payload;
  if (envelope.parsedPayload !== undefined) return envelope.parsedPayload;
  return envelope;
}

export interface LpSubscribeRequest {
  readonly roomName: string;
  readonly lastHash: string | null;
}

export type LpSubscriptionAckItem = string | { readonly roomName: string };

export function buildLpSubscribeRequests(
  roomNames: readonly string[],
  lastHashForRoom?: (roomName: string) => string | null | undefined,
): LpSubscribeRequest[] {
  return roomNames.map((roomName) => ({
    roomName,
    lastHash: lastHashForRoom?.(roomName) ?? null,
  }));
}

export function resolveLpSubscribedRooms(ack: readonly LpSubscriptionAckItem[]): string[] {
  const rooms = new Set<string>();
  for (const item of ack) {
    if (typeof item === 'string') rooms.add(item);
    else rooms.add(item.roomName);
  }
  return [...rooms];
}

/**
 * Detects a silently divergent base snapshot after reconnect when both hashes
 * are present. Consumers should request a full `getCache([room])` in that case
 * even if the incoming topic timestamp is monotonic.
 */
export function hasLpLastFullHashDivergence(
  cachedLastFullHash: string | null | undefined,
  incomingLastFullHash: string | null | undefined,
): boolean {
  if (!cachedLastFullHash || !incomingLastFullHash) return false;
  return cachedLastFullHash !== incomingLastFullHash;
}

export interface LpGetCacheGuard {
  /** Returns true when the caller may emit `getCache([room])`; false when already in flight. */
  request(roomName: string): boolean;
  /** Marks one in-flight refetch for the room complete. */
  resolve(roomName: string): void;
  inFlightCount(roomName: string): number;
  clear(): void;
}

export function createLpGetCacheGuard(
  maxInFlightPerRoom: number = LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.maxInFlightGetCachePerRoom,
): LpGetCacheGuard {
  if (!Number.isInteger(maxInFlightPerRoom) || maxInFlightPerRoom < 1) {
    throw new RangeError('maxInFlightPerRoom must be a positive integer');
  }
  const inFlight = new Map<string, number>();
  return {
    request(roomName: string): boolean {
      const current = inFlight.get(roomName) ?? 0;
      if (current >= maxInFlightPerRoom) return false;
      inFlight.set(roomName, current + 1);
      return true;
    },
    resolve(roomName: string): void {
      const current = inFlight.get(roomName) ?? 0;
      if (current <= 1) inFlight.delete(roomName);
      else inFlight.set(roomName, current - 1);
    },
    inFlightCount(roomName: string): number {
      return inFlight.get(roomName) ?? 0;
    },
    clear(): void {
      inFlight.clear();
    },
  };
}

export type LpJsonPatchErrorCode =
  | 'invalid-patch'
  | 'unsafe-path'
  | 'path-not-found'
  | 'invalid-index'
  | 'test-failed'
  | 'invalid-move';

export class LpJsonPatchError extends Error {
  readonly code: LpJsonPatchErrorCode;
  readonly path: string | undefined;

  constructor(code: LpJsonPatchErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'LpJsonPatchError';
    this.code = code;
    this.path = path;
  }
}

const LP_JSON_PATCH_UNSAFE_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function parseLpJsonPointer(pointer: string): string[] {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) {
    throw new LpJsonPatchError(
      'invalid-patch',
      `JSON Pointer must start with "/": ${pointer}`,
      pointer,
    );
  }
  const tokens = pointer
    .slice(1)
    .split('/')
    .map((token) => {
      if (/~(?![01])/u.test(token)) {
        throw new LpJsonPatchError(
          'invalid-patch',
          `Invalid JSON Pointer escape: ${pointer}`,
          pointer,
        );
      }
      return token.replaceAll('~1', '/').replaceAll('~0', '~');
    });
  for (const token of tokens) {
    if (LP_JSON_PATCH_UNSAFE_SEGMENTS.has(token)) {
      throw new LpJsonPatchError('unsafe-path', `Unsafe JSON Pointer segment: ${token}`, pointer);
    }
  }
  return tokens;
}

function parseLpArrayIndex(token: string, length: number, allowAppend: boolean): number {
  if (token === '-') {
    if (allowAppend) return length;
    throw new LpJsonPatchError('invalid-index', '"-" is only valid for array add', token);
  }
  if (!/^(0|[1-9]\d*)$/u.test(token)) {
    throw new LpJsonPatchError('invalid-index', `Invalid array index "${token}"`, token);
  }
  const index = Number(token);
  if (!Number.isSafeInteger(index) || index > (allowAppend ? length : length - 1)) {
    throw new LpJsonPatchError('invalid-index', `Array index out of range: ${token}`, token);
  }
  return index;
}

function resolveLpPatchParent(
  root: unknown,
  tokens: readonly string[],
  path: string,
): { readonly parent: unknown; readonly key: string } {
  if (tokens.length === 0) {
    throw new LpJsonPatchError('invalid-patch', 'Root patch has no parent', path);
  }
  let current = root;
  for (const token of tokens.slice(0, -1)) {
    if (Array.isArray(current)) {
      const index = parseLpArrayIndex(token, current.length, false);
      current = current[index];
      continue;
    }
    if (current !== null && typeof current === 'object') {
      if (!Object.hasOwn(current, token)) {
        throw new LpJsonPatchError('path-not-found', `Path not found: ${path}`, path);
      }
      current = (current as Record<string, unknown>)[token];
      continue;
    }
    throw new LpJsonPatchError('path-not-found', `Path not found: ${path}`, path);
  }
  if (current === null || typeof current !== 'object') {
    throw new LpJsonPatchError('path-not-found', `Parent is not a container: ${path}`, path);
  }
  return { parent: current, key: tokens[tokens.length - 1]! };
}

function getLpPatchValue(root: unknown, tokens: readonly string[], path: string): unknown {
  let current = root;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      const index = parseLpArrayIndex(token, current.length, false);
      current = current[index];
      continue;
    }
    if (current !== null && typeof current === 'object') {
      if (!Object.hasOwn(current, token)) {
        throw new LpJsonPatchError('path-not-found', `Path not found: ${path}`, path);
      }
      current = (current as Record<string, unknown>)[token];
      continue;
    }
    throw new LpJsonPatchError('path-not-found', `Path not found: ${path}`, path);
  }
  return current;
}

function addLpPatchValue(
  root: unknown,
  tokens: readonly string[],
  value: unknown,
  path: string,
): unknown {
  if (tokens.length === 0) return value;
  const { parent, key } = resolveLpPatchParent(root, tokens, path);
  if (Array.isArray(parent)) {
    const index = parseLpArrayIndex(key, parent.length, true);
    parent.splice(index, 0, value);
    return root;
  }
  const record = parent as Record<string, unknown>;
  if (key === '-') {
    throw new LpJsonPatchError('invalid-index', '"-" append is only valid for arrays', path);
  }
  record[key] = value;
  return root;
}

function replaceLpPatchValue(
  root: unknown,
  tokens: readonly string[],
  value: unknown,
  path: string,
): unknown {
  if (tokens.length === 0) return value;
  const { parent, key } = resolveLpPatchParent(root, tokens, path);
  if (Array.isArray(parent)) {
    if (key === '-') {
      throw new LpJsonPatchError('invalid-index', '"-" is not a replace target', path);
    }
    const index = parseLpArrayIndex(key, parent.length, false);
    parent[index] = value;
    return root;
  }
  const record = parent as Record<string, unknown>;
  if (!Object.hasOwn(record, key)) {
    throw new LpJsonPatchError('path-not-found', `Path not found: ${path}`, path);
  }
  record[key] = value;
  return root;
}

function removeLpPatchValue(root: unknown, tokens: readonly string[], path: string): unknown {
  if (tokens.length === 0) {
    throw new LpJsonPatchError('invalid-patch', 'Cannot remove the entire document', path);
  }
  const { parent, key } = resolveLpPatchParent(root, tokens, path);
  if (Array.isArray(parent)) {
    if (key === '-') {
      throw new LpJsonPatchError('invalid-index', '"-" is not a remove target', path);
    }
    const index = parseLpArrayIndex(key, parent.length, false);
    return parent.splice(index, 1)[0];
  }
  const record = parent as Record<string, unknown>;
  if (!Object.hasOwn(record, key)) {
    throw new LpJsonPatchError('path-not-found', `Path not found: ${path}`, path);
  }
  const removed = record[key];
  delete record[key];
  return removed;
}

function isLpPathPrefix(parentTokens: readonly string[], childTokens: readonly string[]): boolean {
  return (
    parentTokens.length < childTokens.length &&
    parentTokens.every((token, index) => token === childTokens[index])
  );
}

function requirePatchMember(op: JsonPatchOp, member: 'value' | 'from', path: string): unknown {
  if (!Object.hasOwn(op, member)) {
    throw new LpJsonPatchError(
      'invalid-patch',
      `Operation "${op.op}" at ${path} requires "${member}"`,
      path,
    );
  }
  return (op as unknown as Record<string, unknown>)[member];
}

/**
 * Apply an RFC 6902 patch to a deep clone and return the new document. A
 * failure throws LpJsonPatchError and leaves the input document untouched,
 * which lets callers make cache replacement atomic.
 */
export function applyLpJsonPatch<T>(base: T, patch: readonly JsonPatchOp[]): T {
  if (!Array.isArray(patch)) {
    throw new LpJsonPatchError('invalid-patch', 'Patch must be an array');
  }
  let document: unknown = structuredClone(base);
  for (const op of patch) {
    if (!isLpJsonPatchOp(op)) {
      throw new LpJsonPatchError('invalid-patch', 'Patch contains an invalid operation');
    }
    const tokens = parseLpJsonPointer(op.path);
    switch (op.op) {
      case 'add': {
        const value = requirePatchMember(op, 'value', op.path);
        document = addLpPatchValue(document, tokens, structuredClone(value), op.path);
        break;
      }
      case 'replace': {
        const value = requirePatchMember(op, 'value', op.path);
        document = replaceLpPatchValue(document, tokens, structuredClone(value), op.path);
        break;
      }
      case 'remove':
        removeLpPatchValue(document, tokens, op.path);
        break;
      case 'test': {
        const expected = requirePatchMember(op, 'value', op.path);
        const actual = getLpPatchValue(document, tokens, op.path);
        if (!Bun.deepEquals(actual, expected)) {
          throw new LpJsonPatchError('test-failed', `Test operation failed at ${op.path}`, op.path);
        }
        break;
      }
      case 'copy': {
        const from = requirePatchMember(op, 'from', op.path);
        if (typeof from !== 'string') {
          throw new LpJsonPatchError('invalid-patch', 'copy.from must be a string', op.path);
        }
        const fromTokens = parseLpJsonPointer(from);
        const value = structuredClone(getLpPatchValue(document, fromTokens, from));
        document = addLpPatchValue(document, tokens, value, op.path);
        break;
      }
      case 'move': {
        const from = requirePatchMember(op, 'from', op.path);
        if (typeof from !== 'string') {
          throw new LpJsonPatchError('invalid-patch', 'move.from must be a string', op.path);
        }
        const fromTokens = parseLpJsonPointer(from);
        if (isLpPathPrefix(fromTokens, tokens)) {
          throw new LpJsonPatchError(
            'invalid-move',
            'Cannot move a value into its own descendant',
            op.path,
          );
        }
        const value = getLpPatchValue(document, fromTokens, from);
        removeLpPatchValue(document, fromTokens, from);
        document = addLpPatchValue(document, tokens, value, op.path);
        break;
      }
    }
  }
  return document as T;
}

export interface LpTopicCacheEntry<T = unknown> {
  readonly payload: T;
  readonly timestamp: number | null;
  readonly lastFullHash: string | null;
  readonly hash: string | null;
  readonly expiresAt: number | null;
}

export interface LpTopicIngestResult {
  readonly status: LpTopicCacheStatus;
  readonly payload: unknown;
  readonly getCacheRequested: boolean;
  readonly error?: unknown;
}

export interface LpDataServiceTopicCacheOptions {
  readonly maxEntries?: number;
  readonly ttlMs?: number;
  readonly cleanupIntervalMs?: number;
  readonly nowMs?: number;
  readonly onGetCache?: (roomNames: readonly string[]) => void;
}

export function isLpTopicCacheEntryExpired(
  entry: Pick<LpTopicCacheEntry, 'expiresAt'>,
  nowMs: number,
): boolean {
  return entry.expiresAt !== null && nowMs >= entry.expiresAt;
}

/**
 * Reference/topic cache modelled on vendor LpDataService semantics, with
 * atomic patch application and a single in-flight getCache([room]) per room.
 */
export class LpDataServiceTopicCache {
  readonly maxEntries: number;
  readonly ttlMs: number;
  readonly cleanupIntervalMs: number;
  private readonly entries = new Map<string, LpTopicCacheEntry>();
  private readonly guard = createLpGetCacheGuard(
    LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.maxInFlightGetCachePerRoom,
  );
  private readonly getCacheLog: string[][] = [];
  private readonly onGetCache?: (roomNames: readonly string[]) => void;
  private nowMs: number;

  constructor(options: LpDataServiceTopicCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.maxEntries;
    this.ttlMs = options.ttlMs ?? LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.ttlMs;
    this.cleanupIntervalMs =
      options.cleanupIntervalMs ?? LP_DATA_SERVICE_TOPIC_CACHE_CONTRACT.cleanupIntervalMs;
    this.nowMs = options.nowMs ?? 0;
    this.onGetCache = options.onGetCache;
    if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries < 1) {
      throw new RangeError('maxEntries must be a positive safe integer');
    }
    if (!Number.isFinite(this.ttlMs) || this.ttlMs < 0) {
      throw new RangeError('ttlMs must be a non-negative finite number');
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get now(): number {
    return this.nowMs;
  }

  /** getCache([room]) emissions in order, exposed for tests/diagnostics. */
  get getCacheEmissions(): readonly (readonly string[])[] {
    return this.getCacheLog;
  }

  get(roomName: string): unknown {
    this.dropExpired(roomName);
    return this.entries.get(roomName)?.payload;
  }

  getEntry(roomName: string): LpTopicCacheEntry | undefined {
    this.dropExpired(roomName);
    return this.entries.get(roomName);
  }

  inFlightGetCacheCount(roomName: string): number {
    return this.guard.inFlightCount(roomName);
  }

  triggerGetCache(roomName: string): boolean {
    if (!this.guard.request(roomName)) return false;
    const emission = [roomName];
    this.getCacheLog.push(emission);
    this.onGetCache?.(emission);
    return true;
  }

  resolveGetCache(roomName: string): void {
    this.guard.resolve(roomName);
  }

  /** New socket generation: keep cached payloads, clear old in-flight request guards. */
  reconnect(): void {
    this.guard.clear();
  }

  advanceClock(ms: number): number {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError('advanceClock requires a non-negative finite milliseconds value');
    }
    this.nowMs += ms;
    this.purgeExpired();
    return this.nowMs;
  }

  cleanupExpired(): number {
    return this.purgeExpired();
  }

  ingest(roomName: string, envelope: LpTopicEnvelope): LpTopicIngestResult {
    this.dropExpired(roomName);
    const current = this.entries.get(roomName);
    const ti = envelope.ti;
    const incomingTimestamp = typeof ti?.t === 'number' && Number.isFinite(ti.t) ? ti.t : null;
    if (
      current &&
      envelope.isDiff === true &&
      hasLpLastFullHashDivergence(current.lastFullHash, ti?.lfh)
    ) {
      return {
        status: 'diff-refetch',
        payload: current.payload,
        getCacheRequested: this.triggerGetCache(roomName),
      };
    }
    if (
      current &&
      incomingTimestamp !== null &&
      current.timestamp !== null &&
      incomingTimestamp < current.timestamp
    ) {
      return { status: 'stale-ignored', payload: current.payload, getCacheRequested: false };
    }
    if (!current || envelope.isDiff !== true) {
      const payload = structuredClone(resolveLpTopicBasePayload(envelope));
      const entry: LpTopicCacheEntry = {
        payload,
        timestamp: incomingTimestamp,
        lastFullHash: ti?.lfh ?? null,
        hash: ti?.h ?? null,
        expiresAt: incomingTimestamp === null ? null : incomingTimestamp + this.ttlMs,
      };
      this.setEntry(roomName, entry);
      return { status: 'snapshot', payload: entry.payload, getCacheRequested: false };
    }

    const patch = envelope.payload;
    if (!Array.isArray(patch)) {
      return {
        status: 'diff-refetch',
        payload: current.payload,
        getCacheRequested: this.triggerGetCache(roomName),
        error: new LpJsonPatchError('invalid-patch', 'Diff payload must be a JSON Patch array'),
      };
    }
    try {
      const patched = applyLpJsonPatch(current.payload, patch as JsonPatchOp[]);
      const timestamp = incomingTimestamp ?? current.timestamp;
      const entry: LpTopicCacheEntry = {
        payload: patched,
        timestamp,
        lastFullHash: ti?.lfh ?? current.lastFullHash,
        hash: ti?.h ?? current.hash,
        expiresAt: timestamp === null ? null : timestamp + this.ttlMs,
      };
      this.setEntry(roomName, entry);
      return { status: 'diff-patched', payload: entry.payload, getCacheRequested: false };
    } catch (error) {
      return {
        status: 'diff-refetch',
        payload: current.payload,
        getCacheRequested: this.triggerGetCache(roomName),
        error,
      };
    }
  }

  clear(): void {
    this.entries.clear();
    this.guard.clear();
  }

  private setEntry(roomName: string, entry: LpTopicCacheEntry): void {
    this.entries.delete(roomName);
    this.entries.set(roomName, entry);
    while (this.entries.size > this.maxEntries) {
      const firstKey = this.entries.keys().next().value;
      if (firstKey === undefined) break;
      this.entries.delete(firstKey);
    }
  }

  private dropExpired(roomName: string): void {
    const entry = this.entries.get(roomName);
    if (entry && isLpTopicCacheEntryExpired(entry, this.nowMs)) {
      this.entries.delete(roomName);
    }
  }

  private purgeExpired(): number {
    let removed = 0;
    for (const [roomName, entry] of this.entries) {
      if (isLpTopicCacheEntryExpired(entry, this.nowMs)) {
        this.entries.delete(roomName);
        removed++;
      }
    }
    return removed;
  }
}

/**
 * Decode the binary Socket.IO topic argument used by LpDataService:
 * inflate -> UTF-8 JSON -> LpTopicEnvelope.
 *
 * Accepts both zlib-wrapped (Node deflateSync / pako.inflate) and raw deflate
 * (Bun.deflateSync) inputs. Every failure is a typed LpFrameDecodeError; the
 * decompression bound is passed to zlib's maxOutputLength before allocation.
 */
export function decodeLpFrame(
  bytes: Uint8Array,
  options: LpFrameDecodeOptions = {},
): LpTopicEnvelope {
  const maxBytes = options.maxBytes ?? LP_DATA_SERVICE_DEFAULT_MAX_FRAME_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new LpFrameDecodeError(
      'invalid-input',
      'decodeLpFrame maxBytes must be a positive safe integer',
    );
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new LpFrameDecodeError('invalid-input', 'decodeLpFrame requires Uint8Array bytes');
  }
  if (bytes.byteLength === 0) {
    throw new LpFrameDecodeError('inflate-failed', 'Frame is empty');
  }
  if (bytes.byteLength > maxBytes) {
    throw new LpFrameDecodeError(
      'frame-too-large',
      `Compressed frame is ${bytes.byteLength} bytes (max ${maxBytes})`,
    );
  }

  let inflated: Uint8Array | null = null;
  let lastError: unknown;
  let tooLarge = false;
  for (const decompress of [inflateSync, inflateRawSync]) {
    try {
      inflated = decompress(bytes, { maxOutputLength: maxBytes });
      break;
    } catch (error) {
      lastError = error;
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'ERR_BUFFER_TOO_LARGE') {
        tooLarge = true;
        break;
      }
    }
  }
  if (tooLarge) {
    throw new LpFrameDecodeError(
      'inflated-too-large',
      `Inflated frame exceeds maxBytes=${maxBytes}`,
      { cause: lastError },
    );
  }
  if (inflated === null) {
    throw new LpFrameDecodeError('inflate-failed', 'Frame is not valid zlib/raw deflate', {
      cause: lastError,
    });
  }
  if (inflated.byteLength > maxBytes) {
    throw new LpFrameDecodeError(
      'inflated-too-large',
      `Inflated frame is ${inflated.byteLength} bytes (max ${maxBytes})`,
    );
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(inflated);
  } catch (error) {
    throw new LpFrameDecodeError('invalid-utf8', 'Inflated frame is not valid UTF-8', {
      cause: error,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new LpFrameDecodeError('invalid-json', 'Inflated frame is not valid JSON', {
      cause: error,
    });
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    !isLpTopicEnvelope(parsed)
  ) {
    throw new LpFrameDecodeError(
      'invalid-envelope',
      'Inflated JSON must be a plain LpTopicEnvelope object',
    );
  }
  return parsed;
}
