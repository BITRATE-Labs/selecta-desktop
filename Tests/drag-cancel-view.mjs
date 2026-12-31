// Exercise actual mouse chords and capture. A synthetic contextmenu alone
// would miss the down/up order used by Chromium when two buttons are held.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, e, call, until, key, shot, dispose } =
  await openDesk("drag-cancel");
const song = '[data-pane="0"] .song[data-position="1"] .title';
const deck = '[data-point="deck0"] .trackInfo';
const destination = '[data-point="deck1"] .trackInfo';
const art = "[data-id=eject0]";
const channel = '[data-point="channel1"] .channelGain';
const list = '[data-pane="0"] [data-list="mine-1"]';

const fixture =
  mock +
  `
snap.room.online=true;
window.addEventListener("drop",e=>window.lastDropAlt=e.altKey,true);
window.gestures=[];
window.responses=[];
for(const name of ["pointerdown","pointermove","pointerup","mousedown","mouseup","contextmenu","dragend","drop","click"]){
 window.addEventListener(name,event=>gestures.push([event.type,event.button,event.buttons]),true);
}
for(const name of ["click","drop","contextmenu","dragend"])window.addEventListener(name,()=>responses.push(name));
window.at=s=>{const a=document.querySelector(s);if(!a)return;const r=a.getBoundingClientRect();return {x:r.x+Math.min(28,r.width*.5),y:r.y+r.height*.5}};
window.carrying=()=>!!document.querySelector('body > canvas[style*="fixed"]');
`;
const mouse = (type, pos, button, buttons) =>
  call("Input.dispatchMouseEvent", {
    type,
    ...pos,
    button,
    buttons,
    clickCount: type === "mouseMoved" ? 0 : 1,
  });
async function spot(selector) {
  const pos = await e("at(" + JSON.stringify(selector) + ")");
  assert.ok(pos, selector);
  return pos;
}
async function drag(from, to, modifiers = 0) {
  const a = await spot(from),
    b = await spot(to);
  await mouse("mouseMoved", a, "none", 0);
  await e("responses.length=gestures.length=0");
  await mouse("mousePressed", { ...a, modifiers }, "left", 1);
  assert.equal(
    await e('!!document.querySelector(".roomPen[data-drawing]")'),
    false,
    "An Alt-drag from a track must still load paused",
  );
  await mouse("mouseMoved", { x: a.x + 10, y: a.y, modifiers }, "left", 1);
  await mouse("mouseMoved", { ...b, modifiers }, "left", 1);
  await until("carrying()");
  return b;
}
async function cancel(from, to, first) {
  const b = await drag(from, to);
  await mouse("mousePressed", b, "right", 3);
  await delay(60);
  assert.equal(
    await e("carrying()"),
    false,
    JSON.stringify(await e("gestures")),
  );
  assert.equal(
    await e(
      '!!document.querySelector("[data-track-hover],.dropping,.insertionLine")',
    ),
    false,
  );
  const left = first === "left";
  await mouse("mouseReleased", b, first, left ? 2 : 1);
  const again = await spot(song);
  await mouse("mouseMoved", again, left ? "right" : "left", left ? 2 : 1);
  await mouse("mouseReleased", again, left ? "right" : "left", 0);
  await delay(80);
  assert.equal(await e('!!document.querySelector(".trackOptions")'), false);
  assert.deepEqual(
    await e("responses"),
    ["dragend"],
    JSON.stringify(await e("gestures")),
  );
}
try {
  await install(fixture);
  await navigate("library=120");
  await until("!!window.at && !!at(" + JSON.stringify(song) + ")");
  await cancel(song, destination, "right");
  await cancel(song, list, "left");
  await cancel(deck, destination, "left");
  await cancel(song, channel, "right");
  const atChannel = await drag(song, channel);
  const hover =
    '[...document.querySelectorAll("[data-track-hover]")].map(el=>el.dataset.point??"wave"+el.dataset.trackSide).sort()';
  const targets = ["channel1", "deck1", "wave1"];
  assert.deepEqual(await e(hover), targets);
  await shot("channel-hover");
  assert.equal(await e('!!document.querySelector(".trackDestination")'), false);
  await mouse(
    "mouseMoved",
    await spot("[data-point=channel1] .chHeading"),
    "left",
    1,
  );
  assert.deepEqual(await e(hover), targets);
  await mouse("mouseMoved", await spot(".monitor .master"), "left", 1);
  assert.deepEqual(await e(hover), []);
  await mouse("mouseMoved", await spot(destination), "left", 1);
  assert.deepEqual(await e(hover), targets);
  await mouse("mouseMoved", atChannel, "left", 1);
  assert.deepEqual(await e(hover), targets);
  await key("Escape");
  await mouse("mouseReleased", atChannel, "left", 0);
  assert.deepEqual(await e(hover), []);
  // The artwork starts the same drag. Back on itself, it doesn't eject.
  const ejects = "sent.filter(r=>r.change.op==='unload').length";
  await e("snap.view.board.decks[0].owner=snap.room.role;snap.token++");
  await until('!!at("' + art + '")');
  await drag(art, destination);
  await mouse("mouseMoved", await spot(art), "left", 1);
  await mouse("mouseReleased", await spot(art), "left", 0);
  await delay(80);
  assert.equal(await e("carrying()"), false);
  assert.notEqual(await e("document.activeElement.dataset.id"), "eject0");
  assert.equal(await e(ejects), 0, JSON.stringify(await e("gestures")));
  // Nor does Escape during that drag.
  await drag(art, destination);
  await mouse("mouseMoved", await spot(art), "left", 1);
  await key("Escape");
  await mouse("mouseReleased", await spot(art), "left", 0);
  await delay(80);
  assert.equal(await e(ejects), 0, JSON.stringify(await e("gestures")));
  const same = await drag(deck, "[data-point=channel0] .channelGain");
  assert.deepEqual(await e(hover), []);
  await mouse("mouseReleased", same, "left", 0);
  assert.equal(await e('responses.includes("drop")'), false);
  const b = await drag(song, destination);
  await key("Escape");
  assert.equal(await e("carrying()"), false);
  await mouse("mouseReleased", b, "left", 0);
  assert.equal(await e('responses.includes("drop")'), false);
  const a = await spot(song);
  await mouse("mousePressed", a, "right", 2);
  await mouse("mouseReleased", a, "right", 0);
  await until('!!document.querySelector(".trackOptions")');
  await key("Escape");
  await delay(80);
  const last = await drag(song, channel);
  await call("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    ...last,
    button: "left",
    buttons: 0,
    modifiers: 1,
    clickCount: 1,
  });
  assert.equal(await e("lastDropAlt"), true);
  await until('sent.some(r=>r.change.op==="select")');
  assert.deepEqual(
    await e('sent.filter(r=>r.change.op==="select").map(r=>r.change.side)'),
    [1],
  );
  assert.equal(await e('gestures.filter(g=>g[0]==="drop").length'), 1);
  assert.deepEqual(await e(hover), []);
  // Hold Alt before the drag starts, with DJ drawing available.
  await e(
    'joinRoom();Object.assign(snap.room.group.settings,{annotations:true,open_control:true});dispatchEvent(new Event("desk-changed"))',
  );
  await until('!!document.querySelector(".roomPen")');
  for (const from of [song, deck]) {
    await e("lastDropAlt = null");
    const point = await drag(from, channel, 1);
    await mouse("mouseReleased", { ...point, modifiers: 1 }, "left", 0);
    assert.equal(await e("lastDropAlt"), true);
  }
  console.log(
    "Right-first and left-first release, deck and playlist targets, deck source, Escape, normal context menu and next drop passed.",
  );
} finally {
  await dispose();
}
