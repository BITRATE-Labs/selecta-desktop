import type { Bands } from "./wave-painter";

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

export type RegionUpdate = { offset: number; bytes: Bands };
export type PartLayer = { key: string; peaks: Bands; bins: Bands };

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
  let bins = prior?.bins;
  if (!bins) {
    bins = new Uint8Array(peaks.length * 2);
    bins.set(peaks);
  }
  for (const { offset, bytes } of updates) {
    const start = peaks.length + 4 * offset;
    if (prior && bins === prior.bins) {
      if (bytes.every((byte, i) => byte === prior.bins[start + i])) continue;
      bins = bins.slice();
    }
    bins.set(bytes, start);
  }
  return prior && bins === prior.bins ? prior : { key, peaks, bins };
}
