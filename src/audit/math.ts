export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

export function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

export function upperTailP(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return clamp(1 - normalCdf(z), 0, 1);
}

export function benjaminiHochberg(pValues: readonly number[]): number[] {
  const n = pValues.length;
  if (n === 0) return [];
  const indexed = pValues
    .map((p, index) => ({ p: Number.isFinite(p) ? clamp(p, 0, 1) : 1, index }))
    .sort((a, b) => a.p - b.p);
  const q = Array.from({ length: n }, () => 1);
  let running = 1;
  for (let i = n - 1; i >= 0; i -= 1) {
    const item = indexed[i];
    if (!item) continue;
    running = Math.min(running, (item.p * n) / (i + 1));
    q[item.index] = clamp(running, 0, 1);
  }
  return q;
}

export function round(value: number, digits = 6): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function safeDivide(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return 0;
  return numerator / denominator;
}

/** Canonical sibling handle stem (strips trailing numeric `_0`, `_1`, `_12` suffixes). */
export function baseStemOf(id: string): string {
  const u = id.trim().toUpperCase();
  const s = u.replace(/_\d+$/, '');
  return s || u;
}
