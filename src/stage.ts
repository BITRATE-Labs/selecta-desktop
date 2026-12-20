// The stage page (stage.html) for an OBS Browser Source. Selecta serves it
// read-only on this computer and streams deck state as Server-Sent Events.
//   ?layout=<name>  <profile>/Stage/<name>.json (default "simple")
//   ?test=1         every zone as a labelled box, for UV calibration
//   ?demo=1         a built-in fixture instead of the app, for any browser
import { analyse, music } from "./stage-music";
import { anchor, now, position, type Anchor } from "./transport-view";
import { parseLayout, type Layout, type Zone } from "./stage-layout";
import { drawScene, problem, standby, type DeckView } from "./stage-draw";
import simple from "./stage-simple.json";
import orbit from "./stage-orbit.json";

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
  bar_offset?: number;
  phrase_offset?: number;
  drop?: number;
  cue: number;
  key: string;
  title: string;
  playing: boolean;
  private: boolean;
  level: number;
};
type Packet = {
  at: number;
  review?: boolean;
  seeks?: number;
  master?: number;
  cross?: number;
  count: number;
  decks: Deck[];
};

const query = new URLSearchParams(location.search);
const demo = query.get("demo") === "1";
const test = query.get("test") === "1";
const preset = query.get("preset");
const builtIn = preset === "simple" || preset === "orbit";
const name = builtIn ? preset : query.get("layout") || "simple";
const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d")!;

let layout: Layout | undefined;
let failure = "";
let packet: Packet | undefined;
let frame: Anchor | undefined;
let heardAt = -Infinity;

function receive(p: Packet, at: number) {
  heardAt = at;
  // Repeated frame numbers must not restart a stopped device clock.
  if (
    frame &&
    p.at === frame.at &&
    p.review === frame.review &&
    p.seeks === frame.seeks &&
    at - frame.when > 180
  ) {
    packet = p;
    return;
  }
  packet = p;
  // Head arrays follow the deck count; transport-view only indexes them.
  frame = anchor(frame, p as unknown as Anchor, at);
}

// --- Live: one EventSource, reopened if the browser gives up on it.
function connect() {
  const events = new EventSource("state");
  events.onmessage = (e) => receive(JSON.parse(e.data) as Packet, now());
  events.onerror = () => {
    if (events.readyState === EventSource.CLOSED) setTimeout(connect, 2000);
  };
}

// --- Per-deck smoothing: attack ~60 ms, release ~350 ms. No strobing.
const level: number[] = [],
  glow: number[] = [];
let order: number[] = [];
const heard = new Set<string>();
let last = now();
function smooth(values: number[], i: number, target: number, dt: number) {
  const v = values[i] ?? 0;
  const tau = target > v ? 60 : 350;
  values[i] = v + (target - v) * (1 - Math.exp(-dt / tau));
}
function rank(p: Packet, t: number) {
  const dt = Math.min(200, t - last);
  last = t;
  p.decks.forEach((d, i) => {
    smooth(level, i, d.level, dt);
    smooth(glow, i, d.playing ? 1 : 0, dt);
    if (d.id && level[i] > 0.02) heard.add(d.id);
  });
  if (heard.size > 256) heard.clear();
  if (order.length !== p.decks.length) order = p.decks.map((_, i) => i);
  // A deck must be clearly louder to take a slot, so zones do not flicker.
  for (let i = 0; i + 1 < order.length; i++)
    if (level[order[i + 1]] > level[order[i]] * 1.3 + 0.01)
      [order[i], order[i + 1]] = [order[i + 1], order[i]];
}

// --- Waveforms, covers and images, fetched once per id and kept bounded.
const bins = new Map<string, Uint8Array | null>();
const covers = new Map<string, CanvasImageSource | null>();
const images = new Map<string, CanvasImageSource | null>();
function bounded<T>(map: Map<string, T>, key: string, value: T) {
  if (map.size >= 12) map.delete(map.keys().next().value!);
  map.set(key, value);
}
function binsFor(id: string) {
  if (!bins.has(id)) {
    bounded(bins, id, null);
    if (demo) bins.set(id, fakeBins(id));
    else
      void fetch("wave/" + id)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
        .then((b) => {
          if (b.byteLength && b.byteLength % 4 === 0)
            bins.set(id, new Uint8Array(b));
        })
        .catch(() => setTimeout(() => bins.delete(id), 3000));
  }
  return bins.get(id) ?? undefined;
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
  return c.v.readyState >= 2 && c.v.videoWidth ? c.v : ("loading" as const);
}

function view(p: Packet, i: number, t: number): DeckView {
  const d = p.decks[i];
  // Project from the anchored head, as the waveform painter does.
  const head = frame?.decks[i];
  const pos =
    frame && head?.id === d.id
      ? position(head, t - frame.when, d.length, frame.history?.[i])
      : d.pos;
  return {
    index: i,
    id: d.id,
    rev: d.rev,
    length: d.length,
    pos,
    bpm: d.bpm,
    beat: d.beat,
    grid: d.grid,
    barOffset: d.bar_offset ?? 0,
    phraseOffset: d.phrase_offset ?? 0,
    drop: d.drop ?? 0,
    cue: d.cue,
    key: d.key,
    title: d.title,
    playing: d.playing,
    privateTrack: d.private,
    heard: heard.has(d.id),
    glow: glow[i] ?? 0,
    level: level[i] ?? 0,
    bins: d.id && d.length ? binsFor(d.id) : undefined,
    cover: d.id ? picture(covers, d.id, "cover/" + d.id) : undefined,
    loop_in: d.loop_in,
    loop_out: d.loop_out,
  };
}

function paint() {
  requestAnimationFrame(paint);
  const t = now();
  const w = layout?.w ?? 1280,
    h = layout?.h ?? 720;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  if (failure || !layout)
    return problem(
      ctx,
      w,
      h,
      "Stage layout “" + name + "”",
      failure || "Loading…",
    );
  if (!test && (!packet || t - heardAt > 1500)) return standby(ctx, w, h, t);
  const p = packet;
  if (p) rank(p, t);
  const views = new Map<number, DeckView>();
  const deck = (zone: Pick<Zone, "deck">) => {
    if (!p) return;
    const i =
      zone.deck === "loudest"
        ? order[0]
        : zone.deck === "loudest2"
          ? order[1]
          : zone.deck;
    if (i === undefined || i >= p.count || i >= p.decks.length) return;
    let v = views.get(i);
    if (!v) views.set(i, (v = view(p, i, t)));
    return v;
  };
  if (p && !test)
    analyse(music, {
      t,
      count: p.count,
      view: (i) => deck({ deck: i }),
      master: p.master ?? 0,
      cross: p.cross ?? 0.5,
    });
  drawScene(ctx, layout, {
    frame,
    t,
    count: p?.count ?? 0,
    deck,
    image: (src) => picture(images, src, "image/" + src),
    clip,
    test,
  });
}

async function start() {
  try {
    const raw =
      demo || builtIn
        ? ({ simple, orbit } as Record<string, unknown>)[name]
        : await fetch("layout/" + encodeURIComponent(name)).then((r) =>
            r.ok
              ? r.json()
              : Promise.reject(
                  Error(
                    r.status === 404 ? "No such layout." : "HTTP " + r.status,
                  ),
                ),
          );
    if (!raw) throw Error("No such built-in layout. Try simple or orbit.");
    layout = parseLayout(raw);
    for (const zone of layout.zones) {
      if (query.get("titles") === "off") zone.titles = "never";
      if (zone.id !== "laptop") continue;
      const laptop = query.get("laptop");
      if (laptop === "clip") {
        zone.content = "clip";
        zone.src = "laptop.webm";
      }
      if (laptop === "window") {
        zone.content = "blank";
        zone.color = "transparent";
      }
      if (laptop === "dj" || laptop === "vj" || laptop === "dj|vj") {
        zone.content = "mirror";
        zone.split = laptop;
      }
    }
  } catch (e) {
    failure =
      e instanceof SyntaxError
        ? "Not valid JSON. " + e.message
        : String((e as Error).message ?? e);
  }
  if (demo) fixture();
  else connect();
  requestAnimationFrame(paint);
}

// --- Demo fixture: four decks, no app. Two play, one is cued, one is empty.
function fixture() {
  const bpm = 126,
    rate = 48000;
  const beat = (rate * 60) / bpm;
  const length = rate * 360;
  const began = now();
  const rows = [
    {
      id: "demo-a",
      title: "Midnight Circuit",
      key: "8A",
      start: 60,
      playing: true,
      private: false,
    },
    {
      id: "demo-b",
      title: "Secret Weapon",
      key: "11B",
      start: 151,
      playing: true,
      private: true,
    },
    {
      id: "demo-c",
      title: "Not Yet Heard",
      key: "4A",
      start: 30,
      playing: false,
      private: false,
    },
    { id: "", title: "", key: "", start: 0, playing: false, private: false },
  ];
  const tick = () => {
    const ms = now() - began;
    const at = Math.round(ms * 48);
    receive(
      {
        at,
        count: 4,
        decks: rows.map((r, i) => {
          const pos = r.start * rate + (r.playing ? ms * 48 : 0);
          return {
            id: r.id,
            rev: 1,
            pos: r.id ? pos % length : 0,
            speed: r.playing ? 1 : 0,
            remaining: 0,
            loop_in: 0,
            loop_out: 0,
            starts: 1,
            length: r.id ? length : 0,
            bpm: r.id ? bpm : 0,
            beat,
            grid: 0,
            cue: r.start * rate,
            key: r.key,
            title: r.title,
            playing: r.playing,
            private: r.private,
            // Deck 2 swells in and out over 20 s; deck 1 stays loud.
            level: !r.playing
              ? 0
              : i === 0
                ? 0.62
                : 0.45 + 0.4 * Math.sin(ms / 3200),
          };
        }),
      },
      now(),
    );
  };
  tick();
  setInterval(tick, 1000 / 30);
}
function fakeBins(id: string) {
  const n = 8000,
    out = new Uint8Array(n * 4);
  const seed = id.charCodeAt(id.length - 1);
  // 360 s at 126 BPM; kicks on every beat, a breakdown every 64 beats.
  for (let b = 0; b < n; b++) {
    const beats = ((b / n) * 360 * 126) / 60;
    const phase = beats % 1;
    const quiet = Math.floor(beats / 64) % 3 === 2 ? 0.35 : 1;
    const kick = Math.exp(-phase * 7) * quiet;
    const hat = 0.3 + 0.2 * Math.sin(beats * 6.28 * 2 + seed);
    out[b * 4] = Math.min(255, 70 + 180 * Math.max(kick, hat * quiet));
    out[b * 4 + 1] = 230 * kick;
    out[b * 4 + 2] = 140 * hat * quiet + 40;
    out[b * 4 + 3] = 90 * hat;
  }
  return out;
}
function fakeCover(id: string) {
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext("2d")!;
  const hue = (id.charCodeAt(id.length - 1) * 47) % 360;
  const grad = g.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0, `hsl(${hue} 70% 55%)`);
  grad.addColorStop(1, `hsl(${(hue + 90) % 360} 60% 22%)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = "#ffffffcc";
  g.beginPath();
  g.arc(128, 128, 40, 0, Math.PI * 2);
  g.fill();
  return c;
}

void start();
