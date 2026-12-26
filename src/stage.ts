// The stage page (stage.html) for an OBS Browser Source. Selecta serves it
// read-only on this computer and streams deck state as Server-Sent Events.
//   ?layout=<name>  <profile>/Stage/<name>.json (default "simple")
//   ?live=<venue>   follow the last Take for simple or orbit
//   ?test=1         every zone as a labelled box, for UV calibration
//   ?demo=1         a 64-beat rehearsal; add &beat=28 to hold a frame
import { WindowFrames } from "./stage-window";
import { analyse, music } from "./stage-music";
import { LiveProgram, clockFor, prepareScene, type Show } from "./stage-live";
import { displayKey } from "./music";
import { anchor, now, position, type Anchor } from "./transport-view";
import { parseLayout, type Layout, type Zone } from "./stage-layout";
import { drawScene, problem, standby, type DeckView } from "./stage-draw";
import simple from "./stage-simple.json";
import orbit from "./stage-orbit.json";
import { frameGate, liveSize, rates } from "./stage-delivery";
import { hear, logoFault, saveUp, standingIn, wearLogo } from "./shader/stage";
import { FlashLimiter } from "./shader/limiter";
import type { Sound } from "./shader/signals";
import type { Wear } from "./shader/mark";
import { coverTint } from "./shader/tint";
import { monitorSize, PreviewPerformance } from "./stage-resolution";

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
  shift?: number;
  title: string;
  loaded_by?: string;
  artist?: string;
  playing: boolean;
  private: boolean;
  level: number;
  fader?: number;
  eq?: number[];
  parts?: number;
  has_grid?: boolean;
};
type Packet = {
  shows?: Partial<Record<"simple" | "orbit", Show | null>>;
  at: number;
  review?: boolean;
  seeks?: number;
  spectrum?: number[];
  sound?: Sound;
  limit_flashing?: boolean;
  logo?: { src: string | null; use: Wear };
  master?: number;
  cross?: number;
  camelot?: boolean;
  count: number;
  decks: Deck[];
};

const query = new URLSearchParams(location.search);
const venue = query.get("live");
const live = venue === "simple" || venue === "orbit";
const embedded = query.get("monitor") === "1" && window.parent !== window;
const monitor = !live && embedded;
const requestedRate = Number(query.get("fps"));
// OBS paces the browser source itself. Only throttle embedded monitors.
const previewRate = rates.includes(requestedRate) ? requestedRate : 30;
const previewDue = frameGate(previewRate);
const preview = embedded ? new PreviewPerformance(previewRate) : undefined;
let port: MessagePort | undefined;
const demo = !live && !monitor && query.get("demo") === "1";
const shot = demo && query.has("beat") ? Number(query.get("beat")) : NaN;
const frozen = Number.isFinite(shot) && shot >= 0 && shot < 64;
let test = !live && query.get("test") === "1";
const program = new LiveProgram(async (raw, signal) => {
  const scene = await prepareScene(raw, signal, test);
  if (query.get("titles") === "off") {
    for (const zone of scene.layout.zones) zone.titles = "never";
  }
  return scene;
});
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
  const advancing =
    !!packet &&
    p.at > packet.at &&
    at - heardAt < 180 &&
    p.review === packet.review &&
    p.seeks === packet.seeks;
  heardAt = at;
  if (p.sound) hear(p.sound, at);
  if (p.logo) wearLogo(p.logo.src, p.logo.use);
  if (!visibleMonitor) program.mix();
  if (live && p.shows) {
    const show = p.shows[venue];
    taken = !!show;
    if (!show) program.clear();
    else
      void program.take(show).catch(() => {
        // Retain the last decoded picture. A reconnect can retry this snapshot.
      });
  }
  // A paused take still reports the historical board's playing flags and
  // meter peaks. Keep its playheads, but don't relight the stage from them.
  if (p.review === false) {
    p.master = 0;
    for (const d of p.decks) {
      d.playing = false;
      d.level = 0;
    }
  }
  // An offscreen iframe may not get animation frames. Follow the actual
  // device reports even when a private scene is still being decoded.
  if (monitor) {
    rank(p, at);
    analyse(music, {
      t: at,
      count: p.count,
      view: (i) => view(p, i, at, false),
      spectrum: p.spectrum,
      master: p.master ?? 1,
      cross: p.cross ?? 0.5,
    });
    port?.postMessage({ music: clockFor(music, advancing && !test) });
  }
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

// --- What this page says about itself, for the title bar in Selecta: that it
// is in OBS, on program and still drawing. Never sent by Selecta's previews.
type ObsStudio = {
  getStatus?: (
    f: (s: { streaming?: boolean; recording?: boolean }) => void,
  ) => void;
};
const obs = (window as { obsstudio?: ObsStudio }).obsstudio;
const page = crypto.randomUUID().replaceAll("-", "");
const seen: Partial<
  Record<"visible" | "active" | "streaming" | "recording", boolean>
> = {};
let connected = false;
let taken: boolean | undefined;
let paints = 0;
let told = -Infinity;
let asked = 0;
function pictured(t: number) {
  if (failure) return "error";
  if (test) return "test";
  if (!packet || t - heardAt > 1500) return "nodata";
  if (live && !program.current) return taken === false ? "nothing" : "loading";
  return live || layout ? "scene" : "loading";
}
// OBS slows the timers of a hidden page, so both the event stream and the
// painter call this. Neither can speak for the other when it stops.
function tell(t: number, at = 1000) {
  if (embedded || demo || !connected || t - told < at) return;
  told = t;
  // OBS that stopped answering no longer says that it streams.
  if (asked && t - asked > 2000) seen.streaming = seen.recording = undefined;
  const said = new URLSearchParams({
    page,
    picture: pictured(t),
    take: String(program.revision),
    paints: String(paints),
  });
  for (const key of ["visible", "active", "streaming", "recording"] as const)
    if (seen[key] !== undefined) said.set(key, seen[key] ? "1" : "0");
  paints = 0;
  void fetch("seen?" + said).catch(() => {});
  if (obs?.getStatus) asked ||= t;
  obs?.getStatus?.((s) => {
    asked = 0;
    seen.streaming = !!s.streaming;
    seen.recording = !!s.recording;
  });
}
if (obs)
  for (const key of ["visible", "active"] as const)
    window.addEventListener(
      key === "active" ? "obsSourceActiveChanged" : "obsSourceVisibleChanged",
      (e) => {
        seen[key] = !!(e as CustomEvent<Record<string, boolean>>).detail?.[key];
        tell(now(), 0);
      },
    );

// --- Live: one EventSource, reopened if the browser gives up on it.
function connect() {
  const meter =
    !test &&
    layout?.zones.some(
      (z) =>
        z.effects !== "off" ||
        ["show", "shader", "spectrum", "wash", "mirror"].includes(z.content),
    );
  const events = new EventSource(
    "state?" +
      (embedded || live || meter ? "spectrum=1&" : "") +
      (embedded
        ? "monitor=1"
        : `page=${page}&host=${obs ? "obs" : "browser"}` +
          (live ? "&live=" + venue : "")),
  );
  events.onopen = () => {
    connected = true;
  };
  events.onmessage = (e) => {
    receive(JSON.parse(e.data) as Packet, now());
    tell(now());
  };
  events.onerror = () => {
    connected = false;
    if (live) clearLiveOutput();
    port?.postMessage({ music: clockFor(music, false) });
    heardAt = -Infinity;
    if (events.readyState === EventSource.CLOSED) setTimeout(connect, 2000);
  };
}

// --- Per-deck smoothing: attack ~60 ms, release ~350 ms. No strobing.
const level: number[] = [],
  glow: number[] = [];
let order: number[] = [];
const heard = new Set<string>();
const lastIds: string[] = [];
let last = now();
function smooth(values: number[], i: number, target: number, dt: number) {
  const v = values[i] ?? 0;
  const tau = target > v ? 60 : 350;
  values[i] = v + (target - v) * (1 - Math.exp(-dt / tau));
}
function rank(p: Packet, t: number) {
  const dt = Math.max(0, Math.min(200, t - last));
  last = t;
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

const tints = new Map<string, number[] | undefined>();
/** Two colours of a cover, once it has arrived. */
function tintsFor(id: string) {
  const cover = covers.get(id);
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

function view(p: Packet, i: number, t: number, project = true): DeckView {
  const d = p.decks[i];
  // Project from the anchored head, as the waveform painter does.
  const head = frame?.decks[i];
  const pos =
    project && frame && head?.id === d.id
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
    key: displayKey(d.key, p.camelot !== false, d.shift),
    title: d.title,
    artist: d.artist,
    loadedBy: d.loaded_by,
    playing: d.playing,
    privateTrack: d.private,
    heard: heard.has(d.id),
    glow: glow[i] ?? 0,
    level: level[i] ?? 0,
    raw: d.level,
    speed: d.speed,
    fader: d.fader,
    low: d.eq?.[0],
    parts: d.parts,
    hasGrid: d.has_grid,
    tints: d.private ? undefined : tintsFor(d.id),
    bins: d.id && d.length ? binsFor(d.id) : undefined,
    cover:
      d.id && d.length ? picture(covers, d.id, "cover/" + d.id) : undefined,
    loop_in: d.loop_in,
    loop_out: d.loop_out,
  };
}

// The switcher keeps its private music clock running for Auto even while
// it is parked outside the viewport. Only its visible monitors need paint.
let visibleMonitor = true;
let animation = 0;
const windows = new WindowFrames();
// OBS keeps its browser source alive after the application exits.
function clearLiveOutput() {
  program.clear();
  windows.read(false, now());
  packet = undefined;
  frame = undefined;
  heardAt = -Infinity;
  ctx.resetTransform();
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}
// The switch in Visuals reaches every page with the deck state. Rehearsals
// have no app behind them, so they take it from the address instead.
const limiter = new FlashLimiter();
let limiting = false;
function limitFlashing(t: number) {
  const on = demo
    ? query.get("limit") !== "0"
    : packet?.limit_flashing !== false;
  if (!on) {
    if (limiting) limiter.reset();
    limiting = false;
    return;
  }
  limiter.limit(ctx, t, saveUp(t));
  limiting = true;
}
function paint() {
  if (!visibleMonitor) return;
  if (!frozen) animation = requestAnimationFrame(paint);
  const t = frozen ? heardAt : now();
  if (embedded && !previewDue(t)) return;
  if (drawPicture(t)) limitFlashing(t);
  paints++;
  tell(t);
}
/** Draws the layout. True when it is a picture of the music. */
function drawPicture(t: number): boolean {
  const stats = preview?.tick(t);
  if (stats && monitor)
    port?.postMessage({
      ...stats,
      ...{ standIn: standingIn(), logoFault: logoFault() },
    });
  if (live && t - heardAt > 1500) {
    // A stalled stream may resume without resending the layout. Blank it
    // while it is stale and dispose media on actual EventSource loss.
    windows.read(false, t);
    ctx.resetTransform();
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return false;
  }
  const active = program.current;
  const scene = active?.layout ?? layout;
  const windowFrame = windows.read(
    venue === "orbit" &&
      window.parent === window &&
      t - heardAt < 1500 &&
      !!scene?.zones.some((z) => z.id === "laptop" && z.content === "window"),
    t,
  );
  const w = scene?.w ?? (venue === "orbit" ? 1920 : 1280),
    h = scene?.h ?? (venue === "orbit" ? 1080 : 720);
  const [width, height] = embedded
    ? monitorSize(
        w,
        h,
        innerWidth,
        innerHeight,
        devicePixelRatio,
        preview?.scale,
      )
    : live
      ? liveSize(innerWidth, innerHeight, w, h)
      : [w, h];
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  if (!scene && (live || monitor)) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    return false;
  }
  if (failure || !scene) {
    problem(ctx, w, h, "Stage layout “" + name + "”", failure || "Loading…");
    return false;
  }
  if (!live && !monitor && !test && (!packet || t - heardAt > 1500)) {
    standby(ctx, w, h, t, builtIn);
    return false;
  }
  const p = packet;
  if (p && !monitor) rank(p, t);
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
  if (p && !test && !monitor)
    analyse(music, {
      t,
      count: p.count,
      view: (i) => deck({ deck: i }),
      spectrum: p.spectrum,
      master: p.master ?? 1,
      cross: p.cross ?? 0.5,
    });
  const state = {
    performance: preview,
    windowFrame,
    frame,
    t,
    count: p?.count ?? 0,
    deck,
    test,
  };
  if (active) {
    const alpha = program.mix();
    const old = program.outgoing;
    if (old) {
      drawScene(ctx, old.layout, { ...state, ...old });
      if (blend.width !== width) blend.width = width;
      if (blend.height !== height) blend.height = height;
      drawScene(blend.getContext("2d")!, scene, { ...state, ...active });
      ctx.globalAlpha = alpha;
      ctx.drawImage(blend, 0, 0, w, h);
      ctx.globalAlpha = 1;
    } else drawScene(ctx, scene, { ...state, ...active });
    return true;
  }
  drawScene(ctx, scene, {
    ...state,
    image: (src) => picture(images, src, "image/" + src),
    clip,
  });
  return true;
}

const blend = document.createElement("canvas");
function listenForDraft() {
  canvas.style.cssText = "width:100vw;height:100vh;object-fit:contain";
  let revision = 0;
  window.addEventListener("message", (event) => {
    const channel = event.ports[0];
    if (event.source !== window.parent || !channel || !event.data) return;
    port?.close();
    port = channel;
    preview?.reset();
    if (now() - heardAt >= 180)
      channel.postMessage({ music: clockFor(music, false) });
    test = event.data.test === true;
    program.clear();
    void program
      .take({
        revision: ++revision,
        layout: event.data.draft,
        fadeMs: 0,
      })
      .then((ok) => {
        if (ok) channel.postMessage({ ok: true });
      })
      .catch((err: Error) =>
        channel.postMessage({ ok: false, error: err.message }),
      );
  });
}

async function start() {
  if (monitor || live) {
    if (monitor) listenForDraft();
    else if (window.parent !== window)
      canvas.style.cssText = "width:100vw;height:100vh;object-fit:contain";
    connect();
    if (embedded) {
      visibleMonitor = false;
      new IntersectionObserver(([entry]) => {
        const resume = entry.isIntersecting && !visibleMonitor;
        visibleMonitor = entry.isIntersecting;
        if (resume) {
          preview?.reset();
          animation = requestAnimationFrame(paint);
        } else if (!visibleMonitor) cancelAnimationFrame(animation);
      }).observe(canvas);
    } else requestAnimationFrame(paint);
    return;
  }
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
      if (
        demo &&
        query.get("cards") === "1" &&
        (zone.content === "mirror" || zone.content === "deck")
      )
        zone.display = "track";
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

// One 64-beat D&B phrase. The fake bins and the transport share the same
// grid so the break, marker and audible landing line up on every deck.
const demoBpm = 174;
const beatFrames = (48000 * 60) / demoBpm;
const demoRows = [
  { title: "Midnight Circuit", key: "8A", start: 0, end: 48, gain: 0.84 },
  { title: "Secret Weapon", key: "9A", start: 8, end: 48, gain: 0.58 },
  { title: "Cut Through", key: "8A", start: 32, end: 60, gain: 0.72 },
  { title: "Break Signal", key: "8B", start: 32, end: 48, gain: 0.43 },
];
function demoPacket(at: number): Packet {
  const beat = (at / beatFrames) % 64;
  const breakLevel =
    beat >= 16 && beat < 32 ? 0.18 + (0.35 * (beat - 16)) / 16 : 1;
  const decks = demoRows.map((row, i) => {
    const playing = beat >= row.start && beat < row.end;
    const pos = Math.max(row.start, Math.min(row.end, beat)) * beatFrames;
    const gain = i === 1 ? Math.min(1, (beat - row.start) / 8) : 1;
    return {
      id: "demo-" + i,
      rev: 1,
      pos,
      speed: playing ? 1 : 0,
      remaining: 0,
      loop_in: 0,
      loop_out: 0,
      starts: Math.floor(at / (64 * beatFrames)) + 1,
      length: 64 * beatFrames,
      bpm: demoBpm,
      beat: beatFrames,
      grid: 0,
      cue: row.start * beatFrames,
      drop: 32 * beatFrames,
      key: row.key,
      title: row.title,
      artist: ["North Line", "Crate 02", "Echo Lane", "Clear Tape"][i],
      loaded_by: ["Rae", "Sol", "Sol", "Rae"][i],
      playing,
      private: i === 1,
      level: playing ? row.gain * gain * breakLevel : 0,
    };
  });
  return { at, count: decks.length, decks, master: beat < 60 ? breakLevel : 0 };
}
function fixture() {
  const began = now();
  if (frozen) {
    // Prime the eased levels, crossing detector and title age without
    // waiting for real time or briefly displaying a different frame.
    const steps = Math.ceil(shot * 10);
    last = began - (shot * beatFrames) / 48 - 34;
    for (let i = 0; i <= steps; i++) {
      const b = Math.max(0, shot - (steps - i) * 0.1);
      const instant = began + ((b - shot) * beatFrames) / 48;
      const p = demoPacket(b * beatFrames);
      receive(p, instant);
      if (i === steps) break;
      rank(p, instant);
      analyse(music, {
        t: instant,
        count: p.count,
        view: (i) => view(p, i, instant),
        master: p.master ?? 0,
        cross: 0.5,
      });
    }
    return;
  }
  const tick = () => {
    const t = now();
    receive(demoPacket((t - began) * 48), t);
  };
  tick();
  setInterval(tick, 1000 / 30);
}
function fakeBins(id: string) {
  const n = 64 * 48,
    out = new Uint8Array(n * 4);
  const seed = Number(id.slice(-1));
  for (let b = 0; b < n; b++) {
    const beat = b / 48;
    const bar = beat % 4;
    const building = beat >= 16 && beat < 32;
    const kick = Math.exp(-Math.min(bar, (bar + 1.5) % 4) * 10);
    const snare = Math.exp(-((bar + 1) % 2) * 13);
    const hat = Math.exp(-(beat % 0.5) * 14);
    const bass = building
      ? 0.02
      : 0.14 + 0.72 * kick + 0.1 * Math.sin(beat * 4 + seed);
    const mid = building
      ? 0.13 + ((beat - 16) / 32) * hat
      : 0.22 + 0.62 * snare;
    const high = (0.12 + 0.6 * hat) * (0.8 + 0.15 * Math.cos(beat + seed));
    out[b * 4] = 255 * Math.max(bass, mid, high);
    out[b * 4 + 1] = 255 * bass;
    out[b * 4 + 2] = 255 * mid;
    out[b * 4 + 3] = 255 * high;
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
