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
      r.bottom <= tree().getBoundingClientRect().top+tree().clientHeight+1 &&
      r.top >= tree().querySelector(".sourceBar").getBoundingClientRect().bottom-1;
  };
  window.floating=side=>{
    const el=tree(), btn=edgeButton(side);
    const r=btn.getBoundingClientRect(), a=el.getBoundingClientRect();
    const right=a.left+el.clientLeft+el.clientWidth;
    const top=el.querySelector(".sourceBar").getBoundingClientRect().bottom;
    const offset=side==="top"?r.top-top:a.top+el.clientTop+el.clientHeight-r.bottom;
    return r.width===r.height && r.width>=18 && r.width<=26 &&
      getComputedStyle(btn).borderRadius==="50%" &&
      right-r.right>=0 && right-r.right<=6 && offset>=-1 && offset<6 &&
      btn.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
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
  assert.ok(await e('floating("bottom")'), "small floating bottom button");
  assert.ok(
    await e(
      'Math.abs(tree().querySelector("[data-source=all]").getBoundingClientRect().top-tree().querySelector(".sourceBar").getBoundingClientRect().bottom)<2',
    ),
    "first row starts immediately below the header",
  );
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
  assert.ok(await e('floating("top")'), "small floating top button");
  assert.ok(
    await e(
      'Math.abs(tree().querySelector("[data-section=history]").getBoundingClientRect().bottom-tree().getBoundingClientRect().top-tree().clientHeight)<2',
    ),
    "last row uses the full height",
  );
  assert.equal(await e("slides.length"), 1);
  await shot("end");
  await e("tree().scrollTop/=2");
  await until("range().every(d=>!d)");
  assert.ok(await e('floating("top") && floating("bottom")'));
  assert.ok(
    await e(
      'tree().querySelector(".sectionHead[aria-expanded] > svg:last-child").getBoundingClientRect().right <= edgeButton("top").getBoundingClientRect().left',
    ),
    "the source arrow is still exposed",
  );
  await shot("middle");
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
