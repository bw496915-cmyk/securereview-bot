import { parseJsonlBytes, readJsonl, writeJsonl } from '../src/core/jsonl.ts';

/**
 * Pure Bun-native JSONL CLI:
 *  - convert: JSON array file -> .jsonl via streaming writeJsonl (+ SHA-256 receipt + optional read-back verify)
 *    bun scripts/jsonl-convert.ts convert --input rows.json --output rows.jsonl [--verify]
 *  - pack: .jsonl file -> native Bun.Archive .zip (with embedded manifest.json of SHA-256 + row count)
 *    bun scripts/jsonl-convert.ts pack --input rows.jsonl --zip rows.zip
 */

export async function runJsonlCli(argv: readonly string[]): Promise<number> {
  const mode = argv[0];
  const opt = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  try {
    if (mode === 'convert') {
      const input = opt('--input');
      const output = opt('--output');
      if (!input || !output) {
        console.error(
          'Usage: jsonl-convert.ts convert --input <array.json> --output <out.jsonl> [--verify]',
        );
        return 2;
      }
      if (!(await Bun.file(input).exists())) throw new Error(`Input JSON not found: ${input}`);
      const parsed = (await Bun.file(input).json()) as unknown;
      if (!Array.isArray(parsed)) throw new Error(`Input JSON must be an array of rows (${input})`);
      const receipt = await writeJsonl(output, parsed);
      let verified = false;
      if (argv.includes('--verify')) {
        let n = 0;
        for await (const _row of readJsonl(output)) n++;
        if (n !== receipt.count) throw new Error(`Verify count mismatch: ${n} vs ${receipt.count}`);
        verified = true;
      }
      console.log(JSON.stringify({ output, ...receipt, verified }, null, 2));
      return 0;
    }
    if (mode === 'pack') {
      const input = opt('--input');
      const zipOut = opt('--zip');
      if (!input || !zipOut) {
        console.error('Usage: jsonl-convert.ts pack --input <rows.jsonl> --zip <out.zip>');
        return 2;
      }
      if (!(await Bun.file(input).exists())) throw new Error(`Input JSONL not found: ${input}`);
      const jsonlBytes = new Uint8Array(await Bun.file(input).bytes());
      const count = parseJsonlBytes(jsonlBytes, { strictUtf8: true }).length;
      const sha256 = new Bun.CryptoHasher('sha256').update(jsonlBytes).digest('hex');
      const baseName = input.split(/[\\/]/).pop() ?? 'rows.jsonl';
      const manifest =
        JSON.stringify(
          { entry: baseName, format: 'jsonl', count, bytes: jsonlBytes.byteLength, sha256 },
          null,
          2,
        ) + '\n';
      const archive = new Bun.Archive(
        { [baseName]: jsonlBytes, 'manifest.json': manifest },
        { format: 'zip' },
      );
      const written = await Bun.write(zipOut, archive);
      console.log(
        JSON.stringify({ zip: zipOut, entry: baseName, count, sha256, zipBytes: written }, null, 2),
      );
      return 0;
    }
    console.error('Usage: jsonl-convert.ts <convert|pack> [options]');
    return 2;
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'jsonl-convert failed');
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await runJsonlCli(process.argv.slice(2)));
}
