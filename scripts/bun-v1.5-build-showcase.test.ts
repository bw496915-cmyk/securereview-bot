import { describe, expect, test } from 'bun:test';

import { runBuildShowcase } from './bun-v1.5-build-showcase.ts';

describe('Bun v1.5 build feature showcase', () => {
  test('exercises new loaders, build options and plugin APIs', async () => {
    const r = await runBuildShowcase();
    expect(r.loaders).toMatchObject({
      binary: [1, 2, 3],
      base64: 'aGVsbG8=',
      emptyIsEmptyObject: true,
      localCssScoped: true,
      globalCssUnscoped: true,
      globalLocalScoped: true,
      copyKeptImport: true,
    });
    expect(r.loaders.dataurl.startsWith('data:image/svg+xml')).toBe(true);
    expect(r.loaders.copyAsset).toMatch(/^x\.copy-.*\.json$/);
    expect(r.options).toEqual({
      dropLabelsRemoved: true,
      keepNames: true,
      jsxPreserved: true,
      legalCommentKept: true,
      globEntryCount: 2,
    });
    expect(r.plugin).toEqual({
      resolvedPath: '/dep.ts',
      pluginDataSeen: true,
      onDisposeRan: true,
      outputHasPluginValue: true,
      withAttributesSeen: true,
      virtualResolveDirWorked: true,
      pluginWarningLogged: true,
      pluginErrorLogged: true,
    });
  });
});
