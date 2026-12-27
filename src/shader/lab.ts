// The page behind Scripts/shader-lab.mjs. It renders exact frames from a cut
// piece of a recorded take, or plays one live with its sound. Never shipped.
import { FlashLimiter } from "./limiter";
import { Run, context, prepare, setMark } from "./engine";
import { yawAt } from "./logo";
import { readMark } from "./mark";
import { director, fixed, POUR, usual } from "./director";
import { Show, prepareMixer } from "./show";
import { replay, type Slice } from "./replay";
import { enabled, scenes } from "./scenes";
import { cornerMark } from "../stage-brand";
import { music } from "../stage-music";
import type { Feed } from "./signals";
import { strip } from "./lab-strip";
import { flashRate, look, score, H, W, type Frame, type Heard } from "./score";

type Job = {
  scene: string;
  slice: string;
  w: number;
  h: number;
  from: number;
  seconds: number;
  limit: boolean;
  intensity: number;
  seed: number;
  /** Bars from one change to the next. */
  every: number;
  /** The DJ's own logo is served next to the page. */
  own: boolean;
  size: number;
  strip?: boolean;
};
const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
const small = new OffscreenCanvas(W, H).getContext("2d", {
  willReadFrequently: true,
})!;
small.imageSmoothingQuality = "medium";
const load = async (name: string) =>
  (await (await fetch(`slices/${name}/slice.json`)).json()) as Slice;
function resize(w: number, h: number) {
  canvas.width = w;
  canvas.height = h;
}
function paint(
  run: Pick<Run, "present">,
  limiter: FlashLimiter | undefined,
  t: number,
  save = false,
) {
  const made = run.present()!;
  ctx.drawImage(
    ...([made.canvas, 0, made.y, made.w, made.h] as const),
    ...([0, 0, made.w, made.h] as const),
  );
  limiter?.limit(ctx, t, save);
}
/** Selecta's own mark, as src/stage.ts lays it over the finished picture. */
const stamp = (w: number, h: number, t: number) =>
  cornerMark(ctx, { w, h, zones: [] }, t, music);
function sceneOf(id: string) {
  if (!Object.hasOwn(scenes, id))
    throw Error(`No scene ${id}. There are: ${Object.keys(scenes).join(", ")}`);
  return scenes[id];
}

/** A scene or "auto", ready to draw and told what to do by the signals. */
async function showOf(
  id: string,
  w: number,
  h: number,
  adapt: boolean,
  { seed = 1, every = usual.every, size = 1 } = {},
) {
  const ids = enabled();
  await prepareMixer();
  if (id !== "auto") await prepare(sceneOf(id));
  else for (const one of ids) await prepare(scenes[one]);
  const show = new Show(scenes, w, h, adapt),
    direct = director(seed);
  return {
    show,
    plan: undefined as ReturnType<typeof direct>,
    listen({ signal }: Feed) {
      this.plan =
        id === "auto" ? direct(signal, ids, { every, asked: 0 }) : fixed(id);
    },
    render(t: number, feed: Feed) {
      this.listen(feed);
      const yaw = yawAt(feed.signal.turned);
      return show.render(t, feed, this.plan!, { yaw, size });
    },
  };
}

function gpu() {
  const gl = context()?.gl,
    info = gl?.getExtension("WEBGL_debug_renderer_info");
  return info ? String(gl!.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
}

async function render(job: Job) {
  const slice = await load(job.slice);
  const sound = replay(slice);
  setMark(job.own ? await readMark("lab/logo") : undefined);
  const run = await showOf(job.scene, job.w, job.h, false, job);
  run.show.intensity = job.intensity;
  resize(job.w, job.h);
  const limiter = job.limit ? new FlashLimiter() : undefined;
  const timeline = job.strip ? strip() : undefined;
  let bytes: Uint8Array[] = [],
    sent = Promise.resolve();
  const flush = () => {
    const body = new Blob(bytes as BlobPart[]);
    bytes = [];
    sent = sent.then(async () => {
      await fetch("lab/video", { method: "POST", body });
    });
  };
  let failed: Error | undefined;
  const encoder = new VideoEncoder({
    output(chunk) {
      const part = new Uint8Array(chunk.byteLength);
      chunk.copyTo(part);
      if (bytes.push(part) >= 60) flush();
    },
    error: (e) => (failed = e),
  });
  encoder.configure({
    ...{ codec: "avc1.64002a", width: job.w, height: job.h },
    ...{ bitrate: 30e6, framerate: 60, avc: { format: "annexb" } },
  });
  const frames: Frame[] = [],
    heard: Heard[] = [],
    times: number[] = [];
  let last: Uint8ClampedArray | undefined;
  const cues: { at: number; scene: string; kind: number }[] = [];
  const count = Math.round(job.seconds * 60),
    skip = Math.round(job.from * 60);
  // Feedback needs a moment to fill the picture before the first frame.
  const first = Math.max(0, skip - 120);
  // Listening from the start, any piece of a clip is a piece of the same show.
  for (let i = 0; i < first; i++) run.listen(sound.at((i * 1000) / 60));
  for (let i = first; i < skip + count; i++) {
    const t = (i * 1000) / 60;
    const feed = sound.at(t);
    if (!run.render(t, feed)) throw Error("The GPU went away.");
    paint(run.show, limiter, t, feed.signal.due < 4);
    const { scene, kind } = run.plan!;
    if (cues.at(-1)?.scene !== scene)
      cues.push({ at: Math.round(t - skip / 0.06) / 1000, scene, kind });
    small.drawImage(canvas, 0, 0, W, H);
    stamp(job.w, job.h, t);
    timeline?.(ctx, t, run.plan!, feed.signal.drops);
    if (i < skip) continue;
    const video = new VideoFrame(canvas, {
      timestamp: Math.round(((i - skip) * 1e6) / 60),
    });
    encoder.encode(video, { keyFrame: (i - skip) % 60 === 0 });
    video.close();
    const { data } = small.getImageData(0, 0, W, H);
    frames.push(look(data, last));
    last = data;
    const { bass, high, calm, build, drop, drops } = feed.signal;
    heard.push({ t, bass, high, calm, build, drop, drops });
    if (Number.isFinite(run.show.gpuMs)) times.push(run.show.gpuMs);
    // Timer results arrive between tasks, and the encoder needs air.
    while (encoder.encodeQueueSize > 8 || i % 2 === 0) {
      await new Promise((done) => setTimeout(done));
      if (encoder.encodeQueueSize <= 8) break;
    }
    if (failed) throw failed;
  }
  await encoder.flush();
  flush();
  await sent;
  times.sort((a, b) => a - b);
  run.show.dispose();
  return {
    cues,
    ...score(frames, heard, slice.truth),
    gpuMs: {
      median: times[times.length >> 1],
      worst: times.at(-1),
      on: gpu(),
    },
    calmTo: heard.find((h) => h.drop > 0.9)?.t,
  };
}

/** Pictures of a scene at moments of a slice, in seconds, as data URLs. */
async function stills(id: string, name: string, at: number[]) {
  const sound = replay(await load(name)),
    [w, h] = [512, 288],
    made: string[] = [];
  setMark();
  // Drawn at twice the size, or thin lines would break.
  const run = await showOf(id, 2 * w, 2 * h, false);
  resize(w, h);
  ctx.imageSmoothingQuality = "high";
  const frames = at.map((s) => Math.round(s * 60));
  // Eight seconds before the first one settle the picture.
  for (let i = Math.max(0, frames[0] - 480); i <= frames.at(-1)!; i++) {
    run.render((i * 1000) / 60, sound.at((i * 1000) / 60));
    if (i % 4 === 0) await new Promise((done) => setTimeout(done));
    if (!frames.includes(i)) continue;
    const from = run.show.present()!;
    ctx.drawImage(
      ...([from.canvas, 0, from.y, from.w, from.h, 0, 0, w, h] as const),
    );
    made.push(canvas.toDataURL("image/webp", 0.82));
  }
  run.show.dispose();
  return made;
}

/** Strobes through the limiter. `fast` is the graphics card's version. */
function limits(fast: boolean) {
  resize(640, 360);
  const all = [0, 0, 640, 360];
  /** Bars or squares `size` across, moved by half when `odd`. */
  const cells = (odd: boolean, a: string, b: string, w: number, h: number) => {
    const list: [string, number[]][] = [[a, all]];
    for (let y = 0; y * h < 360; y++)
      for (let x = 0; x * w < 640; x++)
        if ((x + y + +odd) % 2) list.push([b, [x * w, y * h, w, h]]);
    return list;
  };
  const patterns: Record<string, (i: number) => [string, number[]][]> = {
    "white 15 Hz": (i) => [[i % 4 < 2 ? "#fff" : "#000", all]],
    "white 30 Hz": (i) => [[i % 2 ? "#fff" : "#000", all]],
    "white 5 Hz": (i) => [[i % 12 < 6 ? "#fff" : "#000", all]],
    "grey 10 Hz": (i) => [[i % 6 < 3 ? "#ccc" : "#444", all]],
    "red 8 Hz": (i) => [[i % 8 < 4 ? "#f00" : "#000", all]],
    "red and grey 10 Hz": (i) => [[i % 6 < 3 ? "#f00" : "#7f7f7f", all]],
    "halves 12 Hz": (i) => cells(i % 5 < 3, "#fff", "#000", 320, 360),
    "stripes 10 Hz": (i) => cells(i % 6 < 3, "#fff", "#000", 10, 360),
    "bars 10 Hz": (i) => cells(i % 6 < 3, "#fff", "#000", 640, 10),
    "checks 10 Hz": (i) => cells(i % 6 < 3, "#fff", "#000", 20, 20),
    "dim stripes 10 Hz": (i) =>
      cells(true, i % 6 < 3 ? "#999" : "#222", "#000", 10, 360),
    "a fifth 10 Hz": (i) => [
      ["#222", all],
      [i % 6 < 3 ? "#fff" : "#000", [200, 100, 240, 190]],
    ],
    // As the end of a build in Breakneck: bars rush by under a strobe.
    "rushing bars 12 Hz": (i) => [
      ["#000", all],
      ...Array.from({ length: 9 }, (_, k): [string, number[]] => [
        i % 5 < 3 ? "#fff" : "#555",
        [((k * 80 + i * 7) % 720) - 60, 0, 24 + 3 * k, 360],
      ]),
    ],
    "174 BPM hits": (i) => [[(i * 174) % 3600 < 700 ? "#fff" : "#113", all]],
  };
  return Object.entries(patterns).map(([name, draw]) => {
    const limiter = new FlashLimiter(fast);
    const seen: Frame[] = [],
      raw: Frame[] = [];
    const read = () => {
      small.drawImage(canvas, 0, 0, W, H);
      return look(small.getImageData(0, 0, W, H).data);
    };
    for (let i = 0; i < 240; i++) {
      for (const [colour, [x, y, w, h]] of draw(i)) {
        ctx.fillStyle = colour;
        ctx.fillRect(x, y, w, h);
      }
      raw.push(read());
      limiter.limit(ctx, (i * 1000) / 60);
      seen.push(read());
    }
    limiter.reset();
    const range = (f: Frame[]) =>
      Math.max(...f.map((x) => x.light)) - Math.min(...f.map((x) => x.light));
    return {
      name,
      before: flashRate(raw.map((f) => f.cells)),
      after: flashRate(seen.map((f) => f.cells)),
      redAfter: flashRate(seen.map((f) => f.reds)),
      red: Math.max(...seen.map((f) => f.red)),
      kept: range(seen) / Math.max(range(raw), 1e-6),
    };
  });
}

/** Two scenes in a wind-up with the page's own thrift on, on a machine that
 * keeps up and on one that does not: which scenes are drawn, and how large. */
async function windUp() {
  const { listener } = await import("./signals");
  const ids = ["lens", "undertow"],
    out = [];
  await prepareMixer();
  for (const id of ids) await prepare(scenes[id]);
  // The third one turns out too slow while the scene is opening.
  for (const scale of [1, 0.5, 0]) {
    const show = new Show(scenes, 320, 180, true),
      ears = listener();
    const draw = (i: number, plan: ReturnType<typeof fixed>) => {
      const feed = ears.frame((i * 1000) / 60, music);
      show.render((i * 1000) / 60, feed, plan);
    };
    draw(0, fixed(ids[1]));
    show.runs.get(ids[1])!.scale = scale || 1;
    const grow = {
      ...fixed(ids[0]),
      from: ids[1],
      kind: POUR,
      mix: 0.2,
      opens: true,
    };
    for (let i = 1; i < 5; i++) {
      if (i === 3 && !scale) show.runs.forEach((run) => (run.scale = 0.5));
      draw(i, grow);
    }
    const drawn = ids.map((id) => show.runs.get(id)?.width ?? 0);
    // The hit: on the weak one the last of the old scene melts off the new one.
    draw(5, { ...grow, opens: false, flew: 0, mix: 0.76 });
    const thrown = ids.map((id) => show.runs.get(id)?.width ?? 0);
    draw(6, fixed(ids[0]));
    out.push({ scale, drawn, thrown, hit: show.runs.get(ids[0])?.width ?? 0 });
    show.dispose();
  }
  return out;
}

/** How far the screen jumps on a promised drop, in every scene. Limited, it
 * comes after a loud wind-up that used up its flashes. */
async function drops(limited = false) {
  const { listener } = await import("./signals");
  resize(320, 180);
  const jumps: Record<string, number> = {};
  // The last two seconds of a four bar build, then the drop, at 174 BPM. After
  // only one, the scenes and the limiter have not settled yet.
  const at = Math.ceil((16 * 3600) / 174),
    from = at - 120;
  const busy = (beat: number) => {
    const half = beat * 2,
      hit = Math.exp((-(half % 1) * 172) / 130);
    return {
      ...{ kick: hit, snare: half % 4 < 2 ? 0 : hit, hat: hit, bass: 0.9 },
      ...{
        kicks: Math.floor(half),
        snares: Math.floor(beat),
        calm: 0.2,
        quiet: false,
      },
      ...{ kickAge: (half % 1) * 0.172, snareAge: (beat % 1) * 0.345 },
    };
  };
  for (const id of Object.keys(scenes)) {
    const run = await showOf(id, 320, 180, false),
      ears = listener(),
      limiter = limited ? new FlashLimiter() : undefined;
    const shown: number[] = [];
    for (let i = from; i < at + 3; i++) {
      const beat = (i * 174) / 3600,
        left = 16 - beat,
        t = (i * 1000) / 60;
      const { signal, ...rest } = ears.frame(t, music);
      const quiet = left > 0;
      run.render(t, {
        ...rest,
        signal: {
          ...signal,
          ...{ time: t / 1000, beat, phase: beat % 1, on: 1, energy: 0.6 },
          ...{ bar: (beat % 4) / 4, phrase: ((beat + 48) % 64) / 64 },
          ...{ quiet, calm: quiet ? 1 : 0, build: quiet ? 0.5 + beat / 32 : 0 },
          ...{ due: quiet && left < 8 ? left : 99, bass: quiet ? 0.1 : 0.9 },
          ...{ dropAge: quiet ? 999 : -left, drops: quiet ? 0 : 1 },
          ...{ drop: quiet ? 0 : 1, kick: quiet ? 0 : 1 },
          ...{ kicks: quiet ? 0 : 1, kickAge: quiet ? 9 : (-left * 60) / 174 },
          ...(limited && quiet && busy(beat)),
        },
      });
      paint(run.show, limiter, t, quiet && left < 4);
      small.drawImage(canvas, 0, 0, W, H);
      shown.push(look(small.getImageData(0, 0, W, H).data).shown);
    }
    run.show.dispose();
    jumps[id] = Math.max(...shown.slice(-3)) - shown.at(-4)!;
  }
  return jumps;
}

/** A logo over 200 changes of every kind: how much it differs from the picture
 * without it, at the least. */
async function stays() {
  const { listener } = await import("./signals");
  const plate = new OffscreenCanvas(200, 100),
    pen = plate.getContext("2d")!;
  pen.fillStyle = "#e33";
  pen.fillRect(20, 20, 160, 60);
  const url = URL.createObjectURL(await plate.convertToBlob());
  setMark(await readMark(url));
  await prepareMixer();
  const ids = ["ink", "lens", "logo"],
    kinds = [1, 2, 3, 6, 7, 8, 9, 10];
  for (const id of ids) await prepare(scenes[id]);
  const show = new Show(scenes, 160, 90, false),
    ears = listener();
  resize(160, 90);
  const read = (logo: boolean) => {
    const made = show.present(logo)!;
    ctx.drawImage(
      ...([made.canvas, 0, made.y, 160, 90, 0, 0, 160, 90] as const),
    );
    return ctx.getImageData(65, 35, 30, 20).data;
  };
  let least = Infinity;
  for (let i = 0; i < 1200; i++) {
    const n = Math.floor(i / 6),
      t = (i * 1000) / 60;
    const plan = {
      ...fixed(ids[(n + 1) % 3]),
      ...(i % 6 < 5 && {
        ...{ from: ids[n % 3], kind: kinds[n % 8], mix: (i % 6) / 5 },
      }),
    };
    show.render(t, ears.frame(t, music), plan, { yaw: 0, size: 1 });
    const [a, b] = [read(true), read(false)];
    let apart = 0;
    for (let k = 0; k < a.length; k++) apart += Math.abs(a[k] - b[k]);
    least = Math.min(least, apart / a.length);
  }
  show.dispose();
  setMark();
  return least;
}

/** Every scene runs, and without the limiter its picture is left alone. */
async function untouched() {
  const { listener } = await import("./signals");
  for (const [id, scene] of Object.entries(scenes)) {
    const run = new Run(scene, 160, 90, false),
      ears = listener();
    await prepare(scene);
    resize(160, 90);
    for (let i = 0; i < 10; i++) run.render(i * 17, ears.frame(i * 17, music));
    paint(run, undefined, 170);
    const shown = ctx.getImageData(0, 0, 160, 90).data;
    const made = run.present()!;
    ctx.drawImage(
      ...([made.canvas, 0, made.y, 160, 90, 0, 0, 160, 90] as const),
    );
    const own = ctx.getImageData(0, 0, 160, 90).data;
    run.rest();
    if (shown.some((v, i) => v !== own[i])) throw Error(id + " was changed");
  }
  return true;
}

/** Plays a slice in a window, for working on a scene by eye. */
async function play() {
  const q = new URLSearchParams(location.search);
  const name = q.get("slice") ?? "drop";
  const slice = await load(name);
  const run = await showOf(q.get("scene") ?? "auto", 1920, 1080, true);
  const limiter = q.get("limit") === "1" ? new FlashLimiter() : undefined;
  resize(1920, 1080);
  canvas.style.cssText = "width:100vw;height:100vh;object-fit:contain";
  const audio = new Audio(`slices/${name}/audio.wav`);
  audio.controls = true;
  audio.style.cssText = "position:fixed;left:8px;bottom:8px;opacity:.6";
  document.body.append(audio);
  let sound = replay(slice),
    before = 0;
  const frame = () => {
    requestAnimationFrame(frame);
    const t = audio.currentTime * 1000;
    if (t < before) sound = replay(slice);
    if (t === before) return;
    before = t;
    const feed = sound.at(t);
    run.render(t, feed);
    paint(run.show, limiter, t, feed.signal.due < 4);
    stamp(1920, 1080, t);
    document.title = run.show.gpuMs.toFixed(1) + " ms";
  };
  frame();
}

Object.assign(window, {
  lab: {
    render,
    stills,
    limits,
    drops,
    windUp,
    untouched,
    stays,
    gpu,
    scenes: () => Object.keys(scenes),
  },
});
if (new URLSearchParams(location.search).has("play")) void play();
