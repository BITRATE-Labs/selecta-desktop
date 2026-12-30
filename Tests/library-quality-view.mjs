// Check the published components with a generated library and no real media.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const desk = await openDesk("library-quality");
const { e, shot, until } = desk;
const field = (id) => "document.querySelector('[data-id=\"" + id + "\"]')";
const count = 'document.querySelector("[data-id=library-coverage]")';
const wrapper = `
songs[0].title="Test artist - Orchard Wire (Original Mix)";
songs[1].title="Late Signal (Extended Mix)";
songs[2].title="Glass Harbour (Lake Remix)";
songs[3].title="Second Rain (In the City)";
window.artRequests=[];
window.checked=0;
Object.defineProperty(window,'LanguageModel',{value:{
 availability:async()=>"available",
 create:async()=>({
  prompt:async()=>{window.checked++;return JSON.stringify({decision:"complete"});},
  destroy(){}
 })
},configurable:true});
const original=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 const req=a?.req;
 if(req?.cmd!=="cover")return original(cmd,a);
 window.artRequests.push([req.id,req.size]);
 if(req.id===id(3))return null;
 const canvas=document.createElement("canvas");
 const size=canvas.width=canvas.height=req.size==="deck"?256:64;
 const ctx=canvas.getContext("2d");
 ctx.scale(size/64,size/64);
 const theme=req.id===id(0)?["#123349","#90f1ce"]:req.id===id(1)?["#422556","#fda975"]:["#20375c","#cc9ffc"];
 ctx.fillStyle=theme[0];
 ctx.fillRect(0,0,64,64);
 ctx.fillStyle=theme[1];
 ctx.beginPath();ctx.arc(32,32,20,0,Math.PI*2);ctx.fill();
 ctx.fillStyle=theme[0];ctx.fillRect(0,35,64,5);
 return canvas.toDataURL();
};`;
async function click(select) {
  await until("!!(" + select + ")");
  await e(select + ".click()");
  await delay(90);
}
async function inspect() {
  const label = (t) =>
    "[...document.querySelectorAll('button')].find(b=>b.innerText.includes('" +
    t +
    "'))";
  await click(label("File"));
  await click(label("Settings…"));
  await click(field("settings-library"));
  await until(count + "?.innerText.includes('3 of 4')");
  assert.ok(
    await e(
      count + "?.innerText.includes('Titles and artists · 1 of 4 adjusted')",
    ),
  );
  assert.ok(await e(field("library-enrichment") + ".checked"));
  await e(count + ".querySelectorAll('details').forEach(d=>d.open=true)");
  await e(count + ".scrollIntoView({block:'center'})");
  await delay(170);
}
try {
  await desk.install(mock + wrapper);
  await desk.size(1860, 996);
  await desk.navigate("clean");
  await until(
    "window.checked===4 && document.querySelectorAll('.song .title').length>=4",
  );
  await until("document.querySelectorAll('.song img.sleeve').length>=3");
  const names = await e(
    "[...document.querySelectorAll('.song .title')].map(x=>x.innerText.trim())",
  );
  assert.ok(names.includes("Orchard Wire"), names);
  assert.ok(names.includes("Late Signal"), names);
  assert.ok(names.includes("Glass Harbour (Lake Remix)"), names);
  assert.ok(names.includes("Second Rain (In the City)"), names);
  assert.equal(
    await e("document.querySelector('.song .trackVersion').textContent.trim()"),
    "(Lake Remix)",
  );
  assert.equal(
    await e("window.artRequests.filter(([,s])=>s==='list').length"),
    4,
  );
  await shot("title-and-mix");
  await desk.size(1200, 820);
  await inspect();
  const summary = await e(count + ".innerText");
  assert.match(summary, /1 → 0/);
  assert.match(summary, /On-device reviews/);
  assert.ok(await e(count + ".scrollWidth<=" + count + ".clientWidth+1"));
  await shot("coverage");
  await click(field("library-enrichment"));
  await until("!" + count);
  await click(field("library-enrichment"));
  await until(count + "?.innerText.includes('3 of 4')");
  await delay(250);
  assert.equal(await e("window.checked"), 4);
  assert.equal(
    await e("window.artRequests.filter(([,s])=>s==='list').length"),
    4,
  );
  assert.deepEqual(desk.edge.logs, []);
  console.log(
    "Verified list display, automatic model checks, cover counts, results cache and saved setting",
  );
} finally {
  await desk.dispose();
}
