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
import { browserSettings } from "./fake-settings.mjs";
const suite = viewFixture("shared", process.argv[2]);
// As Clip::wave: 64,000 bins of a kick and a hat, or the largest of each eight.
const waves = `
if(ask.has("page"))(${browserSettings})({first:{},set:JSON.parse(ask.get("page"))});
const bins=64000,sound=(n)=>{const t=n*300/bins*174/60%1,hit=Math.exp(-6*t),hat=Math.exp(-20*(t*2%1)),loud=n%16000<4000?.5:1;
 const s=Math.round(120*loud*hit*Math.cos(n*1.9));return [Math.round(250*loud*Math.max(hit,.5*hat)),Math.round(210*loud*hit),Math.round(110*loud*Math.sqrt(hit)),Math.round(120*loud*hat),128+Math.max(s,-s>>1),128-Math.max(-s,s>>1)]};
const outline=(n)=>{const row=[0,0,0,0];for(let k=n&~7,e=k+8;k<e;k++)sound(k).slice(0,4).forEach((v,i)=>row[i]=Math.max(row[i],v));const r=Math.floor(row[0]*127/255);return [...row,128+r,128-r]};
const draw=(from,count,row)=>{const out=new Uint8Array(6*count);for(let n=0;n<count;n++){const r=row(from+n);out.set(r.slice(0,4),4*n);out.set(r.slice(4),4*count+2*n)}return out};
function detailed(base) {
 const n=400000, out=new Uint8Array(8+base.length+2*n);
 out.set([83,87,86,1]);new DataView(out.buffer).setUint32(4,bins,true);
 out.set(base,8);
 for(let i=0;i<n;i++){
   const t=i*300/n,phase=t*174/60%1,level=.48+.48*Math.exp(-7*phase);
   const main=level*92*Math.cos(t*345.575),noise=18+21*Math.sin(t*23)**2+24*Math.exp(-22*(phase*2%1));
   const j=8+base.length+2*i;
   out[j]=Math.min(255,128+main+noise);
   out[j+1]=Math.max(1,128+main-noise);
 }
 return out.buffer;
}
if(ask.has("ungridded")){
 const deck=snap.view.board.decks[0];
 Object.assign(deck,{has_grid:false,marks:{bpm:116,grid:0,cue:0,drop:0}});
}
window.here=+(ask.get("here")??0);window.reads=0;window.lost=0;window.fail=0;
const inner=window.__TAURI_INTERNALS__.invoke;
window.motionChanges=[];
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 if(cmd==="transport_view")return {at:0,seeks:motionChanges.length,levels:snap.view.levels,decks:snap.view.board.decks.map(d=>({...d,speed:0,remaining:0}))};
 if(cmd==="request"&&a.req.cmd==="control")motionChanges.push(a.req.change);
 if(cmd==="waveform"){reads++;if(fail>0){fail--;throw "Track missing"}const all=draw(0,bins,n=>n<here?sound(n):outline(n));if(a.detailed && ask.has("detail"))return detailed(all);return (here<bins?new Uint8Array([...all,0]):all).buffer}
 if(cmd==="part_window"){const {offset,count}=a.query;return offset+count>here?new ArrayBuffer(0):draw(offset,count,n=>sound(n).map((v,i)=>i<4?v>>1:64+(v>>1))).buffer}
 return inner(cmd,a)};
`;
const session = await openWindow(suite);
try {
  const { server, edge, call, e, shot } = session;
  const until = waitForPaint(e, 300, 500);
  const stems = `document.querySelector('[data-point="wave0"]').dataset.layer==="stems"`;
  const open = async (waveColor, here, parts, beats = 16, extra = "") => {
    const page = encodeURIComponent(
      JSON.stringify({
        "view.waveColor": waveColor,
        "view.waveNames": true,
        "view.zoom@keyboard.stack": beats,
        "view.deckCount": 2,
      }),
    );
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?decks=1&here=${here}&page=${page}${extra}`,
    });
    await until(`!!document.querySelector('.overview[data-bins="64000"]')`);
    assert.equal(
      await e(`+document.querySelector('[data-point="wave0"]').dataset.beats`),
      beats,
    );
    assert.equal(
      await e(
        `JSON.parse(localStorage["test.settings"]).values["view.waveColor"]`,
      ),
      waveColor,
      "the view must use the requested waveform colour",
    );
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
  // Silence and an uncertain tempo are independent. A missing grid must
  // never suppress the music in either the scrolling view or the overview.
  await open("3band", 64000, 0, 16, "&ungridded");
  await shot("no-grid");
  for (const [i, data] of (await pixels()).entries()) {
    const coverage = await e(`(async()=>{
      const img=await createImageBitmap(new Blob([Uint8Array.from(atob("${data}"),c=>c.charCodeAt(0))]));
      const {width:w,height:h}=img;
      const ctx=new OffscreenCanvas(w,h).getContext("2d");
      ctx.drawImage(img,0,0); img.close();
      const raw=ctx.getImageData(0,0,w,h).data;
      let count=0;
      for(let x=0;x<w;x++){
        for(let y=0;y<h;y++){
          const p=(y*w+x)*4;
          if(raw[p+2]>145&&raw[p+2]-raw[p]>85||raw[p]>175&&raw[p]-raw[p+2]>100){count++;break}
        }
      }
      return count/w;
    })()`);
    assert.ok(
      coverage > 0.4,
      `${decks[i]} has music in only ${coverage} of its columns without a grid`,
    );
  }
  await open("rgb", 64000, 0, 16);
  const beatsShown =
    "+document.querySelector('[data-point=wave0]').dataset.beats";
  const wheel = (i, deltaY) =>
    e(
      `document.querySelector('${decks[i]}').dispatchEvent(new WheelEvent("wheel",{bubbles:true,cancelable:true,deltaY:${deltaY}}))`,
    );
  assert.equal(await wheel(1, -100), true, "overview consumed wheel");
  await delay(90);
  assert.equal(await e(beatsShown), 16, "overview changed detail zoom");
  assert.equal(await wheel(0, -100), false, "detail ignored wheel");
  await until(beatsShown + "<16");
  const threeBand = new Map();
  for (const color of ["3band", "rgb"])
    for (const parts of [0, 1]) {
      const name = color + (parts ? "-stem" : "");
      const beats = parts ? 4 : 16;
      await open(color, 64000, parts, beats);
      const own = await pixels();
      if (color === "3band") threeBand.set(parts, own[0]);
      else
        assert.ok(
          threeBand.get(parts) !== own[0],
          "RGB painted the same pixels as 3 Band",
        );
      await shot("own-" + name);
      assert.equal(await e("reads"), 1, "a whole track is read once");
      await open(color, 0, parts, beats);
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
  const scales = new Set();
  for (const zoom of [4, 16, 32]) {
    await open("rgb", 64000, 0, zoom);
    scales.add((await pixels())[0]);
    await shot("rgb-" + zoom);
  }
  assert.equal(scales.size, 3, "Zoom must change the waveform window");
  await open("rgb", 64000, 0, 4, "&detail");
  assert.equal(
    scales.has((await pixels())[0]),
    false,
    "desktop detail reaches the moving lane",
  );
  await shot("rgb-detail");
  // Vocal analysis can arrive during playback, independently of both
  // stem playback and the waveform. Half-second units, here 39–41 s.
  const beforeVocals = await pixels();
  await e(
    `snap.stems={available:true,decks:[{id:id(0),rev:1,ready:[{from:6,until:7}],vocals:[[78,82]]}]};snap.token++;1`,
  );
  await until("!!document.querySelector('.overview .vocalSection')");
  await delay(250);
  const withVocals = await pixels();
  assert.ok(withVocals[1] !== beforeVocals[1], "overview vocal range missing");
  assert.ok(withVocals[0] !== beforeVocals[0], "stacked vocal range missing");
  await shot("rgb-vocals");
  await e("snap.stems.decks[0].rev=2;snap.token++;1");
  await until("!document.querySelector('.overview .vocalSection')");
  await delay(250);
  assert.ok(
    (await pixels())[0] === beforeVocals[0],
    "stale vocals on another load",
  );
  // A reload starts a new transport before the room supplies its first
  // audio page. Both pictures and the track label should stay in place.
  await e(`(()=>{
    const d=snap.view.board.decks[0];
    window.priorLength=d.length;
    window.heldViews=[...document.querySelectorAll('[data-point=wave0],[data-point=overview0]')];
    window.missing=0;
    window.observer=new MutationObserver(()=>{
      if(heldViews.some(el=>!el.isConnected || !el.dataset.bins))missing++;
    });
    for(const el of heldViews) observer.observe(el,{attributes:true});
    d.rev++;d.length=0;
    snap.room.arriving=[{id:d.id,title:titles[0],artist:"Guest",frames:priorLength,focus:d.pos,waiting:true,prepared:0,pages:0,available:[0,0]}];
    snap.token++;dispatchEvent(new Event('desk-changed'));return true;
  })()`);
  await until("heldViews.every(el=>el.dataset.preparing)");
  assert.equal(await e("heldViews.length"), 2);
  assert.equal(
    await e("!!document.querySelector('[data-point=wave0] .waveName')"),
    true,
  );
  assert.equal(
    await e("document.querySelector('[data-id=play0]').disabled"),
    true,
  );
  await e(
    `Object.assign(snap.room.arriving[0],{waiting:false,pages:1200});snap.token++;dispatchEvent(new Event('desk-changed'));true`,
  );
  await until("heldViews.every(el=>!el.dataset.preparing)");
  assert.equal(await e("heldViews.every(el=>+el.dataset.bins===64000)"), true);
  assert.equal(
    await e("document.querySelector('[data-id=play0]').disabled"),
    true,
  );
  await e(
    `snap.view.board.decks[0].length=priorLength;snap.room.arriving=[];snap.token++;dispatchEvent(new Event('desk-changed'));true`,
  );
  await until("heldViews.every(el=>!el.dataset.preparing)");
  await delay(100);
  assert.equal(await e("observer.disconnect();missing"), 0);
  assert.equal(await e("reads"), 1);
  // A fast rewind may finish between paints. Release must carry the whole
  // distance, and the overview uses an absolute source position.
  for (const [index, view] of decks.entries()) {
    const { x, y, w } = await e(
      `(()=>{motionChanges.length=0;const r=document.querySelector('${view}').getBoundingClientRect();return {x:r.left,y:r.top+r.height/2,w:r.width}})()`,
    );
    const start = Math.round(x + w * (index ? 0.8 : 0.2));
    const end = Math.round(x + w * (index ? 0.25 : 0.65));
    const needle = `getComputedStyle(document.querySelector('${decks[1]} .needle')).transform`;
    const before = await e(needle);
    for (const [type, clientX] of [
      ["mousePressed", start],
      ["mouseMoved", end],
      ["mouseReleased", end],
    ]) {
      if (index && type === "mouseReleased") {
        await delay(115);
        assert.deepEqual(
          await e("motionChanges"),
          [],
          "paused overview sent audio commands",
        );
        assert.notEqual(
          await e(needle),
          before,
          "playhead did not follow the pointer",
        );
      }
      await call("Input.dispatchMouseEvent", {
        type,
        x: clientX,
        y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    }
    const op = index ? "seek" : "end_scrub";
    await until(`motionChanges.some(c=>c.op==="${op}")`);
    const release = await e(`motionChanges.find(c=>c.op==="${op}")`);
    if (index) assert.deepEqual(await e("motionChanges"), [release]);
    else
      assert.equal(
        await e('motionChanges.find(c=>c.op==="scrub_to")?.pointer_move.level'),
        20,
      );
    const position = index
      ? ((end - x) / w) * 300 * 48000
      : 40 * 48000 + (((start - end) / w) * 4 * 60 * 48000) / 174;
    assert.ok(
      Math.abs((index ? release.value : release.scrub_end) - position) < 1,
      JSON.stringify({ view, release, position }),
    );
    await delay(625);
  }
  // A stalled audio clock must leave both waveforms at the actual head.
  // Holding a long drag lands silently once. Release cannot scratch it again.
  await open("3band", 64000, 0, 32);
  await delay(120);
  const needle =
    "getComputedStyle(document.querySelector('[data-point=overview0] .needle')).transform";
  const old = await e(needle);
  const mouse = async (type, fraction) => {
    const { x, y } = await e(
      `(()=>{const r=document.querySelector('[data-point=wave0]').getBoundingClientRect();return {x:r.x+r.width*${fraction}, y:r.y+r.height/2}})()`,
    );
    await call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  };
  await mouse("mousePressed", 0.8);
  await mouse("mouseMoved", 0.2);
  await delay(150);
  assert.equal(await e(needle), old);
  assert.equal(await e("motionChanges[0].op"), "scrub_to");
  assert.ok(await e("Math.abs(motionChanges[0].value - 40*48000)<600"));
  await until('motionChanges.some(c=>c.op==="end_scrub")');
  await mouse("mouseReleased", 0.2);
  await delay(120);
  const events = await e("motionChanges");
  assert.equal(events.filter((c) => c.op === "end_scrub").length, 1);
  assert.equal(events.at(-1).op, "end_scrub");
  assert.ok(events.at(-1).scrub_end > 45 * 48000);
  assert.equal(events.at(-1).pointer_move, undefined);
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
