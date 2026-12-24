import { describe, expect, test } from 'bun:test';
import { closeSync, ftruncateSync, openSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('Bun v1.5.0 API behavioral contracts', () => {
  test('Bun.$ export A preserves current value and reflects reassignment', async () => {
    const out = await Bun.$`A=hello; export A; echo $A; A=world; echo $A`.text();
    expect(out.trim().split(/\r?\n/)).toEqual(['hello', 'world']);
  });

  test('Bun.$ redirecting from an already-read Response rejects with ERR_BODY_ALREADY_USED', async () => {
    const res = new Response('consumed');
    expect(await res.text()).toBe('consumed');
    let errCode = '';
    try {
      await Bun.$`cat < ${res}`.text();
    } catch (err) {
      errCode = String((err as { code?: string })?.code ?? (err as Error)?.message ?? '');
    }
    expect(errCode).toContain('ERR_BODY_ALREADY_USED');
  });

  test('Bun.Cookie does not double percent-encode parsed values', () => {
    const parsed = Bun.Cookie.parse('a=b%20c');
    expect(parsed.toString().startsWith('a=b%20c')).toBe(true);
    expect(parsed.toString()).not.toContain('b%2520c');
  });

  test('Bun.file() missing file text() and bytes() reject asynchronously', async () => {
    const missing = Bun.file(join(tmpdir(), `bun15-missing-${crypto.randomUUID()}.txt`));
    const pText = missing.text();
    const pBytes = missing.bytes();
    expect(pText).toBeInstanceOf(Promise);
    expect(pBytes).toBeInstanceOf(Promise);
    await Promise.all([expect(pText).rejects.toThrow(), expect(pBytes).rejects.toThrow()]);
  });

  test('Bun.Archive.write(*.zip) writes ZIP magic and rejects trailing-slash file entries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun15-archive-'));
    try {
      const zipPath = join(dir, 'a.zip');
      await Bun.Archive.write(zipPath, { 'hello.txt': 'bun15' });
      const bytes = await Bun.file(zipPath).bytes();
      expect(bytes[0]).toBe(0x50); // P
      expect(bytes[1]).toBe(0x4b); // K
      expect(() => new Bun.Archive({ 'dir/': 'contents' })).toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('Bun.gunzipSync() decompresses concatenated multi-member gzip streams', () => {
    const part1 = Bun.gzipSync(new TextEncoder().encode('hello-'));
    const part2 = Bun.gzipSync(new TextEncoder().encode('bun15'));
    const combined = new Uint8Array(part1.byteLength + part2.byteLength);
    combined.set(part1, 0);
    combined.set(part2, part1.byteLength);
    const decoded = new TextDecoder().decode(Bun.gunzipSync(combined));
    expect(decoded).toBe('hello-bun15');
  });

  test('Bun.password.hash() and verify() reject non-string/non-buffer input', () => {
    expect(() => Bun.password.hash(12345 as unknown as string)).toThrow();
    expect(() => Bun.password.verify(12345 as unknown as string, 'hash')).toThrow();
  });

  test('Bun.CryptoHasher update("utf-16le") matches "utf16le" (not UTF-8)', () => {
    const hDash = new Bun.CryptoHasher('sha256').update('audit', 'utf-16le').digest('hex');
    const hPlain = new Bun.CryptoHasher('sha256').update('audit', 'utf16le').digest('hex');
    const hUtf8 = new Bun.CryptoHasher('sha256').update('audit', 'utf8').digest('hex');
    expect(hDash).toBe(hPlain);
    expect(hDash).not.toBe(hUtf8);
  });

  test('Bun.color() returns null for currentColor, system colors, and light-dark() in hex/rgb formats', () => {
    expect(Bun.color('currentColor', 'hex')).toBeNull();
    expect(Bun.color('CanvasText', 'hex')).toBeNull();
    expect(Bun.color('ButtonFace', 'rgb')).toBeNull();
    expect(Bun.color('light-dark(white, black)', 'hex')).toBeNull();
    expect(Bun.color('light-dark(white, black)', 'rgb')).toBeNull();
    expect(Bun.color('#f00', 'hex')).toBe('#ff0000');
  });

  test('Bun.write(path, "") empties a file while Bun.write(fd, "") does not truncate', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun15-write-'));
    try {
      const p = join(dir, 'empty.txt');
      await Bun.write(p, 'non-empty');
      await Bun.write(p, '');
      expect(await Bun.file(p).text()).toBe('');

      const pFd = join(dir, 'fd.txt');
      await Bun.write(pFd, 'keep-me');
      const fd = openSync(pFd, 'r+');
      try {
        await Bun.write(fd as unknown as Parameters<typeof Bun.write>[0], '');
        expect(await Bun.file(pFd).text()).toBe('keep-me');
        ftruncateSync(fd, 0);
        expect(await Bun.file(pFd).text()).toBe('');
      } finally {
        closeSync(fd);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('Bun.S3Client rejects hostless endpoint instead of falling back to AWS', () => {
    let errCode = '';
    try {
      const client = new Bun.S3Client({
        endpoint: 'http://',
        accessKeyId: 'test',
        secretAccessKey: 'test',
        bucket: 'test',
      });
      client.file('probe.txt');
    } catch (err) {
      errCode = String((err as { code?: string })?.code ?? (err as Error)?.message ?? '');
    }
    expect(
      ['ERR_S3_INVALID_ENDPOINT', 'ERR_INVALID_ARG_TYPE'].some((c) => errCode.includes(c)),
    ).toBe(true);
  });

  test('Bun.Archive compress option is honored by Bun.write and extract supports { mtime: false }', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun15-tar-'));
    try {
      const tgzPath = join(dir, 'bundle.tar.gz');
      const archive = new Bun.Archive({ 'note.txt': 'hello' }, { compress: 'gzip' });
      await Bun.write(tgzPath, archive);
      const bytes = await Bun.file(tgzPath).bytes();
      expect(bytes[0]).toBe(0x1f); // gzip magic
      expect(bytes[1]).toBe(0x8b);

      const outDir = join(dir, 'out');
      const before = Date.now() - 5_000;
      await new Bun.Archive(bytes).extract(outDir, { mtime: false });
      const st = statSync(join(outDir, 'note.txt'));
      expect(st.mtimeMs).toBeGreaterThanOrEqual(before);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('Bun.XML.stringify() throws when indent contains non-whitespace', () => {
    const xmlApi = (
      Bun as unknown as {
        XML?: { stringify: (v: unknown, replacer?: null, space?: string | number) => string };
      }
    ).XML;
    if (!xmlApi) return;
    expect(() => xmlApi.stringify({ root: 'ok' }, null, '--')).toThrow();
    expect(xmlApi.stringify({ root: 'ok' }, null, '  ')).toContain('<root>');
  });

  test('freezing or sealing process.env throws on Bun v1.5', () => {
    // A failed freeze can still leave Bun's shared process.env non-extensible
    // and break every later test that sets an env var. Probe in isolated
    // subprocesses so the behavioral contract is checked without side effects.
    for (const operation of ['freeze', 'seal'] as const) {
      const probe = Bun.spawnSync(
        [
          process.execPath,
          '-e',
          `try { Object.${operation}(process.env); process.exit(2); } catch { process.exit(0); }`,
        ],
        { stdout: 'ignore', stderr: 'ignore', windowsHide: true },
      );
      expect(probe.exitCode).toBe(0);
    }
  });

  test('tests do not freeze or seal the shared process.env in-process', async () => {
    const offenders: string[] = [];
    for await (const file of new Bun.Glob('**/*.test.ts').scan({
      cwd: process.cwd(),
      onlyFiles: true,
    })) {
      if (file.includes('node_modules') || file.startsWith('dist/')) continue;
      const source = await Bun.file(join(process.cwd(), file)).text();
      if (/Object\.(?:freeze|seal)\(process\.env\)/u.test(source)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

describe('Bun v1.5.0 bun fmt behavioral contracts', () => {
  function runBunFmtStdin(code: string, filepath: string, extraArgs: readonly string[] = []) {
    const proc = Bun.spawnSync(
      [process.execPath, 'fmt', '--no-script', '--stdin-filepath', filepath, ...extraArgs],
      {
        stdin: new TextEncoder().encode(code),
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      },
    );
    return {
      exitCode: proc.exitCode,
      stdout: new TextDecoder().decode(proc.stdout),
      stderr: new TextDecoder().decode(proc.stderr),
    };
  }

  test('#50734 preserves precedence for x || a + b as number * c', () => {
    const res = runBunFmtStdin(
      'const v = x || a + b as number * c;\nconst w = x || a + (b as number) * c;\n',
      'precedence.ts',
    );
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('const v = x || ((a + b) as number) * c;');
    expect(res.stdout).toContain('const w = x || a + (b as number) * c;');
  });

  test('#50466 keeps multi-line // license/file headers intact under --sort-imports', () => {
    const input = [
      '// Copyright 2026 Securereview',
      '// Licensed under MIT',
      '',
      "import { z } from './z.ts';",
      "import { a } from './a.ts';",
      'export const sum = a + z;',
      '',
    ].join('\n');
    const res = runBunFmtStdin(input, 'header.ts', ['--sort-imports']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.startsWith('// Copyright 2026 Securereview\n// Licensed under MIT\n\n')).toBe(
      true,
    );
    expect(res.stdout.indexOf("from './a.ts'")).toBeLessThan(res.stdout.indexOf("from './z.ts'"));
  });

  test('#50753 avoids extra carriage return on multi-line CSS declarations with CRLF', () => {
    const css =
      '.card {\r\n  background:\r\n    linear-gradient(red, blue),\r\n    linear-gradient(green, yellow);\r\n}\r\n';
    const res = runBunFmtStdin(css, 'card.css', ['--end-of-line=crlf']);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).not.toContain('\r\r');
    expect(res.stdout).toContain('\r\n');
  });

  test('#50946 fails safely on unclosed ( in @media instead of truncating the stylesheet', () => {
    const broken = '@media (max-width: 600px {\n  .a { color: red; }\n}\n.b { color: blue; }\n';
    const res = runBunFmtStdin(broken, 'broken.css');
    expect(res.exitCode).not.toBe(0);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain('Unclosed bracket');
  });
});
