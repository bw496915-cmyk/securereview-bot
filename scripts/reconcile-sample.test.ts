import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  computeBaselineDiff,
  detectBundleDomain,
  EXPECTED_BUNDLE_KEYS,
  findLatestBundlePath,
  matchesDomainBundleFilename,
  readJsonWithRetry,
  reconcileSamplePayload,
  stageBundleSafely,
} from './reconcile-sample.ts';

const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('scripts/reconcile-sample.ts', () => {
  test('matches canonical prefixes while ignoring partial browser downloads', () => {
    expect(
      matchesDomainBundleFilename('gslive-audit-bundle-2026.json', ['gslive-audit-bundle-']),
    ).toBe(true);
    expect(
      matchesDomainBundleFilename('gslive-audit-bundle-2026.json.crdownload', [
        'gslive-audit-bundle-',
      ]),
    ).toBe(false);
    expect(
      matchesDomainBundleFilename('gslive-audit-bundle-2026.json.part', ['gslive-audit-bundle-']),
    ).toBe(false);
    expect(matchesDomainBundleFilename('events-wide-118.json', ['gslive-audit-bundle-'])).toBe(
      false,
    );
    expect(
      matchesDomainBundleFilename('ppm-audit-bundle-2026.json', [
        'gsbuilder-audit-bundle-',
        'ppm-audit-bundle-',
      ]),
    ).toBe(true);
  });

  test('detects domain mismatch and flags runtime unknowns, sentinels, and schema drift', () => {
    const sample = {
      flavor: 'gslive-2.1-deep',
      source: 'https://plive.sportswidgets.pro/manager-tools/',
      reportErrors: [{ step: 'vigs', status: 500 }],
      extraMysteryKey: true,
      warehouseLines: {
        '1001': [
          {
            sID: 1,
            lID: 44,
            periodId: -1,
            marketId: '12,40',
            price1: 2.1,
            price2: 1.8,
            price3: null,
          },
          { sId: 2, lId: '-1', periodId: 0, marketId: 5, price1: 1.9, price2: 1.9, price3: 0 },
        ],
      },
      freeBetsSample: [{ used: 1 }, { used: 'true' }, { used: true }],
      bets: [
        { supplementalConfirmation: '{"state":"REJECTED"}' },
        { supplementalConfirmation: { state: 'CUSTOM_HOLD' } },
        { supplementalConfirmation: '{bad-json' },
      ],
    };

    const ok = reconcileSamplePayload(sample, '/tmp/gslive-audit-bundle-1.json', 'gslive');
    expect(ok.domainMismatch).toBe(false);
    expect(ok.detectedDomain).toBe('gslive');
    expect(ok.reportErrorCount).toBe(1);
    expect(ok.extraTopLevelKeys).toContain('extraMysteryKey');
    expect(ok.missingTopLevelKeys).toContain('botDelay');
    expect(ok.supplementSummary.warehouseSnapshots).toBe(4);
    expect(ok.runtimeUnknowns.commaStringMarketIds).toBe(1);
    expect(ok.runtimeUnknowns.usedEncodings).toEqual({
      'number:1': 1,
      'string:true': 1,
      'boolean:true': 1,
    });
    expect(ok.runtimeUnknowns.price3Encodings).toEqual({ null: 1, 'number:0': 1 });
    expect(ok.runtimeUnknowns.supplementalStates).toEqual({ REJECTED: 1, CUSTOM_HOLD: 1 });
    expect(ok.runtimeUnknowns.supplementalShapes).toEqual({ string: 2, object: 1 });
    expect(ok.runtimeUnknowns.supplementalMalformed).toBe(1);
    expect(ok.runtimeUnknowns.wildcardSentinels).toEqual({
      numericMinusOne: 1,
      stringMinusOne: 1,
    });

    const wrong = reconcileSamplePayload(sample, '/tmp/gslive-audit-bundle-1.json', 'gsbuilder');
    expect(wrong.domainMismatch).toBe(true);
    expect(detectBundleDomain({ flavor: 'ppm-2.1' }, 'x.json')).toBe('gsbuilder');
  });

  test('findLatestBundlePath picks newest matching bundle and stageBundleSafely never overwrites', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reconcile-sample-'));
    const intake = await mkdtemp(join(tmpdir(), 'reconcile-intake-'));
    tempDirs.push(dir, intake);

    const f1 = join(dir, 'gslive-audit-bundle-old.json');
    const f2 = join(dir, 'gslive-audit-bundle-new.json');
    await writeFile(f1, '{"v":1}');
    await Bun.sleep(15);
    await writeFile(f2, '{"v":2}');
    await writeFile(join(dir, 'gslive-audit-bundle-tmp.json.crdownload'), '{"v":3}');

    expect(findLatestBundlePath([dir], ['gslive-audit-bundle-'])).toBe(f2);

    const dest = stageBundleSafely(f2, intake);
    expect(await readFile(dest, 'utf8')).toBe('{"v":2}');

    // Overwrite source and confirm stageBundleSafely preserves existing intake copy.
    await writeFile(f2, '{"v":999}');
    const destAgain = stageBundleSafely(f2, intake);
    expect(destAgain).toBe(dest);
    expect(await readFile(destAgain, 'utf8')).toBe('{"v":2}');
  });

  test('EXPECTED_BUNDLE_KEYS stays in exact sync with scripts/gslive-collect.browser.js bundle object', async () => {
    const src = await readFile(join(process.cwd(), 'scripts', 'gslive-collect.browser.js'), 'utf8');
    const start = src.indexOf('var bundle = {');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf('\n    };\n    var prefix =', start);
    expect(end).toBeGreaterThan(start);
    const block = src.slice(start, end);
    // Extract top-level 6-space-indented keys of `var bundle = { ... }`.
    const emittedKeys = [...block.matchAll(/^ {6}([a-zA-Z0-9_]+):/gm)].map((m) => m[1]!);
    expect([...emittedKeys].sort()).toEqual([...EXPECTED_BUNDLE_KEYS].sort());
  });

  test('detectBundleDomain handles object source payloads, baseline diff, and retry on partial JSON', async () => {
    expect(
      detectBundleDomain(
        { source: { origin: 'https://ppm.sportswidgets.pro', domain: 'gsbuilder' } },
        'custom.json',
      ),
    ).toBe('gsbuilder');
    expect(
      detectBundleDomain({ source: { origin: 'https://plive.sportswidgets.pro' } }, 'custom.json'),
    ).toBe('gslive');

    const prev = reconcileSamplePayload(
      { flavor: 'gslive', warehouseLines: {} },
      'a.json',
      'gslive',
    );
    const curr = reconcileSamplePayload(
      {
        flavor: 'gslive',
        botDelay: [],
        warehouseLines: { '1': [{ price1: 2.0, price2: 1.9 }] },
      },
      'b.json',
      'gslive',
    );
    const diff = computeBaselineDiff(prev, curr);
    expect(diff.warehouseSnapshotsDelta).toBe(2);
    expect(diff.newlyObservedKeys).toEqual(['price1', 'price2']);
    expect(diff.resolvedMissingKeys).toContain('botDelay');

    const dir = await mkdtemp(join(tmpdir(), 'reconcile-retry-'));
    tempDirs.push(dir);
    const file = join(dir, 'delayed.json');
    await writeFile(file, '{"partial":');
    setTimeout(() => {
      void writeFile(file, '{"ok":true}');
    }, 80);
    const parsed = await readJsonWithRetry(file, [60, 120, 240]);
    expect(parsed).toEqual({ ok: true });
  });

  test('surfaces live {e:1,r:[],d} RBAC-blocked endpoints in reconciliation report', () => {
    const report = reconcileSamplePayload(
      {
        domain: 'gslive',
        flavor: 'gslive-2.1-deep',
        botDelay: { e: 1, r: [], d: 'Bot delay is not available for agent accounts' },
        systemPlayers: { e: 1, r: [], d: 'This report is not available for agent accounts' },
        partnerConfig: [{ id: '118', name: 'Sample', allow: '1' }],
      },
      'gslive-audit-bundle-agent.json',
      'gslive',
    );
    expect(report.blockedEndpoints).toEqual({
      botDelay: 'Bot delay is not available for agent accounts',
      systemPlayers: 'This report is not available for agent accounts',
    });
    expect(report.supplementSummary.blockedEndpoints).toBe(1);
    expect(report.supplementSummary.hasPartnerConfig).toBe(true);
  });
});
