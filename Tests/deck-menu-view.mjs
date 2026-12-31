// One right-click menu for the whole title bar of a deck, with the reactions
// as its first row in a room.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { controls } from "../web/cdp.mjs";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { e, call, key, size, navigate, install, until, shot, edge, dispose } =
  await openDesk("deck-menu");
const { click } = controls(edge.page);
const menu = 'document.querySelector("dialog.libraryMenu[open]")';
const closed = "!" + menu;
const close = async () => {
  await key("Escape");
  await until(closed);
};
// Everything in the open menu, in order.
const rows = () =>
  e(`[...${menu}.querySelectorAll("strong,button,summary,.deckPick>span")]
    .map(n=>(n.getAttribute("aria-label")??n.textContent).trim()+(n.disabled?" -":""))`);
const at = async (selector, button = "right") => {
  await click(selector, button);
  await until("!!" + menu);
  const found = await rows();
  await close();
  return found;
};
const names = ["Fire", "Hands up", "Heart", "Wow", "Laugh", "Wave"];
try {
  await install(
    mock +
      `
    window.enter=()=>{
      joinRoom();
      const g=window.g=snap.room.group;
      Object.assign(g.settings,{reactions:true,annotations:true,chat_and_pins:true,deck_reactions:true,dj_colors:true});
      g.annotations=[];
      snap.token++;dispatchEvent(new Event("desk-changed"));
    };
    window.asked=[];
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      if(["react","annotate"].includes(a?.req?.cmd)){asked.push(a.req);return null;}
      return invoke(cmd,a);
    };
    window.refresh=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
    window.held=i=>snap.view.board.decks[i];
  `,
  );
  await size(1920, 1080);
  await navigate("library=40&playing");
  await until('!!document.querySelector(".deck.a .trackInfo h2")');
  const solo = await at(".deck.a .trackInfo h2");
  assert.equal(solo[0], "Orchard Wire", "No reactions outside a room");
  assert.ok(!solo.some((row) => row.includes("cut")));

  await e("enter()");
  await until('!!document.querySelector("[data-id=reactions-menu]")');
  assert.equal(await e('!!document.querySelector(".deck .deckReact")'), false);
  const spots = [
    ".trackInfo h2",
    ".trackArtist",
    ".trackInfo b",
    ".deckNo",
    ".eject",
    ".tempo",
    ".quickParts",
    ".gridLabel",
    ".timingLine",
    ".timingLine time",
  ];
  for (const width of [1920, 1366]) {
    await size(width, width === 1920 ? 1080 : 768);
    await delay(300);
    const own = await at(".deck.a .trackInfo h2");
    assert.deepEqual(own.slice(0, 7), [...names, "Orchard Wire"]);
    for (const row of [
      "I’ll cut deck 1",
      "Eject",
      "Grid, cues & loops…",
      "Deck layout…",
      "Load on deck 1",
    ])
      assert.ok(own.includes(row), row);
    for (const spot of spots)
      assert.deepEqual(await at(".deck.a " + spot), own, width + " " + spot);
    // The title plate of the wide waveform, by either button, and its number.
    assert.deepEqual(await at(".wideWave .waveName"), own);
    assert.deepEqual(await at(".wideWave .waveName", "left"), own);
    assert.deepEqual(await at(".wideWave .waveId"), own);

    // Another DJ's deck.
    const other = await at(".deck.b .trackInfo h2");
    assert.deepEqual(other.slice(0, 7), [...names, "Late Signal"]);
    assert.ok(!other.includes("Eject") && !other.includes("Clone to"));
    for (const spot of spots.filter((x) => x !== ".eject"))
      assert.deepEqual(await at(".deck.b " + spot), other, "locked " + spot);
    const plate = ".stacked > .b .waveName, .b > .wideWave .waveName";
    assert.deepEqual(await at(plate), other);
  }
  // Paused, the room would drop a reaction.
  const paused = await at(".deck.c .trackInfo h2");
  assert.equal(paused[0], "Glass Harbour");

  // A collapsed deck keeps it.
  const open = await at(".deck.b .trackInfo h2");
  await e('document.querySelector("[data-id=deck-fold-2]").click()');
  await until('!!document.querySelector(".deck.b[data-compact]")');
  const swap = (list) => list.map((x) => x.replace("Collapse", "Expand"));
  for (const spot of [".trackInfo h2", ".tempo", ".timingLine"])
    assert.deepEqual(await at(".deck.b " + spot), swap(open), "folded" + spot);
  await e('document.querySelector("[data-id=deck-fold-2]").click()');

  // One click sends to that deck and closes.
  const press = async (id) => {
    await click(`dialog.libraryMenu [data-id="${id}"]`);
    await until(closed);
  };
  await click(".deck.b .tempo", "right");
  await until("!!" + menu);
  const boxes = await e(
    `[...${menu}.querySelectorAll(".reactionBar button")].map(b=>{const r=b.getBoundingClientRect();return [r.left,r.top,r.right,b.innerText]})`,
  );
  assert.ok(
    boxes.every(([, top]) => top === boxes[0][1]),
    "One line",
  );
  assert.ok(boxes.slice(1).every(([left], i) => left - boxes[i][2] >= 4));
  assert.ok(
    boxes.every(([, , , text]) => !/[a-z]/i.test(text)),
    "No names",
  );
  await shot("menu");
  // A stray Space reaches no button.
  await key(" ", "Space");
  assert.deepEqual(await e("asked"), []);
  await press("react-heart");
  const target = await e("({side:1,id:held(1).id,rev:held(1).rev})");
  assert.deepEqual(await e("asked"), [
    { cmd: "react", kind: "heart", deck: target },
  ]);

  // The menu key opens it from a control in the bar.
  await e('document.querySelector(".deck.a .deckNo").focus()');
  for (const type of ["rawKeyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: "ContextMenu",
      code: "ContextMenu",
      windowsVirtualKeyCode: 93,
    });
  await until("!!" + menu);
  assert.equal((await rows())[6], "Orchard Wire");
  await key("Tab");
  assert.equal(await e("document.activeElement.dataset.id"), "react-fire");
  await close();
  assert.ok(await e('document.activeElement.matches(".deckNo")'));

  // Ejecting a playing track takes a second click.
  await click(".deck.a .tempo", "right");
  await until("!!" + menu);
  await click('dialog.libraryMenu [data-id="menu-eject"]');
  await until(
    'document.querySelector("[data-id=menu-eject]").textContent==="Stop & eject 1"',
  );
  assert.equal(await e("!!window.stops"), false);
  await press("menu-eject");
  await until("stops?.length===1 && stops[0].unload");

  // Another track on the deck closes the menu.
  await click(".deck.b .tempo", "right");
  await until("!!" + menu);
  await e("held(1).rev++;refresh()");
  await until(closed);

  await click(".deck.b .tempo", "right");
  await until("!!" + menu);
  await press("menu-deck-layout");
  await until('!!document.querySelector(".preferences")');
  await key("Escape");
  await until('!document.querySelector(".preferences")');

  // An empty deck.
  await e(
    'Object.assign(held(2),{id:"0".repeat(64),length:0,playing:false,owner:null});refresh()',
  );
  await until('!!document.querySelector(".deck.c .vacant,.deck.c .emptyLoad")');
  const empty = await at(".deck.c .tempo");
  assert.equal(empty[0], "Deck 3");
  assert.ok(empty.includes("Deck layout…"));
  assert.deepEqual(await at(".deck.c .trackInfo"), empty);

  // The smiley has the same bar, and nothing of the chat beside the library.
  await e('document.querySelector("[data-id=reactions-menu]").click()');
  await until(
    '!!document.querySelector("#room-reactions:popover-open .reactionBar")',
  );
  const smiley = await e(
    `[...document.querySelectorAll("#room-reactions button")].map(b=>b.getAttribute("aria-label")??b.childNodes[1].textContent.trim())`,
  );
  assert.deepEqual(smiley, [
    ...names,
    "Annotate",
    "Ping",
    "Draw",
    "Pin drawing",
  ]);
  assert.equal(
    await e('document.querySelectorAll("[data-id=dj-chat]").length'),
    1,
  );
  await shot("smiley");
  assert.deepEqual(edge.logs, []);
} finally {
  await dispose();
}
