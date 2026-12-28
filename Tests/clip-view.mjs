// The clip window: one Play button, Space, the playhead and the time line.
// Headless Edge, fake backend. Run `npm run build` first.
// Usage: node Tests/clip-view.mjs [png folder] [site]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, installDesk, waitForDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("clip", process.argv[2]);
const server = await suite.serve(process.argv[3]);
// A recording of ten minutes. The clip plays in real time.
const clips = `
const total=48000*600;
const bins=(from,to)=>Array.from({length:1500},(_,i)=>{const s=(from+(to-from)*i/1500)/48000,hit=Math.exp(-(s%.345)*9),bed=70+50*Math.sin(s/7)+30*Math.sin(s*3.1);return [Math.min(255,bed+130*hit),120*hit+30,50+20*Math.sin(s),40-20*hit].map(v=>Math.max(0,v|0))});
window.asked=[];
let clip;
const invoke=window.__TAURI_INTERNALS__.invoke;
snap.record=[total,true,true,false,0];
snap.audio.output_id=1;
snap.audio.clip_blocked=null;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 const r=a?.req;
 if(cmd!=="request"||!r.cmd.startsWith("clip_"))return invoke(cmd,a);
 if(!["clip_at","clip_wave"].includes(r.cmd))asked.push(r);
 switch(r.cmd){
  case "clip_open": return {id:"5",title:"take",started:Date.UTC(2026,0,2,21),artist:"",frames:total,marks:{bpm:174,grid:0,cue:0,drop:0},beatgrid:true,focus:total,limit:total,private:true,flags:[total-48000*12],overview:bins(0,total)};
  case "clip_wave": return bins(r.start,r.end);
  case "clip_preview": if(window.refuse)throw "The recording cannot be read"; clip={...r,since:performance.now()}; return null;
  case "clip_stop": case "clip_close": clip=undefined; return null;
  case "clip_at": {if(!clip)return null;if(window.failAfterStart && performance.now()-clip.since>=500)throw "Preview stopped. The rest of the recording could not be read.";const at=clip.at+Math.round((performance.now()-clip.since)*48);return at<clip.cut.end?at:null;}
  case "clip_save": return {path:"C:/Clips/Mix clip.wav",attenuation:0,frames:r.cut.end-r.cut.start};
 }
 return null;
};`;
let edge;
let checks = 0;
const same = (...values) => (checks++, assert.deepEqual(...values));
const ok = (...values) => (checks++, assert.ok(...values));
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await installDesk(call, mock + clips);
  const until = waitForDesk(edge, { log: true });
  const open = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?playing${query}`,
    });
    await until(`!!document.querySelector("[data-id=clip-live]")`);
    await e(`document.querySelector("[data-id=clip-live]").click()`);
    await until(`!!document.querySelector("[data-id=clip-play]")`);
    await delay(400);
  };
  const press = async (selector) => {
    if (selector)
      await e(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    for (const type of ["keyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type,
        key: " ",
        code: "Space",
        windowsVirtualKeyCode: 32,
        text: type === "keyDown" ? " " : undefined,
      });
    await delay(60);
  };
  const point = async (x, y) => {
    for (const type of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    await delay(60);
  };
  const is = (state) =>
    until(
      `document.querySelector("[data-id=clip-play]").textContent==="${state}"`,
    );
  const last = () => e("asked.at(-1)");
  const range = () =>
    e(
      `(({start,end})=>[+start,+end])(document.querySelector("[data-id=cut-grid]").dataset)`,
    );
  const heads = () =>
    e(
      `[...document.querySelectorAll(".cutCursor")].map(x=>x.getBoundingClientRect().left)`,
    );
  const box = (selector) =>
    e(
      `(({left,top,width,height})=>({left,top,width,height}))(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`,
    );

  for (const text of ["100", "150"]) {
    // In a room with both decks playing, and no headphones.
    await open("&text=" + text);
    await e("joinRoom();snap.audio.separate=false;snap.token++");
    await delay(300);
    const [start, end] = await range();
    same(await heads(), []);
    ok(
      !(await e(`document.querySelector("dialog").textContent`)).includes(
        "headphones",
      ),
    );
    await shot("clip-idle-" + text);
    await press("dialog .popHead button:last-child");
    await is("Stop");
    const asked = await last();
    same(
      [asked.cmd, asked.at, asked.cut.start, asked.cut.end],
      ["clip_preview", start, start, end],
    );
    await delay(1500);
    const [wave, overview] = await heads();
    await delay(700);
    const later = await heads();
    ok(later[0] > wave && later[1] >= overview);
    await shot("clip-playing-" + text);
    const pad = await box("[data-id=cut-wave]");
    const fits = await e(
      `(d=>d.scrollWidth<=d.clientWidth)(document.querySelector("dialog[open]"))`,
    );
    ok(fits);
    ok(later[0] > pad.left && later[0] < pad.left + pad.width);

    // The time line plays from there and leaves the range alone.
    const line = await box("[data-id=cut-play]");
    await point(line.left + line.width - 3, line.top + line.height / 2);
    const from = await last();
    same([from.cmd, await range()], ["clip_preview", [start, end]]);
    ok(from.at > end - 0.12 * (end - start) && from.at < end, from.at);
    await is("Play");
    same(await heads(), []);
    // Below it a click still sets the edge, and that ends the sound.
    await press("[data-id=clip-fade_in]");
    await is("Stop");
    await point(pad.left + pad.width * 0.3, pad.top + pad.height * 0.6);
    await is("Play");
    same((await last()).cmd, "clip_stop");
    ok((await range())[0] > start);
  }
  // Space plays and stops from everywhere, and only that.
  await e("sent.length=0");
  for (const id of ["clip-curve", "clip-save", "cut-all", "cut-wave"]) {
    const before = await range();
    await press(`[data-id=${id}]`);
    await is("Stop");
    await press(`[data-id=${id}]`);
    await is("Play");
    same([(await last()).cmd, await range()], ["clip_stop", before]);
  }
  same(await e("sent.length"), 0);
  ok(!(await e("asked.some(r=>r.cmd==='clip_save')")));
  // Save turns itself off and leaves nothing in the window focused.
  const save = await box("[data-id=clip-save]");
  await point(save.left + 5, save.top + 5);
  await until(`document.querySelector("[data-id=clip-save]").disabled`);
  await delay(200);
  await press();
  await is("Stop");
  await press();
  await is("Play");
  same(await e("sent.length"), 0);
  // A refused start says why.
  await e("window.refuse=true");
  await press("[data-id=clip-play]");
  await is("Play");
  await until(
    `document.querySelector("dialog [role=alert]")?.textContent.includes("cannot be read")`,
  );
  await e("window.refuse=false;window.failAfterStart=true");
  await press("[data-id=clip-play]");
  await is("Stop");
  await is("Play");
  await until(
    `document.querySelector("dialog [role=alert]")?.textContent.includes("rest of the recording")`,
  );
  await e("window.failAfterStart=false");
  await press("[data-id=clip-play]");
  await is("Stop");
  ok(!(await e('!!document.querySelector("dialog [role=alert]")')));
  await e(`document.querySelector("dialog .popHead button").click()`);
  await until("asked.at(-1).cmd==='clip_close'");
  console.log(
    checks + " clip window checks passed. Pictures in " + suite.shots,
  );
} finally {
  await edge?.close();
  server.close();
  try {
    rmSync(suite.temp, { recursive: true, force: true, maxRetries: 9 });
  } catch {
    /* Edge still holds its profile. */
  }
}
process.exit(0);
