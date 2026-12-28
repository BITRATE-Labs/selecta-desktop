import { readWave, replayOutline } from "./wave-envelope.ts";

type View = {
  show: (bins: Uint8Array) => void;
  fail: (error: unknown) => void;
};
type Track = {
  views: Set<View>;
  delay: number;
  bins?: Uint8Array;
  timer?: ReturnType<typeof setTimeout>;
};

function present(view: View, bins: Uint8Array) {
  try {
    view.show(bins);
  } catch (error) {
    view.fail(error);
  }
}

const firstCheck = 150;
export function waveCache(
  load: (id: string) => Promise<ArrayBuffer>,
  complete: (id: string, bins: Uint8Array) => void,
) {
  const saved = new Map<string, Uint8Array>();
  const pending = new Map<string, Promise<ReturnType<typeof readWave>>>();
  const visible = new Map<string, Track>();

  function read(id: string, prior?: Uint8Array) {
    const bins = saved.get(id);
    if (bins) return Promise.resolve({ bins, arriving: false });
    const current = pending.get(id);
    if (current) return current;
    const request = load(id)
      .then((raw) => {
        const wave = readWave(raw, prior);
        // The next deck may have the original file behind a replay outline.
        if (!wave.arriving && !replayOutline(wave.bins)) {
          if (saved.size >= 10) saved.delete(saved.keys().next().value!);
          saved.set(id, wave.bins);
          complete(id, wave.bins);
        }
        return wave;
      })
      .finally(() => pending.delete(id));
    pending.set(id, request);
    return request;
  }
  async function binsFor(id: string) {
    return visible.get(id)?.bins ?? (await read(id)).bins;
  }

  async function refresh(id: string, track: Track) {
    try {
      const wave = await read(id, track.bins);
      if (track.bins !== wave.bins) {
        track.bins = wave.bins;
        for (const view of track.views) present(view, wave.bins);
      }
      if (!wave.arriving) return;
    } catch (error) {
      // A deck can beat its first room message. Retry once before reporting.
      // If we already have an outline, keep it through transfer interruptions.
      if (!track.bins && track.delay !== firstCheck) {
        if (visible.get(id) !== track) return;
        visible.delete(id);
        for (const view of track.views) view.fail(error);
        return;
      }
    }
    if (!track.views.size) return;
    // Look for the first measured pages promptly, then settle to one read a
    // second even if a long transfer never stops making progress.
    track.timer = setTimeout(() => void refresh(id, track), track.delay);
    track.delay = Math.min(1000, track.delay * 2);
  }

  function watchBins(id: string, show: View["show"], fail: View["fail"]) {
    const view = { show, fail };
    const track: Track = visible.get(id) ?? {
      views: new Set<View>(),
      delay: firstCheck,
    };
    track.views.add(view);
    if (!visible.has(id)) {
      visible.set(id, track);
      void refresh(id, track);
    } else if (track.bins) {
      // A subscriber may still be constructing the object that owns its stop
      // handle. Keep cached results asynchronous just like a fresh read.
      const bins = track.bins;
      queueMicrotask(() => {
        if (track.views.has(view) && track.bins === bins) present(view, bins);
      });
    }
    return () => {
      track.views.delete(view);
      if (!track.views.size && visible.get(id) === track) {
        clearTimeout(track.timer);
        visible.delete(id);
      }
    };
  }
  return { binsFor, watchBins };
}
