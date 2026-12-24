import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  auditManagerToolsBundleAlignment,
  extractManagerToolsBundleSignals,
  inspectManagerToolsBundle,
  scanManagerToolsComponentBundles,
} from './manager-tools-bundle-inventory.ts';

describe('Bun-native Manager Tools component bundle inventory', () => {
  test('scans with Bun.Glob and reports source-map presence and SHA-256 hashes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mt-bundles-'));
    try {
      await mkdir(join(root, 'alpha'), { recursive: true });
      await mkdir(join(root, 'beta'), { recursive: true });
      const alpha = join(root, 'alpha', 'alpha-123.min.js');
      const beta = join(root, 'beta', 'beta-456.min.js');
      await Bun.write(alpha, 'console.log("alpha");\n//# sourceMappingURL=alpha-123.min.js.map\n');
      await Bun.write(join(root, 'alpha', 'alpha-123.min.js.map'), '{"version":3}');
      await Bun.write(beta, 'console.log("beta");');

      const inventory = await scanManagerToolsComponentBundles(root);
      expect(inventory.count).toBe(2);
      expect(inventory.missingSourceMaps).toBe(1);
      const alphaRow = inventory.bundles.find((row) => row.component === 'alpha');
      expect(alphaRow?.sourceMapPresent).toBe(true);
      expect(alphaRow?.sourceMapUrl).toBe('alpha-123.min.js.map');
      expect(alphaRow?.sha256).toHaveLength(64);
      const betaRow = inventory.bundles.find((row) => row.component === 'beta');
      expect(betaRow?.sourceMapPresent).toBe(false);
      expect(betaRow?.sourceMapFile).toBeNull();

      expect(alphaRow).toBeDefined();
      const direct = await inspectManagerToolsBundle(alpha);
      expect(direct.sha256).toBe(alphaRow!.sha256);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('extracts gsDefine modules, endpoints, and actions and detects bundle/contract drift', async () => {
    const signals = extractManagerToolsBundleSignals(
      `gsDefine("vig-viewer",[],()=>t.getJson("/manager-tools/vigs/"));` +
        `postJson("/manager-tools/vigs/",{action:"recalc"});` +
        `a.retry=n.bind(null,"retry");`,
    );
    expect(signals).toEqual({
      modules: ['vig-viewer'],
      endpoints: ['/manager-tools/vigs/'],
      actions: ['recalc', 'retry'],
    });

    const root = await mkdtemp(join(tmpdir(), 'mt-align-'));
    try {
      await mkdir(join(root, 'vigViewer'), { recursive: true });
      await Bun.write(
        join(root, 'vigViewer', 'vigViewer-d9e8845057.min.js'),
        'gsDefine("vig-viewer",[]);gsDefine("vig-viewer-controller",[]);t.getJson("/manager-tools/vigs/");',
      );
      const clean = await auditManagerToolsBundleAlignment(root);
      expect(clean.aligned).toBe(true);
      expect(clean.domains.ganchrowShared).toEqual(['gslive', 'gsbuilder']);
      expect(clean.domains.standalone).toEqual(['fantasy402']);

      await Bun.write(
        join(root, 'vigViewer', 'vigViewer-d9e8845057.min.js'),
        'gsDefine("vig-viewer",[]);gsDefine("vig-viewer-controller",[]);t.getJson("/manager-tools/vigs/");t.postJson("/manager-tools/vigs/new/",{action:"explode"});',
      );
      const drifted = await auditManagerToolsBundleAlignment(root);
      expect(drifted.aligned).toBe(false);
      expect(drifted.driftedComponents).toEqual(['vigViewer']);
      expect(drifted.rows[0]?.missingEndpoints).toEqual(['/manager-tools/vigs/new/']);
      expect(drifted.rows[0]?.missingActions).toEqual(['explode']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
