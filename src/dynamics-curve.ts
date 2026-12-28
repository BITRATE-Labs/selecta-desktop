import type { Levels, MasterBus } from "./desk-snapshot.ts";

// In Full mix the same gain change applies across the spectrum.
export function masterDynamics(output: MasterBus | undefined, levels: Levels) {
  if (!output || output.legacy) return;
  if (output.multiband) return levels.bands;
  if (!output.upward && !output.compressor && !output.limiter) return;
  const full = [
    levels.boost ?? 0,
    levels.compression ?? 0,
    levels.limiting ?? 0,
  ];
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
