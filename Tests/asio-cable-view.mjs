// Pulls and returns a controller's cable in the real UI, with a scripted driver
// and a held clock, in headless Edge. No sound device is opened.
// Run `npm run build` first. Usage: node Tests/asio-cable-view.mjs [png folder]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";

// Timers of a second or more only run in tick(). The rest keep real time.
const script = `
let skew=0,ids=-1;
const held=new Map(),now=Date.now,later=setTimeout,clear=clearTimeout;
Date.now=()=>now()+skew;
window.setTimeout=(f,ms,...a)=>ms>=1000?(held.set(--ids,{at:Date.now()+ms,run:()=>f(...a)}),ids):later(f,ms,...a);
window.clearTimeout=(id)=>{held.delete(id);clear(id)};
window.tick=async(ms)=>{
 const end=Date.now()+ms;
 for(;;){
  await new Promise(r=>later(r,120));
  const next=[...held].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
  if(!next)break;
  held.delete(next[0]);skew+=Math.max(0,next[1].at-Date.now());next[1].run();
 }
 skew+=Math.max(0,end-Date.now());
 await new Promise(r=>later(r,200));
};
const driver="DDJ-FLX10 ASIO",outputs=["1","2","3","4"];
if(!localStorage.getItem("selecta.asio.output.v1."+driver))localStorage.setItem("selecta.asio.output.v1."+driver,JSON.stringify({device:JSON.stringify([driver,1,48000,outputs]),master:1,phones:0,booth:null,frames:128}));
window.ready=true;window.tries=0;window.stumbles=0;window.opened=[];
const base=__TAURI_INTERNALS__.invoke,nothing={main:"",phones:"",pair:0};
__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 const req=a?.req;
 if(req?.cmd==="asio_inspect"){tries++;if(!ready)throw "Could not open "+driver;return {driver,version:1,rate:48000,preferred:256,min:64,max:1024,step:64,inputs:["1","2","3","4"],outputs};}
 if(req?.cmd==="audio"&&stumbles){stumbles--;snap.audio={...snap.audio,running:false,continuing:false,error:"",choice:nothing};await new Promise(r=>later(r,60));dies();throw "The ASIO driver requested a reset";}
 if(req?.cmd==="audio"){opened.push(req.choice.asio);snap.audio={...snap.audio,running:true,continuing:false,error:"",choice:req.choice};return null;}
 return base(cmd,a);
};
window.dies=()=>{snap.audio={...snap.audio,running:false,continuing:true,error:"The ASIO driver requested a reset. Cue muted. Retry in Audio.",choice:nothing}};
window.midi=(on)=>{snap.controller=on?"FLX10":null};
`;
const temp = mkdtempSync(join(tmpdir(), "selecta-cable-"));
const shots = resolve(process.argv[2] ?? temp);
mkdirSync(shots, { recursive: true });
const server = await serve(resolve("dist"));
let edge;
const failed = [];
const check = (name, found, expected) => {
  try {
    assert.deepEqual(found, expected);
  } catch {
    failed.push(
      `${name}: ${JSON.stringify(found)}, not ${JSON.stringify(expected)}`,
    );
  }
};
try {
  edge = await browser(join(temp, "profile"), shots);
  const { call, evaluate: e, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: mock + script,
  });
  const title = () =>
    e(`document.querySelector(".audioNotice")?.getAttribute("aria-label")??""`);
  const tick = (ms) => e(`tick(${ms})`);
  const click = (id) =>
    e(`document.querySelector("[data-id=asio-offer-${id}]")?.click()`);
  const count = () => e("opened.length");
  const start = async () => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?flx`,
    });
    for (let n = 0; n < 100; n++) {
      if (await e(`!!document.querySelector(".mixer")`)) break;
      await delay(100);
    }
    await tick(2000);
  };
  const play = () =>
    e("[0,1].forEach(i=>snap.view.board.decks[i].playing=true)");
  // Pulling the cable: the driver asks for a reset, then its MIDI port goes.
  const pull = async (name) => {
    await e("dies()");
    await tick(0);
    check(name + ", driver gone", await title(), "");
    await tick(1300);
    check(name + ", MIDI still there", await title(), "");
    await e("midi(false)");
    await tick(500);
    check(name + ", MIDI gone", await title(), "");
  };
  const reconnect = "Reconnect sound on the DDJ-FLX10?";
  const same = { master: 1, phones: 0, booth: null, frames: 128 };
  const off = { mic: null, channels: [null, null, null, null] };
  const patches = () =>
    e(
      `opened.map(({master,phones,booth,frames,mic,channels})=>({master,phones,booth,frames,mic,channels}))`,
    );

  // Always.
  await start();
  check("first offer", await title(), "Use the DDJ-FLX10 for sound?");
  check(
    "no warning without a crash",
    await e(`document.querySelector(".audioNotice .amber")?.innerText??""`),
    "",
  );
  await shot("cable-offer");
  await click("always");
  await tick(0);
  check("Always opens", await count(), 1);
  await play();
  for (let n = 1; n <= 3; n++) {
    // Inputs that were connected must not come back.
    await e(`snap.audio.choice={...snap.audio.choice,asio:{...snap.audio.choice.asio,mic:3,channels:[0,null,null,null]}};
      snap.audio.local.input[0]=1`);
    await tick(0);
    await pull("Always, pull " + n);
    // MIDI is back before the driver can open.
    await e("ready=false;midi(true)");
    await tick(12_000);
    check("Always waits " + n, [await title(), await count()], ["", n]);
    await e("ready=true");
    await tick(2000);
    check("Always returns " + n, [await title(), await count()], ["", n + 1]);
  }
  check(
    "same outputs, inputs off",
    await patches(),
    Array(4).fill({ ...same, ...off }),
  );
  check(
    "decks keep running",
    await e("[0,1].every(i=>snap.view.board.decks[i].playing)&&!sent.length"),
    true,
  );

  // Pulled again while it was opening, and back within one attempt.
  await pull("pull before opening");
  await e("ready=false;midi(true)");
  await tick(3000);
  await e("midi(false)");
  await tick(3000);
  check("pull during opening", await title(), "");
  await e("midi(true);ready=true");
  await tick(3000);
  check("back after that", [await title(), await count()], ["", 5]);

  // The driver asks for a reset while it opens, with the decks running.
  await pull("pull before a reset");
  await e("stumbles=2;midi(true)");
  await tick(8000);
  check("reset while opening", [await title(), await count()], ["", 6]);

  // MIDI is back before the driver notices the pull.
  await e("midi(false)");
  await tick(500);
  await e("midi(true)");
  await tick(500);
  await e("dies()");
  await tick(4000);
  check("late driver stop", [await title(), await count()], ["", 7]);
  await pull("pull after that");
  await e("midi(true)");
  await tick(4000);
  check("back once more", [await title(), await count()], ["", 8]);

  // Failing with the controller still there: once by itself, then ask.
  await e("dies()");
  await tick(4000);
  check("own retry", [await title(), await count()], ["", 9]);
  await e("dies()");
  await tick(4000);
  check("then asks", [await title(), await count()], [reconnect, 9]);
  await shot("cable-asks");
  await tick(60_000);
  check("no loop", [await title(), await count()], [reconnect, 9]);
  await click("yes");
  await tick(0);
  check("Yes opens", [await title(), await count()], ["", 10]);

  // It never opens: one prompt, and no more attempts.
  await pull("pull before a dead driver");
  await e("ready=false;midi(true)");
  await tick(40_000);
  check("gives up", [await title(), await count()], [reconnect, 10]);
  const tries = await e("tries");
  await tick(60_000);
  check("stops trying", await e("tries"), tries);

  // Ask.
  await e(`localStorage.removeItem("selecta.asio.connect.v1.FLX10")`);
  await start();
  await click("yes");
  await tick(0);
  await play();
  for (let n = 1; n <= 2; n++) {
    await pull("Ask, pull " + n);
    await e("midi(true)");
    await tick(1500);
    check("Ask offers " + n, [await title(), await count()], [reconnect, n]);
    await tick(60_000);
    check("Ask stays " + n, await title(), reconnect);
    await e("midi(false)");
    await tick(500);
    check("Ask closes on a pull " + n, await title(), "");
    await e("midi(true)");
    await tick(0);
    check("Ask offers again " + n, await title(), reconnect);
    await click("yes");
    await tick(0);
    check("Ask, Yes " + n, [await title(), await count()], ["", n + 1]);
  }
  await pull("Ask, last pull");
  await e("midi(true)");
  await tick(1500);
  await click("no");
  await tick(60_000);
  check("Ask, No", [await title(), await count()], ["", 3]);
  await e("midi(false)");
  await tick(500);
  await e("midi(true)");
  await tick(0);
  check("Ask after No and a pull", await title(), reconnect);

  // Selecta closed while opening this driver: ask even with Always, and say so.
  await e(`localStorage.setItem("selecta.asio.connect.v1.FLX10","always");
    localStorage.setItem("selecta.asio.opening.v1","DDJ-FLX10 ASIO")`);
  await start();
  check("asks after a crash", await count(), 0);
  check(
    "crash warning",
    await e(`document.querySelector(".audioNotice .amber")?.innerText??""`),
    "Selecta closed while opening this driver last time.",
  );
  await shot("cable-crashed");
  check("page errors", edge.logs, []);
  assert.deepEqual(failed, []);
  console.log("Cable checks passed. Pictures: " + shots);
} finally {
  edge?.close();
  server.close();
}
