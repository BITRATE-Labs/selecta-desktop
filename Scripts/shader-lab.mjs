// Renders shader scenes from a recorded take, exactly and with sound.
//   node Scripts/shader-lab.mjs <scene> [slice ...] [--limit] [--from s]
//        [--seconds s] [--size 1280x720] [--out folder]
//        [--intensity 0.5] [--seed 1]
//   "auto" as the scene is the director.
//   node Scripts/shader-lab.mjs --play        live in your own browser
// Slices come from Scripts/shader-slices.mjs (drop, full and blend). Each run
// leaves clip.mp4, sheet.png (24 moments), motion.png (frames in a row from a
// kick) and score.json in work/lab/<scene>/<slice>.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "vite";

const root = path.join(import.meta.dirname, "..");
export const browsers = [
  process.env.SELECTA_BROWSER,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].filter((p) => p && fs.existsSync(p));

/**
 * A page with the lab loaded in a headless GPU browser. Direct3D hands out a
 * slow software card when it cannot open the real one, so try Vulkan next: it
 * also finds a second GPU. SELECTA_LAB_GPU replaces the browser flags tried,
 * such as "--use-angle=d3d11 --use-adapter-luid=0,130789". `any` takes the first that
 * draws at all, for tests of what is drawn rather than how fast.
 */
export async function openLab({ any = false, ...options } = {}) {
  const [d3d, vulkan] = ["--use-angle=d3d11", "--use-angle=vulkan"];
  const asked = process.env.SELECTA_LAB_GPU;
  const backends = asked ? [asked] : [d3d, vulkan, vulkan, d3d];
  for (const [i, angle] of backends.entries()) {
    const lab = await launch({ ...options, angle });
    if (!lab.run) return lab;
    const gpu = await lab.run("lab.gpu()");
    if (
      any ||
      i + 1 === backends.length ||
      (gpu && !/Basic Render|SwiftShader/.test(gpu))
    )
      return lab;
    console.error(`${angle} gave ${gpu || "no WebGL"}. Trying the next.`);
    await lab.close();
  }
}
async function launch({ headless = true, angle }) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "selecta-lab-"));
  let video = [];
  const server = await createServer({
    configFile: false,
    root,
    logLevel: "error",
    cacheDir: path.join(temp, "vite"),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: "127.0.0.1", port: 5290, hmr: false, watch: null },
    plugins: [
      {
        name: "lab",
        configureServer: ({ middlewares }) =>
          void middlewares.use((req, res, next) => {
            const url = new URL(req.url, "http://lab");
            const slice =
              /^\/slices\/([a-z0-9-]+)\/(slice\.json|audio\.wav)$/.exec(
                url.pathname,
              );
            if (url.pathname === "/lab/video") {
              req.on("data", (d) => video.push(d));
              req.on("end", () => res.end());
            } else if (url.pathname === "/") {
              res.setHeader("Content-Type", "text/html");
              res.end(
                `<!doctype html><title>Shader lab</title><body style="margin:0;background:#000"><canvas></canvas><script type="module" src="/src/shader/lab.ts"></script>`,
              );
            } else if (slice) {
              const file = path.join(root, "work/slices", slice[1], slice[2]);
              if (!fs.existsSync(file)) {
                res.statusCode = 404;
                return res.end();
              }
              const size = fs.statSync(file).size;
              const from = Number(
                /bytes=(\d+)/.exec(req.headers.range)?.[1] ?? 0,
              );
              if (req.headers.range) {
                res.statusCode = 206;
                res.setHeader(
                  "Content-Range",
                  `bytes ${from}-${size - 1}/${size}`,
                );
              }
              res.setHeader("Accept-Ranges", "bytes");
              fs.createReadStream(file, { start: from }).pipe(res);
            } else next();
          }),
      },
    ],
  });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  if (!headless) return { url };
  if (!browsers.length) throw Error("The shader lab needs Chrome or Edge.");
  const browser = spawn(
    browsers[0],
    [
      ...["--headless=new", "--remote-debugging-port=0", "--no-first-run"],
      ...["--user-data-dir=" + path.join(temp, "profile"), "--mute-audio"],
      ...[...angle.split(" "), "--ignore-gpu-blocklist"],
      ...["--disable-gpu-vsync", "--disable-background-timer-throttling"],
      url,
    ],
    { stdio: "ignore", windowsHide: true },
  );
  const wait = async (what, test) => {
    for (let i = 0; i < 300; i++) {
      const found = await test().catch(() => undefined);
      if (found) return found;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw Error("Timed out waiting for " + what);
  };
  const port = await wait("the browser", async () =>
    Number(
      fs
        .readFileSync(path.join(temp, "profile/DevToolsActivePort"), "utf8")
        .split("\n")[0],
    ),
  );
  const target = await wait("the page", async () =>
    (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(
      (t) => t.type === "page" && t.url.startsWith(url),
    ),
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done) => (socket.onopen = done));
  let id = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) pending.get(m.id)?.(m);
    else if (m.method === "Runtime.exceptionThrown")
      console.error(m.params.exceptionDetails.exception?.description);
  };
  const send = (method, params = {}) =>
    new Promise((done) => {
      pending.set(++id, done);
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  const run = async (expression) => {
    const { result } = await send("Runtime.evaluate", {
      ...{ expression, awaitPromise: true, returnByValue: true },
    });
    if (result.exceptionDetails)
      throw Error(
        result.exceptionDetails.exception?.description ?? "The page failed",
      );
    return result.result.value;
  };
  await wait("the lab", () => run("!!window.lab"));
  return {
    run,
    takeVideo() {
      const all = Buffer.concat(video);
      video = [];
      return all;
    },
    async close() {
      const gone = new Promise((done) => browser.once("exit", done));
      await Promise.race([
        send("Browser.close"),
        new Promise((done) => setTimeout(done, 2000)),
      ]);
      await Promise.race([gone, new Promise((done) => setTimeout(done, 4000))]);
      browser.kill();
      await server.close();
      try {
        fs.rmSync(temp, { recursive: true, force: true, maxRetries: 9 });
      } catch {
        // The browser can hold its profile a little longer. It is in Temp.
      }
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => {
    const i = args.indexOf("--" + name);
    if (i < 0) return fallback;
    return args.splice(i, 2)[1];
  };
  const toggle = (name) => {
    const i = args.indexOf("--" + name);
    if (i >= 0) args.splice(i, 1);
    return i >= 0;
  };
  if (toggle("play")) {
    const { url } = await openLab({ headless: false });
    console.log(url + "?play&scene=auto&slice=drop  (&limit=1)");
    return;
  }
  const limit = toggle("limit");
  const from = Number(flag("from", 0)),
    asked = flag("seconds"),
    intensity = Number(flag("intensity", 1)),
    seed = Number(flag("seed", 1)),
    [w, h] = flag("size", "1920x1080").split("x").map(Number),
    base = flag("out", path.join(root, "work/lab"));
  const [scene, ...slices] = args;
  if (!scene) throw Error("Name a scene: a file in src/shader/scenes.");
  const lab = await openLab();
  try {
    for (const slice of slices.length ? slices : ["drop", "full", "blend"]) {
      const began = performance.now();
      const file = path.join(root, "work/slices", slice, "slice.json");
      const { seconds: whole, truth } = JSON.parse(
        fs.readFileSync(file, "utf8"),
      );
      const seconds = Math.min(Number(asked ?? whole), whole - from);
      const result = await lab.run(
        `lab.render(${JSON.stringify({ scene, slice, w, h, from, seconds, limit, intensity, seed })})`,
      );
      const out = path.join(base, scene, slice + (limit ? "-limited" : ""));
      fs.mkdirSync(out, { recursive: true });
      const raw = path.join(out, "raw.h264"),
        clip = path.join(out, "clip.mp4");
      fs.writeFileSync(raw, lab.takeVideo());
      const ffmpeg = (...a) =>
        execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...a], {
          // Its font search complains on Windows, then finds one anyway.
          stdio: ["ignore", "ignore", "pipe"],
        });
      ffmpeg(
        ...["-r", "60", "-i", raw, "-ss", String(from), "-t", String(seconds)],
        ...["-i", path.join(root, "work/slices", slice, "audio.wav")],
        ...["-c:v", "copy", "-c:a", "aac", "-b:a", "256k", clip],
      );
      fs.rmSync(raw);
      const stamp =
        "drawtext=text='%{pts\\:flt}':x=8:y=8:fontsize=22:fontcolor=white:box=1:boxcolor=black@.6";
      const every = seconds / 24;
      ffmpeg(
        ...["-i", clip, "-frames:v", "1", "-vf"],
        `select=isnan(prev_selected_t)+gte(t-prev_selected_t\\,${every - 0.004}),scale=480:-1,${stamp},tile=6x4`,
        path.join(out, "sheet.png"),
      );
      // Neighbouring frames from just before a kick with the bass in.
      const after = (result.calmTo ?? from * 1000) + 1500;
      const kick = (truth.kick.find((k) => k > after) ?? after) / 1000 - from;
      const at = Math.max(0, Math.min(seconds - 0.4, kick - 0.034));
      ffmpeg(
        ...["-ss", at.toFixed(3), "-i", clip, "-frames:v", "1", "-vf"],
        `scale=640:-1,${stamp},tile=4x4`,
        path.join(out, "motion.png"),
      );
      result.wallSeconds = Math.round((performance.now() - began) / 100) / 10;
      fs.writeFileSync(
        path.join(out, "score.json"),
        JSON.stringify(result, null, 2) + "\n",
      );
      const f = result.follows;
      const both = (x) => `${x.light}/${x.motion}`;
      console.log(
        `${scene} ${slice}${limit ? " limited" : ""}: light/motion follows kick ${both(f.kick)}, drums ${both(f.drums)}, bass ${both(f.bass)}, highs ${both(f.highs)}; pulse ${result.pulse}; flashes ${result.flashes.rate}/s (${Math.round(result.flashes.area * 100)}% above 3), red ${result.redFlashes.rate}/s; drop jumps ${result.dropJumps.join(" ") || "none"}; GPU ${result.gpuMs.median?.toFixed(2)} ms (worst ${result.gpuMs.worst?.toFixed(2)}); ${result.wallSeconds} s`,
      );
      if (scene === "auto")
        console.log(
          "  " + result.cues.map((c) => `${c.at} ${c.scene}`).join(", "),
        );
      if (result.breakdownToDrop)
        console.log("  breakdown to drop", result.breakdownToDrop);
      console.log("  " + out);
    }
  } finally {
    await lab.close();
  }
}
if (import.meta.main) await main();
