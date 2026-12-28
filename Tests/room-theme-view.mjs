// Exercise a joining desk without starting a public room or granting real access.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, key, e, until, shot, size, dispose } =
  await openDesk("room-theme");
const scene =
  mock +
  `
{
 const saved=structuredClone(snap.room);
 const offer={light:true,colors:[[229,239,252],[15,34,53],[87,23,193]],decks:Array(8).fill([170,57,146]),vocal:[72,190,122]};
 catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
 let serial=0;
 window.sent=[];
 window.deliver=()=>{snap.token++;window.dispatchEvent(new Event("desk-changed"));};
 window.start=(ask=false,role="member",offered=true,playing=false)=>{
    joinRoom();serial++;
    snap.room.group.people[0].access=role;
    snap.room.group.settings.theme=offered?structuredClone(offer):null;
    snap.room.group.settings.ask_library=ask;
    snap.view.board.decks[0].playing=playing;
    deliver();
 };
 window.exitRoom=()=>{
    snap.room=structuredClone(saved);
    snap.view.board.decks[0].playing=false;
    deliver();
 };
 window.byId=id=>document.querySelector('[data-id="'+id+'"]');
 window.desk=()=>document.documentElement.dataset.theme;
 window.vars=()=>["--a","--h","--vocal-color","--desk-base"].map(p=>getComputedStyle(document.querySelector("main")).getPropertyValue(p).trim());
 window.prompts=()=>[...document.querySelectorAll("dialog[open]")].map(d=>d.getAttribute("aria-label"));
 window.personal=()=>Object.fromEntries(Object.entries(JSON.parse(localStorage["test.settings"]).values).filter(([key])=>/^(view\\.(color|vocal)|display\\.(colors|theme))/.test(key)));
 const {invoke}=window.__TAURI_INTERNALS__;
 window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
   const q=a?.req;
   if(q?.cmd==="manage"||q?.action==="room_share")sent.push(q);
   if(q?.cmd==="sharing")return {room:serial,roomShare:false,people:[],events:[],settings:{epoch:1,rules:[],friends:[],people:[],device:"",lists:[]}};
   return invoke(cmd,a);
 };
}`;
const click = async (id) => {
  const target = 'byId("' + id + '")';
  await until("!!" + target + " && !" + target + ".disabled");
  await e(target + ".click()");
};
const light = async () => {
  await until('desk()==="light"');
  assert.deepEqual(await e("vars()"), [
    "#aa3992",
    "#aa3992",
    "#48be7a",
    "#e5effc",
  ]);
};
const close = async () => {
  await e(
    "document.querySelector('dialog[open] [aria-label=\"Close\"]').click()",
  );
  await until("!prompts().length");
};
const exitRoom = async () => {
  await e("exitRoom()");
  await until('!snap.room.group && desk()==="dark" && !prompts().length');
  await delay(130);
};
try {
  await install(scene);
  await size(1366, 768);
  await navigate("library=15");
  await until('!!byId("viewPrefs")');
  await delay(200);
  const original = await e("vars()");
  const saved = await e("personal()");
  await e("start(true)");
  await until('!!byId("theme-mine")');
  await delay(300);
  assert.deepEqual(await e("prompts()"), ["Choose a theme"]);
  await shot("mine");
  await click("theme-room");
  await light();
  await shot("room");
  assert.deepEqual(await e("personal()"), saved);
  await click("theme-mine");
  await until('desk()==="dark"');
  assert.deepEqual(await e("vars()"), original);
  await click("theme-room");
  await click("theme-keep");
  await until('!!byId("room-library-decline")');
  assert.deepEqual(await e("prompts()"), ["Share your library with the DJs?"]);
  await click("room-library-decline");
  await light();
  await e("snap.room.group.settings.theme.colors[0]=[250,235,250];deliver()");
  await delay(240);
  await light();
  assert.deepEqual(await e("sent"), []);
  await click("room");
  await until('!!document.querySelector(".roomThemeChoice")');
  assert.equal(await e('!!byId("room-offer-theme")'), false);
  await shot("choice");
  await click("theme-mine");
  await until('desk()==="dark"');
  await click("theme-room");
  await until('vars()[3]==="#faebfa"');
  await close();
  await exitRoom();
  assert.deepEqual(await e("vars()"), original);
  assert.deepEqual(await e("personal()"), saved);
  await e("start()");
  await click("theme-room");
  await light();
  await key("Escape");
  await until('!prompts().length && desk()==="dark"');
  // A refused preview should stay dismissed across a reconnect.
  for (const online of [false, true]) {
    await e(`snap.room.online=${online};deliver()`);
    await delay(200);
    assert.deepEqual(await e("prompts()"), []);
  }
  await exitRoom();
  await e('start(false,"moderator")');
  await click("theme-room");
  await light();
  await e("snap.view.board.decks[0].playing=true;deliver()");
  await until('!prompts().length && desk()==="dark"');
  await exitRoom();
  await e('start(false,"member",true,true)');
  await delay(350);
  assert.deepEqual(await e("prompts()"), []);
  await exitRoom();
  await e("start()");
  await click("theme-room");
  await click("theme-keep");
  await light();
  await e("snap.room.group.settings.theme=null;deliver()");
  await until('desk()==="dark"');
  await exitRoom();
  await e('start(false,"owner",false)');
  await delay(270);
  assert.deepEqual(await e("prompts()"), []);
  await click("room");
  await click("room-offer-theme");
  await until('sent.some(q=>q.change?.action==="theme")');
  const sent = await e('sent.find(q=>q.change?.action==="theme").change.theme');
  assert.deepEqual(Object.keys(sent).sort(), [
    "colors",
    "decks",
    "light",
    "vocal",
  ]);
  assert.equal(sent.decks.length, 8);
  assert.equal(sent.light, false);
  assert.equal(sent.colors, null);
  await shot("owner");
  console.log(
    "Live preview, cancel, library isolation, late edits, playback, roles, withdrawal and leaving passed",
  );
} finally {
  await dispose();
}
