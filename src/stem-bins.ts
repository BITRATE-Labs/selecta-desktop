import { keepSwings, swingsOf } from "./wave-envelope.ts";

type Bands = Uint8Array;

// The engine blends adjacent Studio regions for 100 ms on each side.
// Peak bins need not divide a six-second region evenly.
export function localDetail(
  first: number,
  end: number,
  frames: number,
  from?: number,
  until?: number,
) {
  if (
    from == null ||
    until == null ||
    first >= until * frames ||
    end <= from * frames
  )
    return null;
  const edge = frames / 60;
  return {
    from: Math.max(from, Math.floor((first - edge) / frames)),
    until: Math.min(until, Math.ceil((end + edge) / frames)),
  };
}

export type RegionUpdate = { offset: number; bytes: Bands; swings?: Bands };
export type PartLayer = { key: string; peaks: Bands; bins: Bands };

// The engine sends four bytes per bin, and then two swings per bin.
export const regionUpdate = (offset: number, packed: Bands, count: number) =>
  packed.length === 6 * count
    ? {
        offset,
        bytes: packed.subarray(0, 4 * count),
        swings: packed.subarray(4 * count),
      }
    : undefined;

// Published buffers can still be in use by the local painter. Copy only
// once per batch, and keep the same buffer for unchanged cache hits.
export function mergeRegions(
  previous: PartLayer | undefined,
  peaks: Bands,
  key: string,
  updates: RegionUpdate[],
): PartLayer {
  const prior =
    previous?.key === key && previous.peaks === peaks ? previous : undefined;
  // Only a track with swings of its own gets them for its stems, so both
  // layers always share one look. A stem still being measured is silent.
  const whole = swingsOf(peaks);
  let bins = prior?.bins,
    swings = bins && swingsOf(bins);
  if (!bins) {
    bins = new Uint8Array(peaks.length * 2);
    bins.set(peaks);
    if (whole) {
      swings = new Uint8Array(whole.length * 2).fill(128);
      swings.set(whole);
    }
  }
  for (const { offset, bytes, swings: part } of updates) {
    const start = peaks.length + 4 * offset;
    if (prior && bins === prior.bins) {
      if (bytes.every((byte, i) => byte === prior.bins[start + i])) continue;
      bins = bins.slice();
      swings = swings?.slice();
    }
    bins.set(bytes, start);
    if (part) swings?.set(part, start / 2);
  }
  if (bins !== prior?.bins) keepSwings(bins, swings);
  return prior && bins === prior.bins ? prior : { key, peaks, bins };
}
