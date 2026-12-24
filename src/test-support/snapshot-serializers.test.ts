import { describe, expect, test } from 'bun:test';

import { scrubSnapshotValue, snapshotSafe } from './snapshot-serializers.ts';

describe('audit snapshot serializer', () => {
  test('redacts secrets, home paths, timestamps and long hex tokens recursively', () => {
    const value = {
      playerId: 'P1',
      cookie: 'GSID=secret',
      token: 'bearer-secret',
      path: 'C:\\Users\\bobby\\dev\\apps\\my-app\\reports\\audit\\latest',
      updatedAt: '2026-12-24T02:06:08.672Z',
      digest: 'a'.repeat(64),
      nested: {
        authorization: 'Bearer xyz',
        note: 'checked /home/alice/Downloads and /Users/bob/data',
      },
      list: [{ sessionId: 's1', value: 5 }],
    };
    expect(scrubSnapshotValue(value)).toEqual({
      playerId: 'P1',
      cookie: '[REDACTED]',
      token: '[REDACTED]',
      path: '<HOME>\\dev\\apps\\my-app\\reports\\audit\\latest',
      updatedAt: '<TIMESTAMP>',
      digest: '<HEX>',
      nested: {
        authorization: '[REDACTED]',
        note: 'checked <HOME>/Downloads and <HOME>/data',
      },
      list: [{ sessionId: '[REDACTED]', value: 5 }],
    });
  });

  test('formats wrapped values through the configured pretty-format snapshot serializer', () => {
    expect(
      snapshotSafe({
        playerId: 'P1',
        cookie: 'hidden',
        path: 'C:\\Users\\bobby\\dev\\file.json',
        nested: { count: 2 },
      }),
    ).toMatchInlineSnapshot(`
      {
        "cookie": "[REDACTED]",
        "nested": {
          "count": 2,
        },
        "path": "<HOME>\\dev\\file.json",
        "playerId": "P1",
      }
    `);
  });

  test('honors nested wrapper options and scrubs Error values via SnapshotPrinter', () => {
    expect(
      snapshotSafe({
        outerSecret: 'hide',
        inner: snapshotSafe(
          {
            cookie: 'inner-cookie',
            generatedAt: '2026-12-24T02:06:08.672Z',
            error: new Error('failed at C:\\Users\\bobby\\dev\\x.json'),
          },
          { scrubTimestamps: false },
        ),
      }),
    ).toMatchInlineSnapshot(`
      {
        "inner": {
          "cookie": "[REDACTED]",
          "error": {
            "message": "failed at <HOME>\\dev\\x.json",
            "name": "Error",
          },
          "generatedAt": "2026-12-24T02:06:08.672Z",
        },
        "outerSecret": "[REDACTED]",
      }
    `);
  });
});
