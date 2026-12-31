// Native library UI with a disposable account. No website or audio files.
import assert from "node:assert/strict";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import {
  installDesk,
  openWindow,
  viewFixture,
  waitForDesk,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const fixture =
  mock +
  `;
{
 snap.room.online=true;
 const prior=window.__TAURI_INTERNALS__.invoke;
 const me={member:"self", configured:true, vault:true,lab:false,scopes:["vault:read","vault:write","library:read","playlists:read","playlists:write"]};
 const shelf=Array.from({length:1593},(_,i)=>({entry:"e"+i,id:(i+10000).toString(16).padStart(64,"0"),file:"f"+i,credit:i===0?{title:"Sample 0000 (Extended Mix)",artist:"Test Artist",musicalKey:"8A",bpm:174,durationMs:185000}:undefined,name:"Test Artist - Sample "+String(i).padStart(4,"0")+" (Extended Mix).wav",size:1000241+i,here:false}));
 const seen=window.vaultCalls=[];
 const plan=window.plan={whole:false,paused:false,playlists:[],uploads:[],downloads:[]};
 const idle={running:false,background:false,transfers:[]};
 const keep=t=>{
   if(!t.here)songs.push({...songs[0],id:t.id,title:t.name.slice(14,-4)});
   t.here=true;
   snap.generation++;snap.token++;
 };
 window.__TAURI_INTERNALS__.invoke=async(cmd,args)=>{
   if(cmd!=="request")return prior(cmd,args);
   const r=args.req;
   if(r.cmd==="selecta"&&r.op==="release"){window.checkedRelease=r;return null}
   if(r.cmd==="selecta"&&r.op==="disconnect"){
    Object.assign(me,{member:undefined,configured:false,vault:false});return structuredClone(me);
   }
   if(r.cmd==="selecta"&&["account","session"].includes(r.op))return structuredClone(me);
   if(r.cmd==="selecta"&&r.op==="list")return {page:[],isDone:true,continueCursor:""};
   if(r.cmd!=="selecta_vault")return prior(cmd,args);
   seen.push(r);
   switch(r.op){
     case "plan":
       if(r.edit){
         Object.assign(plan,r.edit);
         if(r.edit.downloaded)plan.downloads=plan.downloads.filter(k=>!r.edit.downloaded.includes(k));
       }
       return structuredClone(plan);
     case "list":
       if(window.holdListing)await new Promise(y=>window.finishListing=()=>y());
       return {complete:true,usage:window.usage??{usedBytes:9860000000,limitBytes:50000000000},folders:[{name:"Synthetic",owner:null,entries:structuredClone(shelf)}]};
     case "keep":return {...idle,skipped:[
       {id:"a",name:"Test Artist / Whole night",reason:"long"},
       {id:"b",name:"Test Artist / Second night",reason:"long"},
       {id:"c",name:"Test Artist / Jingle",reason:"format"},
       {id:"e",name:"Test Artist / No room",reason:"full"},
       {id:"d",name:"Test Artist / Odd file",reason:"refused",note:"This FLAC file is damaged"},
     ]};
     case "status":case "progress":case "stop":return idle;
     case "fetch":{
       const row=shelf.find(t=>t.entry===r.entry);
       if(window.testHold)await new Promise(resolve=>{window.release=resolve;});
       keep(row);
       return {id:row.id,private:false};
     }
     case "get":r.entries.forEach(k=>keep(shelf.find(t=>t.entry===k)));return {...idle,transfers:r.entries.map(key=>({key,step:"done",up:false,name:"",size:1,done:1,note:""}))};
     default:throw new Error("Unexpected Vault request "+r.op);
   }
 };
}
`;
const suite = viewFixture("vault-view", process.argv[2]);
const { server, edge, call, e, size, shot } = await openWindow(suite);
const until = waitForDesk(edge, {
  log: true,
  picture: "vault-timeout",
  attempts: 250,
  details: () =>
    e(
      `JSON.stringify({page:document.readyState,prompts:[...document.querySelectorAll("dialog[open]")].map(d=>d.innerText.slice(0,120)),ops:vaultCalls.map(r=>r.op).slice(-15),sent:sent.slice(-2),notices:[...document.querySelectorAll(".toast")].map(t=>t.innerText)})`,
    ),
});
const click = async (q) => {
  const node = "document.querySelector(" + JSON.stringify(q) + ")";
  await until("!!" + node + "&&!" + node + ".disabled");
  await e(node + ".click()");
};
const id = (name) => click("[data-id=" + name + "]");
const q = ".current .song";
const event = (index, event, props = {}) =>
  e(
    `document.querySelectorAll("${q}")[${index}].dispatchEvent(new MouseEvent("${event}",{bubbles:true,cancelable:true,...${JSON.stringify(props)}}))`,
  );
try {
  await installDesk(call, fixture, 1410, 865);
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=12&empty`,
  });
  await until('!!document.querySelector(".current [data-source=vault]")');
  assert.ok(await e('!vaultCalls.some(r=>r.op==="list")'));
  await click(".current [data-source=vault]");
  await until(
    'document.querySelector(".current .song")?.ariaSetSize==="1593" || document.querySelector(".current .song")?.getAttribute("aria-setsize")==="1593"',
  );
  assert.match(
    await e('document.querySelector(".current .song").textContent'),
    /Sample 0000/,
  );
  const usage = "document.querySelector('.vaultUsage').textContent";
  assert.equal(await e(usage), "9.8 of 50 GB");
  await shot("vault-library");
  await event(0, "contextmenu", { button: 2, clientX: 455, clientY: 465 });
  await id("check-release");
  assert.equal(await e("checkedRelease.file"), "f0");
  assert.ok(await e("!vaultCalls.some(r=>r.op==='get'||r.op==='fetch')"));
  await id("vault-get-view");
  await until("!!document.querySelector('[data-id=vault-confirm-download]')");
  await edge.page.call("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await until("!document.querySelector('dialog[open]')");
  assert.ok(await e("!vaultCalls.some(v=>v.op==='get')"));
  await event(0, "dblclick");
  await until(
    'sent.some(r=>r.change?.op==="select" && r.change.id.endsWith("2710"))',
  );
  await e("window.testHold=true");
  await event(1, "dblclick");
  await until("!!window.release");
  await e(
    "snap.view.board.decks.forEach(d=>{d.rev++;d.playing=true});snap.token++;true",
  );
  await delay(250);
  await e("window.release();window.testHold=false;true");
  await delay(300);
  assert.equal(await e('sent.filter(r=>r.change?.op==="select").length'), 1);
  // A load decision takes precedence over an older download for that deck.
  await e(`{
    const board=snap.view.board;
    board.cross=0;
    Object.assign(board.decks[0],{id:songs[1].id,playing:true,length:48000*180,fader:1,trim:1,parts:15});
    snap.token++;
    window.testHold=true;window.release=undefined;
    dispatchEvent(new Event("desk-changed"));
  }`);
  await delay(200);
  const loadFirst = async (row) => {
    await event(row, "contextmenu", { button: 2, clientX: 450, clientY: 460 });
    await click('[data-load="0"]');
  };
  await loadFirst(4);
  await until("!!window.release");
  await loadFirst(0);
  await until("!!document.querySelector('.loadPrompt')");
  const prompt = "document.querySelector('.loadPrompt')?.textContent";
  const chosen = await e(prompt);
  await e("window.release();window.testHold=false;true");
  await until("songs.some(song=>song.id.endsWith('2714'))");
  await delay(300);
  assert.equal(await e(prompt), chosen);
  await click('.loadPrompt button[aria-label="Cancel load"]');
  await event(2, "click", { ctrlKey: true, detail: 1 });
  await event(3, "click", { ctrlKey: true, detail: 1 });
  await event(3, "contextmenu", { button: 2, clientX: 420, clientY: 520 });
  await id("vault-download-selected");
  await until('vaultCalls.some(r=>r.op==="get") && plan.downloads.length===0');
  assert.deepEqual(await e('vaultCalls.find(r=>r.op==="get").entries'), [
    "e2",
    "e3",
  ]);
  await id("vault-settings");
  await id("vault-choose");
  await until('document.querySelectorAll(".vaultChoicesList input").length>2');
  await e(
    'for(const n of [...document.querySelectorAll(".vaultChoicesList input")].slice(0,2))n.click();true',
  );
  await until(
    'document.querySelectorAll(".vaultChoicesList input:checked").length===2',
  );
  assert.ok(
    await e(
      'document.querySelector(".vaultWhole").getBoundingClientRect().height < 64 && document.querySelector(".vaultChoicesList label").getBoundingClientRect().height < 48',
    ),
  );
  await shot("vault-choices");
  await id("vault-whole");
  await until('!document.querySelector(".vaultChoicesList")');
  await shot("vault-whole");
  await size(1024, 700);
  await delay(150);
  assert.ok(
    await e(
      '(()=>{const panel=document.querySelector(".cloudLibrary,dialog[open]");return !plan.whole&&!!panel&&panel.scrollWidth<=panel.clientWidth})()',
    ),
  );
  assert.ok(
    await e(
      'vaultCalls.filter(r=>["fetch","plan","get"].includes(r.op)).every(r=>r.member==="self")',
    ),
  );
  await e("window.holdListing=true");
  await id("vault-save-sync");
  await until(
    "plan.whole && plan.playlists.length===2 && !!window.finishListing",
  );
  await id("vault-pause-sync");
  await until("plan.paused&&vaultCalls.some(r=>r.op==='stop')");
  await id("selecta-disconnect");
  await id("confirm-selecta-disconnect");
  await until("!document.querySelector('[data-id=selecta-disconnect]')");
  await e("window.finishListing();true");
  await delay(300);
  assert.ok(
    await e(
      "!document.querySelector('.current .song') && !document.querySelector('.vaultBar select')",
    ),
  );
  assert.ok(await e("!vaultCalls.some(r=>r.op==='keep')"));
  await e('localStorage.removeItem("selecta.feature.vault-sync-v1")');
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?features&library=12&empty`,
  });
  await until("!!document.querySelector('.current .song')");
  await id("feature-whole");
  await until("document.querySelector('[data-id=vault-whole]')?.checked");
  assert.ok(await e("!plan.whole&&!vaultCalls.some(r=>r.op==='keep')"));
  await shot("vault-review");
  await id("vault-long");
  await shot("vault-long");
  await id("vault-save-sync");
  await until("plan.whole&&plan.long===true");
  // Files left out are no problem. Their names are one click away.
  await until(
    "document.querySelector('.vaultPolicy [role=status]')?.textContent==='Vault full'",
  );
  assert.deepEqual(
    await e(
      "[...document.querySelectorAll('.vaultPolicy [data-skip] summary')].map(n=>n.textContent)",
    ),
    [
      "Not a WAV, AIFF, FLAC or MP3 file: 1",
      "Over 20 minutes: 2",
      "Vault full: 1",
      "This FLAC file is damaged: 1",
    ],
  );
  await shot("vault-full");
  await e(
    "(()=>{const n=document.querySelector('[data-skip=long]');n.open=true;n.scrollIntoView({block:'center'})})()",
  );
  assert.equal(await e(usage), "Vault full · 9.8 of 50 GB");
  await shot("vault-skipped");
  assert.deepEqual(
    edge.logs.filter((l) => /Exception|TypeError/.test(l)),
    [],
  );
} finally {
  await suite.removeWithRetries(edge, server);
}
