// A local playlist gains and loses a borrowed recording without a trip to
// another DJ's library or a change to its stored rows.
import assert from "node:assert/strict";
import process from "node:process";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { viewFixture, installDesk, waitForDesk } from "./view-fixture.mjs";

const desk = viewFixture("room-copies", process.argv[2]);
const server = await desk.serve();
let edge;
const link = "ref:beatport:7";
const file = "a".repeat(64);
const exported = "ref:tidal:123";
const alternate = "b".repeat(64);
const source = `${mock}
{
  const ref = "${link}";
  catalog.playlists[0].ids=[ref, songs[1].id,ref,"${exported}"];
  catalog.playlist_references={"${exported}":{title:"Held Line",artist:"Signal",seconds:"220"},[ref]:{title:"Radio Signal",artist:"Source",bpm:"126",key:"4A"}};
  catalog.beatport.sets={"bp-playlist-1":{key:"bp-playlist-1",name:"Store picks",items:[{id:"7",title:"Radio Signal",artist:"Source",label:"",isrc:"",key:"4A",bpm:126,seconds:281}]}};
  window.edit=()=>catalog.playlists[0].ids;
  window.asked=[];
  const original=window.__TAURI_INTERNALS__.invoke;
  window.allow=(revision,dj)=>lent.push({op:"index",owner:"host",revision,offset:0,more:false,lists:[{
    key:"crate",title:"Shared",browse:true,preview:false,dj,download:false,contribute:false
  }]});
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    const q=a?.req;
    if(q?.cmd==="sharing"&&q.action!=="poll")asked.push(q);
    if(q?.cmd==="sharing"&&q.action==="copies")
      lent.push({op:"copies",owner:q.owner,page:{revision:window.version,offset:0,next:null,rows:[
        {number:7,id:"${file}",seconds:281},
        {number:0,id:"${alternate}",seconds:221,recording:{title:"Held Line",artist:"Signal",ms:220760}}
      ]}});
    return original(cmd,a);
  };
}`;

try {
  edge = await desk.open();
  const { call, evaluate: e, shot } = edge.page;
  await installDesk(call, source);
  const until = waitForDesk(edge, {
    details: async () =>
      JSON.stringify(
        await e(
          `[asked,document.querySelector('[data-pane="0"] .songs')?.innerText]`,
        ),
      ),
  });
  const pane = '[data-pane="0"] ';
  const q = (selector) =>
    "document.querySelector(" + JSON.stringify(selector) + ")";
  const click = async (selector) => {
    await until("!!" + q(selector));
    await e(q(selector) + ".click()");
  };
  const track = pane + '[data-track="' + link + '"]';
  const available = track + ' [aria-label="Shared by Alex"]';
  const count = (selector) =>
    `document.querySelectorAll(${JSON.stringify(selector)}).length`;
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?empty&library=12&shared&beatport`,
  });
  await click(pane + '[data-source="mine-1"]');
  const saved = await e("edit()");
  await e("joinRoom();version=1;allow(version,false)");
  await until("lent.length===0");
  assert.equal(await e("asked.some(x=>x.action==='copies')"), false);
  await e("version=2;allow(version,true)");
  await until(count(available) + "===2");
  assert.equal(await e(count(track + ".missing")), 0);
  assert.equal(await e("asked.filter(x=>x.action==='copies').length"), 1);
  assert.equal(await e("asked.some(x=>x.action==='fetch')"), false);
  const tidal = pane + '[data-track="' + exported + '"]';
  const lentTidal = tidal + ' [aria-label="Shared by Alex"]';
  await until(count(lentTidal) + "===1");
  await shot("shared-track");
  await e(
    q(track) +
      '.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))',
  );
  await until("asked.some(x=>x.action==='load')");
  const load = await e("asked.find(x=>x.action==='load')");
  assert.deepEqual([load.owner, load.id], ["host", file]);
  await e(
    q(track) +
      '.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:190,clientY:450}))',
  );
  await until(`${q(".trackOptions")}?.textContent.includes("Shared by Alex")`);
  assert.equal(await e(count(".trackOptions [data-id=remove-from-list]")), 1);
  assert.equal(await e(count(".trackOptions [data-id=private-track]")), 0);
  await click(".trackOptions [data-load]");
  await until("asked.filter(x=>x.action==='load').length===2");
  await click("[data-id=filters-0]");
  const only =
    '[...document.querySelectorAll(".audioFilters label")].find(t=>t.textContent.includes("Local audio only"))?.querySelector("input")';
  await until("!!" + only);
  await e(only + ".click()");
  await click("[data-id=applyFilters]");
  await until(count(track) + "===0");
  await click("[data-id=clear-filters-0]");
  await until(count(available) + "===2");
  await e(
    q(tidal) +
      '.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))',
  );
  await until("asked.some(x=>x.action==='load'&&x.id==='" + alternate + "')");
  await e("version=3;allow(version,false)");
  await until(count(lentTidal) + "===0");
  await until(count(available) + "===0");
  assert.deepEqual(await e("edit()"), saved);
  assert.ok(!(await e("asked.some(q=>q.action==='download')")));
  assert.deepEqual(edge.logs, []);
  console.log(
    "Room audio passed for repeated rows, deck loads, explicit local filtering and revocation.",
  );
} finally {
  await desk.removeWithRetries(edge, server);
}
