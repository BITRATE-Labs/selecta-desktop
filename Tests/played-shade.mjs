// The shade over the played part of each track overview, in the real UI with a
// fake backend and generated tracks, in headless Edge.
// Run `npm run build` first. Usage: node Tests/played-shade.mjs [png folder]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
const temp = mkdtempSync(join(tmpdir(), "selecta-played-"));
const shots = resolve(process.argv[2] ?? temp);
mkdirSync(shots, { recursive: true });
// Heads that move on a mixer clock, plus drags and seeks from the page.
const moving = `
if(ask.has("page")){for(const k of Object.keys(localStorage))if(k.startsWith("selecta-desktop.desk"))localStorage.removeItem(k);
localStorage.setItem("selecta-desktop.desk.2",JSON.stringify({mode:"stack",pages:{stack:JSON.parse(ask.get("page"))}}));}
const clock=()=>performance.now()*48;
const heads=window.heads=n8(i=>({pos:snap.view.board.decks[i].pos,speed:0,since:0}));
window.whereIs=i=>{const h=heads[i],d=snap.view.board.decks[i];let p=h.pos+h.speed*(clock()-h.since);
 if(h.speed>0&&d.loop_out>d.loop_in&&p>=d.loop_out)p=d.loop_in+(p-d.loop_in)%(d.loop_out-d.loop_in);
 return Math.max(0,Math.min(p,d.length))};
window.put=(i,pos,speed=0,more={})=>{const d=snap.view.board.decks[i];Object.assign(d,{loop_in:0,loop_out:0},more,{pos,playing:!!speed});heads[i]={pos,speed,since:clock()};snap.token++};
const local={};
for(const s of songs){const n=+s.id[0];local[s.id]={manual:false,pinned:[],hidden:[],cues:[{at:48000*20,key:"a"},{at:48000*(90+n*9),key:"b",slot:1}]};
 s.phrases=[22,66,110,176,220].map((t,k)=>({at:48000*t,kind:k%2?"drop":"breakdown",origin:"manual"}))}
const bars=(id)=>{const n=300*150,out=new Uint8Array(n*4),k=+id[0];for(let i=0;i<n;i++){const t=i/150,beat=(t*174/60)%1,loud=[.62,.95,.72,1,.55][Math.floor(t/22+k)%5],hit=Math.exp(-5*beat);
 const w=.6+.4*Math.sin(t*(1.3+k*.2));out.set([.95*loud,loud*(.35+.6*hit),loud*(.4+.35*w),loud*(.25+.3*(1-w))].map(v=>Math.round(255*Math.min(1,v))),i*4)}return out.buffer};
const inner=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 if(cmd==="waveform")return bars(a.id);
 if(cmd==="transport_view")return {at:clock(),levels:snap.view.levels,decks:n8(i=>{const d=snap.view.board.decks[i];return {id:d.id,rev:d.rev,pos:whereIs(i),speed:heads[i].speed,remaining:0,loop_in:d.loop_in,loop_out:d.loop_out,starts:d.starts}})};
 const c=a?.req?.cmd==="control"&&a.req.change;
 if(c&&(c.op==="scrub_to"||c.op==="seek")){sent.push(a.req);put(c.side,c.value,heads[c.side].speed);return null}
 for(const [i,d] of snap.view.board.decks.entries())d.pos=whereIs(i);
 const r=await inner(cmd,a);
 return a?.req?.cmd==="library"?{...r,catalog:{local,linked:null}}:r};
`;
const LENGTH = 48000 * 300;
const server = await serve(resolve("dist"));
let edge;
try {
  edge = await browser(join(temp, "profile"), shots, [
    "--mute-audio",
    "--disable-gpu",
    "--edge-skip-compat-layer-relaunch",
  ]);
  const { call, evaluate: e, shot } = edge.page;
  const until = async (test) => {
    for (let n = 0; n < 100; n++) {
      if (await e(test)) return delay(300);
      await delay(100);
    }
    throw Error("Timed out: " + test);
  };
  const open = async (page = {}, query = "") => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?page=${encodeURIComponent(JSON.stringify(page))}${query}`,
    });
    await until(
      `window.snap&&[...document.querySelectorAll(".wave.overview[data-bins]")].length===window.N`,
    );
  };
  // Shade and playhead against the deck's own position, as fractions.
  const read = (i) =>
    e(`new Promise(ok=>requestAnimationFrame(()=>{
      const box=document.querySelector('[data-point="overview${i}"]');
      const r=box.getBoundingClientRect(),s=box.querySelector(".past").getBoundingClientRect(),n=box.querySelector(".needle").getBoundingClientRect();
      ok({at:whereIs(${i})/${LENGTH},left:(s.left-r.left)/r.width,shade:(s.right-r.left)/r.width,needle:(n.left+1-r.left)/r.width,px:1/r.width})}))`);
  const follows = async (name, i, at) => {
    const x = await read(i);
    assert.ok(Math.abs(x.left) < 1e-6, name + ": starts at the track's start");
    assert.ok(
      Math.abs(x.shade - x.needle) < x.px * 0.1,
      name + ": off the playhead " + JSON.stringify(x),
    );
    // One transport report is at most 85 ms old.
    assert.ok(
      // Both stand on whole pixels.
      Math.abs(x.shade - x.at) < x.px * 0.6 + 0.0006,
      name + ": off the position " + JSON.stringify(x),
    );
    if (at !== undefined)
      assert.ok(
        Math.abs(x.shade - at) < x.px * 0.5 + 0.0006,
        name + " " + x.shade,
      );
    return x.shade;
  };
  const put = async (...a) => {
    await e(`put(${a.map((x) => JSON.stringify(x)).join()})`);
    await delay(400);
  };
  const pixels = async (i) => {
    const clip = await e(
      `(()=>{const r=document.querySelector('[data-point="overview${i}"]').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`,
    );
    const { data } = await call("Page.captureScreenshot", {
      format: "png",
      clip,
    });
    const raw = await e(`(async()=>{
      const b=await createImageBitmap(new Blob([Uint8Array.from(atob("${data}"),c=>c.charCodeAt(0))]));
      const x=new OffscreenCanvas(b.width,b.height).getContext("2d");x.drawImage(b,0,0);
      return [b.width,b.height,...x.getImageData(0,0,b.width,b.height).data]})()`);
    return { w: raw[0], h: raw[1], data: raw.slice(2) };
  };
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: mock + moving,
  });
  const size = (width, height) =>
    call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  await size(1440, 900);
  await open();

  await put(0, 0);
  await follows("loaded at 0:00", 0, 0);
  await put(0, LENGTH);
  await follows("at the end", 0, 1);
  await put(0, LENGTH * 0.7);
  await follows("before seeking back", 0, 0.7);
  await put(0, LENGTH * 0.2);
  await follows("after seeking back", 0, 0.2);

  await put(0, LENGTH * 0.3, 1);
  const a = await follows("playing", 0);
  await delay(1500);
  const b = await follows("still playing", 0);
  assert.ok(b > a, "did not move while playing");
  await put(0, LENGTH * 0.3, -1);
  const c = await follows("reverse", 0);
  await delay(1500);
  assert.ok((await follows("still reversing", 0)) < c, "did not move back");
  const from = LENGTH * 0.4,
    loop = { loop_in: from, loop_out: from + 48000 * 1.4 };
  await put(0, from, 1, loop);
  for (let n = 0; n < 12; n++) {
    const x = await follows("looping", 0);
    assert.ok(x > 0.399 && x < 0.406, "left the loop " + x);
    await delay(170);
  }

  // A real drag along the overview, then a newly loaded track.
  await put(1, LENGTH * 0.8);
  const box = await e(
    `(()=>{const r=document.querySelector('[data-point="overview1"]').getBoundingClientRect();return [r.x,r.y+r.height/2,r.width]})()`,
  );
  const mouse = (type, u) =>
    call("Input.dispatchMouseEvent", {
      type,
      x: box[0] + box[2] * u,
      y: box[1],
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  await mouse("mousePressed", 0.8);
  for (const u of [0.7, 0.5, 0.33]) {
    await mouse("mouseMoved", u);
    await delay(400);
    assert.ok(Math.abs((await follows("dragging", 1)) - u) < 0.005);
  }
  await mouse("mouseReleased", 0.33);
  await e(
    `Object.assign(snap.view.board.decks[1],{id:id(2),rev:2});put(1,0);snap.token++`,
  );
  await until(
    `document.querySelector('[data-point="overview1"]').dataset.loadedId===id(2)`,
  );
  await follows("new track", 1, 0);
  await e(
    `Object.assign(snap.view.board.decks[1],{id:blank,length:0});put(1,0)`,
  );
  await until(
    `!document.querySelector('[data-point="overview1"]').classList.contains("loaded")`,
  );
  assert.equal(
    await e(`!!document.querySelector('[data-point="overview1"] .past')`),
    false,
  );

  // A Shift-click inside the played part reaches the overview through its
  // layers. Resizing or hiding the overview keeps a paused deck's shade.
  await put(0, LENGTH * 0.6);
  const strip = await e(
    `(()=>{const r=document.querySelector('[data-point="overview0"]').getBoundingClientRect();return [r.x+r.width/4,r.y+r.height/2]})()`,
  );
  for (const type of ["mousePressed", "mouseReleased"])
    await call("Input.dispatchMouseEvent", {
      type,
      x: strip[0],
      y: strip[1],
      button: "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: 1,
      modifiers: 8,
    });
  await delay(400);
  assert.ok(Math.abs((await follows("click", 0)) - 0.25) < 0.005);
  await put(0, LENGTH * 0.6);
  for (const [width, height] of [
    [1100, 700],
    [1900, 1000],
    [1440, 900],
  ]) {
    await size(width, height);
    await delay(400);
    await follows("resized to " + width, 0, 0.6);
  }
  const press = async (name) => {
    await until(`!!document.querySelector('[data-id="${name}"]')`);
    await e(`document.querySelector('[data-id="${name}"]').click()`);
  };
  await press("viewPrefs");
  await press("options-Waves");
  await press("pref-overview");
  await until(`!document.querySelector(".overview")`);
  await put(0, LENGTH * 0.35);
  await press("pref-overview");
  await until(
    `!!document.querySelector('[data-point="overview0"][data-bins]')`,
  );
  await follows("hidden and shown", 0, 0.35);

  // The same pixels before and after they are played: music falls to 40%, as
  // in Rekordbox, and the markers keep their full strength.
  const views = [
    ["3band", {}],
    ["3band-classic", {}],
    ["rgb", {}],
    ["deck", {}],
    ["3band", { half: true }, "upper-half"],
    ["rgb", {}, "8-narrow", "&decks=8", 980, 600],
    [
      "3band",
      { locked: false, height: 700, phrases: true },
      "2-tall",
      "&decks=2",
      1920,
      1080,
    ],
  ];
  for (const [waveColor, more, tag, query, w = 1440, h = 900] of views) {
    const name = tag ?? waveColor;
    await size(w, h);
    await open({ waveColor, ...more }, query);
    await put(0, 0);
    const fresh = await pixels(0);
    await put(0, LENGTH);
    const played = await pixels(0);
    const ratios = [];
    let marks = 0;
    for (let y = 1; y < fresh.h - 1; y++)
      for (let x = 12; x < fresh.w - 12; x++) {
        const p = (y * fresh.w + x) * 4;
        const [u, v] = [fresh, played].map(({ data }) =>
          Math.max(data[p], data[p + 1], data[p + 2]),
        );
        if (u < 100) continue;
        if (u === v) marks++;
        else ratios.push(v / u);
      }
    ratios.sort((x, y) => x - y);
    const middle = ratios[ratios.length >> 1];
    console.log(name, fresh.w + "x" + fresh.h, middle.toFixed(3), marks);
    assert.ok(Math.abs(middle - 0.4) < 0.02, name + ": music at " + middle);
    assert.ok(marks > 25, name + ": markers dimmed");
    await put(0, LENGTH * 0.55);
    await shot("played-" + name);
  }

  await size(1440, 900);
  await open({ locked: false, height: 560 }, "&playing");
  await put(0, LENGTH * 0.62, 1);
  await put(1, LENGTH * 0.28, 1);
  await put(2, 0);
  await put(3, LENGTH * 0.43, 1, {
    loop_in: LENGTH * 0.4,
    loop_out: LENGTH * 0.46,
  });
  await shot("dim-played");
  assert.deepEqual(edge.logs, []);
  console.log("Played shade checks passed. Pictures: " + shots);
} finally {
  edge?.close();
  server.close();
}
