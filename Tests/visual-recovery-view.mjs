// A saved nameplate must not be offered as a picture layer. An unrelated
// editor failure must leave the toolbar and the rest of the desk usable.
import assert from "node:assert/strict";
import process from "node:process";
import { visualDesk } from "./visuals-harness.mjs";

const source = `{
  const original=window.__TAURI_INTERNALS__.invoke;
  const draft={name:"Test",size:[1280,720],zones:[
    {id:"show",content:"shader",rect:[0,0,1280,720]},
    {id:"credit",content:"badge"}
  ]};
  const saved={draft,bank:0,banks:[{name:"Test",clips:[]}],selected:["credit"]};
  window.takes=0;
  window.failures=0;
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    const q=a?.req;
    if(q?.cmd==="obs_control"&&q.action==="startup")
      return {stage:false,sound:false};
    if(q?.cmd==="visuals"&&q.action==="list")
      return structuredClone({media:[],layouts:{},shows:{simple:{revision:1,layout:draft}},library:{simple:saved},director:{every:8,uses:{}}});
    if(q?.cmd==="visuals"&&q.action==="take")takes++;
    if(q?.cmd==="log"&&q.text?.includes("Test drawing error"))failures++;
    return original(cmd,a);
  };
  const set=Element.prototype.setAttribute;
  Element.prototype.setAttribute=function(key,value){
    if(window.breakView && key==="class" && value==="vlInspector")throw Error("Test drawing error");
    return set.call(this,key,value);
  };
}`;
const desk = await visualDesk({
  name: "visual-recovery",
  folder: process.argv[2],
  source,
  attempts: 140,
  interval: 70,
});
const { open, e, until, shot, close } = desk;
const press = (name) =>
  e(`document.querySelector('[data-agent="visuals.${name}"]').click()`);
try {
  await open(1440, 900);
  await press("open");
  await until('!!document.querySelector(".vjPaces [aria-pressed=true]")');
  assert.ok(
    await e(`(()=>{
    const b=document.querySelector(".vjPaces [aria-pressed=true]");
    const r=b.getBoundingClientRect();
    return b===document.elementFromPoint(r.right-.5,r.top+r.height/2);
  })()`),
    "the next button must not overlap the active Director outline",
  );
  await press("layout");
  await until('!!document.querySelector(".vlInspector")');
  assert.deepEqual(
    await e(
      '[...document.querySelectorAll(".vlItem button span")].map(n=>n.innerText)',
    ),
    ["show"],
  );
  assert.equal(
    await e('!!document.querySelector(".vlZone[aria-label$=credit]")'),
    false,
  );
  await shot("layout");
  await press("switch");
  await until('!document.querySelector(".vlInspector")');
  await e("window.breakView=true");
  await press("layout");
  await until('failures>0 && !!document.querySelector(".vjWarning button")');
  await shot("recovery");
  await press("close");
  await until(
    '!!document.querySelector(".mixer") && !document.querySelector(".vjDesk:not(.vjHidden)")',
  );
  await e("window.breakView=false");
  await press("open");
  await until('!!document.querySelector(".vjDesk:not(.vjHidden)")');
  await e(
    '[...document.querySelectorAll(".vjWarning button")].find(b=>b.innerText==="Try again")?.click()',
  );
  await press("layout");
  await until('!!document.querySelector(".vlInspector")');
  assert.equal(await e("takes"), 0);
} finally {
  close();
}
