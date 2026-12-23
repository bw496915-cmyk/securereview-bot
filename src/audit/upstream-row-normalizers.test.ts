import { describe, expect, test } from 'bun:test';

import {
  buildFreeBetDeleteRequest,
  parseSupplementalConfirmation,
  partitionFreeBets,
  resolveBetRowStatusLabel,
  resolveFreeBetStatus,
} from './upstream-row-normalizers.ts';

describe('supplementalConfirmation and freeBets normalizers (mirroring upstream Wdn/San/wan)', () => {
  test('supplementalConfirmation JSON.parse throw returns unknown without dropping the row', () => {
    const parsed = parseSupplementalConfirmation('{not valid json');
    expect(parsed).toEqual({ state: null, known: false });

    const status = resolveBetRowStatusLabel({
      state: 2,
      isWin: -2,
      supplementalConfirmation: '{not valid json',
    });
    expect(status).toBe('cancel');
  });

  test('supplementalConfirmation non-object JSON (e.g. "42") returns unknown', () => {
    expect(parseSupplementalConfirmation('42')).toEqual({ state: null, known: false });
    expect(parseSupplementalConfirmation(42)).toEqual({ state: null, known: false });
    expect(parseSupplementalConfirmation('["REJECTED"]')).toEqual({ state: null, known: false });
    expect(parseSupplementalConfirmation('true')).toEqual({ state: null, known: false });
  });

  test('supplementalConfirmation parses JSON string state and passes through unknown values', () => {
    expect(parseSupplementalConfirmation('{"state":"REJECTED"}')).toEqual({
      state: 'REJECTED',
      known: true,
    });
    expect(
      resolveBetRowStatusLabel({
        state: 2,
        isWin: -2,
        supplementalConfirmation: '{"state":"REJECTED"}',
      }),
    ).toBe('cancel after confirmation');

    expect(parseSupplementalConfirmation({ state: 'CUSTOM_HOLD' })).toEqual({
      state: 'CUSTOM_HOLD',
      known: true,
    });
    expect(
      resolveBetRowStatusLabel({
        state: 2,
        isWin: -2,
        supplementalConfirmation: { state: 'CUSTOM_HOLD' },
      }),
    ).toBe('cancel (CUSTOM_HOLD)');
  });

  test('freeBets active row with used=1 still resolves to active via set membership', () => {
    const { active, closed } = partitionFreeBets(
      [{ userFreeBetId: 101, userId: 7, freeBetName: 'Promo', value: 25, used: 1 }],
      [{ userFreeBetId: 101, userId: 7, freeBetName: 'Promo', value: 25, used: 1 }],
    );

    expect(active).toHaveLength(1);
    expect(active[0]?.status).toBe('notUsed');
    expect(closed).toHaveLength(0);
  });

  test('freeBets marks used: "true" as expired (unrecognized), matching upstream wan()', () => {
    expect(resolveFreeBetStatus('true', false)).toBe('expired');
    expect(resolveFreeBetStatus('false', false)).toBe('expired');
    expect(resolveFreeBetStatus(undefined, false)).toBe('expired');
  });

  test('freeBets treats 1, "1", true as used and 0, "0", false as expired on closed rows', () => {
    expect(resolveFreeBetStatus(1, false)).toBe('used');
    expect(resolveFreeBetStatus('1', false)).toBe('used');
    expect(resolveFreeBetStatus(true, false)).toBe('used');
    expect(resolveFreeBetStatus(0, false)).toBe('expired');
    expect(resolveFreeBetStatus('0', false)).toBe('expired');
    expect(resolveFreeBetStatus(false, false)).toBe('expired');
  });

  test('freeBets derives active vs closed via userFreeBetId set membership', () => {
    const { active, closed } = partitionFreeBets(
      [
        { userFreeBetId: '1', userId: 7, freeBetName: 'Active FB', value: 10, used: 0 },
        { userFreeBetId: '2', userId: 7, freeBetName: 'Used FB', value: 20, used: 1 },
        { userFreeBetId: '3', userId: 7, freeBetName: 'Expired FB', value: 30, used: 0 },
      ],
      [{ userFreeBetId: 1, userId: 7, freeBetName: 'Active FB', value: 10, used: 0 }],
    );

    expect(active.map((r) => r.userFreeBetId)).toEqual(['1']);
    expect(closed.map((r) => [r.userFreeBetId, r.status])).toEqual([
      ['2', 'used'],
      ['3', 'expired'],
    ]);
  });

  test('freeBets DELETE sends singular partner query param instead of partnerId', () => {
    const req = buildFreeBetDeleteRequest(118, '987');
    expect(req.path).toBe('/manager-tools/freeBets/users/index.php');
    expect(req.method).toBe('DELETE');
    expect(Object.keys(req.params)).toEqual(['partner']);
    expect(req.params.partner).toBe(118);
    expect(req.data).toEqual({ userFreeBets: [987] });
  });

  test('resolveBetRowStatusLabel covers push, cashout, betStatus fallback, and empty supplemental state', () => {
    expect(resolveBetRowStatusLabel({ state: 2, isWin: -1 })).toBe('push');
    expect(resolveBetRowStatusLabel({ state: 3 })).toBe('cashout');
    expect(resolveBetRowStatusLabel({ state: 1, betStatus: 'open' })).toBe('open');
    expect(resolveBetRowStatusLabel({ state: 2, isWin: -2, supplementalConfirmation: null })).toBe(
      'cancel',
    );
    expect(
      resolveBetRowStatusLabel({
        state: 2,
        isWin: -2,
        supplementalConfirmation: '{"state":"   "}',
      }),
    ).toBe('cancel');
    expect(parseSupplementalConfirmation('')).toEqual({ state: null, known: false });
    expect(parseSupplementalConfirmation(null)).toEqual({ state: null, known: false });
  });
});
