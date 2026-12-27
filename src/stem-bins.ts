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

function startLayer(peaks: Bands, same?: PartLayer) {
  // Only a track with swings of its own gets them for its stems, so both
  // layers always share one look. A stem still being measured is silent.
  const whole = swingsOf(peaks);
  let swings: Bands | undefined;
  const bins = new Uint8Array(peaks.length * 2);
  bins.set(peaks);
  if (whole) {
    swings = new Uint8Array(whole.length * 2).fill(128);
    swings.set(whole);
  }
  // More of a room track arrived. Its stems stay while they are read again.
  if (same) {
    bins.set(same.bins.subarray(peaks.length), peaks.length);
    const old = swingsOf(same.bins);
    if (old) swings?.set(old.subarray(old.length / 2), old.length / 2);
  }
  return { bins, swings };
}

// Published buffers can still be in use by the local painter. Copy only
// once per batch, and keep the same buffer for unchanged cache hits.
export function mergeRegions(
  previous: PartLayer | undefined,
  peaks: Bands,
  key: string,
  updates: RegionUpdate[],
): PartLayer {
  const same = previous?.key === key ? previous : undefined;
  const prior = same?.peaks === peaks ? same : undefined;
  let { bins, swings } = prior
    ? { bins: prior.bins, swings: swingsOf(prior.bins) }
    : startLayer(peaks, same);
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
  if (prior && bins === prior.bins) return prior;
  keepSwings(bins, swings);
  return { key, peaks, bins };
}
