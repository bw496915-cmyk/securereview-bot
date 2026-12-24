/**
 * Ambient module declarations for Bun's `file` loader on media/font imports.
 * Per Bun docs (https://bun.com/docs/runtime/file-types#file): without these, TypeScript reports
 * `Cannot find module './logo.svg'` (TS2307) under our tsconfig `"types": ["bun"]`.
 *
 * Alternative that needs no ambient declaration: explicit loader import attributes —
 * `import logoPath from './logo.png' with { type: 'file' }` — which `bun check` types as `string`
 * and which also overrides loaders like `.json` or `.txt` to return the asset path/URL.
 * `import fontBytes from './font.woff2' with { type: 'bytes' }` is typed by Bun as
 * `Uint8Array` directly (no ambient declaration needed) and embeds the asset in
 * single-file `bun build --compile` binaries without a separate `--asset` flag.
 * Values below are bundler-resolved path/URL strings (at runtime `bun run` resolves to the absolute file path).
 */

declare module '*.svg' {
  const content: string;
  export default content;
}
declare module '*.png' {
  const content: string;
  export default content;
}
declare module '*.webp' {
  const content: string;
  export default content;
}
declare module '*.jpg' {
  const content: string;
  export default content;
}
declare module '*.jpeg' {
  const content: string;
  export default content;
}
declare module '*.gif' {
  const content: string;
  export default content;
}
declare module '*.ico' {
  const content: string;
  export default content;
}
declare module '*.woff' {
  const content: string;
  export default content;
}
declare module '*.woff2' {
  const content: string;
  export default content;
}
declare module '*.ttf' {
  const content: string;
  export default content;
}
declare module '*.otf' {
  const content: string;
  export default content;
}
