// State shared by every scene on one Stage page, including both sides of a fade.
import type { DeckView } from "./stage-draw";
import { lastTrack } from "./stage-last-track";
import { deckLanes } from "./stage-lanes";
import type { Zone } from "./stage-layout";
import type { Show } from "./stage-live";
import { fakeBins, fakeCover } from "./stage-demo";
import type { OnScreen } from "./shader/stage";
import { displayKey } from "./music";
import { now, position, type Anchor } from "./transport-view";
import { readWave } from "./wave-envelope";
import type { Sound } from "./shader/signals";
import type { Direction } from "./shader/director";
import { coverTint } from "./shader/tint";

type Deck = {
  id: string;
  rev: number;
  pos: number;
  speed: number;
  remaining: number;
  loop_in: number;
  loop_out: number;
  starts: number;
  length: number;
  bpm: number;
  beat: number;
  grid: number;
  lines?: number[];
  drop?: number;
  cue: number;
  key: string;
  shift?: number;
  title: string;
  loaded_by?: string;
  dj?: string;
  artist?: string;
  playing: boolean;
  private: boolean;
  level: number;
  fader?: number;
  assign?: number;
  eq?: number[];
  parts?: number;
  has_grid?: boolean;
};
export type Packet = {
  dmx?: import("./dmx").DmxState;
  roomLayers?: Partial<
    Record<"simple" | "orbit", import("./stream-layout").RoomOverlay>
  >;
  listenerCode?: string;
  listenerJoin?: boolean;
  multipleDjs?: boolean;
  djs?: import("./dj-tile").StageDj[];
  shows?: Partial<Record<"simple" | "orbit", Show | null>>;
  at: number;
  review?: boolean;
  seeks?: number;
  spectrum?: number[];
  sound?: Sound;
  limit_flashing?: boolean;
  /** A blackout is held down. */
  black?: boolean;
  logo?: { src: string | null; on: boolean; size: number; mark?: boolean };
  director?: Direction;
  /** For Selecta's own previews: what the page in OBS shows. */
  leader?: OnScreen;
  master?: number;
  cross?: number;
  camelot?: boolean;
  /** How many decks the DJ has in view. */
  lanes?: number;
  count: number;
  decks: Deck[];
};

function playhead(d: Deck, i: number, t: number, frame?: Anchor) {
  // Project from the anchored head, as the waveform painter does.
  const head = frame?.decks[i];
  return frame && head?.id === d.id
    ? position(head, t - frame.when, d.length, frame.history?.[i])
    : d.pos;
}

type LocalArt = {
  bins?: Uint8Array;
  cover?: CanvasImageSource;
  mayCredit?: () => boolean;
};
type StageWave = { bins?: Uint8Array; next: number; delay: number };
export function stageTracks(
  demo: boolean,
  local?: (id: string) => LocalArt | undefined,
) {
  // --- Per-deck smoothing: attack ~60 ms, release ~350 ms. No strobing.
  const level: number[] = [],
    glow: number[] = [];
  let order: number[] = [];
  const lanes = deckLanes();
  const heard = new Set<string>();
  const observe = lastTrack(local && ((token) => local(token)?.mayCredit));
  let previous: ReturnType<typeof observe>;
  const lastIds: string[] = [];
  let last = now();
  function smooth(values: number[], i: number, target: number, dt: number) {
    const v = values[i] ?? 0;
    const tau = target > v ? 60 : 350;
    values[i] = v + (target - v) * (1 - Math.exp(-dt / tau));
  }
  function rank(p: Packet, t: number) {
    previous = observe(p);
    const dt = Math.max(0, Math.min(200, t - last));
    last = t;
    lanes.step(p.decks, p.master ?? 1, p.cross ?? 0, t, dt);
    p.decks.forEach((d, i) => {
      if (lastIds[i] !== d.id) {
        level[i] = glow[i] = 0;
        lastIds[i] = d.id;
      }
      smooth(level, i, d.level, dt);
      smooth(glow, i, d.playing ? 1 : 0, dt);
      if (d.id && d.playing && (p.master ?? 1) > 0.0001 && d.level > 0.02)
        heard.add(d.id);
    });
    if (heard.size > 256) heard.clear();
    if (order.length !== p.decks.length) order = p.decks.map((_, i) => i);
    // A deck must be clearly louder to take a slot, so zones do not flicker.
    for (let i = 0; i + 1 < order.length; i++)
      if (level[order[i + 1]] > level[order[i]] * 1.3 + 0.01)
        [order[i], order[i + 1]] = [order[i + 1], order[i]];
  }

  // --- Waveforms, covers and images, fetched once per id and kept bounded.
  const waves = new Map<string, StageWave>();
  const covers = new Map<string, CanvasImageSource | null>();
  const images = new Map<string, CanvasImageSource | null>();
  function bounded<T>(map: Map<string, T>, key: string, value: T) {
    if (map.size >= 12) map.delete(map.keys().next().value!);
    map.set(key, value);
  }
  function binsFor(id: string, t: number) {
    let row = waves.get(id);
    if (!row) {
      row = demo
        ? { bins: fakeBins(id), next: Infinity, delay: 0 }
        : { next: t, delay: 100 };
      bounded(waves, id, row);
    }
    // Only a visible deck asks for another picture. A hidden scene or an
    // ejected track never keeps a polling loop alive in OBS.
    if (t >= row.next) {
      row.next = Infinity;
      fetchBins(id, row, t);
    }
    return row.bins;
  }
  function fetchBins(id: string, row: StageWave, t: number) {
    void fetch("wave/" + id)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
      .then((b) => {
        if (waves.get(id) !== row) return;
        const wave = readWave(b, row.bins);
        if (wave.arriving) {
          if (row.bins && wave.bins !== row.bins) row.delay = 250;
          row.next = t + row.delay;
          row.delay = Math.min(1000, row.delay * 2);
        }
        row.bins = wave.bins;
      })
      .catch(() => {
        row.next = t + row.delay;
        row.delay = Math.min(3000, row.delay * 2);
      });
  }
  function picture(
    map: Map<string, CanvasImageSource | null>,
    key: string,
    url: string,
  ) {
    if (!map.has(key)) {
      bounded(map, key, null);
      if (demo) map.set(key, fakeCover(key));
      else {
        const img = new Image();
        img.onload = () => map.set(key, img);
        img.src = url;
      }
    }
    return map.get(key) ?? undefined;
  }

  const tints = new Map<string, number[] | undefined>();
  /** Two colours of a cover, once it has arrived. */
  function tintsFor(id: string, cover: CanvasImageSource | undefined) {
    if (cover && !tints.has(id)) {
      const small = new OffscreenCanvas(16, 16).getContext("2d")!;
      small.drawImage(cover, 0, 0, 16, 16);
      bounded(tints, id, coverTint(small.getImageData(0, 0, 16, 16).data));
    }
    return tints.get(id);
  }

  // One hidden, muted, looping <video> per distinct clip. Always muted: the
  // stream's audio is the DJ mix.
  const clips = new Map<string, { v: HTMLVideoElement; failed: boolean }>();
  function clip(src: string) {
    let c = clips.get(src);
    if (!c) {
      const v = document.createElement("video");
      c = { v, failed: false };
      const entry = c;
      v.muted = v.loop = v.playsInline = v.autoplay = true;
      v.style.cssText =
        "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0";
      v.onerror = () => {
        entry.failed = true;
        // The owner may drop the file in later: try again in a while.
        setTimeout(() => {
          clips.delete(src);
          v.remove();
        }, 5000);
      };
      v.src = "media/" + encodeURIComponent(src);
      document.body.append(v);
      void v.play().catch(() => {});
      clips.set(src, c);
    }
    if (c.failed) return "missing" as const;
    return c.v;
  }

  function view(p: Packet, i: number, t: number, frame?: Anchor): DeckView {
    const d = p.decks[i];
    const art = local?.(d.id);
    // A web desk already owns these images and waveforms. Missing local art
    // must never become a request to a relative desktop server URL.
    const cover = local
      ? art?.cover
      : d.id && d.length
        ? picture(covers, d.id, "cover/" + d.id)
        : undefined;
    return {
      index: i,
      id: d.id,
      rev: d.rev,
      length: d.length,
      pos: playhead(d, i, t, frame),
      bpm: d.bpm,
      beat: d.beat,
      grid: d.grid,
      lines: d.lines,
      drop: d.drop ?? 0,
      cue: d.cue,
      key: displayKey(d.key, p.camelot !== false, d.shift),
      title: d.title,
      artist: d.artist,
      loadedBy: d.loaded_by,
      multipleDjs: p.multipleDjs === true,
      dj: d.dj,
      playing: d.playing,
      privateTrack: d.private,
      heard: heard.has(d.id),
      onAir:
        d.playing &&
        (d.fader ?? 1) > 0 &&
        (p.master ?? 1) > 0.0001 &&
        d.level > 0.0001,
      lane: lanes.alpha(i, d.id),
      glow: glow[i] ?? 0,
      level: level[i] ?? 0,
      raw: d.level,
      speed: d.speed,
      fader: d.fader,
      low: d.eq?.[0],
      parts: d.parts,
      hasGrid: d.has_grid,
      tints: d.private ? undefined : tintsFor(d.id, cover),
      bins: local ? art?.bins : d.id && d.length ? binsFor(d.id, t) : undefined,
      cover,
      loop_in: d.loop_in,
      loop_out: d.loop_out,
    };
  }

  function deckViews(p: Packet | undefined, t: number, frame?: Anchor) {
    // One projection per deck for each frame, including outgoing zones.
    const views: DeckView[] = [];
    return (zone: Pick<Zone, "deck">) => {
      if (!p) return;
      const i =
        zone.deck === "loudest"
          ? order[0]
          : zone.deck === "loudest2"
            ? order[1]
            : zone.deck;
      if (i === undefined || i >= p.count || i >= p.decks.length) return;
      return (views[i] ??= view(p, i, t, frame));
    };
  }

  return {
    rank,
    get lastTrack() {
      return previous;
    },
    view,
    deckViews,
    clip,
    image: (src: string) => picture(images, src, "image/" + src),
    beginAt(t: number) {
      last = t;
    },
  };
}
