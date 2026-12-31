// The recordings list with real amounts in it: speed, columns, marks, menu,
// keyboard. Marks made before Sets had one of their own must not come back.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const desk = await openDesk("recordings-view", process.argv[2]);
const { install, navigate, until, e, shot, size, key, dispose } = desk;
const fixture =
  mock +
  `
const hz=48000,minute=60000;
const names=["Orchard Wire","Late Signal","Glass Harbour","Second Rain","Paper Lanterns","Slow Tide","Zero Hour","Cold Start (Extended Mix)","Under Water","North Pier"];
names.forEach((title,i)=>{if(songs[i])songs[i].title=title});
const lengths=[4336,1584,463,16039,435,535,159,2699,3656,1050,7,1512,900,3300];
const total=+ask.get("takes")||0;
window.takes=Array.from({length:total},(_,i)=>{
  const started=Date.UTC(2026,8,30,20,14)-(i*517+(i*i*37)%240)*minute,s=lengths[i%lengths.length];
  const name="take-"+(started-1500)+"-"+(4096+i).toString(16);
  return {name,folder:"C:/Sets/"+name,bytes:s*290000,favorite:i===8?hz*30:null,flags:i===3?[hz*65,hz*7500]:[],
    info:i===12?{frames:hz*s,wav:true,replay:false,actor:null,incomplete:"The disk is full"}
      :{version:9,frames:hz*s+177,wav:i!==5,replay:i!==9,actor:i%3?"solo":"dj-1",started}};
});
// Every recording was a set or a suggestion before the update.
if(!localStorage.getItem("selecta-reviewed-sets-v1"))localStorage.setItem("selecta-reviewed-sets-v1",JSON.stringify(
  takes.flatMap(({name,info},i)=>i%11===6||!info.started?[]:[{name,frames:info.frames,started:info.started,start:0,end:info.frames,gap:10,edge:30,minimum:16,
    accepted:[],pairs:[],mode:i%2?"Performance":"Practice",automatic:true,suggested:!(i%2)||undefined,
    tracks:Array.from({length:Math.max(1,info.frames/hz/190|0)},(_,j)=>songs[(i*3+j)%10].id)}])));
if(ask.has("named"))takes.slice(0,8).forEach((t,i)=>{if(i===1||i===7)localStorage.setItem(["selecta-take-title-v1",t.name,t.info.started,t.info.frames].join("/"),i===1?"Warehouse opener":"New Year rehearsal")});
const native=window.__TAURI_INTERNALS__.invoke;
window.asked=[];
window.__TAURI_INTERNALS__.invoke=async(cmd,p)=>{
  const r=p?.req;
  if(cmd==="request"&&r?.cmd==="takes"){
    if(ask.has("wait"))await new Promise(done=>{window.answer=done});
    return structuredClone(takes);
  }
  if(cmd==="request"&&(r?.cmd==="recordings"||r?.cmd==="review")){
    asked.push(r);
    const take=takes.find(t=>t.name===r.key);
    if(r.action==="passages")return {...take,passages:[{side:0,id:id(0),start:0,end:hz*60,bars:30}]};
    return null;
  }
  return native(cmd,p);
};
window.item=k=>document.querySelector('[data-id="'+k+'"]');
window.rows=()=>[...document.querySelectorAll(".recordingRow")];
window.sets=()=>JSON.parse(localStorage.getItem("selecta-reviewed-sets-v1"));
window.view=ask.get("case");
`;
const click = async (id) => {
  await until(`!!item(${JSON.stringify(id)})`);
  await e(`item(${JSON.stringify(id)}).click()`);
};
const boot = async (query, name) => {
  await navigate(`library=28&case=${name}&${query}`);
  await until(`window.view===${JSON.stringify(name)}&&!!item("takes")`);
};
try {
  await install(fixture, 1100, 900);
  await size(1100, 900);
  // The window and its folder are there while the list is still being read.
  await boot("takes=100&wait", "waiting");
  await click("takes");
  await until('!!item("takes-folder")&&!!window.answer');
  assert.equal(await e("rows().length"), 0);
  await e("answer()");
  await until("rows().length===100");

  for (const n of [100, 500]) {
    await boot("takes=" + n, "speed-" + n);
    const ms = await e(`new Promise(done=>{const at=performance.now();
      new MutationObserver((_,seen)=>{if(!rows().length)return;seen.disconnect();
        requestAnimationFrame(()=>setTimeout(()=>done(performance.now()-at)))}).observe(document.body,{childList:true,subtree:true});
      item("takes").click()})`);
    console.log(`${n} recordings painted after ${Math.round(ms)} ms`);
    assert.equal(await e("rows().length"), n);
  }

  await boot("takes=102&named", "marks");
  await click("takes");
  await until("rows().length===102");
  await e("localStorage.length");
  // Nothing recorded before is a set or an offer, and nothing was rewritten.
  assert.equal(
    await e('document.querySelectorAll(".setMark[data-set]").length'),
    0,
  );
  const before = await e('localStorage.getItem("selecta-reviewed-sets-v1")');
  await click("takes-Sets");
  await until("!rows().length");
  assert.match(
    await e('document.querySelector(".popScroll").innerText'),
    /No sets/,
  );
  assert.equal(
    await e('localStorage.getItem("selecta-reviewed-sets-v1")'),
    before,
  );
  await click("takes-All");

  // A mark by hand is kept and leaves the rest of the entry alone.
  const [first, second, third, , , replayOnly, unknown, , , audioOnly] =
    await e("takes.map(t=>t.name)");
  await click("mark-" + second);
  await click("mark-" + third);
  await click("mark-" + unknown);
  await until('document.querySelectorAll(".setMark[data-set]").length===3');
  assert.deepEqual(await e("asked.map(r=>r.key)"), [unknown]);
  const kept = await e(`sets().find(r=>r.name===${JSON.stringify(third)})`);
  const old = JSON.parse(before).find((r) => r.name === third);
  assert.deepEqual(kept, { ...old, mode: "Performance", set: true });
  // An offer made after the update.
  await e(
    `localStorage.setItem("selecta-reviewed-sets-v1",JSON.stringify(sets().map(r=>r.name===${JSON.stringify(first)}?{...r,set:"possible"}:r)))`,
  );
  await click("mark-" + third);
  await until("!!document.querySelector('[data-set=\"possible\"]')");
  assert.equal(
    await e('item("takes-Sets").innerText.replace(/\\s+/g," ")'),
    "Sets 2",
  );
  assert.match(
    await e('document.querySelector(".takesSize").innerText'),
    /^\d+\.\d GB$/,
  );
  await shot("wide");

  // Columns line up in every row.
  for (const column of [".recordingLength", ".setMark"])
    assert.equal(
      await e(
        `new Set([...document.querySelectorAll(${JSON.stringify(column)})].map(n=>Math.round(n.getBoundingClientRect().right))).size`,
      ),
      1,
    );
  assert.equal(
    await e(
      'document.querySelector(".recordingList").innerText.includes("take-")',
    ),
    false,
  );

  // Keyboard: one stop per column, arrows between recordings.
  await e(`item("open-${first}").focus()`);
  assert.equal(
    await e(
      'document.querySelectorAll(".recordingRow button[tabindex=\\"0\\"]").length',
    ),
    3,
  );
  await key("ArrowDown");
  assert.equal(await e("document.activeElement.dataset.id"), "open-" + second);
  await shot("focus");
  await key("End");
  assert.equal(await e("rows().at(-1).contains(document.activeElement)"), true);
  await key("Home");
  assert.equal(await e("document.activeElement.dataset.id"), "open-" + first);

  // The menu, from the button and with the right mouse button.
  const flagged = await e("takes[3].name");
  await click("more-" + flagged);
  await until(`!!item("flag-clip-${48000 * 65}")`);
  assert.equal(await e("document.activeElement.dataset.id"), "menu-review");
  await key("ArrowDown");
  assert.equal(
    await e("document.activeElement.dataset.id"),
    "rename-" + flagged,
  );
  await shot("menu");
  await key("Escape");
  await until("!document.querySelector('.libraryMenu')");
  assert.equal(await e("!!document.querySelector('.recordingList')"), true);
  await e(
    `rows()[4].dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:400,clientY:400}))`,
  );
  await click("reveal-" + (await e("rows()[4].dataset.recording")));
  assert.deepEqual(await e("asked.at(-1)"), {
    cmd: "recordings",
    action: "reveal",
    key: await e("rows()[4].dataset.recording"),
  });
  await click("more-" + first);
  await click("wav-" + first);
  await until('asked.at(-1).action==="wav"');
  assert.equal(await e("asked.at(-1).key"), first);
  await until("!document.body.innerText.includes('Saving WAV')");
  await click("more-" + replayOnly);
  await until(`!!item("rename-${replayOnly}")`);
  assert.equal(await e(`!!item("clip-${replayOnly}")`), false);
  await click("rename-" + replayOnly);
  await until("!!document.querySelector('.recordingRow input')");
  await e(`const field=document.querySelector(".recordingRow input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,"Morning run");
    field.dispatchEvent(new Event("input",{bubbles:true}))`);
  await shot("rename");
  await key("Enter");
  await until(
    `!!item("open-${replayOnly}")&&item("open-${replayOnly}").innerText.startsWith("Morning run")`,
  );
  await until(`document.activeElement?.dataset.id==="open-${replayOnly}"`);
  assert.equal(await e(`!!item("tracks-${audioOnly}")`), true);

  await click("takes-Sets");
  await until("rows().length===3");
  await shot("sets");
  await click("takes-All");
  await until("rows().length===102");
  await e("document.activeElement.blur()");
  await size(620, 900);
  await shot("narrow");
  assert.equal(
    await e(
      'document.querySelector(".popScroll").scrollWidth<=document.querySelector(".popScroll").clientWidth',
    ),
    true,
  );

  // Opening the row reviews it.
  await click("open-" + first);
  await until('asked.some(r=>r.cmd==="review")');
  assert.equal(await e('asked.find(r=>r.cmd==="review").key'), first);
} finally {
  await dispose();
}
