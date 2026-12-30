// A scripted controller loads from a list sorted by #: the next row is
// selected once the deck has the track, and only then. Headless Edge, fake
// backend. Run `npx vite build` first.
// Usage: node Tests/select-next-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, installDesk, waitForDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("next", process.argv[2]);
const server = await suite.serve();
let edge;
// "Friday night" has a missing track as its 4th row and its 1st track again
// as the 6th. Loads wait in window.asked until the script answers them.
const source = `${mock}
{const {invoke}=window.__TAURI_INTERNALS__;window.asked=[];
 snap.room.online=true;snap.deck_settings.live_eject=false;
 window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  const c=a?.req?.change;
  if(a?.req?.cmd==="control"&&c.op==="select"){
   asked.push(c);
   if(window.refuse)throw "Take the deck first";
   await window.slow;
   return null;
  }
  const r=await invoke(cmd,a);
  if(a?.req?.cmd!=="library")return r;
  const {catalog}=structuredClone(r),[friday]=catalog.playlists;
  friday.ids.splice(3,0,"unavailable-0");friday.ids[5]=friday.ids[0];
  friday.ids.splice(...window.edit??[0,0]);
  return {...r,catalog,generation:snap.generation};};
 window.wake=()=>{snap.token++;window.dispatchEvent(new Event("desk-changed"))};
 window.midi=(...n)=>{snap.navigation=n.map(([op,side,value=0])=>({op,side,value}));wake()};
 // The deck has the track, or its file could not be read.
 window.land=(side,ok=true)=>{const {id}=asked.findLast(c=>c.side===side),d=snap.view.board.decks[side];
  d.rev++;d.id=id;d.length=ok?48000*300:0;snap.room.loading_error[side]=ok?null:[id,d.rev,"Broken file"];wake()};}`;
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await installDesk(call, source);
  const until = waitForDesk(edge);
  const pane = '[data-pane="0"] ';
  const click = async (selector) => {
    await e(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await delay(150);
  };
  const row = (n) =>
    `document.querySelector('${pane}.song[data-position="${n}"]')`;
  // The # of the selected row, as the DJ sees it.
  const selected = async () => {
    await delay(250);
    return e(
      `+document.querySelector('${pane}.song.selected').dataset.position`,
    );
  };
  const asked = (n) => until(`asked.length===${n}`);
  const midi = (...n) => e(`midi(...${JSON.stringify(n)})`);
  const land = (side, ok = true) => e(`land(${side},${ok})`);
  const load = () =>
    call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?empty&linked`,
    });
  const open = async () => {
    await until(`!!document.querySelector('${pane}[data-source="mine-1"]')`);
    await delay(400);
    await click(pane + '[data-source="mine-1"]');
    await until(`!!${row(2)}`);
    await e(row(2) + ".click()");
    assert.equal(await selected(), 2);
  };
  await load();
  await open();
  const other = `+document.querySelector('[data-pane="1"] .song.selected').dataset.position`;
  const ids = await e(
    `[...document.querySelectorAll('${pane}.song')].map(r=>r.dataset.track)`,
  );
  assert.equal(ids.length, 30);

  // Row 3 after the deck has row 2, then over the hidden 4th to the 5th.
  await midi(["load", 0]);
  await asked(1);
  assert.equal(await selected(), 2);
  await shot("next-waiting");
  await land(0);
  assert.equal(await selected(), 3);
  await shot("next-selected");
  await midi(["load", 1]);
  await asked(2);
  await land(1);
  assert.equal(await selected(), 5);

  // Two decks at once take two tracks. The 6th row is the 1st track again.
  await midi(["load", 2], ["load", 3]);
  await asked(4);
  await land(3);
  assert.equal(await selected(), 7);
  await land(2);
  assert.equal(await selected(), 7);
  assert.deepEqual(await e("asked.map(c=>c.id)"), [
    ids[1],
    ids[2],
    ids[3],
    ids[0],
  ]);

  // Refused, unreadable, on a playing deck, and moved by the DJ meanwhile.
  await e("window.refuse=true");
  await midi(["load", 0]);
  await asked(5);
  await e("window.refuse=false");
  assert.equal(await selected(), 7);
  await midi(["load", 2]);
  await asked(6);
  assert.equal(await e("asked[5].id"), await e("asked[4].id"));
  await land(2, false);
  assert.equal(await selected(), 7);
  await e(
    "snap.view.board.decks[1].playing=true;snap.view.board.decks[1].fader=1;wake()",
  );
  await delay(150);
  await midi(["load", 1]);
  assert.equal(await selected(), 7);
  assert.equal(await e("asked.length"), 6);
  await click('[data-id="replace-live-1"]');
  await asked(7);
  assert.equal(await selected(), 7);
  await e("snap.view.board.decks[1].playing=false");
  await land(1);
  assert.equal(await selected(), 8);
  await midi(["load", 0]);
  await asked(8);
  await midi(["browse", 0, 2]);
  assert.equal(await selected(), 10);
  await land(0);
  assert.equal(await selected(), 10);

  // The keyboard, a list by title and the setting switched off.
  const key = (k) =>
    e(
      `window.dispatchEvent(new KeyboardEvent("keydown",{key:"${k}",bubbles:true}))`,
    );
  await key("3");
  await asked(9);
  await land(2);
  assert.equal(await selected(), 10);
  await click(pane + "[data-id=sort-title]");
  const before = await selected();
  await midi(["load", 2]);
  await asked(10);
  await land(2);
  assert.equal(await selected(), before);
  await click(pane + "[data-id=sort-order]");

  // The last row stays, and the list scrolls no more than it has to.
  const list = `document.querySelector('${pane}.songs')`;
  await e(list + ".scrollTop=0");
  await e(row(5) + ".click()");
  await midi(["load", 0]);
  await asked(11);
  await land(0);
  assert.equal(await selected(), 6);
  assert.equal(await e(list + ".scrollTop"), 0);
  const last = `[...document.querySelectorAll('${pane}.song')]`;
  await e(last + ".at(-2).click()");
  for (const count of [12, 13]) {
    await midi(["load", 0]);
    await asked(count);
    await land(0);
    assert.equal(await selected(), 31);
  }
  assert(
    await e(
      `(()=>{const r=${last}.at(-1).getBoundingClientRect(),s=${list}.getBoundingClientRect();return r.top>=s.top&&r.bottom<=s.bottom+1})()`,
    ),
  );

  // A slow load, and the playlist gets a new 3rd row meanwhile.
  await load();
  await open();
  await e("window.slow=new Promise(r=>window.answer=r);0");
  await midi(["load", 0]);
  await asked(1);
  await e(
    `window.edit=[2,0,${JSON.stringify(ids[19])}];snap.generation++;wake()`,
  );
  await until(`document.querySelectorAll('${pane}.song').length===31`);
  assert.equal(await selected(), 2);
  await e("answer()");
  await delay(150);
  assert.equal(await selected(), 2);
  await land(0);
  assert.equal(await selected(), 3);
  assert.equal(
    await e(`document.querySelector('${pane}.song.selected').dataset.track`),
    ids[19],
  );

  // A search while the deck loads keeps its first result.
  const type = (text) =>
    e(
      `(()=>{const i=document.querySelector('${pane}input');i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event("input",{bubbles:true}));i.blur()})()`,
    );
  await e("window.slow=undefined");
  await midi(["load", 0]);
  await asked(2);
  await type("0001");
  const first = await selected();
  await land(0);
  assert.equal(await selected(), first);
  await type("");

  // The other pane has a selection of its own.
  await click('[data-pane="1"] [data-source="mine-2"]');
  await e(`document.querySelector('[data-pane="1"] .song').click()`);
  const mine = await selected();
  await midi(["load", 0], ["nextpane", 0], ["load", 1]);
  await asked(4);
  await land(0);
  await land(1);
  assert.equal(await selected(), mine + 1);
  assert.equal(await e(other), 2);

  // A deck another DJ has in the room.
  await e("joinRoom();wake()");
  await delay(150);
  await midi(["load", 1]);
  await midi(["load", 0]);
  await asked(5);
  assert.equal(await e("asked[4].side"), 0);
  await land(0);
  // Over the hidden row again.
  assert.equal(await selected(), mine + 3);
  assert.equal(await e(other), 2);

  // All 16,000 tracks by #.
  await load();
  await until(`!!document.querySelector('${pane}[data-source="all"]')`);
  await click(pane + '[data-source="all"]');
  await click(pane + "[data-id=sort-order]");
  await e(row(1) + ".click()");
  await midi(["browse", 0, 11999]);
  assert.equal(await selected(), 12000);
  await midi(["load", 0], ["load", 1], ["load", 2]);
  await asked(3);
  for (const side of [2, 0, 1]) await land(side);
  assert.equal(await selected(), 12003);

  // Settings, Controller. On by default, and remembered.
  const box = `[...document.querySelectorAll("label")].find(l=>l.innerText.trim()==="Select the next track after loading").querySelector("input")`;
  await load();
  const has = (text) =>
    `[...document.querySelectorAll("button")].find(b=>b.innerText.includes("${text}"))`;
  await until("!!" + has("File"));
  await e(has("File") + ".click()");
  await until("!!" + has("Settings…"));
  await e(has("Settings…") + ".click()");
  await until(`!!document.querySelector("[data-id=settings-controller]")`);
  await click('[data-id="settings-controller"]');
  await shot("next-settings");
  assert.equal(await e(box + ".checked"), true);
  await e(box + ".click()");
  assert.equal(
    await e(
      `JSON.parse(localStorage["test.settings"]).values["controller.selectNext"]`,
    ),
    false,
  );
  await click("[data-id=settings-back]");
  await open();
  await midi(["load", 0]);
  await asked(1);
  await land(0);
  assert.equal(await selected(), 2);
  assert.deepEqual(edge.logs, []);
  console.log("Controller loads: next row, two decks, refusals and the end");
} finally {
  await suite.removeWithRetries(edge, server);
}
