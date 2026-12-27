// A track another DJ is still sending, in the real UI with a fake backend, in
// headless Edge: an outline first, then the same picture as an own track.
// Run `npm run build` first. Usage: node Tests/shared-wave-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  viewFixture,
  openWindow,
  installDesk,
  waitForPaint,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("shared", process.argv[2]);
// As Clip::wave: 64,000 bins of a kick and a hat, or the largest of each eight.
const waves = `
if(ask.has("page")){for(const k of Object.keys(localStorage))if(k.startsWith("selecta-desktop.desk"))localStorage.removeItem(k);
localStorage.setItem("selecta-desktop.desk.2",JSON.stringify({mode:"stack",pages:{stack:JSON.parse(ask.get("page"))}}));}
const bins=64000,sound=(n)=>{const t=n*300/bins*174/60%1,hit=Math.exp(-6*t),hat=Math.exp(-20*(t*2%1)),loud=n%16000<4000?.5:1;
 const s=Math.round(120*loud*hit*Math.cos(n*1.9));return [Math.round(250*loud*Math.max(hit,.5*hat)),Math.round(210*loud*hit),Math.round(110*loud*Math.sqrt(hit)),Math.round(120*loud*hat),128+Math.max(s,-s>>1),128-Math.max(-s,s>>1)]};
const outline=(n)=>{const row=[0,0,0,0];for(let k=n&~7,e=k+8;k<e;k++)sound(k).slice(0,4).forEach((v,i)=>row[i]=Math.max(row[i],v));const r=row[0]>>1;return [...row,128+r,128-r]};
const draw=(from,count,row)=>{const out=new Uint8Array(6*count);for(let n=0;n<count;n++){const r=row(from+n);out.set(r.slice(0,4),4*n);out.set(r.slice(4),4*count+2*n)}return out};
window.here=+(ask.get("here")??0);window.reads=0;window.lost=0;window.fail=0;
const inner=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 if(cmd==="waveform"){reads++;if(fail>0){fail--;throw "Track missing"}const all=draw(0,bins,n=>n<here?sound(n):outline(n));return (here<bins?new Uint8Array([...all,0]):all).buffer}
 if(cmd==="part_window"){const {offset,count}=a.query;return offset+count>here?new ArrayBuffer(0):draw(offset,count,n=>sound(n).map((v,i)=>i<4?v>>1:64+(v>>1))).buffer}
 return inner(cmd,a)};
`;
const session = await openWindow(suite);
try {
  const { server, edge, call, e, shot } = session;
  const until = waitForPaint(e, 300, 500);
  const stems = `document.querySelector('[data-point="wave0"]').dataset.layer==="stems"`;
  const open = async (waveColor, here, parts) => {
    const page = encodeURIComponent(JSON.stringify({ waveColor }));
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?decks=1&here=${here}&page=${page}`,
    });
    await until(`!!document.querySelector('.overview[data-bins="64000"]')`);
    if (!parts) return;
    await e(`snap.view.board.decks[0].parts=${parts};snap.token++;1`);
    if (here) await until(stems);
  };
  const decks = ['[data-point="wave0"]', '[data-point="overview0"]'];
  const pixels = async (views = decks) => {
    const out = [];
    for (const view of views) {
      const clip = await e(
        `(()=>{const r=document.querySelector('${view}').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`,
      );
      const { data } = await call("Page.captureScreenshot", {
        format: "png",
        clip,
      });
      out.push(data);
    }
    return out;
  };
  await installDesk(call, mock + waves);
  for (const color of ["3band", "rgb"])
    for (const parts of [0, 1]) {
      const name = color + (parts ? "-stem" : "");
      await open(color, 64000, parts);
      const own = await pixels();
      await shot("own-" + name);
      assert.equal(await e("reads"), 1, "a whole track is read once");
      await open(color, 0, parts);
      const outline = await pixels();
      await shot("outline-" + name);
      assert.notEqual(outline[0], own[0]);
      assert.notEqual(outline[1], own[1]);
      // The playhead is at 40 s of 300 s, so its sound is here first.
      await e("here=30000;1");
      await until(parts ? stems : "reads>2");
      await shot("partly-" + name);
      if (parts) {
        await e(
          `new MutationObserver(()=>{if(!(${stems}))lost++}).observe(document.querySelector('[data-point="wave0"]'),{attributes:true});reads=0`,
        );
        await until("reads>2");
        assert.equal(await e("lost"), 0, "the stem look went away");
      }
      await e("here=64000;reads=0");
      await until("reads>0");
      await delay(1500);
      assert.deepEqual(await pixels(), own, name + ": not as an own track");
      assert.equal(await e("reads"), 1, "read on after the last sound");
    }
  // The grid and cue editor, opened early. A read that fails on the way, as
  // when a deck changes, is no news and does not end the updates.
  const editor = ['[data-id="editor-wave"]', '[data-id="editor-overview"]'];
  const edit = async (here) => {
    await open("3band", here, 0);
    await e(`document.querySelector('[data-id="edit0"]').click()`);
    await until(`!!document.querySelector('${editor[0]}')`);
  };
  await edit(64000);
  const own = await pixels(editor);
  await edit(0);
  assert.notDeepEqual(await pixels(editor), own);
  await e("here=30000;fail=2;reads=0");
  await until("reads>2");
  assert.equal(await e(`!!document.querySelector(".toast")`), false);
  await e("here=64000;reads=0");
  await until("reads>0");
  await delay(1500);
  await shot("editor-arrived");
  assert.deepEqual(await pixels(editor), own, "the editor kept the outline");
  assert.deepEqual(edge.logs, []);
  console.log("Shared waveform checks passed. Pictures: " + suite.shots);
} finally {
  session.close();
}
