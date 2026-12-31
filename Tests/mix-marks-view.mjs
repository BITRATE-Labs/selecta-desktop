// Run after npm run build. No local stem engine, profile or audio device.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, call, e, shot, until, install, dispose } =
  await openDesk("mix-marks");
const source =
  mock +
  `
{
  const bridge=window.__TAURI_INTERNALS__,invoke=bridge.invoke;
  bridge.invoke=async(cmd,a)=>cmd==="waveform"?new Uint8Array(45000*6).fill(62).buffer:invoke(cmd,a);
  const hz=48000;
  for (const s of songs) {
    const kinds=["intro","phrase","build","drop","phrase","break","phrase","build","drop","phrase","outro"];
    s.phrases=kinds.map((kind,n)=>({kind,at:22*hz*n,origin:n===8?"manual":"detected"}));
  }
  const b=snap.view.board;
  for(const d of b.decks)d.pos=72*hz;
  Object.assign(b.decks[1],{fader:0.75,trim:1.25,parts:9,part_eq:true,high:0.5,mid:1.25,low:0.25,color:-0.45});
  b.beat_fx={effect:1,target:1,step:3,depth:0.4,on:true,elapsed:2000,parts:1};
  snap.view.levels.b=0.25;
  window.mark=()=>document.querySelector('[data-id=mark-mix]').click();
  // Leave the phrase until the button is Mark mix again, then come back.
  window.offered=()=>document.querySelector('[data-id=mark-mix]').ariaLabel==="Favorite mix";
  window.leave=()=>{window.places=b.decks.map(d=>d.pos);for(const d of b.decks)d.pos=95*hz;route(b.cross)};
  window.back=()=>{b.decks.forEach((d,i)=>{d.pos=places[i]});route(b.cross)};
  window.undoMark=()=>document.querySelector('.undoToast [data-id=undo]').click();
  window.saved=()=>JSON.parse(localStorage.getItem("selecta-mix-marks-v1")??"[]");
  window.route=cross=>{b.cross=cross;snap.token++;window.dispatchEvent(new Event("desk-changed"))};
  window.hint=()=>document.querySelector(".deckHint[role=tooltip]")?.textContent;
  window.point=(i,seconds)=>{
    const el=document.querySelector("[data-point=overview"+i+"]");
    const box=el.getBoundingClientRect();
    const width=el.querySelector(".waveSurface").getBoundingClientRect().width;
    return { x:box.left+el.clientLeft+width*seconds/300,y:box.top+box.height/2 };
  };
}
`;
async function again() {
  await e("leave()");
  await until("!offered()");
  await e("back()");
  await delay(200);
}
try {
  await install(source);
  await navigate("decks=2&playing");
  await until('document.querySelector("[data-point=overview0]")?.dataset.bins');
  await until('document.querySelector("[data-point=overview1]")?.dataset.bins');
  await delay(300);
  await e("mark()");
  await until("saved().length===1");
  const at = await e("saved()[0].map(p=>p.at/48000)");
  assert.deepEqual(at, [66, 66]);
  assert.deepEqual(await e("saved()[0].map(p=>!!p.offMaster)"), [true, false]);
  await until("document.body.innerText.includes('1 on master · 1 off master')");
  await e("undoMark()");
  await until("!saved().length && !document.querySelector('.undoToast')");
  await e("mark()");
  await until("saved().length === 1");
  const original = await e("saved()[0]");
  const state = await e("saved()[0][1].mix");
  assert.deepEqual(
    [
      state.pos / 48000,
      state.side,
      state.fader,
      state.trim,
      state.master,
      state.peak,
      state.parts,
      state.cross,
      state.color,
      state.partEQ,
    ],
    [72, 1, 0.75, 1.25, 0.8, 0.25, 9, 1, -0.45, true],
  );
  await e(
    "void (snap.view.board.decks[1].pos+=4800, snap.view.levels.b=0.1, snap.view.board.beat_fx.elapsed+=4800, route(1))",
  );
  await again();
  await e("mark()");
  await until("document.body.innerText.includes('Mix already marked')");
  assert.equal(await e("saved().length"), 1);
  await e(
    "void (Object.assign(snap.view.board.decks[1],{fader:1,trim:1,parts:7,part_eq:false,high:1,mid:1,low:1,color:0}),snap.view.board.beat_fx.on=false,route(-1))",
  );
  await delay(350);
  for (const [i, route] of ["Off master", "On master"].entries()) {
    const location = await e("point(" + i + "," + at[i] + ")");
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...location });
    await until(
      "document.querySelector('.mixMarkTip .mixRoute')?.textContent==='" +
        route +
        "'",
    );
    assert.equal(
      await e("document.querySelector('.mixMarkHeader time').textContent"),
      "Phrase 01:06",
    );
    assert.ok(
      await e(`(() => {
      const tip=document.querySelector(".mixMarkTip");
      const r=tip.getBoundingClientRect();
      return r.x>=0 && r.y>=0 && r.right<=innerWidth && r.bottom<=innerHeight && tip.scrollWidth<=tip.clientWidth+1;
    })()`),
    );
    if (i === 0) await shot("off-master");
  }
  for (const part of [
    "Deck 2 · 01:12",
    "Fader 75%",
    "Trim +1.9 dB",
    "Channel peak -12.0 dBFS",
    "Vocal −6.0 dB",
    "Drums −12.0 dB",
    "Drums + Bass",
    "Low pass 45%",
    "Echo",
    "1/2 beat",
  ])
    assert.ok((await e("hint()")).includes(part), part);
  await shot("marked");
  await again();
  await e("mark()");
  await until("saved().length===2");
  assert.deepEqual(await e("saved()[0].map(p=>!!p.offMaster)"), [false, true]);
  await e("undoMark()");
  await until("saved().length===1");
  assert.deepEqual(await e("saved()[0]"), original);
  await e("mark()");
  await until("saved().length===2");
  // Preserve another window's newer mark, even at the same phrase.
  await e(`(() => {
    const all = saved(), other = structuredClone(all[0]);
    other[0].mix.pos++;
    localStorage.setItem("selecta-mix-marks-v1",JSON.stringify([other,...all]));
  })()`);
  const later = await e("saved()[0]");
  await e("undoMark()");
  await until("saved().length===2");
  assert.deepEqual(await e("saved()"), [later, original]);
  await e("mark()");
  await until("document.body.innerText.includes('Mix already marked')");
  assert.equal(await e("saved().length"), 2);
  assert.equal(await e("!!document.querySelector('.undoToast')"), false);
  await call("Page.reload");
  await until('document.querySelector("[data-point=overview0]")?.dataset.bins');
  await delay(400);
  assert.equal(await e("saved().length"), 2);
  await shot("reloaded");
  await e(
    `void (snap.view.board.fx='off', snap.view.board.beat_fx.on=false, Object.assign(snap.view.board.decks[1],{pos:105*48000,parts:7,part_eq:false,high:1,mid:1,low:1}),route(1))`,
  );
  await delay(250);
  await e("mark()");
  await until("saved().length===3");
  const simple = await e("point(1,88)");
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...simple });
  await until("!!document.querySelector('.mixMarkTip .mixMarkRest')");
  assert.ok(await e("hint().includes('All parts · EQ flat · Color FX off')"));
  await shot("simple");
  await e("undoMark()");
  await until("saved().length===2");
  console.log(
    "Stored routes, hover, reversed crossfader, duplicate and reload passed",
  );
} finally {
  await dispose();
}
