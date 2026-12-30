// Selecta's window and its Stage server, stood in for by Node, with a made-up
// camera from a video file. No real camera can open: the browser runs with
// --use-fake-device-for-media-stream.
import { Buffer } from "node:buffer";
import { createReadStream, existsSync, mkdirSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { clearInterval, setInterval } from "node:timers";
import { URL } from "node:url";
import { browser } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";

const token = "ab".repeat(16);
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".webp": "image/webp",
  ".webm": "video/webm",
  ".svg": "image/svg+xml",
};
const dist = resolve("dist");
const id = (i) => String(i + 1).repeat(64);
const titles = [
  ["Midnight Circuit", "North Line"],
  ["Secret Weapon", "Crate 02"],
  ["Cut Through", "Echo Lane"],
  ["Break Signal", "Clear Tape"],
];
const beat = (48000 * 60) / 174;
function bins(seed) {
  const n = 256 * 48,
    out = Buffer.alloc(n * 4);
  for (let b = 0; b < n; b++) {
    const at = b / 48,
      bar = at % 4;
    const kick = Math.exp(-Math.min(bar, (bar + 1.5) % 4) * 10);
    const snare = Math.exp(-((bar + 1) % 2) * 13);
    const hat = Math.exp(-(at % 0.5) * 14);
    const bass = 0.14 + 0.72 * kick + 0.1 * Math.sin(at * 4 + seed);
    const mid = 0.22 + 0.62 * snare,
      high = 0.12 + 0.6 * hat;
    out.set(
      [Math.max(bass, mid, high), bass, mid, high].map((v) => 255 * v),
      b * 4,
    );
  }
  return out;
}

export async function rig(folder, { video, flags = [], media, input } = {}) {
  mkdirSync(folder, { recursive: true });
  const desk = {
    camera: { on: false, start: false },
    sent: [],
    shows: {},
    library: {},
    layouts: {},
    exported: undefined,
    jpeg: undefined,
    at: 0,
    count: 0,
    pages: 0,
  };
  const webcam = (l) => l?.zones.some((z) => z.content === "webcam");
  const live = () => Object.values(desk.shows).some((s) => webcam(s.layout));
  const files = media ? readdirSync(media) : [];
  const began = performance.now();
  const packet = () => {
    const at = Math.round((performance.now() - began) * 48),
      now = (at / beat) % 256;
    const kick = Math.exp(-(now % 1) * 5);
    return {
      at,
      count: 4,
      decks: titles.map(([title, artist], i) => ({
        id: id(i),
        rev: 1,
        pos: at % Math.round(256 * beat),
        speed: i < 2 ? 1 : 0,
        remaining: 0,
        loop_in: 0,
        loop_out: 0,
        starts: 1,
        length: Math.round(256 * beat),
        bpm: 174,
        beat,
        grid: 0,
        cue: 0,
        drop: 64 * beat,
        key: "8A",
        title,
        artist,
        loaded_by: "Rae",
        playing: i < 2,
        private: false,
        level: [0.85, 0.5, 0, 0][i],
      })),
      cross: 0.5,
      master: 0.9,
      spectrum: Array.from({ length: 30 }, (_, i) =>
        i < 9 ? -34 + 22 * kick : -38 + 9 * Math.sin(now * 3 + i),
      ),
    };
  };
  const commands = {
    stage: (req) =>
      req.spoutInput && input
        ? input.command(req)
        : { enabled: true, url: stage, clients: desk.pages },
    camera({ action, on }) {
      if (action === "open") desk.camera.on = true;
      if (action === "close") {
        desk.camera.on = false;
        desk.off = Date.now();
        desk.jpeg = undefined;
        desk.count++;
      }
      if (action === "start") desk.camera.start = on;
      return { ...desk.camera, live: live() };
    },
    visuals(req) {
      if (req.action === "list")
        return {
          media: files,
          layouts: desk.layouts,
          shows: desk.shows,
          library: desk.library,
        };
      if (req.action === "save") desk.library = req.library;
      if (req.action === "export_layout") desk.exported = req.data;
      if (req.action !== "take") return null;
      return (desk.shows[req.venue] = {
        revision: (desk.shows[req.venue]?.revision ?? 0) + 1,
        layout: req.layout,
        fadeMs: req.fadeMs,
      });
    },
  };
  const body = async (req) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    return Buffer.concat(parts);
  };
  function streamState(res) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    let sent;
    const timer = setInterval(() => {
      const p = packet(),
        shows = JSON.stringify(desk.shows);
      if (shows !== sent) p.shows = desk.shows;
      sent = shows;
      res.write("data: " + JSON.stringify(p) + "\n\n");
    }, 33);
    desk.pages++;
    return res.on("close", () => (desk.pages--, clearInterval(timer)));
  }

  // As src-tauri/src/desk/stage.rs sends it.
  function streamCamera(res) {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    let seen = -1,
      told = 0;
    const timer = setInterval(() => {
      if (!live()) return res.end();
      // A page that falls behind skips pictures.
      if (res.writableLength) return;
      const fresh = desk.jpeg && Date.now() - desk.at < 1000;
      if (seen !== desk.count && fresh) {
        const size = Buffer.alloc(4);
        size.writeUInt32BE(desk.jpeg.length);
        res.write(Buffer.concat([size, desk.jpeg]));
        told = Date.now();
      } else if (seen !== desk.count || Date.now() - told > 1000) {
        res.write(Buffer.alloc(4));
        told = Date.now();
      }
      seen = desk.count;
    }, 2);
    return res.on("close", () => clearInterval(timer));
  }

  function stageResource(rest, res, file, send) {
    const [head, tail] = rest.split("/");
    if (!rest) return file(join(dist, "stage.html"));
    if (head === "assets") return file(join(dist, rest));
    if ((head === "image" || head === "media") && media)
      return file(join(media, tail));
    if (head === "wave")
      return send("application/octet-stream", bins(+tail[0]));
    if (head === "state") return streamState(res);
    if (head === "camera" && live()) return streamCamera(res);
    res.writeHead(404).end();
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (mime, data) =>
      res
        .writeHead(200, { "content-type": mime, "cache-control": "no-store" })
        .end(data);
    const file = (path) =>
      existsSync(path) && extname(path)
        ? (res.writeHead(200, {
            "content-type": types[extname(path)] ?? "application/octet-stream",
          }),
          createReadStream(path).pipe(res))
        : res.writeHead(404).end();
    // The real Stage server has no assets at the root. A worker that drops
    // the token from its URL must fail here too.
    const stageRequest = req.headers.host?.startsWith("127.0.0.1:");
    if (stageRequest && !url.pathname.startsWith("/" + token + "/"))
      return res.writeHead(404).end();
    if (url.pathname === "/desk") {
      const ask = JSON.parse(await body(req));
      desk.sent.push(ask);
      return send("text/json", JSON.stringify(commands[ask.cmd](ask) ?? null));
    }
    if (url.pathname === "/frame") {
      const jpeg = await body(req);
      if (!desk.camera.on || jpeg[0] !== 0xff) return res.writeHead(409).end();
      Object.assign(desk, { jpeg, at: Date.now(), count: desk.count + 1 });
      return res.writeHead(200).end();
    }
    if (!url.pathname.startsWith("/" + token))
      return file(join(dist, decodeURIComponent(url.pathname)));
    const rest = decodeURIComponent(url.pathname.slice(token.length + 2));
    if (rest === "spout" && input) return input.frame(req, res);
    return stageResource(rest, res, file, send);
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  // Two sites, as in the app: the monitors run beside the window, not in it.
  const { port } = server.address();
  const origin = "http://localhost:" + port;
  const stage = `http://127.0.0.1:${port}/${token}/`;
  const wired = `${mock}
{const old=window.__TAURI_INTERNALS__.invoke;
const post=(url,body)=>fetch(url,{method:"POST",body});
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 if(cmd==="camera_frame"){const r=await post("/frame",a);if(!r.ok)throw Error("The camera is off");return null;}
 if(cmd==="request"&&["stage","visuals","camera"].includes(a.req.cmd))return (await post("/desk",JSON.stringify(a.req))).json();
 if(cmd==="request"&&a.req.cmd==="features")return {kind:"release",on:{stage:true},list:[]};
 return old(cmd,a);};
// Faults a made-up camera cannot have by itself.
window.opened=[];window.fault="";
const media=navigator.mediaDevices;
if(media){const real=media.getUserMedia.bind(media);
media.getUserMedia=async(c)=>{if(window.fault)throw new DOMException("test",window.fault);const s=await real(c);window.opened.push(s.getVideoTracks()[0]);return s;};}}`;
  const edge = await browser(join(folder, "profile"), folder, [
    "--mute-audio",
    "--use-fake-device-for-media-stream=device-count=2",
    ...(video ? ["--use-file-for-fake-video-capture=" + resolve(video)] : []),
    ...(flags.length ? flags : ["--disable-gpu"]),
  ]);
  // OBS: a browser of its own, which never sees the window's.
  const viewer = await browser(join(folder, "obs-profile"), folder, [
    "--mute-audio",
    // The processor draws the green screen, so the test needs no card.
    ...(flags.length
      ? flags
      : ["--disable-gpu", "--enable-unsafe-swiftshader"]),
  ]);
  await viewer.page.call("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const { call } = edge.page;
  const permit = (setting) =>
    call("Browser.setPermission", {
      permission: { name: "camera" },
      setting,
      origin,
    });
  await permit("granted");
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: wired });
  return {
    desk,
    edge,
    obs: viewer.page,
    origin,
    stage,
    permit,
    close() {
      edge.close();
      viewer.close();
      server.closeAllConnections();
      server.close();
    },
  };
}
