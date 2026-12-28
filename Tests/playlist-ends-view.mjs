// The edge buttons scroll just their own playlist window, regardless of
// how many rows are mounted. Run after building the app.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, size, call, e, until, shot, dispose } =
  await openDesk("playlist-ends");
const motion = (value) =>
  call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });
try {
  await install(
    mock +
      `
  if (catalog) {
    delete catalog.linked;
    catalog.playlists=Array.from({length:5000},(_,i)=>({key:"mine-"+i,name:"Set "+String(i).padStart(4,"0"),folder:[],ids:[]}));
  }
  window.tree=()=>document.querySelector("#sources-0");
  window.edgeButton=side=>tree()?.querySelector(".sourceEdge."+side);
  window.range=()=>[...tree().querySelectorAll(".sourceEdge")].map(b=>b.disabled);
  window.shown=key=>{
    const b=tree().querySelector('[data-source="'+key+'"]');
    if (!b) return false;
    const r=b.getBoundingClientRect();
    return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)) &&
      r.bottom <= edgeButton("bottom").getBoundingClientRect().top+1 &&
      r.top >= edgeButton("top").getBoundingClientRect().bottom-1;
  };
  window.selection=()=>[document.querySelector("#sources-1")?.scrollTop,tree().querySelector("[data-source][aria-pressed=true]")?.dataset.source,document.querySelector("[data-track]")?.dataset.track];
  window.slides=[];
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(keyframes,options){
    if(this.closest("#sources-0") && keyframes.transform) slides.push(keyframes.transform);
    return animate.call(this,keyframes,options);
  };`,
  );
  await size(1440, 1050);
  await motion("no-preference");
  await navigate("library=100&empty");
  await until(
    'edgeButton("bottom") && shown("mine-0") && !!document.querySelector("[data-track]")',
  );
  assert.deepEqual(await e("range()"), [true, false]);
  const before = await e("selection()");
  await shot("start");
  const jump = async (side) => {
    const point = await e(
      `(()=>{const r=edgeButton("${side}").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
    );
    for (const type of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        type,
        button: "left",
        clickCount: 1,
        ...point,
      });
    await until(`edgeButton("${side}")?.disabled`);
    await delay(210);
    assert.ok(await e('tree().querySelectorAll(".sourceItem").length < 60'));
  };
  await jump("bottom");
  await until('shown("mine-4999")');
  assert.deepEqual(await e("selection()"), before);
  assert.deepEqual(await e("range()"), [false, true]);
  assert.equal(await e("slides.length"), 1);
  await shot("end");
  await e("tree().scrollTop/=2");
  await until("range().every(d=>!d)");
  await motion("reduce");
  await jump("top");
  await until('shown("mine-0")');
  assert.equal(await e("tree().scrollTop"), 0);
  assert.equal(await e("slides.length"), 1);
  assert.deepEqual(await e("selection()"), before);
  await e('document.querySelector("[data-id=list-search-0]").focus()');
  await call("Input.insertText", { text: "Set 4999" });
  await until(
    'range().length===0 && !!tree().querySelector("[data-list=mine-4999]")',
  );
  await call("Input.insertText", { text: "x" });
  await until('tree().querySelector(".sourceNoMatch") && range().length===0');
  await navigate("empty");
  await until('!!tree()?.querySelector("[data-source=all]")');
  assert.deepEqual(await e("range()"), []);
  console.log(
    "5,000 playlists, pointer jumps, bounded rows, reduced motion, search and short lists passed.",
  );
} finally {
  await dispose();
}
