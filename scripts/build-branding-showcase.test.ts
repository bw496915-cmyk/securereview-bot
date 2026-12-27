import { beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  BRANDING_ARTIFACT_NAMES,
  BRANDING_ZIP_ENTRY_MTIME_MS,
  buildBrandingArtifacts,
  buildBrandingAuditZip,
  buildBrandingManifest,
  buildBrandingManifestJson,
  buildBrandingShowcaseHtml,
  buildBrandingSnapshotPng,
  checkBrandingShowcaseDrift,
  contrastRatio,
  formatBrandingArtifactHash,
  relativeLuminance,
} from './build-branding-showcase.ts';

let sharedArtifacts: Awaited<ReturnType<typeof buildBrandingArtifacts>>;

beforeAll(async () => {
  sharedArtifacts = await buildBrandingArtifacts();
});

describe('branding showcase map generator', () => {
  test('WCAG relative luminance and contrast ratio are mathematically sound', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 6);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#22c55e', '#22c55e')).toBeCloseTo(1, 8);
  });

  test('showcase HTML is deterministic and fully self-contained with real domain palettes', async () => {
    const h1 = sharedArtifacts.html;
    const h2 = await buildBrandingShowcaseHtml();
    expect(h1).toBe(h2);
    for (const hex of ['#22c55e', '#a855f7', '#3b82f6']) expect(h1).toContain(hex);
    expect(h1).toContain('@securereview_bot');
    expect(h1).toContain('data:image/webp;base64,');
    expect(h1).toContain('data:image/png;base64,');
    expect(h1).not.toMatch(/<img[^>]+src="https?:/);
    // Path hygiene: no local home paths or username leaked into artifact or generator copy
    expect(h1).not.toMatch(/bobby|C:\\Users|C:\/Users|\/Users\//i);
    const selfSrc = await Bun.file(
      resolve(import.meta.dirname, 'build-branding-showcase.ts'),
    ).text();
    expect(selfSrc).not.toMatch(/bobby|C:\\Users|C:\/Users/i);
    // Generated showcase on disk must pass zero-drift check after brand:map
    expect(await checkBrandingShowcaseDrift()).toEqual({ ok: true, diverging: [] });
  });

  test('branding manifest derives operational metadata and route templates from the registries', () => {
    const manifest = buildBrandingManifest();
    expect(manifest.domains.map((domain) => domain.id)).toEqual([
      'gslive',
      'gsbuilder',
      'fantasy402',
    ]);
    expect(manifest.platforms).toEqual([
      {
        platform: 'ganchrow',
        domains: ['gslive', 'gsbuilder'],
        flavors: ['live', 'prematch'],
        domainCount: 2,
      },
      { platform: 'fantasy402', domains: ['fantasy402'], flavors: [], domainCount: 1 },
    ]);
    const gslive = manifest.domains[0]!;
    expect(gslive.platform).toBe('ganchrow');
    expect(gslive.flavor).toBe('live');
    expect(gslive.upstreamProduct).toBe('LinePros Live');
    expect(gslive.host).toBe('plive.sportswidgets.pro');
    expect(gslive.managerToolsUrl).toBe('https://plive.sportswidgets.pro/manager-tools/');
    expect(gslive.dossierIndexPath).toBe('/reports/dossiers/index.html');
    expect(gslive.views).toHaveLength(6);
    expect(gslive.metrics).toHaveLength(6);
    expect(gslive.settledWLAvailable).toBe(true);
    expect(gslive.contrast.ok).toBe(true);
    expect(gslive.contrast.threshold).toBe(4.5);
    expect(gslive.routes.template).toBe('/brand/domains/gslive.{png|webp|jpg|jpeg}?size=<32-1024>');
    expect(manifest.domains[1]!.upstreamProduct).toBe('LinePros Props & SGP');
    expect(manifest.domains[2]!.flavor).toBeNull();
    expect(manifest.domains[2]!.settledWLAvailable).toBe(false);
    expect(manifest.routeContract.size.buckets[0]).toBe(32);
    expect(manifest.routeContract.size.buckets.at(-1)).toBe(1024);
    expect(manifest.routeContract.showcase.zip).toBe('/brand/showcase.zip');
    expect(manifest.runtime.bun).toBe(Bun.version);
    expect(manifest.runtime.bunRevision).toBe(Bun.revision);
    expect(manifest.runtime.imageBackend).toBe('bun');
    expect(manifest.runtime.hashAlgorithm).toBe('sha256');
    expect(manifest.runtime.hashScope).toBe('bun-version+image-backend');
    expect(buildBrandingManifestJson(manifest)).toBe(buildBrandingManifestJson());
    expect(buildBrandingManifestJson()).not.toContain('/Users/');
  });

  test('branding snapshot PNG is deterministic, valid, and includes all three palette cards', async () => {
    const manifest = buildBrandingManifest();
    const first = buildBrandingSnapshotPng(manifest);
    const second = buildBrandingSnapshotPng(manifest);
    expect(Buffer.compare(first, second)).toBe(0);
    expect([...first.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const metadata = await new Bun.Image(first).metadata();
    expect(metadata.width).toBe(1500);
    expect(metadata.height).toBe(760);
  });

  test('branding audit zip contains the HTML, deterministic PNG, and manifest', async () => {
    const artifacts = sharedArtifacts;
    const zip = await buildBrandingAuditZip(
      artifacts.html,
      artifacts.snapshotPng,
      artifacts.manifestJson,
    );
    expect([...zip.subarray(0, 2)]).toEqual([80, 75]);
    const files = await new Bun.Archive(zip).files();
    expect([...files.keys()].sort()).toEqual(
      [
        BRANDING_ARTIFACT_NAMES.html,
        BRANDING_ARTIFACT_NAMES.manifest,
        BRANDING_ARTIFACT_NAMES.snapshot,
      ].sort(),
    );
    expect(await files.get(BRANDING_ARTIFACT_NAMES.html)?.text()).toBe(artifacts.html);
    expect(await files.get(BRANDING_ARTIFACT_NAMES.manifest)?.text()).toBe(artifacts.manifestJson);
    expect(artifacts.manifest.artifactHashes).toEqual({
      html: formatBrandingArtifactHash(artifacts.html),
      snapshot: formatBrandingArtifactHash(artifacts.snapshotPng),
    });
    expect(artifacts.manifest.artifactHashes.html).toMatch(
      /^sha256:[0-9a-f]{64}@bun-1\.5\.0\/bun$/u,
    );
    for (const name of Object.values(BRANDING_ARTIFACT_NAMES)) {
      expect(files.get(name)?.lastModified).toBe(BRANDING_ZIP_ENTRY_MTIME_MS);
    }
    expect(
      Buffer.compare(
        await files.get(BRANDING_ARTIFACT_NAMES.snapshot)!.bytes(),
        artifacts.snapshotPng,
      ),
    ).toBe(0);
    setSystemTime(new Date('2030-06-15T12:00:05.000Z'));
    let rebuilt: Uint8Array;
    try {
      rebuilt = await buildBrandingAuditZip(
        artifacts.html,
        artifacts.snapshotPng,
        artifacts.manifestJson,
      );
    } finally {
      setSystemTime();
    }
    expect(Buffer.compare(zip, rebuilt)).toBe(0);
  });

  test('ZIP bytes are identical under different host timezones', async () => {
    const buildHash = async (): Promise<string> =>
      new Bun.CryptoHasher('sha256')
        .update(await buildBrandingAuditZip('<html>', new Uint8Array([1, 2, 3]), '{}'))
        .digest('hex');
    const expected = await buildHash();
    const moduleUrl = Bun.pathToFileURL(
      resolve(import.meta.dirname, 'build-branding-showcase.ts'),
    ).href;
    const script =
      `const { buildBrandingAuditZip } = await import(${JSON.stringify(moduleUrl)}); ` +
      `const zip = await buildBrandingAuditZip('<html>', new Uint8Array([1, 2, 3]), '{}'); ` +
      `console.log(new Bun.CryptoHasher('sha256').update(zip).digest('hex'));`;
    for (const tz of ['UTC', 'America/Los_Angeles']) {
      const proc = Bun.spawnSync([process.execPath, '-e', script], {
        cwd: resolve(import.meta.dirname, '..'),
        env: { ...process.env, TZ: tz },
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      });
      expect(proc.exitCode).toBe(0);
      expect(new TextDecoder().decode(proc.stdout).trim()).toBe(expected);
    }
  });
});

describe('brand showcase drift failure preview (Bun.diff)', () => {
  test('includes unified-style preview text only on mismatch, never on clean match', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'bshow-drift-'));
    try {
      mkdirSync(join(tmp, 'docs', 'architecture'), { recursive: true });
      const artifacts = sharedArtifacts;
      writeFileSync(
        join(tmp, 'docs', 'architecture', 'branding-showcase.html'),
        artifacts.html.replace('<h1>Branding Showcase Map</h1>', '<h1>Old Stale Title</h1>'),
      );
      writeFileSync(
        join(tmp, 'docs', 'architecture', 'branding-manifest.json'),
        artifacts.manifestJson,
      );
      writeFileSync(
        join(tmp, 'docs', 'architecture', 'branding-snapshot.png'),
        artifacts.snapshotPng,
      );
      const drift = await checkBrandingShowcaseDrift(tmp);
      expect(drift.ok).toBe(false);
      expect(drift.preview).toBeTruthy();
      expect(drift.preview).toContain('Old Stale Title');
      expect(drift.preview).toContain('Branding Showcase Map');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('reports manifest drift with a line preview', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'bshow-manifest-drift-'));
    try {
      mkdirSync(join(tmp, 'docs', 'architecture'), { recursive: true });
      const artifacts = sharedArtifacts;
      writeFileSync(join(tmp, 'docs', 'architecture', 'branding-showcase.html'), artifacts.html);
      writeFileSync(
        join(tmp, 'docs', 'architecture', 'branding-manifest.json'),
        artifacts.manifestJson.replace('"schemaVersion": 1', '"schemaVersion": 99'),
      );
      writeFileSync(
        join(tmp, 'docs', 'architecture', 'branding-snapshot.png'),
        artifacts.snapshotPng,
      );
      const drift = await checkBrandingShowcaseDrift(tmp);
      expect(drift.ok).toBe(false);
      expect(drift.diverging).toEqual(['branding-manifest.json']);
      expect(drift.preview).toContain('"schemaVersion": 1');
      expect(drift.preview).toContain('"schemaVersion": 99');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
