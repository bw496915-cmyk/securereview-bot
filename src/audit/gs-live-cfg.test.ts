import { describe, expect, test } from 'bun:test';

import { GSLIVECFG_PREMATCH_PUBLIC_CONTRACT } from './gs-live-cfg.ts';

describe('gsLiveCfg prematch public contract', () => {
  test('pins prematch flavor, environment, currency and public feature flags', () => {
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.source).toEqual({
      host: 'ppm.sportswidgets.pro',
      path: '/live/',
      block: 'gsLiveCfg',
      constantCount: 53,
    });
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.constantNames).toHaveLength(53);
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.constantNames).toContain('FLAVOR');
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.constantNames).toContain('PARTNER_ID');
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.constantNames).toContain('LINE_SET');
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.environment).toMatchObject({
      DEPLOY_ENV: 'production-prematch',
      FLAVOR: 'prematch',
      PARTNER_ID: '118',
      PARTNER_NAME: 'BK2',
      INITIAL_GROUP_ID: '11869',
      IS_ANONYMOUS: false,
      USER_LANGUAGE: 'en',
    });
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.currency).toEqual({
      CURRENCY: 'USD',
      CURRENCY_SYMBOL: '$',
    });
    expect(Object.keys(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.featureFlags)).toHaveLength(22);
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.featureFlags).toMatchObject({
      ALLOW_PARLAYS: true,
      ALLOW_BET_BUILDER: true,
      REMOVE_EMPTY_MARKETS: true,
      ALLOW_CUSTOM_BET: false,
      CUSTOM_WAGER_LIMIT: 0,
      ALT_BALANCES: [],
    });
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.catalog.DECLARATION_SPORTS).toEqual([6, 7, 8, 9]);
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.catalog.ESPORTS_ID).toBe('114');
  });

  test('captures data-service preferences and omits credential fields from values', () => {
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.partnerPreferences).toMatchObject({
      keyCount: 86,
      linesService: 'main',
      useBetGroupIdForBetHistory: 1,
      oddsFormat: 'american',
      acception: 'acceptIfIncrease',
      useLpDataService: 0,
      useCustomWebSocket: true,
      customWebSocketUrl: 'wss://pandora.ganchrow.com',
      blockMyBetsSubscription: 0,
      reportsAreByRisk: 0,
      blockTimeBeforeFinal: 0,
      blockEventBeforeStartTime: 0,
    });
    expect(
      GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.partnerPreferences.useHouseSettingsKeyExamples,
    ).toEqual([
      'teaserPoints',
      'featuredLeagues',
      'sportOrder',
      'showMarketTags',
      'marketTagOrder',
    ]);
    expect(
      GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.partnerPreferences.partnerPreferenceKeys,
    ).toHaveLength(86);
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.partnerPreferences.partnerPreferenceKeys).toContain(
      'customWebSocketUrl',
    );
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.partnerPreferences.partnerPreferenceKeys).toContain(
      'useLpDataService',
    );
    expect(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.redactedSensitiveFieldNames).toEqual([
      'INITIAL_SESSION_ID',
      'DIFFUSION_CREDENTIALS',
    ]);
    expect(
      Object.hasOwn(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.environment, 'INITIAL_SESSION_ID'),
    ).toBe(false);
    expect(
      Object.hasOwn(GSLIVECFG_PREMATCH_PUBLIC_CONTRACT.legacyDiffusion, 'DIFFUSION_CREDENTIALS'),
    ).toBe(false);
  });
});
