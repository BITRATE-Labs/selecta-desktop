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
  import {streamLayout, drawListenerLink} from "../src/stream-layout";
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
    dj: ["North","South","East","West"][i],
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
  window.paint=(code, hidden=false, count=2) => {
    const p = {...packet,count,decks:packet.decks.slice(0,count).map(d=>({...d, private:hidden}))};
    const frame = {...p, when:200};
    const deck = tracks.deckViews(p,200,frame);
    analyse(music,{t:200,count:p.count,view:(i)=>deck({deck:i}),master:1,cross:0.5});
    words = [];
    drawScene(ctx,picture.layout,{
      ...picture,t:200,count:p.count,deck,frame,test:false,
    });
    if (code) drawListenerLink(ctx,code);
    cornerMark(ctx,picture.layout,200,music);
    return {words, fallback:standingIn()};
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
  const visible = await draw(code);
  for (const text of [
    "DJ North",
    "DJ South",
    "Midnight Circuit",
    "Signal Shift",
    "selecta.basicbit.net/",
    code,
  ])
    assert.equal(visible.words.filter((word) => word === text).length, 1);
  await shot("stream-1280");
  const four = await draw(code, false, 4);
  for (const text of [
    "DJ North",
    "DJ South",
    "DJ East",
    "DJ West",
    "Midnight Circuit",
    "Signal Shift",
    "Cut Through",
    "Break Signal",
  ])
    assert.equal(four.words.filter((word) => word === text).length, 1);
  await shot("stream-four-1280");
  const solo = await draw(code, false, 1);
  assert.ok(
    solo.words.includes("DJ North") && !solo.words.includes("DJ South"),
  );
  await shot("stream-one-1280");
  const hidden = await draw("", true);
  for (const text of [
    "DJ North",
    "DJ South",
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
