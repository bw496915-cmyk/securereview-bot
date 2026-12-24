const MAX_SAFE_NANOSECONDS = Number.MAX_SAFE_INTEGER;

export interface MonotonicTimerStart {
  readonly bunNs: number;
  readonly hrtimeNs: bigint;
}

/**
 * Starts a high-resolution monotonic timer using Bun.nanoseconds() (nanoseconds since the
 * current Bun process started). Also snapshots process.hrtime.bigint() so elapsed time stays
 * exact after Bun.nanoseconds() passes Number.MAX_SAFE_INTEGER (~14.8 weeks of process uptime).
 */
export function startMonotonicTimer(
  readBunNs: () => number = () => Bun.nanoseconds(),
  readHrtimeNs: () => bigint = () => process.hrtime.bigint(),
): MonotonicTimerStart {
  const hrtimeNs = readHrtimeNs();
  const bunNs = readBunNs();
  return { bunNs, hrtimeNs };
}

export function elapsedNsSince(
  start: MonotonicTimerStart,
  readBunNs: () => number = () => Bun.nanoseconds(),
  readHrtimeNs: () => bigint = () => process.hrtime.bigint(),
): number {
  const bunEnd = readBunNs();
  if (
    Number.isSafeInteger(start.bunNs) &&
    Number.isSafeInteger(bunEnd) &&
    start.bunNs <= MAX_SAFE_NANOSECONDS &&
    bunEnd <= MAX_SAFE_NANOSECONDS &&
    bunEnd >= start.bunNs
  ) {
    return bunEnd - start.bunNs;
  }
  // Past the 2^53-1 ns exact-integer window, Bun.nanoseconds() loses precision.
  return Number(readHrtimeNs() - start.hrtimeNs);
}

export function elapsedMsSince(
  start: MonotonicTimerStart,
  readBunNs: () => number = () => Bun.nanoseconds(),
  readHrtimeNs: () => bigint = () => process.hrtime.bigint(),
): number {
  return elapsedNsSince(start, readBunNs, readHrtimeNs) / 1e6;
}
