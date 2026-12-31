// Recommendations use the whole playlist. Selecting, listening and adding are
// separate actions. Use only the disposable desk and generated rows.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const desk = await openDesk("playlist-matches");
const { install, size, navigate, e, shot, until, key, call } = desk;
const fixture =
  mock +
  `
{
 const [first,second] = catalog.playlists;
 for (const [i,s] of songs.entries()) {
   s.path="music/"+i+".wav";
   s.artist="Test artist "+i;
   s.marks={...s.marks,bpm:i===7 ? 87:174};
   s.key=i===7?"5A":"4A";
 }
 // A loaded track gets its energy from the waveform, some time later. The
 // small library checks that this moves nothing. The large one is ranked
 // twice on purpose and needs the same tracks both times.
 if(songs.length>12000)for(const s of songs)s.energy=3;
 const ids=songs.map(s=>s.id);
 first.ids=[ids[0], ids[1], ids[0], ids[2]];
 second.ids=[ids[3]];
 catalog.playlists.push({key:"mine-none",name:"For later",folder:[],ids:[]});
 catalog.linked.lists[1].ids = [ids[1]];
 if(location.search.includes("pickerFit")) {
   catalog.linked.lists[0].name = "The longest playlist name in the library " + "test ".repeat(60);
   catalog.linked.lists[0].folder = ["Deeply nested folder ".repeat(8)];
   catalog.linked.lists[0].ids = Array.from({length:1400},()=>ids[1]);
 }
 const mark=(a,b,offMaster=false)=>[{id:ids[a],at:210},{id:ids[b],at:100,offMaster}];
 localStorage.setItem("selecta-mix-marks-v1",JSON.stringify([
   mark(0,4),mark(1,4),mark(2,4),mark(2,5),mark(2,5),mark(0,6,true),mark(3,7)
 ]));
 localStorage.setItem("selecta.hiddenTracks.v1",JSON.stringify([ids[8]]));
 songs[9].unavailable="Missing file";
 songs[4].title="Unlabelled test mix";
 songs[4].key="";
 songs[4].tagged=false;
 window.ids=ids;
 window.runs={started:0,finished:0,stopped:0};
 window.Worker=class extends Worker{
   constructor(url,options){
     if(options?.name==="Playlist recommendations"&&window.noWorker) throw Error("Worker unavailable");
     super(url,options);
     if(options?.name!=="Playlist recommendations")return;
     this.rank=true;
     runs.started++;
     this.addEventListener("message",ev=>{
       runs.finished++;
       if(!window.holdResult)return;
       ev.stopImmediatePropagation();
       window.release=()=>this.onmessage(ev);
     });
   }
   terminate(){
     if(this.rank)runs.stopped++;
     super.terminate();
   }
 };
 window.added=[];
 const bridge=window.__TAURI_INTERNALS__, invoke=bridge.invoke;
 bridge.invoke=async(cmd,a)=>{
  const r=a?.req;
  if(r?.cmd==="library")return structuredClone({...await invoke(cmd,a),generation:snap.generation});
  if(r?.cmd==="playlist"&&r.action==="insert"){
    added.push(r);
    first.ids.push(...r.ids);
    snap.token++;
    snap.generation++;
    return null;
  }
  return invoke(cmd,a);
 };
 window.pane=(i=0)=>document.querySelector('[data-pane="'+i+'"]');
 window.by=(s,i)=>pane(i)?.querySelector(s);
 window.matchesIn=(i=0)=>[...pane(i).querySelectorAll(".song")].map(r=>ids.indexOf(r.dataset.track));
 window.currentLabel=()=>by(".playlistMatch b")?.innerText;
 window.changedDeck=()=>{snap.view.board.tempo_master=1;snap.token++};
 window.fits=()=>[...document.querySelectorAll('.filters,.discoveryBar,.playlistMatch')].every(n=>n.scrollWidth<=n.clientWidth+1);
}
`;
const click = async (selector, i = 0) => {
  const button = "by(" + JSON.stringify(selector) + "," + i + ")";
  await until(button + " && !" + button + ".disabled");
  await e(button + ".click()");
};
async function largeLibrary() {
  await navigate("library=12000&playing");
  await until("window.runs&&!!by('[data-source=mine-1]')");
  await e("window.holdResult=true");
  await click('[data-source="mine-1"]');
  await click('[data-id="recommend-playlist"]');
  await until("runs.finished===1 && !!window.release");
  assert.ok(
    await e(
      "by('.trackFooter .emptyState')?.innerText.includes('Finding tracks')&&!by('.song')&&!by('[data-id=add-recommendation]')",
    ),
  );
  await click("[aria-label='Follow Master']");
  await until("!currentLabel() && runs.stopped===1");
  await e("release();window.holdResult=false");
  await delay(100);
  assert.equal(await e("!!by('.playlistMatch')"), false);
  await forFirst();
  await until("runs.finished===2 && runs.stopped===2");
  const first = await e("matchesIn()");
  await e("changedDeck()");
  await delay(200);
  assert.equal(await e("runs.started"), 2);
  await click("[aria-label='Follow Master']");
  await until("!by('.playlistMatch')");
  await e("window.noWorker=true");
  await forFirst();
  assert.deepEqual(await e("matchesIn()"), first);
}
const forFirst = async () => {
  await click('[data-source="mine-1"]');
  await click('[data-id="recommend-playlist"]');
  await until('currentLabel()==="Friday night" && matchesIn()[0]===4');
};
async function checkMatches() {
  const list = await e("matchesIn()");
  assert.deepEqual(list.slice(0, 2), [4, 5]);
  for (const n of [0, 1, 2, 8, 9]) assert.ok(!list.includes(n), String(n));
  assert.ok(
    list.includes(3),
    "all library tracks can match even with another deck loaded",
  );
  assert.match(
    await e("by('.matchReason').innerText"),
    /Marked mix.*3 playlist tracks/,
  );
  assert.equal(await e("by('.openSeed small').innerText"), "3");
  assert.equal(
    await e(
      "by('[aria-label=\"Follow Master\"]').getAttribute('aria-pressed')",
    ),
    "false",
  );
  await e("changedDeck()");
  await delay(240);
  assert.deepEqual(await e("matchesIn()"), list);
}
const openPicker = async () => {
  await click("[data-id=playlist-target]");
  await until("document.activeElement?.getAttribute('role')==='combobox'");
};
async function assertPickerFits() {
  const geometry = await e(`(() => {
    const dialog = document.querySelector("dialog[open]");
    const find = (s) => dialog.querySelector(s);
    const bounds = dialog.getBoundingClientRect();
    const close = find(".modalDismiss").getBoundingClientRect();
    const search = find(".playlistSearch input").getBoundingClientRect();
    const options = find('[role=listbox]');
    const row = options.querySelector('[role=option]').getBoundingClientRect();
    const scale = Number(getComputedStyle(document.documentElement).getPropertyValue('--text-scale'));
    return {
      right: Math.abs(bounds.right-close.right-dialog.clientLeft),
      top: Math.abs(close.top-bounds.top-dialog.clientTop),
      overflow: [dialog,find(".playlistChoices"),options].map(n=>n.scrollWidth-n.clientWidth),
      heightOverflow:dialog.scrollHeight-dialog.clientHeight,
      gutter: [search.left-bounds.left, bounds.right-search.right],
      height:row.height/scale,
      width:bounds.width,
      rows:options.querySelectorAll('[role=option]').length,
      body:options.clientHeight,
      viewport:bounds.top>=0 && bounds.bottom<=innerHeight+1,
      selected:find('[role=option][aria-current=true]')?.querySelector("b").innerText,
    };
  })()`);
  assert.ok(geometry.right < 1 && geometry.top < 1, JSON.stringify(geometry));
  assert.ok(
    geometry.viewport && geometry.heightOverflow <= 1,
    JSON.stringify(geometry),
  );
  assert.ok(
    geometry.overflow.every((n) => n <= 1),
    JSON.stringify(geometry),
  );
  assert.ok(
    geometry.gutter.every((n) => n >= 10 && n <= 20),
    JSON.stringify(geometry),
  );
  assert.ok(
    geometry.height <= 33 && geometry.body >= 52 && geometry.width <= 510,
    JSON.stringify(geometry),
  );
  assert.ok(
    geometry.rows <= 12 && geometry.selected === "Friday night",
    JSON.stringify(geometry),
  );
}

async function clearActions() {
  await forFirst();
  await openPicker();
  await call("Input.insertText", { text: "not in this library" });
  await until("!!document.querySelector('.playlistChoices [role=status]')");
  const clear = await e(`(()=>{
    const n=document.querySelector('.playlistSearch button');
    const rect=n.getBoundingClientRect();
    const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
    return {hit:n.contains(document.elementFromPoint(x,y)),x,y};
  })()`);
  assert.ok(clear.hit, "search input covered the clear button");
  for (const type of ["mousePressed", "mouseReleased"])
    await call("Input.dispatchMouseEvent", {
      type,
      button: "left",
      clickCount: 1,
      x: clear.x,
      y: clear.y,
    });
  await until(
    "document.activeElement?.role==='combobox' && document.activeElement.value==='' && !!document.querySelector('.playlistChoices [aria-current=true]')",
  );
  await key("End", "End", 35);
  await until(
    "document.querySelector('.playlistChoices [aria-selected=true]')?.ariaPosInSet===document.querySelector('.playlistChoices [role=option]')?.ariaSetSize",
  );
  await key("Home", "Home", 36);
  await until(
    "document.querySelector('.playlistChoices [aria-selected=true]')?.ariaPosInSet==='1'",
  );
  await e("document.querySelector('dialog[open] .modalDismiss').click()");
  await until(
    "!document.querySelector('dialog[open]') && currentLabel()==='Friday night'",
  );
  await click("[data-id=clear-recommended-playlist]");
  await until(
    "!currentLabel() && by('[aria-label=\"Follow Master\"]').ariaPressed==='true'",
  );
  await forFirst();
  await openPicker();
  await e(
    "document.querySelector('[data-id=clear-playlist-selection]').click()",
  );
  await until("!currentLabel() && !document.querySelector('dialog[open]')");
  await forFirst();
  await e("by('.search input').focus()");
  await call("Input.insertText", { text: "no such track" });
  await until("!by('.song') && !!by('.resetResults button:enabled')");
  await click("[data-id=clear-filters-0]");
  await until(
    "!currentLabel() && by('.search input').value==='' && by('[data-id=clear-filters-0]').disabled && !!by('.song')",
  );
  assert.equal(await e("added.length"), 0);
}
async function pickerSizes() {
  for (const [w, h, scale] of [
    [1412, 1047, 125],
    [760, 400, 225],
    [1100, 720, 80],
  ]) {
    await size(w, h);
    await navigate("library=42&playing&pickerFit&text=" + scale);
    await until("window.runs&&!!by('[data-source=mine-1]')");
    await forFirst();
    await openPicker();
    await shot("picker-" + scale);
    await assertPickerFits();
    await key("Escape", "Escape", 27);
    await until("!document.querySelector('dialog[open]')");
  }
  await size(1100, 720);
}
async function picker() {
  await openPicker();
  await call("Input.insertText", { text: "Warm up" });
  await until(
    "document.querySelectorAll('.playlistChoices [role=option]').length===1",
  );
  await key("Enter", "Enter", 13);
  await until("currentLabel()==='Warm up' && matchesIn()[0]===7");
  await click("[aria-label='Follow Master']");
  await until(
    "!by('.playlistMatch') && by('.recommendFor button').ariaPressed==='true'",
  );
}
try {
  await install(fixture);
  await navigate("library=42&playing");
  await forFirst();
  await checkMatches();
  await until("fits()");
  await shot("playlist");
  await clearActions();
  await forFirst();
  await click("[data-id=add-recommendation]");
  await until("added.length===1");
  assert.deepEqual(await e("added.map(({key,ids})=>[key,ids])"), [
    ["mine-1", [await e("ids[4]")]],
  ]);
  await until(
    "by('.openSeed small')?.innerText==='4'&&!matchesIn().includes(4)",
  );
  await click("[data-id=open-recommended-playlist]");
  await until("matchesIn().includes(4) && !by('.playlistMatch')");
  await click('[data-source="mine-none"]');
  assert.equal(await e("!!by('[data-id=recommend-playlist]')"), false);
  await e(
    `by('[data-source="mine-2"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:112,clientY:485}))`,
  );
  await until("!!document.querySelector('[data-id=recommend-for-list]')");
  await e("document.querySelector('[data-id=recommend-for-list]').click()");
  await until("currentLabel()==='Warm up' && matchesIn()[0]===7");
  await click(".recommendFor button:nth-child(2)");
  await until("!by('.playlistMatch')");
  await picker();
  await size(1100, 720);
  await click("[data-id=playlist-target]");
  await until("!!document.querySelector('.playlistChoices [role=option]')");
  await shot("picker");
  await key("Escape", "Escape", 27);
  await until("!document.querySelector('dialog[open]')");
  await click('[data-source="mine-1"]');
  await until("fits()");
  await click("[data-id=recommend-playlist]");
  await until("currentLabel() && fits()");
  await shot("narrow");
  assert.equal(await e('sent.some(r=>r.cmd==="control")'), false);
  await pickerSizes();
  await largeLibrary();
  console.log(
    "Playlist matches, mix partners, filters, append, keyboard picker and return to Master passed",
  );
} finally {
  await desk.dispose();
}
