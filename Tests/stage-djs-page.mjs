// The built Stage page with DJs on it, as OBS and the stream get it: a stream
// layout saved before the DJ layer, one slow logo and one that is missing.
// Run `npm run build` first. node Tests/stage-djs-page.mjs [folder]
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import process from "node:process";
import { clearInterval, setInterval } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { browser } from "../web/cdp.mjs";
import { beatFrames, demoPacket, fakeBins } from "../src/stage-demo.ts";
import { streamDjs } from "../src/stage-layout.ts";
import { streamLayout } from "../src/stream-layout.ts";
import { casts, logos } from "./dj-logos.mjs";

const temp = mkdtempSync(join(tmpdir(), "selecta-stage-djs-"));
const shots = process.argv[2] ? resolve(process.argv[2]) : temp;
mkdirSync(shots, { recursive: true });
const rust = readFileSync("src-tauri/src/desk/stage.rs", "utf8");
const csp = /const CSP: &str = "([^"]+)"/.exec(rust)[1];
const types = { ".js": "text/javascript", ".css": "text/css" };
const layout = {
  ...streamLayout,
  zones: [...streamLayout.zones, streamDjs],
};
let revision = 1;
let djs = casts.logos.slice(0, 2);
let black = false;
const asked = [];
const began = performance.now();
const packet = (first) => {
  const at = Math.round((performance.now() - began) * 48) + 33 * beatFrames;
  const base = demoPacket(at);
  return {
    ...base,
    count: 4,
    decks: base.decks.map((d, i) => ({
      ...d,
      private: false,
      pos: (at - i * 6 * beatFrames) % (64 * beatFrames),
      playing: i < Math.min(djs.length, 4),
      level: i < djs.length ? 0.9 - i * 0.15 : 0,
      title: ["Paper Lanterns", "Night Bus", "Undertone", "Glass Harbour"][i],
      artist: ["Orla Finch", "Tern", "Copper Yard", "Ninefold"][i],
    })),
    djs,
    black,
    ...(first && { shows: { simple: { revision, layout, fadeMs: 400 } } }),
  };
};
const streams = new Set();
const say = (first) => {
  for (const res of streams)
    res.write(`data: ${JSON.stringify(packet(first))}\n\n`);
};
const server = createServer(async (req, res) => {
  const name = new URL(req.url, "http://x").pathname.replace(/^\/token\//, "");
  const send = (type, body) => {
    res.writeHead(200, {
      "content-type": type,
      ...(type === "text/html" && { "content-security-policy": csp }),
    });
    res.end(body);
  };
  if (name === "state") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    streams.add(res);
    res.on("close", () => streams.delete(res));
    return say(true);
  }
  if (name === "seen") return res.writeHead(204).end();
  if (name.startsWith("wave/")) return send("application/octet-stream", "");
  if (name.startsWith("dj/")) {
    const ref = name.slice(3);
    asked.push(ref);
    if (ref.startsWith("kite-hour")) await delay(3000);
    if (logos[ref]?.startsWith("data:image/svg+xml,"))
      return send(
        "image/svg+xml",
        Buffer.from(decodeURIComponent(logos[ref].split(",")[1])),
      );
    return res.writeHead(404).end();
  }
  try {
    const body = readFileSync(join(resolve("dist"), name || "stage.html"));
    send(types[extname(name)] ?? "text/html", body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
const tick = setInterval(() => say(false), 33);
let edge;
try {
  edge = await browser(join(temp, "profile"), shots, ["--mute-audio"]);
  const { call, evaluate: e, shot } = edge.page;
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `const image=CanvasRenderingContext2D.prototype.drawImage;
      window.drawn=new Map();
      CanvasRenderingContext2D.prototype.drawImage=function(source,...at){
        if(at.length===4 && source.tagName==="CANVAS")
          drawn.set(at.map(Math.round).join(), performance.now());
        return image.call(this,source,...at)};
      window.tiles=()=>[...drawn].filter(([key,t])=>performance.now()-t<250 && key.split(",")[1]<330 && key.split(",")[2]<596 && +key.split(",")[2]>90).length;`,
  });
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/token/?live=simple`,
  });
  const count = async (n) => {
    for (let i = 0; i < 100; i++) {
      if ((await e("window.tiles?.()")) === n) return;
      await delay(100);
    }
    throw Error(
      `Expected ${n} tiles, saw ${await e("[...drawn.keys()].join(' ')")}. ${edge.logs}`,
    );
  };
  await count(2);
  await delay(900);
  await shot("stream-2");
  // A new visual or a Take keeps the tiles and asks for nothing again.
  revision++;
  say(true);
  await delay(900);
  await count(2);
  djs = [...casts.logos.slice(0, 4), casts.extremes[6]];
  await count(5);
  await shot("stream-5-loading");
  await delay(3500);
  await shot("stream-5");
  djs = casts.logos;
  await count(8);
  await delay(1200);
  await shot("stream-8");
  djs = casts.logos.slice(0, 1);
  await delay(1500);
  await count(8);
  await count(1);
  await delay(900);
  await shot("stream-1");
  djs = [];
  await count(0);
  // A held blackout takes the whole picture, mark included, and lets go.
  const lit = () =>
    e(`(()=>{const c=document.querySelector("canvas"),
      x=new OffscreenCanvas(c.width,c.height).getContext("2d",{willReadFrequently:true});
      x.drawImage(c,0,0);const d=x.getImageData(0,0,c.width,c.height).data;
      let n=0;for(let i=0;i<d.length;i+=4)if(d[i]+d[i+1]+d[i+2]>24)n++;return n})()`);
  const before = await lit();
  assert.ok(before > 1000, "a picture to darken: " + before);
  await shot("before-black");
  black = true;
  await delay(400);
  assert.equal(await lit(), 0);
  await shot("black");
  black = false;
  await delay(400);
  assert.ok((await lit()) > 1000);
  assert.equal(new Set(asked).size, asked.length, asked.join());
  assert.ok(asked.includes("broken/p8"));
  // The missing logo is a plain 404. Nothing else may go wrong.
  assert.deepEqual(
    edge.logs.filter((line) => !line.includes("404")),
    [],
  );
  console.log(
    "The Stage page shows DJs, reads each logo once, goes black on request and stays calm.",
  );
} finally {
  clearInterval(tick);
  edge?.close();
  server.close();
  server.closeAllConnections();
}
