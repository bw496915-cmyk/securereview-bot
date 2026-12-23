import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'file-attr-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('Bun file loader: with { type: "file" } attribute and ambient module types', () => {
  test('import attribute overrides .json default loader to return file path string at runtime', () => {
    const entry = join(root, 'run.ts');
    writeFileSync(join(root, 'data.json'), '{"hello":"world"}\n');
    writeFileSync(
      entry,
      "import p from './data.json' with { type: 'file' };\nconsole.log(JSON.stringify({ type: typeof p, ends: p.endsWith('data.json'), value: p }));\n",
    );
    const proc = Bun.spawnSync([process.execPath, entry], { cwd: root, windowsHide: true });
    expect(proc.exitCode).toBe(0);
    const parsed = JSON.parse(proc.stdout.toString().trim()) as { type: string; ends: boolean };
    expect(parsed.type).toBe('string');
    expect(parsed.ends).toBe(true);
  });

  test('with { type: "file" } forces file loader in Bun.build with publicPath prefix', async () => {
    const entry = join(root, 'bundle-entry.ts');
    writeFileSync(join(root, 'config.txt'), 'plain text content');
    writeFileSync(
      entry,
      "import p from './config.txt' with { type: 'file' };\nexport const path = p;\n",
    );
    const outdir = join(root, 'out');
    const res = await Bun.build({
      entrypoints: [entry],
      target: 'bun',
      outdir,
      publicPath: 'https://cdn.example.com/files/',
      naming: { asset: 'media/[name]-[hash].[ext]' },
    });
    expect(res.success).toBe(true);
    const assets = res.outputs.filter((o) => o.kind === 'asset');
    expect(assets).toHaveLength(1);
    expect(assets[0]?.path.replace(/\\/g, '/')).toMatch(/\/media\/config-[a-z0-9]+\.txt$/i);
    const wrapper = res.outputs.find((o) => o.kind === 'entry-point')!;
    const js = await wrapper.text();
    expect(js).toContain('https://cdn.example.com/files/media/config-');
    expect(js).toContain('.txt');
    expect(js).not.toContain('plain text content'); // not inlined as text loader
  });

  test('ambient declaration file gives extension-based imports a string default under bun check', () => {
    const dir = join(root, 'tscheck');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'logo.svg'), '<svg/>');
    const dtsPath = resolve(import.meta.dirname, '..', 'types', 'assets.d.ts');
    writeFileSync(
      join(dir, 'entry.ts'),
      `/// <reference path=${JSON.stringify(dtsPath.replace(/\\/g, '/'))} />\nimport svg from './logo.svg';\nconst s: string = svg;\nconsole.log(s);\n`,
    );
    const proc = Bun.spawnSync([process.execPath, 'check', join(dir, 'entry.ts')], {
      cwd: resolve(import.meta.dirname, '..', '..'),
      windowsHide: true,
    });
    expect(proc.exitCode).toBe(0);
  });
  test('default unknown extension returns an absolute runtime path and is copied by Bun.build', async () => {
    const runtimeDir = join(root, 'runtime-default');
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(join(runtimeDir, 'logo.svg'), '<svg/>');
    writeFileSync(
      join(runtimeDir, 'entry.ts'),
      "import logo from './logo.svg';\nconsole.log(logo);\n",
    );
    const runtime = Bun.spawnSync([process.execPath, join(runtimeDir, 'entry.ts')], {
      cwd: runtimeDir,
      windowsHide: true,
    });
    expect(runtime.exitCode).toBe(0);
    const runtimePath = runtime.stdout.toString().trim();
    expect(isAbsolute(runtimePath)).toBe(true);
    expect(runtimePath.endsWith('logo.svg')).toBe(true);
    expect(await Bun.file(runtimePath).exists()).toBe(true);

    const bundleDir = join(root, 'bundle-default');
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(join(bundleDir, 'logo.svg'), '<svg/>');
    writeFileSync(
      join(bundleDir, 'entry.ts'),
      "import logo from './logo.svg';\nexport const logoPath = logo;\n",
    );
    const res = await Bun.build({
      entrypoints: [join(bundleDir, 'entry.ts')],
      target: 'bun',
      outdir: join(bundleDir, 'out'),
    });
    expect(res.success).toBe(true);
    const assets = res.outputs.filter((o) => o.kind === 'asset');
    expect(assets).toHaveLength(1);
    const entry = res.outputs.find((o) => o.kind === 'entry-point')!;
    const js = await entry.text();
    expect(js).toContain('.svg');
    expect(js).not.toContain('<svg/>');
  });

});
