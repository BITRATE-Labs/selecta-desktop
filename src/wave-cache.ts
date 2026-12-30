import { readWave, replayOutline } from "./wave-envelope.ts";

type View = {
  show: (bins: Uint8Array) => void;
  fail: (error: unknown) => void;
};
type Track = {
  views: Set<View>;
  delay: number;
  detailed: boolean;
  reading?: boolean;
  due?: number;
  last?: number;
  bins?: Uint8Array;
  timer?: ReturnType<typeof setTimeout>;
};
type Picture = ReturnType<typeof readWave> & { detailed: boolean };

function present(view: View, bins: Uint8Array) {
  try {
    view.show(bins);
  } catch (error) {
    view.fail(error);
  }
}

const firstCheck = 75;
const activeCheck = 200;
export function waveCache(
  load: (id: string, detailed: boolean) => Promise<ArrayBuffer>,
  complete: (id: string, bins: Uint8Array) => void,
) {
  const saved = new Map<string, Picture>();
  const pending = new Map<string, Promise<Picture>>();
  const visible = new Map<string, Track>();

  function read(id: string, prior?: Uint8Array) {
    const cached = saved.get(id);
    if (cached && (cached.detailed || !visible.get(id)?.detailed))
      return Promise.resolve(cached);
    const current = pending.get(id);
    if (current) return current;
    // The overview and zoom lanes mount together. Let them agree on a single
    // read before asking native code to scan the PCM for a magnified trace.
    const request = Promise.resolve()
      .then(async () => {
        const detailed = !!visible.get(id)?.detailed;
        const raw = await load(id, detailed);
        const wave = { ...readWave(raw, prior), detailed };
        // The next deck may have the original file behind a replay outline.
        if (!wave.arriving && !replayOutline(wave.bins)) {
          if (!cached && saved.size >= 10)
            saved.delete(saved.keys().next().value!);
          saved.set(id, wave);
          if (!cached) complete(id, wave.bins);
        }
        return wave;
      })
      .finally(() => pending.delete(id));
    pending.set(id, request);
    return request;
  }
  function peekBins(id: string) {
    return visible.get(id)?.bins ?? saved.get(id)?.bins;
  }
  async function binsFor(id: string) {
    return peekBins(id) ?? (await read(id)).bins;
  }
  function schedule(id: string, track: Track, delay: number) {
    clearTimeout(track.timer);
    track.due = Date.now() + delay;
    track.timer = setTimeout(() => void refresh(id, track), delay);
  }
  // A room can stall and restart. A progress report shortens a long retry
  // without doing IPC for every packet, or competing with an in-flight read.
  function waveProgress(id: string) {
    const track = visible.get(id);
    if (track?.due == null || track.last == null || track.reading) return;
    const soonest = track.last + activeCheck;
    if (track.due > soonest)
      schedule(id, track, Math.max(0, soonest - Date.now()));
  }

  async function refresh(id: string, track: Track) {
    track.reading = true;
    track.due = undefined;
    const first = !track.bins;
    let changed = false;
    try {
      const wave = await read(id, track.bins);
      if (visible.get(id) !== track) return;
      if (track.bins !== wave.bins) {
        changed = true;
        track.bins = wave.bins;
        for (const view of track.views) present(view, wave.bins);
      }
      if (!wave.arriving) {
        // A zoom lane may have appeared during an already-started read.
        if (!wave.detailed && track.detailed && track.views.size)
          schedule(id, track, 0);
        return;
      }
    } catch (error) {
      // A deck can beat its first room message. Retry once before reporting.
      // If we already have an outline, keep it through transfer interruptions.
      if (!track.bins && track.delay !== firstCheck) {
        if (visible.get(id) !== track) return;
        visible.delete(id);
        for (const view of track.views) view.fail(error);
        return;
      }
      if (saved.has(id)) return;
    } finally {
      track.reading = false;
      track.last = Date.now();
    }
    if (!track.views.size) return;
    const delay = changed && !first ? activeCheck : track.delay;
    schedule(id, track, delay);
    track.delay = Math.min(1000, delay * 2);
  }

  function watchBins(
    id: string,
    show: View["show"],
    fail: View["fail"],
    detailed = false,
  ) {
    const view = { show, fail };
    const track: Track = visible.get(id) ?? {
      views: new Set<View>(),
      delay: firstCheck,
      detailed: false,
    };
    track.views.add(view);
    const upgrade = detailed && !track.detailed;
    track.detailed ||= detailed;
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
      if (
        upgrade &&
        !track.reading &&
        track.due == null &&
        !saved.get(id)?.detailed
      )
        void refresh(id, track);
    }
    return () => {
      track.views.delete(view);
      if (!track.views.size && visible.get(id) === track) {
        clearTimeout(track.timer);
        visible.delete(id);
      }
    };
  }
  return { binsFor, peekBins, watchBins, waveProgress };
}
