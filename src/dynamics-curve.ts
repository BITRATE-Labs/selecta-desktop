import type { Levels, MasterBus } from "./desk-snapshot.ts";

// Auto gain precedes the split. The final limiter acts on the recombined
// signal. Neither is included in a band's compressor or limiter meters.
export function masterAdjustment(
  output: MasterBus | undefined,
  levels: Levels,
) {
  const bypass = output?.limiter === false;
  const active = !bypass && output?.rider;
  const rider = active ? (levels.rider ?? 0) : 0;
  const lift = Math.max(0, -rider);
  // The band peak and current slow lift may come from different instants.
  const available = active ? Math.max(0, (output.rider_max ?? 12) - lift) : 12;
  const cut = bypass ? 0 : Math.max(0, rider) + (levels.limiting ?? 0);
  return { bypass, lift, available, cut };
}

export function masterDynamics(output: MasterBus | undefined, levels: Levels) {
  if (!output || output.legacy) return;
  const { lift, available, cut } = masterAdjustment(output, levels);
  const combined = (boost = 0, compression = 0, limiting = 0) => [
    lift + Math.min(available, boost),
    compression,
    limiting + cut,
  ];
  if (output.multiband) {
    if (!lift && !cut && !output.rider) return levels.bands;
    return [0, 1, 2].map((i) => {
      const band = levels.bands?.[i];
      return combined(band?.[0], band?.[1], band?.[2]);
    });
  }
  if (!output.upward && !output.compressor && !output.limiter && !output.rider)
    return;
  const full = combined(levels.boost, levels.compression);
  return [full, full, full];
}

// Blend the three strip readings over one octave around each crossover.
export function bandChange(bands: number[][], bin: number) {
  const hz = 20 * 2 ** ((bin + 0.5) / 3);
  const edge = hz < 700 ? 0 : 1;
  const t = Math.max(0, Math.min(1, Math.log2(hz / (edge ? 2500 : 180)) + 0.5));
  const mix = t * t * (3 - 2 * t);
  const db = (n: number) =>
    (bands[edge]?.[n] ?? 0) * (1 - mix) + (bands[edge + 1]?.[n] ?? 0) * mix;
  return [db(0), db(1) + db(2)] as const;
}
