// The stage page (stage.html) for an OBS Browser Source. Selecta serves it
// read-only on this computer and streams deck state as Server-Sent Events.
//   ?layout=<name>  <profile>/Stage/<name>.json (default "simple")
//   ?live=<venue>   follow the last Take for simple or orbit
//   &host=spout     Selecta draws it for Spout, at &fps=
//   &clear=1        nothing behind the zones, for what is under it in OBS
//   ?test=1         every zone as a labelled box, for UV calibration
//   ?demo=1         a 64-beat rehearsal; add &beat=28 to hold a frame
import { WindowFrames } from "./stage-window";
import { SpoutFrames } from "./stage-spout";
import { connectStream, type StreamBridge } from "./stage-broadcast";
import { analyse, music } from "./stage-music";
import {
  LiveProgram,
  clockFor,
  prepareScene,
  withProgress,
} from "./stage-live";
import { anchor, now, type Anchor } from "./transport-view";
import { stageTracks, type Packet } from "./stage-tracks";
import { beatFrames, demoPacket } from "./stage-demo";
import { parseLayout, type Layout, type Zone } from "./stage-layout";
import { drawScene, problem, standby } from "./stage-draw";
import simple from "./stage-simple.json";
import orbit from "./stage-orbit.json";
import { followCamera, receiveCamera, sketchCamera } from "./stage-camera";
import { keyMissing } from "./stage-key";
import { frameGate, liveSize, ownOutput, rates } from "./stage-delivery";
import {
  hear,
  logoFault,
  onScreen,
  saveUp,
  standingIn,
  steer,
  wearLogo,
} from "./shader/stage";
import { cornerMark } from "./stage-brand";
import { stageDjsNow } from "./dj-board";
import { codeForTake, drawListenerLink } from "./stream-layout";
import { drawDmx, supportsDmx } from "./dmx";
import { FlashLimiter } from "./shader/limiter";
import { heldGate } from "./stage-hold";
import { monitorSize, PreviewPerformance } from "./stage-resolution";

const query = new URLSearchParams(location.search);
const venue = query.get("live");
const live = venue === "simple" || venue === "orbit";
const embedded = query.get("monitor") === "1" && window.parent !== window;
const monitor = !live && embedded;
const requestedRate = Number(query.get("fps"));
// OBS paces the browser source itself. Nothing else holds back an embedded
// monitor or the page behind Spout.
const own = !embedded && ownOutput(query);
const paced = embedded || own;
let clear = live && query.get("clear") === "1";
const previewRate = rates.includes(requestedRate) ? requestedRate : 30;
let previewDue = frameGate(previewRate);
const preview = paced ? new PreviewPerformance(previewRate) : undefined;
let port: MessagePort | undefined;
let privateCode: string | undefined;
const demo = !live && !monitor && query.get("demo") === "1";
const shot = demo && query.has("beat") ? Number(query.get("beat")) : NaN;
const frozen = Number.isFinite(shot) && shot >= 0 && shot < 64;
let test = !live && query.get("test") === "1";
let preparing: { done: number; total: number } | undefined;
function prepare(raw: unknown, signal: AbortSignal) {
  return withProgress(
    signal,
    (progress) => prepareScene(raw, signal, test, undefined, progress),
    (next) => {
      preparing = next;
      if (next) port?.postMessage({ preparing: next });
    },
  );
}
const program = new LiveProgram(async (raw, signal) => {
  const scene = await prepare(raw, signal);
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

// Selecta's own monitors get the camera by message. Only the page in OBS
// reads it from the server: a browser allows few connections at a time.
if (monitor) sketchCamera();
if (embedded)
  window.addEventListener("message", ({ source, data }) => {
    if (source === window.parent && data?.camera !== undefined)
      receiveCamera(data.camera);
  });

let layout: Layout | undefined;
let failure = "";
let packet: Packet | undefined;
let frame: Anchor | undefined;
let heardAt = -Infinity;

function updateScene(p: Packet, at: number) {
  if (p.sound) hear(p.sound, at);
  stageDjsNow(p.review === undefined ? p.djs : undefined);
  if (p.logo) wearLogo(p.logo.src, p.logo.on, p.logo.size);
  if (p.director) steer(p.director, p.leader);
  if (!visibleMonitor) program.mix();
  if (live && p.shows) {
    const show = p.shows[venue];
    taken = !!show;
    if (!show) {
      preparing = undefined;
      program.clear();
    } else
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
}

// An offscreen iframe may not get animation frames. Follow the actual
// device reports even when a private scene is still being decoded.
function monitorMusic(p: Packet, at: number, advancing: boolean) {
  tracks.rank(p, at);
  analyse(music, {
    t: at,
    count: p.count,
    view: (i) => tracks.view(p, i, at),
    spectrum: p.spectrum,
    master: p.master ?? 1,
    cross: p.cross ?? 0.5,
  });
  port?.postMessage({ music: clockFor(music, advancing && !test) });
}

function receive(p: Packet, at: number) {
  const advancing =
    !!packet &&
    p.at > packet.at &&
    at - heardAt < 180 &&
    p.review === packet.review &&
    p.seeks === packet.seeks;
  heardAt = at;
  updateScene(p, at);
  if (monitor) monitorMusic(p, at, advancing);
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
/** False when nothing was ever taken for this venue. */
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

function pageStatus(t: number) {
  const said = new URLSearchParams({
    page,
    picture: pictured(t),
    take: String(program.revision),
    paints: String(paints),
  });
  for (const key of ["visible", "active", "streaming", "recording"] as const)
    if (seen[key] !== undefined) said.set(key, seen[key] ? "1" : "0");
  for (const [key, id] of Object.entries(onScreen() ?? {}))
    if (id) said.set(key, id);
  return said;
}

// OBS slows the timers of a hidden page, so both the event stream and the
// painter call this. Neither can speak for the other when it stops.
function tell(t: number, at = 1000) {
  if (embedded || demo || !connected || t - told < at) return;
  told = t;
  // OBS that stopped answering no longer says that it streams.
  if (asked && t - asked > 2000) seen.streaming = seen.recording = undefined;
  const said = pageStatus(t);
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
        : `page=${page}&host=${own ? "spout" : obs ? "obs" : "browser"}` +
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
    // Behind Spout the last picture stays, and Selecta closes the output.
    if (live && !own) clearLiveOutput();
    port?.postMessage({ music: clockFor(music, false) });
    heardAt = -Infinity;
    if (events.readyState === EventSource.CLOSED) setTimeout(connect, 2000);
  };
}

const tracks = stageTracks(demo);
// The switcher keeps its private music clock running for Auto even while
// it is parked outside the viewport. Only its visible monitors need paint.
let visibleMonitor = true;
let animation = 0;
const windows = new WindowFrames();
const spout = new SpoutFrames();
let previewKey: string | undefined;
// OBS keeps its browser source alive after the application exits.
function clearLiveOutput() {
  program.clear();
  windows.read(false, now());
  spout.stop();
  packet = undefined;
  frame = undefined;
  heardAt = -Infinity;
  ctx.resetTransform();
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}
// The switch in Settings reaches every page with the deck state. Rehearsals
// have no app behind them, so they take it from the address instead.
const limiter = new FlashLimiter();
let limiting = false;
function limitFlashing(t: number) {
  const on = demo
    ? query.get("limit") === "1"
    : packet?.limit_flashing === true;
  if (!on) {
    if (limiting) limiter.reset();
    limiting = false;
    return;
  }
  limiter.limit(ctx, t, saveUp(t));
  limiting = true;
}
/** The limiter gives back a picture without gaps. This puts them back. */
function limitClear(t: number) {
  if (gaps.width !== canvas.width) gaps.width = canvas.width;
  if (gaps.height !== canvas.height) gaps.height = canvas.height;
  const kept = gaps.getContext("2d")!;
  kept.clearRect(0, 0, gaps.width, gaps.height);
  kept.drawImage(canvas, 0, 0);
  limitFlashing(t);
  ctx.save();
  ctx.resetTransform();
  if (limiting) {
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(gaps, 0, 0);
  }
  ctx.globalCompositeOperation = "destination-over";
  // Selecta takes a picture without its first pixel for a broken one, and one
  // without this corner in a small copy from OBS for one that OBS can't open.
  ctx.fillStyle = "rgba(0, 0, 0, 0.02)";
  ctx.fillRect(0, 0, 16, 16);
  ctx.restore();
}
const gaps = document.createElement("canvas");
// Both a code and the packed lighting channel must drop with stale or replayed data.
function recentLiveReport(t: number) {
  return packet?.review === undefined && t - heardAt < 250 ? packet : undefined;
}

function drawLights(report: Packet | undefined, t: number) {
  // Lighting is video data. Apply after fades, logos and flash limiting,
  // only to the live packed output, never a layout draft or a replay.
  if (
    venue === "orbit" &&
    !embedded &&
    !test &&
    report?.dmx &&
    program.current &&
    supportsDmx(program.current.layout)
  )
    drawDmx(ctx, report.dmx, t, true);
}

const gate = heldGate();
/** Only what the audience sees goes dark, never a private preview. */
function blackout(t: number) {
  const dark = gate(live && packet?.black === true, t);
  if (dark) {
    ctx.save();
    ctx.resetTransform();
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  return dark;
}

function drawMarks(t: number) {
  const report = recentLiveReport(t);
  // Draw after the limiter so no earlier frame can retain a revoked code.
  if (
    venue === "simple" &&
    program.current?.layout.streamPreset &&
    report?.listenerCode
  )
    drawListenerLink(ctx, report.listenerCode, report.listenerJoin, t, music);
  if (!test && packet?.logo?.mark !== false)
    cornerMark(ctx, program.current?.layout ?? layout!, t, music);
}

function drawOutputs(t: number, dark: boolean) {
  if (!dark) drawMarks(t);
  drawLights(recentLiveReport(t), t);
  encode?.(canvas, t - performance.timeOrigin);
}

function paint() {
  if (!visibleMonitor) return;
  if (!frozen) animation = requestAnimationFrame(paint);
  const t = frozen ? heardAt : now();
  if (paced && !previewDue(t)) return;
  if (drawPicture(t)) {
    const dark = blackout(t);
    if (clear) limitClear(t);
    else limitFlashing(t);
    drawOutputs(t, dark);
  }
  paints++;
  reportPaint(t);
}
function reportPaint(t: number) {
  const stage = {
    picture: own || embedded ? pictured(t) : undefined,
    preparing: embedded ? preparing : undefined,
    onScreen: onScreen(),
    standIn: standingIn(),
    logoFault: logoFault(),
  };
  const words = JSON.stringify(stage);
  if (words === said) return tell(t);
  said = words;
  tell(t, 0);
  // The window behind this preview marks its tiles with it.
  if (live && embedded) window.parent.postMessage({ stage }, "*");
  if (own) host.chrome?.webview?.postMessage(words);
}
let said = "";
// Selecta starts sending when this page says so.
const host = window as {
  chrome?: { webview?: StreamBridge };
};
const encode =
  own && host.chrome?.webview
    ? connectStream(host.chrome.webview, previewRate, (fps, transparent) => {
        clear = transparent;
        preview?.setRate(fps);
        previewDue = frameGate(fps);
      })
    : undefined;
let painted = 0;

function reportPreview(t: number) {
  const stats = preview?.tick(t);
  if (stats && monitor)
    port?.postMessage({
      ...stats,
      standIn: standingIn(),
      logoFault: logoFault(),
      keyMissing: keyMissing(),
    });
}

function drawable(t: number) {
  if (own) {
    // Selecta does not send a clear canvas: receivers keep the last picture.
    if (t - heardAt > 1500 || !(program.current || taken === false))
      return false;
    // By the third the first is on screen, and no longer the empty page.
    if (++painted === 3) host.chrome?.webview?.postMessage("drawn");
  }
  if (live && t - heardAt > 1500) {
    // A stalled stream may resume without resending the layout. Blank it
    // while it is stale and dispose media on actual EventSource loss.
    windows.read(false, t);
    ctx.resetTransform();
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return false;
  }
  return true;
}

function cameraAndWindow(t: number, scene?: Layout) {
  if (window.parent === window && !demo)
    followCamera(
      [scene, program.outgoing?.layout].some((l) =>
        l?.zones.some((z) => z.content === "webcam"),
      ),
    );
  return windows.read(
    venue === "orbit" &&
      window.parent === window &&
      t - heardAt < 1500 &&
      !!scene?.zones.some((z) => z.id === "laptop" && z.content === "window"),
    t,
  );
}

function resize(w: number, h: number) {
  const [width, height] = paced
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
}

function renderable(
  scene: Layout | undefined,
  w: number,
  h: number,
  t: number,
): scene is Layout {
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
  return true;
}

/** Draws the layout. True when it is a picture of the music. */
function drawPicture(t: number): boolean {
  reportPreview(t);
  if (!drawable(t)) {
    spout.stop();
    return false;
  }
  const scene = program.current?.layout ?? layout;
  const windowFrame = cameraAndWindow(t, scene);
  const w = scene?.w ?? (venue === "orbit" ? 1920 : 1280),
    h = scene?.h ?? (venue === "orbit" ? 1080 : 720);
  resize(w, h);
  if (!renderable(scene, w, h, t)) {
    spout.stop();
    return false;
  }
  drawLayout(t, scene, windowFrame);
  return true;
}

function showsInput(zone: Layout["zones"][number]) {
  return zone.content === "spout" && !zone.bypassed && zone.opacity > 0;
}
function spoutFrameFor(scene: Layout) {
  return spout.read(
    !demo &&
      !test &&
      (live || (monitor && !!previewKey)) &&
      (scene.zones.some(showsInput) ||
        !!program.outgoing?.layout.zones.some(showsInput)),
    monitor ? previewKey : undefined,
  );
}

function frameState(t: number, scene: Layout, windowFrame?: ImageBitmap) {
  const { w } = scene;
  const { width } = canvas;
  const p = packet;
  if (p && !monitor) tracks.rank(p, t);
  const deck = tracks.deckViews(p, t, frame);
  if (p && !test && !monitor)
    analyse(music, {
      t,
      count: p.count,
      view: (i) => deck({ deck: i }),
      spectrum: p.spectrum,
      master: p.master ?? 1,
      cross: p.cross ?? 0.5,
    });
  return {
    clear,
    performance: preview,
    monitorScale: embedded ? Math.min(1, width / w) : undefined,
    windowFrame,
    spoutFrame: spoutFrameFor(scene),
    frame,
    t,
    count: p?.count ?? 0,
    lastTrack: p && tracks.lastTrack,
    deck,
    test,
  };
}

function drawLayout(t: number, scene: Layout, windowFrame?: ImageBitmap) {
  const active = program.current;
  const { w, h } = scene;
  const { width, height } = canvas;
  const state = frameState(t, scene, windowFrame);
  if (active) {
    const alpha = program.mix();
    const old = program.outgoing;
    const grant = live ? recentLiveReport(t)?.roomLayers?.[venue] : undefined;
    const roomCode = monitor
      ? privateCode
      : codeForTake(grant, program.revision);
    if (old) {
      drawScene(ctx, old.layout, {
        ...state,
        ...old,
        roomCode: codeForTake(grant, program.outgoingRevision),
      });
      if (blend.width !== width) blend.width = width;
      if (blend.height !== height) blend.height = height;
      drawScene(blend.getContext("2d")!, scene, {
        ...state,
        ...active,
        roomCode,
      });
      ctx.globalAlpha = alpha;
      ctx.drawImage(blend, 0, 0, w, h);
      ctx.globalAlpha = 1;
    } else drawScene(ctx, scene, { ...state, ...active, roomCode });
    return;
  }
  drawScene(ctx, scene, { ...state, image: tracks.image, clip: tracks.clip });
}

const blend = document.createElement("canvas");
function listenForDraft() {
  canvas.style.cssText = "width:100vw;height:100vh;object-fit:contain";
  let revision = 0;
  window.addEventListener("message", (event) => {
    const channel = event.ports[0];
    if (event.source !== window.parent || !event.data) return;
    if (typeof event.data.spoutPreview === "string") {
      previewKey = event.data.spoutPreview;
      return;
    }
    if (!channel) return;
    port?.close();
    port = channel;
    preview?.reset();
    if (now() - heardAt >= 180)
      channel.postMessage({ music: clockFor(music, false) });
    const calibrating = event.data.test === true;
    privateCode =
      !calibrating &&
      !event.data.clockOnly &&
      typeof event.data.roomCode === "string"
        ? event.data.roomCode
        : undefined;
    // A hidden copy of Program only keeps the phrase clock. It needs no
    // extra graphics context, media decoder or camera subscription.
    if (event.data.clockOnly) {
      spout.stop();
      program.clear();
      channel.postMessage({ ok: true });
      return;
    }
    // Keep the last preview up through a shader change, never a private feed.
    if (
      test !== calibrating ||
      program.current?.layout.zones.some(
        (zone) =>
          zone.content === "webcam" ||
          zone.content === "window" ||
          zone.content === "spout",
      )
    )
      program.clear();
    test = calibrating;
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

function watchPreview() {
  visibleMonitor = false;
  new IntersectionObserver(([entry]) => {
    const resume = entry.isIntersecting && !visibleMonitor;
    visibleMonitor = entry.isIntersecting;
    if (!visibleMonitor) spout.stop();
    if (resume) {
      preview?.reset();
      animation = requestAnimationFrame(paint);
    } else if (!visibleMonitor) cancelAnimationFrame(animation);
  }).observe(canvas);
}

function configureLaptop(zone: Zone) {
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

function applyOverrides(layout: Layout) {
  for (const zone of layout.zones) {
    if (
      demo &&
      query.get("cards") === "1" &&
      (zone.content === "mirror" || zone.content === "deck")
    )
      zone.display = "track";
    if (query.get("titles") === "off") zone.titles = "never";
    if (zone.id === "laptop") configureLaptop(zone);
  }
}

async function fetchLayout(): Promise<unknown> {
  const response = await fetch("layout/" + encodeURIComponent(name));
  if (!response.ok)
    throw Error(
      response.status === 404 ? "No such layout." : "HTTP " + response.status,
    );
  return response.json();
}

function startMonitorOrLive() {
  if (monitor) listenForDraft();
  else if (own || window.parent !== window)
    canvas.style.cssText = "width:100vw;height:100vh;object-fit:contain";
  connect();
  if (embedded) watchPreview();
  else requestAnimationFrame(paint);
}

async function start() {
  // Behind Spout an empty page must stay clear: Selecta does not send that.
  if (!own && !clear) document.documentElement.style.background = "#05080c";
  if (monitor || live) return startMonitorOrLive();
  try {
    const raw =
      demo || builtIn
        ? ({ simple, orbit } as Record<string, unknown>)[name]
        : await fetchLayout();
    if (!raw) throw Error("No such built-in layout. Try simple or orbit.");
    layout = parseLayout(raw);
    applyOverrides(layout);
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

function fixture() {
  const began = now();
  if (frozen) {
    // Prime the eased levels, crossing detector and title age without
    // waiting for real time or briefly displaying a different frame.
    const steps = Math.ceil(shot * 10);
    tracks.beginAt(began - (shot * beatFrames) / 48 - 34);
    for (let i = 0; i <= steps; i++) {
      const b = Math.max(0, shot - (steps - i) * 0.1);
      const instant = began + ((b - shot) * beatFrames) / 48;
      const p = demoPacket(b * beatFrames);
      receive(p, instant);
      if (i === steps) break;
      tracks.rank(p, instant);
      analyse(music, {
        t: instant,
        count: p.count,
        view: (i) => tracks.view(p, i, instant, frame),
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

void start();
