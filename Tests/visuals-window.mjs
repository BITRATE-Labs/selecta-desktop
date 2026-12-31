// The Visuals window with a made-up set, a stand-in desk and the real Stage
// page: the tiles, the Director's pace, the logo and the sizes of screen. Run
// `npm run build` first. The layer checks generate two silent WebMs with ffmpeg.
// With --gpu the live picture is a real one.
// Usage: node Tests/visuals-window.mjs [png folder] [--gpu]
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { URL } from "node:url";
import { setInterval, clearInterval } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { made } from "../Scripts/visual-pictures.mjs";
import { mutateLayouts } from "../src/visual-layout-store.ts";
import { controls } from "../web/cdp.mjs";
import { visualDesk } from "./visuals-harness.mjs";
import { checkLayerMixer, mixerMedia } from "./visual-mixer.mjs";
import { checkVisibility } from "./visual-visibility.mjs";
import { checkLayerEdit } from "./visual-layer-edit.mjs";
import { checkPlaying } from "./visual-playing.mjs";
import { checkStream } from "./visual-stream.mjs";
import { checkRoomLayer } from "./visual-room-layer.mjs";
import { checkSceneControls } from "./visual-scene-controls.mjs";
import { checkLighting } from "./lighting-view.mjs";
import { checkTransitions } from "./visual-transitions.mjs";
import { checkMonitors } from "./wave-monitors.mjs";
import { fakeBroadcast, streamingUI } from "./streaming-ui.mjs";

const args = process.argv.slice(2),
  gpu = args.includes("--gpu");
const token = "/" + "ab".repeat(16) + "/";
const set = made(),
  bins = Buffer.from(set.bins.made, "base64");
const layer = (id, content, rect, more) => ({
  ...{ id, content, rect, inset: 0, overlay: true, ...more },
});
const file = (name, zones) => ({ name, size: [1280, 720], zones });
const full = [0, 0, 1280, 720];
/** What the desk keeps, as src-tauri/src/desk/visuals.rs does. */
const desk = {
  media: [],
  layouts: {
    "with-waveform": file("with-waveform", [
      { id: "show", content: "shader", rect: full, inset: 0 },
      layer("wave", "waveform", [0, 640, 1280, 80]),
    ]),
    "two-halves": file("two-halves", [
      { id: "a", content: "shader", scene: "ink", rect: [0, 0, 640, 720] },
      { id: "b", content: "shader", scene: "star", rect: [640, 0, 640, 720] },
    ]),
    "with-webcam": file("with-webcam", [
      { id: "show", content: "shader", rect: full, inset: 0 },
      layer("dj", "webcam", [900, 40, 320, 180]),
    ]),
  },
  shows: {},
  logo: { src: null, on: true, size: 1, mark: true },
  director: { every: 8, uses: {}, scene: null, asked: 0 },
};
/** The desk keeps and answers every object in the order of its names. */
const ordered = (v) =>
  Array.isArray(v)
    ? v.map(ordered)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, ordered(v[k])]),
        )
      : v;
const asked = [];
let slow = 0;
let soloDj = "";
let listenerCode;
const roomLayers = {};
const lighting = {};
function command(v) {
  asked.push(v);
  const { action, ...rest } = v;
  if (action === "list") return desk;
  if (action === "dmx") {
    lighting.dmx = v.state ?? undefined;
    return null;
  }
  if (action === "listener_link") {
    if (!v.venue) listenerCode = v.code;
    else if (v.code)
      roomLayers[v.venue] = {
        code: v.code,
        first: v.revision,
        last: v.revision,
      };
    else delete roomLayers[v.venue];
    return null;
  }
  if (action === "solo_dj") {
    soloDj = v.name;
    return null;
  }
  if (action === "logo") return Object.assign(desk.logo, rest);
  if (action === "director") {
    const { uses, ...other } = rest;
    Object.assign(desk.director, other);
    Object.assign(desk.director.uses, uses);
    if (v.scene) desk.director.asked++;
    return desk.director;
  }
  if (action === "layout")
    return (desk.savedLayouts = mutateLayouts(desk.savedLayouts, v));
  if (action !== "take") return null;
  const revision = (desk.shows[v.venue]?.revision ?? 0) + 1;
  return (desk.shows[v.venue] = {
    ...{ revision, layout: ordered(v.layout), fadeMs: v.fadeMs },
  });
}
const began = performance.now();
let leader;
function packet() {
  // The drop and the bars after it, round and round.
  const t = performance.now() - began,
    long = 64 * (60000 / 174),
    at = 32 * (60000 / 174) + (t % long);
  const p = set.packets.findLast((x) => x.t <= at);
  const decks = p.decks.map((d) => ({
    ...d,
    ...{ pos: d.id ? at * 48 : 0, speed: +!!d.id, remaining: 0, starts: 1 },
    ...{ key: "8A", title: d.id && "Made up", private: false, has_grid: true },
    ...(d.id && soloDj ? { dj: soloDj } : {}),
  }));
  return {
    ...{ ...p, at: t * 48, count: 2, decks, shows: desk.shows, leader },
    ...{ logo: desk.logo, director: desk.director },
    dmx: lighting.dmx,
    review: lighting.review,
    listenerCode,
    roomLayers,
  };
}
const types = {
  ...{ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" },
  ...{ ".webp": "image/webp", ".svg": "image/svg+xml" },
};
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x"),
    stage = url.pathname.startsWith(token);
  const name = stage ? url.pathname.slice(token.length) : url.pathname.slice(1);
  if (name === "desk") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", async () => {
      const answer = JSON.stringify(command(JSON.parse(body)));
      await delay(slow);
      res.end(answer);
    });
    return;
  }
  if (stage && name === "state") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = () => {
      if (!lighting.stalled) res.write(`data: ${JSON.stringify(packet())}\n\n`);
    };
    const timer = setInterval(send, 33);
    return res.on("close", () => clearInterval(timer));
  }
  if (stage && name === "wave/made") return res.end(bins);
  if (stage && mixerMedia(name, res)) return;
  if (name === "image/made-up.svg") {
    res.writeHead(200, { "content-type": types[".svg"] });
    return createReadStream("src/selecta.svg").pipe(res);
  }
  const path = resolve("dist", name || (stage ? "stage.html" : "index.html"));
  if (!existsSync(path)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(path)] ?? "font/woff2" });
  createReadStream(path).pipe(res);
}).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
const bridge = `{
  const old=window.__TAURI_INTERNALS__.invoke;
  window.readBands=0;
  window.startedStage=0;
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    if(cmd==="request"&&a.req.cmd==="spectrum"&&a.req.phones===false&&a.req.speakers===false){
      window.readBands++;
      if(window.holdBands)await window.holdBands;
      return {rms:-14,peak:-2.6,bands:Array.from({length:30},(_,i)=>-8-i*1.1-14*Math.sin(.3*i)**2)};
    }
    if(cmd==="request"&&a.req.cmd==="stage"&&a.req.enable)window.startedStage++;
    if(cmd==="request"&&a.req.cmd==="visuals")return (await fetch("/desk",{method:"POST",body:JSON.stringify(a.req)})).json();
    if(cmd==="request"&&a.req.cmd==="stage")return {url:location.origin+"${token}",clients:0};
    return old(cmd,a);
  };
}`;
const suite = await visualDesk({
  name: "visuals-window",
  folder: args.find((a) => a !== "--gpu"),
  source: bridge + "\n(" + fakeBroadcast.toString() + ")(window)",
  server,
  gpu,
  attempts: 900,
  interval: 50,
});
try {
  const { edge, e, shot, until, same, ok } = suite;
  const open = async (width, height) => {
    await suite.open(width, height);
    await e(`document.querySelector('[data-id="visuals"]').click()`);
    await until(`!!document.querySelector(".vjVisuals")`);
  };
  const press = (id) =>
    e(`document.querySelector('[data-agent="visuals.${id}"]').click()`);
  /** What the desk is told after a press. */
  const says = async (action, act) => {
    const from = asked.length;
    await act();
    for (let n = 0; n < 900; n++) {
      const heard = asked.slice(from).find((v) => v.action === action);
      if (heard) return heard;
      await delay(50);
    }
    await shot("visuals-window-timeout");
    throw Error("Nothing about " + action + "\n" + edge.logs.join("\n"));
  };
  const scenes = readdirSync("src/shader/scenes").map((f) => f.slice(0, -3));

  await checkMonitors(suite);
  await open(1440, 900);
  await streamingUI(suite);
  // Every visual starts enabled and has a picture.
  const tiles = () =>
    e(`[...document.querySelectorAll(".vjVisuals .vjTile")].map(t=>({
      id:t.querySelector("button").dataset.agent.slice(13),
      drawn:t.querySelector("img").naturalWidth>0,
      on:t.querySelector("[role=switch]").ariaChecked==="true",
      state:t.querySelector("small")?.textContent??""}))`);
  await until(
    `[...document.querySelectorAll(".vjVisuals img")].every(i=>i.naturalWidth)`,
    "a picture for every visual",
  );
  const all = await tiles();
  same(all.map((t) => t.id).sort(), scenes.sort());
  same(all.filter((t) => t.on && t.drawn).length, scenes.length);
  const divide = async (field, value) =>
    (
      await says("director", () =>
        e(
          `(()=>{const s=document.querySelector('[data-agent="visuals.split-${field}"]');s.value='${value}';s.dispatchEvent(new Event("change",{bubbles:true}))})()`,
        ),
      )
    ).division;
  same(await divide("mode", "rotate"), {
    mode: "rotate",
    bars: 16,
    edge: 100,
    tint: 100,
  });
  await divide("edge", 0);
  await divide("bars", 8);
  same(await divide("tint", 50), {
    mode: "rotate",
    bars: 8,
    edge: 0,
    tint: 50,
  });
  await divide("mode", "off");
  await until(`!document.querySelector('[data-agent="visuals.split-tint"]')`);
  same(await divide("mode", "drift"), {
    mode: "drift",
    bars: 8,
    edge: 0,
    tint: 50,
  });
  // A click shows it now: the Director gets it, and the picture is its own.
  same(
    await says("director", () => press("show-lens")).then((v) => v.scene),
    "lens",
  );
  await until(`document.querySelector(".vjLeft strong").textContent==="Live"`);
  same(desk.shows.simple.layout.zones[0].scene, "auto");
  const { revision } = desk.shows.simple;
  same((await says("director", () => press("show-ink"))).scene, "ink");
  same((await says("director", () => press("every-32"))).every, 32);
  same((await says("director", () => press("every-off"))).every, 0);
  await until(
    `document.querySelector(".vjPaces [aria-pressed=true]").textContent==="Off"`,
  );
  same(desk.shows.simple.revision, revision, "no new Take for any of it");
  // One visual is left at least.
  const switches = `[...document.querySelectorAll(".vjVisuals [role=switch]")]`;
  for (let i = 0; i < scenes.length; i++)
    await e(
      `${switches}[${i}].ariaChecked==="true"&&${switches}[${i}].click()`,
    );
  same((await tiles()).filter((t) => t.on).length, 1);
  same(await e(`${switches}.filter(s=>s.disabled).length`), 1);
  for (const id of scenes) desk.director.uses[id] = true;
  Object.assign(desk.director, { every: 8, scene: "star", asked: 9 });
  // A layout tile is live at once as well.
  const taken = await says("take", () =>
    e(`[...document.querySelectorAll(".vjBank .vjTile button")]
      .find(b=>b.textContent.includes("with-waveform")).click()`),
  );
  same(taken.layout.name, "with-waveform");
  same(
    await e(
      `document.querySelectorAll('.vjSwitch .vjLeft [data-agent="visuals.transitions"]').length`,
    ),
    1,
  );

  // Selecta's own mark has its switch beside the logo.
  const mark = `[...document.querySelectorAll(".vjRight button")]
    .find(b=>b.textContent.startsWith("Selecta mark"))`;
  for (const on of [false, true]) {
    same((await says("logo", () => e(`${mark}.click()`))).mark, on);
    await until(`${mark}.ariaPressed==="${on}"`);
  }

  // A webcam goes live by the DJ's own Take, never by anything else.
  const taker = `document.querySelector(".vjSwitch .vjTake")`;
  await until(`!${taker}`);
  const faces = () =>
    asked.filter(
      (v) =>
        v.action === "take" &&
        v.layout.zones.some((z) => z.content === "webcam"),
    ).length;
  const webcamTile = `[...document.querySelectorAll(".vjBank .vjTile button")]
    .find(b=>b.textContent.includes("with-webcam"))`;
  await e(`${webcamTile}.click()`);
  await until(
    `${taker}?.textContent==="Take & show webcam"&&!${taker}.disabled`,
  );
  await e(`${taker}.click()`);
  await until(`!!document.querySelector(".vjWarning")`);
  await press("show-lens");
  await press("every-16");
  await press("next");
  await press("every-8");
  const intensity = async (value) => {
    await e(`{const s=document.querySelector(".vjRight .vjEffects input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(s,${value});
      s.dispatchEvent(new Event("input",{bubbles:true}))}`);
    await delay(100);
    await e(`document.querySelector(".vjRight .vjEffects input")
      .dispatchEvent(new PointerEvent("pointerup",{bubbles:true}))`);
  };
  await intensity(40);
  await delay(600);
  same(faces(), 0, "only the DJ's own Take shows the webcam");
  await e(`${webcamTile}.click()`);
  // Layout has the same Take, with the same rule.
  await press("layout");
  const above = ".vlWork .vjTake";
  const layoutTake = `document.querySelector("${above}")`;
  await until(
    `${layoutTake}?.textContent==="Take & show webcam"&&!${layoutTake}.disabled`,
  );
  await shot("visuals-window-layout");
  await e(`${layoutTake}.click()`);
  await until(`!!document.querySelector(".vjWarning")`);
  same(faces(), 0);
  await says("take", () => controls(edge.page).click(above));
  same(faces(), 1);
  await until(`!${layoutTake}`);
  await press("switch");
  // Nor does it come back when the next change is quicker than the desk.
  slow = 1500;
  const leaving = asked.length;
  await e(`[...document.querySelectorAll(".vjBank .vjTile button")]
    .find(b=>b.textContent.includes("two-halves")).click()`);
  await intensity(60);
  await delay(2 * slow + 500);
  slow = 0;
  same(
    asked
      .slice(leaving)
      .filter((v) => v.action === "take")
      .map((v) => v.layout.name),
    ["two-halves", "two-halves"],
  );

  // Over a picture without a visual it is off, and a number starts it.
  const lit = (pace) =>
    until(
      `document.querySelector(".vjPaces [aria-pressed=true]").textContent==="${pace}"`,
    );
  await says("take", () =>
    e(`document.querySelector(".vjBank .vjTile button").click()`),
  );
  await until(
    `document.querySelector(".vjBank .vjTile button").ariaPressed==="true"`,
  );
  await lit("Off");
  const begun = await says("take", () => press("every-8"));
  same(begun.layout.zones[0].scene, "auto");
  await lit("8");

  // A pad asks through the desk, also with Visuals closed: the Director gets
  // the picture back once, and a picture it already has stays as it is.
  await says("take", () =>
    e(`document.querySelector(".vjBank .vjTile button").click()`),
  );
  await lit("Off");
  await press("close");
  const pad = (op) =>
    e(
      `void(snap.navigation=[{op:"visuals.${op}",side:0,value:0}],snap.token++)`,
    );
  const padded = await says("take", () => pad("follow"));
  same(padded.layout.zones[0].scene, "auto");
  const calm = asked.length;
  await pad("follow");
  await delay(600);
  same(
    asked.slice(calm).filter((v) => v.action === "take"),
    [],
  );
  same(await e(`!!document.querySelector(".vjDesk[inert]")`), true);
  // A scene pad works before Visuals was ever opened. One with a webcam waits
  // in Preview for the DJ's own Take.
  const kept = desk.savedLayouts,
    shown = desk.shows.simple.layout;
  desk.savedLayouts = {
    revision: 2,
    started: true,
    items: ["two-halves", "with-webcam"].map((name, i) => ({
      ...{ id: "layout-" + (i + 1), venue: "simple", name },
      layout: desk.layouts[name],
    })),
  };
  await suite.open(1440, 900);
  same((await says("take", () => pad("scene-1"))).layout.name, "two-halves");
  same(await e(`!!document.querySelector(".vjDesk:not([inert])")`), false);
  const still = asked.length;
  await pad("scene-2");
  await pad("scene-7");
  await delay(600);
  same(
    asked.slice(still).filter((v) => v.action === "take"),
    [],
  );
  desk.savedLayouts = kept;
  desk.shows.simple.layout = shown;
  await open(1440, 900);

  // On Orbit the Director has every screen, or one screen keeps its own.
  const venue = `document.querySelector('select[data-agent="visuals.venue"]')`;
  const pickVenue = async (value) => {
    await until(`!${venue}.disabled`);
    await e(
      `{const s=${venue};s.value="${value}";s.dispatchEvent(new Event("change",{bubbles:true}))}`,
    );
    await until(`${venue}.value==="${value}"`);
  };
  same(await e(`[...${venue}.options].map(o=>o.textContent)`), [
    "Full frame",
    "Orbit",
  ]);
  same(await e(`${venue}.querySelector("optgroup").label`), "BITRATE");
  await pickVenue("orbit");
  const zones = async (act) =>
    Object.fromEntries(
      (await says("take", act)).layout.zones.map((z) => [z.id, z]),
    );
  const every = await zones(() => press("show-lens"));
  for (const id of ["tv-1", "tv-4", "tv-front", "ring-b"])
    same([every[id].content, every[id].scene], ["shader", "auto"]);
  await until(`document.querySelector(".vjLeft strong").textContent==="Live"`);
  await e(`[...document.querySelectorAll(".vjLeft .vjBar button")]
    .find(b=>b.textContent==="Front").click()`);
  const one = await zones(() => press("show-ink"));
  same([one["tv-front"].scene, one["tv-1"].scene], ["ink", "auto"]);
  // The pace is the one of all the others, and they keep their visual.
  const { revision: held } = desk.shows.orbit;
  same(await says("director", () => press("every-16")), {
    ...{ cmd: "visuals", action: "director", every: 16 },
  });
  same(desk.shows.orbit.revision, held, "the front keeps its own");
  await lit("16");
  await e(`[...document.querySelectorAll(".vjTabs button")]
    .find(b=>b.textContent==="Laptop").click()`);
  await until(
    `[...document.querySelectorAll(".vjLaptop img")].filter(i=>i.naturalWidth).length===5`,
  );
  await delay(gpu ? 12000 : 3000);
  await shot("visuals-window-orbit");
  await pickVenue("simple");

  desk.logo.src = "made-up.svg";
  // The live picture is the largest thing, all of it fits, and the space
  // beside and below it is used.
  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
    [1920, 1080],
    [3840, 2160],
  ]) {
    await open(width, height);
    await until(
      `[...document.querySelectorAll(".vjVisuals img")].every(i=>i.naturalWidth)`,
    );
    await delay(gpu ? 12000 : 3000);
    await shot(`visuals-window-${width}`);
    const seen = await e(`(()=>{
      const box=q=>{const r=document.querySelector(q).getBoundingClientRect();return [r.left,r.top,r.right,r.bottom].map(Math.round)};
      const right=document.querySelector(".vjRight"),desk=document.querySelector(".vjDesk");
      return {live:box(".vjLeft>.vjFrame"),tiles:box(".vjVisuals"),bank:box(".vjBank"),
        scrolls:right.scrollHeight>right.clientHeight+1||desk.scrollHeight>desk.clientHeight+1||desk.scrollWidth>desk.clientWidth}})()`);
    const area = ([a, b, c, d]) => (c - a) * (d - b);
    const label = width + ": " + JSON.stringify(seen);
    console.log(label);
    ok(!seen.scrolls, label);
    ok(area(seen.live) > area(seen.tiles), label);
    ok(seen.live[2] - seen.live[0] > width * 0.5, label);
    ok(seen.tiles[3] > height * 0.6 && seen.bank[3] > height * 0.95, label);
  }
  if (gpu) {
    // Do not assume which scene the Director reached during the size checks.
    await says("director", () => press("every-off"));
    await says("director", () => press("show-star"));
    // The tile of the visual that is on says so, also when OBS leads.
    await suite.expect(
      `document.querySelector('[data-agent="visuals.show-star"]').textContent.includes("On screen")`,
    );
    leader = { scene: "orrery", next: "lens" };
    await says("director", () => press("every-16"));
    await suite.expect(
      `document.querySelector('[data-agent="visuals.show-orrery"]').textContent.includes("On screen")
       &&document.querySelector('[data-agent="visuals.show-lens"]').textContent.includes("Next")`,
    );
  }
  await checkLayerMixer({ suite, desk, open, asked });
  await checkTransitions({ suite, desk, open, asked, gpu });
  await checkVisibility({ suite, desk, open, asked });
  await checkLayerEdit({ suite, desk, open, asked, says });
  await checkPlaying({ suite, desk, open, asked, says });
  await checkStream({ suite, desk, open, asked, says, token });
  await checkRoomLayer({ suite, desk, open, asked, says, token });
  await checkSceneControls({ suite, desk, open, asked, says });
  await checkLighting({ suite, desk, open, asked, says, token, lighting });
  suite.finish();
} finally {
  suite.close();
}
