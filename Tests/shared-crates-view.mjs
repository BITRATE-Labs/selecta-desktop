// Tracks and playlists of another DJ or computer, dragged into the DJ's own: what is here
// goes in as the own file, the rest waits with a sign and can still be loaded.
// Headless Edge, fake backend. Run `npx vite build` first.
// Usage: node Tests/shared-crates-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, installDesk, waitForDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("crates", process.argv[2]);
const server = await suite.serve();
let edge;
// Two of the four shared tracks are also here. The Rust tests cover the desk's
// side of these edits.
const source = `${mock}
{const {invoke}=window.__TAURI_INTERNALS__;window.asked=[];
 snap.computers=[{id:"c1",name:"Laptop",online:true}];
 const here=songs.filter(s=>s.id!==id(1)&&s.id!==id(3));const away=songs.filter(s=>!here.includes(s));
 songs.splice(0,songs.length,...here);catalog.playlist_references={};
 for(const l of catalog.playlists)l.ids=songs.slice(2,10).map(s=>s.id);
 catalog.linked.lists.push({key:"rb-one",name:"Linked",folder:[],ids:[id(0)]});
 window.arrive=()=>{songs.push(...away);snap.generation++;window.dispatchEvent(new Event("desk-changed"))};
 window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  const q=a?.req;
  if(q?.cmd==="sharing"){
   if(q.action==="load")asked.push(q);
   const r=await invoke(cmd,a);
   r.people=(window.left?[]:r.people).map(p=>({...p,device:"device-"+p.name}));
   for(const e of r.events)if(e.op==="page")e.tracks=e.tracks.map(t=>({...t,seconds:301}));
   return r;}
  if(q?.cmd==="library")return structuredClone({...await invoke(cmd,a),generation:snap.generation});
  if(q?.cmd==="pick_computer"){asked.push({...q,action:"copy"});return null;}
  if(q?.cmd==="computers"){
   if(q.action==="saved")return {busy:true,list:{withheld:0,saved:1,
    rows:[{key:id(0),id:id(0),title:titles[0],artist:"",musical_key:""},{key:"rb:7",title:"Tide",artist:"Far",musical_key:"8A",bpm:174,seconds:301}],
    lists:[{key:"late",title:"Late",folder:[],tracks:[1,0]}]}};
   return invoke(cmd,a);}
  if(q?.cmd!=="playlist")return invoke(cmd,a);
  asked.push(q);
  if(q.action==="own")return q.rows.map(([at])=>songs.some(s=>s.id===at)?at:null);
  const list=catalog.playlists.find(l=>l.key===q.key);
  for(const at of q.ids??[])if(!q.labels?.[at]&&!songs.some(s=>s.id===at))throw "missing "+at;
  const at=q.anchor?q.anchor.index+q.anchor.after:list?.ids.length;
  if(q.action==="insert")list.ids.splice(at,0,...q.ids);
  if(q.action==="place"){list.ids.splice(q.from,1);list.ids.splice(at-(q.from<at),0,q.id);}
  const key="mine-new"+asked.length;
  if(q.action==="create")catalog.playlists.unshift({key,name:q.name,folder:[],ids:q.ids});
  Object.assign(catalog.playlist_references,q.labels);
  snap.generation++;window.dispatchEvent(new Event("desk-changed"));
  return q.action==="create"?{created:key}:null;};}`;
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await installDesk(call, source);
  const until = waitForDesk(edge, {
    details: async () => JSON.stringify(await e("asked")),
  });
  const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
  const click = async (selector) => {
    await until(`!!${q(selector)}`);
    await e(q(selector) + ".click()");
    await delay(200);
  };
  const mouse = (type, { x, y }, rest = {}) =>
    call("Input.dispatchMouseEvent", { type, x, y, ...rest });
  const left = { button: "left", buttons: 1, clickCount: 1 };
  /** Drag from one element to another, a part of its height down. */
  const drag = async (from, to, down = 0.5) => {
    const spot = async (selector, part) => {
      await until(`!!${q(selector)}`);
      return e(`(()=>{const e=${q(selector)};e.scrollIntoView({block:"nearest"});
        const r=e.getBoundingClientRect();return {x:r.left+Math.min(60,r.width/2),y:r.top+r.height*${part}}})()`);
    };
    const a = await spot(from, 0.5);
    await mouse("mousePressed", a, left);
    await mouse("mouseMoved", { x: a.x + 9, y: a.y + 3 }, left);
    const b = await spot(to, down);
    await mouse("mouseMoved", { x: b.x - 4, y: b.y }, left);
    await mouse("mouseMoved", b, left);
    await delay(80);
    if (await e(`!!document.querySelector(".dropping,.insertionLine")`))
      await shot("over");
    await mouse("mouseReleased", b, { ...left, buttons: 0 });
    await delay(300);
  };
  const [pane, other] = ['[data-pane="0"] ', '[data-pane="1"] '];
  const rows = (at) =>
    e(`[...document.querySelectorAll('${at}.song')].map(r=>[r.querySelector(".title").innerText.trim(),
      r.classList.contains("missing"),r.querySelector('[aria-label="No local audio"]')!=null])`);
  const says = () => e(`document.querySelector(".toast")?.innerText.trim()`);
  const heard = (text) =>
    until(`${q(".toast")}?.innerText.trim()===${JSON.stringify(text)}`);
  const quiet = async () => {
    await e(`${q(".toast")}?.click()`);
    await until(`!${q(".toast")}`);
  };
  const last = (action) =>
    e(`asked.findLast(q=>q.action===${JSON.stringify(action)})`);

  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?empty&library=12&shared`,
  });
  await until(`document.querySelectorAll("[data-track]").length>3`);
  await e("joinRoom();shareLists()");
  await until(`lent.length===0`);
  const shared = (n) => `[data-source='room:["host","host-${n}"]']`;
  await click(other + '[data-pick^="room-dj:host"]');
  await click(other + shared(1));
  await until(`document.querySelectorAll('${other}.song').length===4`);
  await click(pane + '[data-source="mine-1"]');
  const start = (await rows(pane)).length;

  const [rain, late, glass, wire] = [3, 1, 2, 0].map((i) =>
    String(i + 1).repeat(64),
  );
  const nth = (n) => `.song[aria-posinset="${n}"]`;

  // One track that isn't here goes in after the first row.
  await drag(other + nth(1), pane + nth(1), 0.9);
  await heard("Added to Friday night");
  let now = await rows(pane);
  assert.equal(now.length, start + 1);
  assert.deepEqual(now[1], ["Second Rain", true, true]);
  const label = {
    title: "Second Rain",
    artist: "Shared artist",
    key: "4A",
    bpm: "174",
    seconds: "301",
    from: "device-Alex",
  };
  const added = await last("insert");
  assert.deepEqual(added.ids, [rain]);
  assert.deepEqual(added.labels, { [rain]: label });
  // It isn't one of the missing tracks that lists leave out, nor in the library.
  assert.equal(await e(q(pane + ".missingTracks")), null);

  // Two picked rows, onto the name of a playlist. One is here.
  const pickBoth = async (one, two) => {
    await click(one);
    await e(
      `${q(two)}.dispatchEvent(new MouseEvent("click",{bubbles:true,ctrlKey:true,detail:1}))`,
    );
    await delay(200);
  };
  await pickBoth(other + nth(2), other + nth(3));
  await drag(other + nth(2), pane + '[data-list="mine-2"]');
  await heard("Added 2 tracks to Warm up");
  const two = await last("insert");
  assert.deepEqual([two.key, two.ids], ["mine-2", [late, glass]]);
  assert.deepEqual(Object.keys(two.labels), [late]);
  await click(pane + '[data-source="mine-2"]');
  now = await rows(pane);
  assert.deepEqual(now.slice(-2), [
    ["Late Signal", true, true],
    ["Glass Harbour", false, false],
  ]);

  // A playlist nobody opened yet, beside the DJ's own: a new one in its order.
  const beside = pane + "[data-id=list-search-0]";
  await drag(other + shared(2), beside);
  await heard("Added “After dark”");
  const made = await last("create");
  assert.deepEqual(
    [made.name, made.ids],
    ["After dark", [rain, late, glass, wire]],
  );
  assert.deepEqual(Object.keys(made.labels), [rain, late]);
  await drag(other + shared(2), beside);
  await heard("Added “After dark (2)”");
  await click(pane + '[data-list^="mine-new"] button');
  const mixed = await e(q(pane + '[data-list^="mine-new"]') + ".dataset.list");
  now = await rows(pane);
  assert.deepEqual(
    now.map(([title, missing]) => [title, missing]),
    [
      ["Second Rain", true],
      ["Late Signal", true],
      ["Glass Harbour", false],
      ["Orchard Wire", false],
    ],
  );
  await shot("mixed-playlist");

  // The other computer's playlist goes the same way, by a drag or its menu.
  await click(other + '[data-pick="pc:c1"]');
  const laptop = other + '[data-source="pc:c1/late"]';
  await click(laptop);
  await until(`document.querySelectorAll('${other}.song').length===2`);
  await drag(laptop, pane + '[data-list="mine-1"]');
  await heard("Added 2 tracks to Friday night");
  const far = {
    ...label,
    title: "Tide",
    artist: "Far",
    key: "8A",
    from: "pc:c1",
  };
  const both = await last("insert");
  assert.deepEqual(both.ids, ["pc:c1:rb:7", wire]);
  assert.deepEqual(both.labels, { "pc:c1:rb:7": far });
  await e(
    `${q(laptop)}.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:900,clientY:300}))`,
  );
  await click("[data-id=copy-list]");
  await heard("Added “Late”");
  assert.deepEqual((await last("create")).ids, both.ids);
  // Its waiting row asks that computer for the file, if it is there.
  await click(pane + '[data-list^="mine-new"] button');
  await until(`${q(pane + ".song.missing .title")}?.innerText.trim()==="Tide"`);
  const there = (online) =>
    e(`snap.computers=[{id:"c1",name:"Laptop",online:${online}}];snap.token++`);
  await there(false);
  await until(`!!${q(other + ".song.far")}`);
  await e(
    `${q(pane + nth(1))}.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))`,
  );
  await heard("Tide · Laptop is offline");
  await shot("offline");
  await quiet();
  await there(true);
  await until(`!${q(other + ".song.far")}`);
  await e(
    `${q(pane + nth(1))}.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))`,
  );
  await until(`asked.at(-1).action==="copy"`);
  const copy = await last("copy");
  assert.deepEqual([copy.id, copy.key], ["c1", "rb:7"]);
  await quiet();
  await click(pane + `[data-source="${mixed}"]`);
  await click(other + '[data-pick^="room-dj:host"]');
  await click(other + shared(1));

  // A row without a file moves like any other.
  await drag(pane + nth(1), pane + nth(4), 0.9);
  assert.equal((await last("place")).from, 0);
  assert.deepEqual((await rows(pane))[3], ["Second Rain", true, true]);
  // With two picked, the one under the pointer still moves.
  await pickBoth(pane + nth(4), pane + nth(3));
  await drag(pane + nth(3), pane + nth(1), 0.1);
  assert.equal((await last("place")).from, 2);
  assert.equal((await rows(pane))[0][0], "Orchard Wire");
  await drag(pane + nth(1), pane + nth(3), 0.9);

  // A click on a shared playlist takes the keyboard out of the search field.
  await e(q(other + "[data-id=list-search-1]") + ".focus()");
  const crate = await e(
    `(()=>{const r=${q(other + shared(1))}.getBoundingClientRect();return {x:r.left+30,y:r.top+r.height/2}})()`,
  );
  await mouse("mousePressed", crate, left);
  await mouse("mouseReleased", crate, { ...left, buttons: 0 });
  assert.ok(await e(`document.activeElement===${q(other + shared(1))}`));

  // Drops that can't work say why. Back where it came from says nothing.
  const edits = await e("asked.length");
  await quiet();
  await drag(other + nth(1), other + nth(3));
  assert.equal(await says(), undefined);
  await drag(other + shared(2), other + nth(3));
  await heard("Drop on one of your playlists");
  await shot("refused-drop");
  await quiet();
  await drag(other + nth(1), pane + "[data-source=all]");
  await heard("Drop on one of your playlists");
  assert.equal(await e("asked.length"), edits);
  await click(pane + '[data-pick="xml"]');
  await quiet();
  await drag(other + nth(1), pane + '[data-list="rb-one"]');
  await heard("“Linked” takes only tracks on this computer");
  await shot("refused-linked");

  // Its DJ is here, so it loads from a double-click and from the menu.
  const open = (n) =>
    e(
      `${q(pane + nth(n))}.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))`,
    );
  await open(4);
  await until(`asked.at(-1).action==="load"`);
  const load = await last("load");
  assert.deepEqual([load.owner, load.id], ["host", rain]);
  await e(
    `${q(pane + nth(4))}.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:300,clientY:500}))`,
  );
  await until(`!!${q(".trackOptions [data-load]")}`);
  assert.ok(await e(`!!${q("[data-id=remove-from-list]")}`));
  assert.equal(await e(q("[data-id=private-track]")), null);
  await shot("waiting-menu");
  await e(
    `window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))`,
  );
  // Ctrl+K loads it too.
  const loaded = await e("asked.length");
  await e(
    `document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"k",code:"KeyK",ctrlKey:true,bubbles:true,cancelable:true}))`,
  );
  await until(`document.activeElement?.dataset.id==="quick-find"`);
  await call("Input.insertText", { text: "Second Rain" });
  await until(
    `${q(".quickFind [role=row][aria-selected]")}?.innerText.includes("Second")`,
  );
  await click(".quickFind .quickActions .primary");
  await until(`asked.length>${loaded}`);
  assert.equal((await e("asked.at(-1)")).id, rain);

  // The supplier gets a request for the file only after a live replacement
  // is confirmed. A fully cut channel can go straight to the guarded load.
  const loadOnOne = async (fader) => {
    await e(`snap.room.group.network.minor=24;
      Object.assign(snap.view.board.decks[0],{id:songs[0].id,length:48000*180,playing:true,fader:${fader},assign:0,owner:"dj-1",rev:7});
      snap.token++;window.dispatchEvent(new Event("desk-changed"))`);
    await delay(180);
    await e(
      `${q(pane + nth(4))}.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:300,clientY:500}))`,
    );
    await click('.trackOptions [data-load="0"]');
  };
  const prior = await e("asked.length");
  await loadOnOne(1);
  await until(`!!${q('[data-id="mute-load-0"]')}`);
  assert.equal(await e("asked.length"), prior);
  await click('[data-id="mute-load-0"]');
  await until("asked.length===" + (prior + 1));
  assert.deepEqual((await last("load")).replace, { before: 7, mute: true });
  await loadOnOne(0);
  await until("asked.length===" + (prior + 2));
  assert.deepEqual((await last("load")).replace, {
    before: 7,
    mute: false,
    offMasterOnly: true,
  });

  // Without the DJ it stays, and says that it has no file.
  await e("window.left=true");
  await until(`!${q(other + ".song")}`);
  const loads = await e("asked.length");
  await open(4);
  await delay(200);
  await heard("Second Rain · No local audio");
  assert.equal(await e("asked.length"), loads);

  // The files turn up.
  await e("arrive()");
  await until(`!${q(pane + ".song.missing")}`);
  now = await rows(pane);
  assert.deepEqual(
    now.map(([, missing]) => missing),
    [false, false, false, false],
  );
  await shot("arrived");
  assert.deepEqual(edge.logs, []);
  console.log("Shared crates: rows, playlists, refusals, loading, arrival");
} finally {
  await suite.removeWithRetries(edge, server);
}
