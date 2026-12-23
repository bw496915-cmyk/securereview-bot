const g = globalThis as typeof globalThis & { __STATIC_GLOB_EVAL_COUNT__?: number };
g.__STATIC_GLOB_EVAL_COUNT__ = (g.__STATIC_GLOB_EVAL_COUNT__ ?? 0) + 1;
export const SIDE_FX_FIXTURE_MARKER = 'side-fx-probe';
