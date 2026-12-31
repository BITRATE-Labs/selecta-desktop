// Exercise the actual Stage painter on a synthetic public room and two decks.
// Run with --gpu for the live shader instead of the normal software fallback.
import assert from "node:assert/strict";
import console from "node:console";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { build } from "vite";
import { browser } from "../web/cdp.mjs";
import { viewFixture } from "./view-fixture.mjs";
import { publicCode } from "../src/room-link.ts";

const gpu = process.argv.includes("--gpu");
const output = process.argv.slice(2).find((arg) => arg !== "--gpu");
const suite = viewFixture("stream", output);
const dist = join(suite.temp, "dist");
const entry = join(import.meta.dirname, "stream-scene.js");
const room = "a".repeat(64);
const code = publicCode(room);
const contents = `
  import {drawScene} from "../src/stage-draw";
  import {parseLayout} from "../src/stage-layout";
  import {streamLayout, drawListenerLink} from "../src/stream-layout";
  import {sceneControls} from "../src/visual-scenes";
  import {cornerMark} from "../src/stage-mark";
  import {analyse,music} from "../src/stage-music";
  import {stageTracks} from "../src/stage-tracks";
  import {prepareScene} from "../src/stage-live";
  import {demoPacket, beatFrames, fakeBins} from "../src/stage-demo";
  import {standingIn} from "../src/shader/stage";

  const screen = document.querySelector("canvas");
  const ctx = screen.getContext("2d");
  const picture = await prepareScene(streamLayout, new AbortController().signal);
  const tracks = stageTracks(false, (id) => ({bins: fakeBins(id)}));
  const packet = demoPacket(37.4 * beatFrames);
  packet.decks = packet.decks.map((d,i) => ({
    ...d, pos: (37.4 - i * 6) * beatFrames, private: false, level: 0.9 - i * 0.15,
    title: ["Midnight Circuit","Signal Shift","Cut Through","Break Signal"][i],
    artist: ["North","South","East","West"][i], dj: "Test host",
  }));
  tracks.beginAt(0);
  tracks.rank(packet, 40);
  tracks.rank(packet, 200);
  const fill = ctx.fillText.bind(ctx);
  let words = [];
  ctx.fillText = (text, ...args) => {
    words.push(text);
    fill(text, ...args);
  };
  window.paint=(code, hidden=false, count=2,join=false,t=200) => {
    const p = {...packet,count,decks:packet.decks.slice(0,count).map(d=>({...d, private:hidden}))};
    const frame = {...p, when:200};
    const deck = tracks.deckViews(p,200,frame);
    analyse(music,{t:200,count:p.count,view:(i)=>deck({deck:i}),master:1,cross:0.5});
    words = [];
    drawScene(ctx,picture.layout,{
      ...picture,t:200,count:p.count,deck,frame,test:false,
    });
    if (code) drawListenerLink(ctx,code,join,t,music);
    cornerMark(ctx,picture.layout,t,music);
    return {words, fallback:standingIn()};
  };
  let next=streamLayout;
  const switches=sceneControls(next,undefined,{available:false},draft=>{next=draft},()=>{},()=>{});
  switches.toggle("ticker",true);
  const intro={...next,zones:[next.zones[0],{id:"Soon",content:"starting-soon",rect:[0,295,1280,130],overlay:true,inset:0}]};
  const scenes=[parseLayout(next),parseLayout(intro)];
  const log=stageTracks(false);
  const past={...packet.decks[3],id:"other",title:"Past the Horizon",artist:"Example Duo"};
  for(let ms=0;ms<=2200;ms+=100)log.rank({...packet,at:ms*48,count:1,decks:[past]},ms);
  log.rank({...packet,at:2300*48,count:1,decks:[{...past,playing:false}]},2300);
  window.overlay=(code,intro,t,empty=false)=>{
    const layout=scenes[+intro];
    const deck=tracks.deckViews(packet,t);
    const drawText=ctx.fillText;
    let first;
    words=[];
    ctx.fillText=(label,x,...args)=>{
      if(label.includes(past.title))first??=x;
      drawText(label,x,...args);
    };
    drawScene(ctx,layout,{...picture,t,deck,count:2,lastTrack:empty?undefined:log.lastTrack,test:false});
    ctx.fillText=drawText;
    drawListenerLink(ctx,code,false,t,music);
    cornerMark(ctx,layout,t,music);
    return {words,first};
  };
  // Inspect transparent pixels on the packed canvas, including the inset of a
  // non-overlay layer. A faded trace or title would lose its solid pixels.
  window.stripPixels=(waveStyle, waveBackground, down, streamPreset) => {
    const [w,h]=down?[140,720]:[1280,140];
    const zone={id:"Waveform1", content:"waveform", rect:[0,0,w,h],
      waveStyle,waveBackground,scroll:down?"down":"left",inset:6,deck:1};
    const zones=streamPreset?[zone,streamLayout.zones[1]]:[zone];
    const layout=parseLayout({zones,streamPreset});
    const p={...packet,count:2,decks:packet.decks.slice(0,2)};
    const frame={...p,when:200};
    const deck=tracks.deckViews(p,200,frame);
    words=[];
    const opacity=[];
    const text=ctx.fillText;
    ctx.fillText=(...args)=>{opacity.push(ctx.globalAlpha);text(...args)};
    drawScene(ctx,layout,{...picture,t:200,count:2,deck,frame,test:false,clear:true});
    ctx.fillText=text;
    const pixels=ctx.getImageData(6,6,w-12,h-12).data;
    let alpha=255,trace=0,left=255;
    for(let i=0;i<pixels.length;i+=4) {
      const x=(i/4)%(w-12), y=Math.floor(i/4/(w-12));
      const at=down ? 1-y/(h-12) : x/(w-12);
      if(at<.08)left=Math.min(left,pixels[i+3]);
      if(at<.6)continue;
      alpha=Math.min(alpha,pixels[i+3]);
      if(pixels[i+3]===255 && Math.max(...pixels.slice(i,i+3))>100)trace++;
    }
    const head=[...ctx.getImageData(w/2,h/2,1,1).data];
    return {alpha,left,trace,head,words,opacity};
  };
`;
await build({
  configFile: false,
  logLevel: "error",
  build: {
    outDir: dist,
    target: "es2022",
    rollupOptions: {
      input: entry,
      output: { entryFileNames: "stream-scene.js" },
    },
  },
  plugins: [
    {
      name: "stream-fixture",
      resolveId: (id) => (id === entry ? entry : null),
      load: (id) => (id === entry ? contents : null),
    },
  ],
});
writeFileSync(
  join(dist, "index.html"),
  '<meta charset="utf-8"><style>body{margin:0;overflow:hidden}</style><canvas width=1280 height=720></canvas><script type="module" src="/stream-scene.js"></script>',
);
const server = await suite.serve(dist);
let edge;
try {
  edge = await browser(
    join(suite.temp, "profile"),
    suite.shots,
    gpu ? ["--use-angle=d3d11", "--ignore-gpu-blocklist"] : [],
    gpu,
  );
  const { call, evaluate, shot } = edge.page;
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port + "/index.html",
  });
  const ready = await evaluate(`new Promise((done)=>{
    let steps=0;
    function check(){ if(window.paint) done(true);
      else if(++steps>1200) done(false);
      else requestAnimationFrame(check); }
    check();
  })`);
  assert.ok(ready, edge.logs.join("\n"));
  for (const [style, down, preset] of [
    ["standard", false, false],
    ["standard", true, false],
    ["stream", false, false],
    ["mix", false, false],
    ["mix", true, false],
    ["mix", false, true],
  ]) {
    const strip = (alpha) =>
      evaluate(
        "stripPixels(" +
          JSON.stringify(style) +
          "," +
          alpha +
          "," +
          down +
          "," +
          preset +
          ")",
      );
    const solid = await strip(1);
    const clear = await strip(0);
    const initial = await strip("undefined");
    assert.equal(initial.alpha, style === "standard" ? 255 : 0);
    assert.equal(initial.left, style === "standard" ? 255 : 0);
    const half = await strip(0.5);
    assert.equal(solid.alpha, 255);
    assert.ok(Math.abs(half.alpha - 128) <= 1);
    assert.equal(clear.alpha, 0);
    assert.equal(clear.left, 0);
    assert.deepEqual(clear.head, [255, 255, 255, 255]);
    assert.ok(clear.trace > 100, "the waveform keeps its bright trace");
    assert.deepEqual(clear.words, solid.words);
    if (style !== "standard") assert.ok(clear.words.length);
    assert.ok(clear.opacity.every((x) => x === 1));
  }
  const draw = (id, hidden = false, count = 2) =>
    evaluate("paint(" + JSON.stringify(id) + "," + hidden + "," + count + ")");
  const initial = await draw("");
  assert.ok(!initial.words.includes(code));
  assert.ok(!initial.words.includes("selecta.basicbit.net/"));
  if (gpu)
    assert.equal(
      initial.fallback,
      false,
      "The requested shader was unavailable.",
    );
  await shot("stream-clean");
  const visible = await draw(code);
  assert.ok(!visible.words.includes("Test host"));
  for (const text of [
    "North",
    "South",
    "Midnight Circuit",
    "Signal Shift",
    "selecta.basicbit.net/",
    code,
  ])
    assert.equal(visible.words.filter((word) => word === text).length, 1, text);
  await shot("stream-1280");
  const open = await evaluate(
    "paint(" + JSON.stringify(code) + ",false,2,true,300)",
  );
  assert.ok(open.words.includes("selecta.basicbit.net/j/"));
  assert.ok(!open.words.includes("selecta.basicbit.net/"));
  assert.equal(open.words.filter((t) => t === code).length, 1);
  await shot("opendex-1280");
  const four = await draw(code, false, 4);
  for (const text of [
    "North",
    "South",
    "East",
    "West",
    "Midnight Circuit",
    "Signal Shift",
    "Cut Through",
    "Break Signal",
  ])
    assert.equal(four.words.filter((word) => word === text).length, 1, text);
  await shot("stream-four-1280");
  const solo = await draw(code, false, 1);
  assert.ok(solo.words.includes("North") && !solo.words.includes("South"));
  await shot("stream-one-1280");
  const overlay = (intro, t, empty = false) =>
    evaluate(
      "overlay(" +
        JSON.stringify(code) +
        "," +
        intro +
        "," +
        t +
        "," +
        empty +
        ")",
    );
  const missing = await overlay(false, 1000, true);
  assert.ok(!missing.words.includes("Last track"));
  const news = await overlay(false, 1100);
  assert.ok(
    news.words.includes("Last track") &&
      news.words.some((text) => text.includes("Past the Horizon")),
  );
  assert.ok(
    news.words.includes("Midnight Circuit") && news.words.includes(code),
  );
  await shot("stream-ticker");
  const scrolling = await overlay(false, 1450);
  assert.ok(scrolling.first < news.first, "the ticker scrolls to the left");
  const waiting = await overlay(true, 1700);
  assert.ok(
    waiting.words.includes("Starting soon") && waiting.words.includes(code),
  );
  assert.ok(
    !waiting.words.includes("Last track") &&
      !waiting.words.includes("Midnight Circuit"),
  );
  await shot("stream-starting-soon");
  const hidden = await draw("", true);
  for (const text of [
    "North",
    "South",
    "Midnight Circuit",
    "Signal Shift",
    code,
  ])
    assert.ok(!hidden.words.includes(text), "A private label survived");
  assert.ok(!edge.logs.some((text) => text.includes("Exception")));
  console.log(
    "Stream render, credits and public listener link passed at 1280x720 using",
    visible.fallback ? "the standard show." : "the live shader.",
  );
} finally {
  await suite.removeWithRetries(edge, server);
}
