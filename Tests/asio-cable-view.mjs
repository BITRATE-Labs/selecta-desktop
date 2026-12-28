// Pulls and returns a controller's cable in the real UI, with a scripted driver
// and a held clock, in headless Edge. No sound device is opened.
// Run `npm run build` first. Usage: node Tests/asio-cable-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, openWindow } from "./view-fixture.mjs";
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
window.ready=true;window.tries=0;window.stumbles=0;window.brief=0;window.opened=[];
const base=__TAURI_INTERNALS__.invoke,nothing={main:"",phones:"",pair:0};
__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 const req=a?.req;
 if(req?.cmd==="asio_drivers"&&window.other)return [other];
 if(req?.cmd==="asio_inspect"){tries++;if(!ready)throw "Could not open "+driver;return {driver,version:1,rate:48000,preferred:256,min:64,max:1024,step:64,inputs:["1","2","3","4"],outputs};}
 if(req?.cmd==="audio"&&stumbles){stumbles--;snap.audio={...snap.audio,running:false,continuing:false,error:"",choice:nothing};await new Promise(r=>later(r,60));dies();throw "The ASIO driver requested a reset";}
 if(req?.cmd==="audio"&&brief){brief--;opened.push(req.choice.asio);snap.audio={...snap.audio,running:false,continuing:false,error:"",choice:nothing};await new Promise(r=>later(r,200));dies();return null;}
 if(req?.cmd==="audio"){opened.push(req.choice.asio);snap.audio={...snap.audio,running:true,continuing:false,error:"",choice:req.choice};return null;}
 return base(cmd,a);
};
window.dies=()=>{snap.audio={...snap.audio,running:false,continuing:true,error:"The ASIO driver requested a reset. Cue muted. Retry in Audio.",choice:nothing}};
window.midi=(on)=>{snap.controller=on?"FLX10":null};
`;
const suite = viewFixture("cable", process.argv[2]);
const session = await openWindow(suite);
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
  const { server, edge, call, e, shot } = session;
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

  // Use the same settings store that each new window opens.
  const onNextStart = (choice) =>
    e(
      'window.__TAURI_INTERNALS__.invoke("request",{req:' +
        JSON.stringify({
          cmd: "settings",
          ...(choice
            ? { set: { "asio.connect@FLX10": choice } }
            : { clear: ["asio.connect@FLX10"] }),
        }) +
        "})",
    );

  // Other orders, each from a new start with Always and the driver open.
  const again = async () => {
    await onNextStart("always");
    await start();
    check("opens at the start", [await title(), await count()], ["", 1]);
    await play();
  };
  const dialog = (open) =>
    e(
      open
        ? `document.body.append(window.box=document.createElement("dialog"));box.showModal()`
        : `box.remove();document.body.tabIndex=-1;document.body.focus()`,
    );
  const speakers = () =>
    e(
      `snap.audio={...snap.audio,running:true,continuing:false,error:"",choice:{main:"Speakers",phones:"",pair:0}}`,
    );

  // A driver can report ready between two resets while the MIDI port stays.
  // Give the second reset its own grace interval before prompting.
  await again();
  await e("window.workingOutput=snap.audio;dies()");
  await tick(1100);
  await e("snap.audio=workingOutput");
  await tick(800);
  await e("dies()");
  await tick(1500);
  check("second reset still settling", [await title(), await count()], ["", 1]);
  await tick(2600);
  check(
    "two resets with MIDI present",
    [await title(), await count()],
    [reconnect, 1],
  );

  // It opens, but stops before one snapshot shows it open.
  await again();
  await pull("pull before a brief opening");
  await e("brief=2;midi(true)");
  await tick(20_000);
  check(
    "brief openings: one retry, then asks",
    [await title(), await count()],
    [reconnect, 3],
  );
  await tick(60_000);
  check("brief openings, no loop", await count(), 3);

  // Failures far apart, as after the PC slept, are not a loop.
  await again();
  for (let n = 2; n <= 4; n++) {
    await tick(70_000);
    await e("dies()");
    await tick(5000);
    check("failure " + n, [await title(), await count()], ["", n]);
  }

  // A dialog opens while Selecta waits for the driver.
  await again();
  await pull("pull before a dialog");
  await e("ready=false;midi(true)");
  await tick(3000);
  await dialog(true);
  await tick(5000);
  await e("ready=true");
  await dialog(false);
  await tick(5000);
  check("after a dialog", [await title(), await count()], ["", 2]);

  // The DJ chose speakers in Audio after the driver stopped.
  for (const waiting of [false, true]) {
    await again();
    if (waiting) {
      await pull("pull before speakers");
      await e("ready=false;midi(true)");
      await tick(3000);
    } else {
      await e("dies()");
      await tick(500);
    }
    await dialog(true);
    await tick(5000);
    await speakers();
    await tick(500);
    await e("ready=true");
    await dialog(false);
    await tick(10_000);
    check(
      "speakers chosen by hand, waiting " + waiting,
      [await title(), await count()],
      ["", 1],
    );
  }
  // Plugging in asks before it cuts music on the speakers.
  await e("midi(false)");
  await tick(1000);
  await e("midi(true)");
  await tick(1000);
  check(
    "music on speakers",
    [await title(), await count()],
    ["Switch audio now?", 1],
  );

  // A loose cable: both flap, in either order.
  await again();
  for (let n = 0; n < 6; n++) {
    if (n % 2) await e("dies()");
    await e("midi(false)");
    await tick(700);
    check("loose cable, off " + n, await title(), "");
    await e("midi(true)");
    await tick(300);
    if (!(n % 2)) await e("dies()");
    check("loose cable, on " + n, await title(), "");
    await tick(300);
  }
  await tick(5000);
  check("loose cable settles", [await title()], [""]);
  check("loose cable sounds", await e("snap.audio.running"), true);

  // In a room and recording, with sound dead: nothing left to cut.
  await again();
  await e("joinRoom();snap.record=[480000,false,true,true,0]");
  await pull("pull in a room");
  await e("midi(true)");
  await tick(4000);
  check("room and recording", [await title(), await count()], ["", 2]);

  // Changed to Ask while the cable is out.
  await pull("pull before Ask");
  await e('document.querySelector("[data-id=audio]").click()');
  await tick(0);
  await e(
    '(() => {const choice=document.querySelector("[data-id=asio-connect-FLX10]"); choice.value="ask";choice.dispatchEvent(new Event("change",{bubbles:true}));})()',
  );
  await tick(0);
  await e('document.querySelector("[data-id=bus-close]").click()');
  await tick(0);
  await e("midi(true)");
  await tick(4000);
  check("changed to Ask", [await title(), await count()], [reconnect, 2]);
  // Another program holds the driver after Yes: ask again.
  await e("ready=false");
  await click("yes");
  await tick(0);
  check("closed after Yes", await title(), "");
  await tick(30_000);
  check("held elsewhere", [await title(), await count()], [reconnect, 2]);

  // Ask.
  await onNextStart();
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
  await onNextStart("always");
  await e(`localStorage.setItem("selecta.asio.opening.v1","DDJ-FLX10 ASIO")`);
  await start();
  check("asks after a crash", await count(), 0);
  check(
    "crash warning",
    await e(`document.querySelector(".audioNotice .amber")?.innerText??""`),
    "Selecta closed while opening this driver last time.",
  );
  await shot("cable-crashed");

  // The offer names both outputs and says nothing more.
  await start();
  await e(`other="DDJ-FLX4 ASIO";snap.controller="FLX4"`);
  await tick(2000);
  check(
    "FLX4 offer",
    await e(
      `[...document.querySelectorAll(".audioNotice p")].map(p=>p.innerText)`,
    ),
    ["Speakers (Realtek(R) Audio) → DDJ-FLX4 ASIO"],
  );
  check("page errors", edge.logs, []);
  assert.deepEqual(failed, []);
  console.log("Cable checks passed. Pictures: " + suite.shots);
} finally {
  session.close();
}
