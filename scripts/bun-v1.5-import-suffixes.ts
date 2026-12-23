/**
 * Bun v1.5 runtime import-suffix showcase:
 *   ?inline  -> base64 data URL
 *   ?init    -> async WebAssembly instantiation
 *   ?worker  -> Worker constructor
 *   .module.css -> locally scoped CSS module classes
 *
 * Run with: bun run showcase:bun15-imports
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderDomainBadgeImage } from '../src/audit/domain-art.ts';

const ADD_WASM = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0,
  1, 7, 1, 0x60, 2, 0x7f, 0x7f, 1, 0x7f,
  3, 2, 1, 0,
  7, 7, 1, 3, 97, 100, 100, 0, 0,
  10, 9, 1, 7, 0, 0x20, 0, 0x20, 1, 0x6a, 0x0b,
]);

export interface ImportSuffixShowcaseResult {
  inline: { prefix: string; byteMatch: boolean; byteLength: number };
  wasmInit: { addResult: number };
  worker: { roundTrip: number; constructorType: string };
  cssModules: { key: string; className: string; scoped: boolean };
}

export async function runImportSuffixShowcase(): Promise<ImportSuffixShowcaseResult> {
  const dir = await mkdtemp(join(tmpdir(), 'bun-v15-import-suffixes-'));
  try {
    // 1. ?inline on a real PNG
    const badge = await renderDomainBadgeImage('gslive', { format: 'png', size: 32 });
    if (!badge) throw new Error('Could not render PNG badge fixture');
    const logoPath = join(dir, 'logo.png');
    await writeFile(logoPath, badge.bytes);
    const logoModule = (await import(
      pathToFileURL(logoPath).href + '?inline'
    )) as unknown as { default: string };
    const logo = logoModule.default;
    const prefix = 'data:image/png;base64,';
    const decoded = Buffer.from(logo.slice(prefix.length), 'base64');
    const byteMatch = Buffer.compare(decoded, Buffer.from(badge.bytes)) === 0;

    // 2. ?init on a real WebAssembly module exporting add(i32, i32) -> i32
    const wasmPath = join(dir, 'add.wasm');
    await writeFile(wasmPath, ADD_WASM);
    const wasmModule = (await import(
      pathToFileURL(wasmPath).href + '?init'
    )) as unknown as { default: () => Promise<WebAssembly.Instance> };
    const init = wasmModule.default;
    const instance = await init();
    const add = instance.exports.add as (a: number, b: number) => number;
    const addResult = add(2, 3);

    // 3. ?worker returns a Worker constructor
    const workerPath = join(dir, 'resize.ts');
    await writeFile(
      workerPath,
      [
        'self.onmessage = (event: MessageEvent) => {',
        '  self.postMessage(Number(event.data) + 1);',
        '};',
      ].join('\n'),
    );
    const workerModule = (await import(
      pathToFileURL(workerPath).href + '?worker'
    )) as unknown as { default: new () => Worker };
    const Resize = workerModule.default;
    const worker = new Resize();
    const roundTrip = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Worker round-trip timed out')), 3000);
      worker.onmessage = (event: MessageEvent) => {
        clearTimeout(timer);
        resolve(Number(event.data));
      };
      worker.onerror = (event: ErrorEvent) => {
        clearTimeout(timer);
        reject(new Error(event.message || 'Worker failed'));
      };
      worker.postMessage(41);
    });
    worker.terminate();

    // 4. CSS modules scope class names
    const cssPath = join(dir, 'button.module.css');
    await writeFile(cssPath, '.button { color: red; }');
    const styleModule = (await import(
      pathToFileURL(cssPath).href
    )) as unknown as { default: Record<string, string> };
    const styles = styleModule.default;
    const className = styles.button ?? '';

    return {
      inline: { prefix, byteMatch, byteLength: decoded.byteLength },
      wasmInit: { addResult },
      worker: { roundTrip, constructorType: typeof Resize },
      cssModules: {
        key: 'button',
        className,
        scoped: className !== 'button' && /^button_[A-Za-z0-9_-]+$/.test(className),
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function printImportSuffixShowcase(result: ImportSuffixShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' Import Suffix Showcase ===\n');
  console.log('?inline :', result.inline);
  console.log('?init   :', result.wasmInit);
  console.log('?worker :', result.worker);
  console.log('CSS mod :', result.cssModules);
}

if (import.meta.main) {
  printImportSuffixShowcase(await runImportSuffixShowcase());
}
