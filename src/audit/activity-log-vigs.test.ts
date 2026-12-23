import { describe, expect, test } from 'bun:test';

import {
  buildActivityLogQueryParams,
  convertVigFractionToPrice,
  isVigBlockedValue,
  normalizeActivityLogPage,
  normalizeVigValue,
  VIG_BLOCKED_SENTINEL,
} from './activity-log-vigs.ts';

describe('activityLog and vigs normalizers (mirroring upstream lln/dln/CJt/bJt)', () => {
  test('encodes activityLog boolean include* flags as 0|1 and drops empty values', () => {
    expect(
      buildActivityLogQueryParams({
        partnerId: 118,
        playerId: '',
        playerName: '  SHARP1  ',
        limit: 25,
        cursor: 'cur_2',
        includeBulk: true,
        includeBotGrants: false,
        includeProfileChanges: undefined,
        includeUnchanged: false,
        includePlatformWide: true,
      }),
    ).toEqual({
      partnerId: 118,
      playerName: 'SHARP1',
      limit: 25,
      cursor: 'cur_2',
      includeBulk: 1,
      includeBotGrants: 0,
      includeUnchanged: 0,
      includePlatformWide: 1,
    });
  });

  test('normalizes cursor-paginated activityLog rows and surfaces {e:1,r:[],d} RBAC errors', () => {
    const blocked = normalizeActivityLogPage({
      e: 1,
      r: [],
      d: 'Not permitted to view the activity log',
    });
    expect(blocked).toEqual({
      rows: [],
      nextCursor: null,
      blockedReason: 'Not permitted to view the activity log',
    });

    const page = normalizeActivityLogPage({
      rows: [
        {
          summary: 'Moved profile',
          actionLabel: 'Profile change',
          changeCount: 4,
          changes: [{ field: 'delay' }, { field: 'limit' }],
        },
        {
          actionLabel: 'Note added',
          changes: [],
        },
      ],
      nextCursor: 'next-123',
    });
    expect(page.blockedReason).toBeNull();
    expect(page.nextCursor).toBe('next-123');
    expect(page.rows).toEqual([
      {
        summary: 'Moved profile',
        firstChange: { field: 'delay' },
        changeCount: 4,
        moreChanges: 3,
      },
      {
        summary: 'Note added',
        firstChange: null,
        changeCount: 0,
        moreChanges: 0,
      },
    ]);
  });

  test('handles vigs "*" blocked sentinel and exact upstream bJt formula', () => {
    expect(isVigBlockedValue(VIG_BLOCKED_SENTINEL)).toBe(true);
    expect(isVigBlockedValue('blocked')).toBe(true);
    expect(isVigBlockedValue('0.05')).toBe(false);

    // bJt(0.05) = Math.round(1000 / (0.1 - 1)) / 10 = Math.round(-1111.111...) / 10 = -111.1
    expect(convertVigFractionToPrice(0.05)).toBe(-111.1);
    expect(convertVigFractionToPrice(0.5)).toBeNull(); // divide-by-zero guarded
    expect(convertVigFractionToPrice(1)).toBeNull();
    expect(convertVigFractionToPrice(-0.1)).toBeNull();

    expect(normalizeVigValue('*')).toEqual({
      blocked: true,
      rawValue: '*',
      priceMetric: null,
    });
    expect(normalizeVigValue('0.05')).toEqual({
      blocked: false,
      rawValue: '0.05',
      priceMetric: -111.1,
    });
    expect(normalizeVigValue(null)).toEqual({
      blocked: false,
      rawValue: null,
      priceMetric: null,
    });
  });
});
