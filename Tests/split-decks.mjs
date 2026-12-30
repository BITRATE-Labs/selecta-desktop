// Room deck density is local and independent of who can play each deck.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import {
  installDesk,
  openWindow,
  viewFixture,
  waitForDesk,
} from "./view-fixture.mjs";
import { selectionOutline } from "./selection-outline.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("split-decks", process.argv[2]);
const { server, edge, call, e, shot, size } = await openWindow(suite);
const until = waitForDesk(edge, { log: true, picture: "split-timeout" });
const by = (id) => `document.querySelector('[data-id="${id}"]')`;
const count = (q) => `document.querySelectorAll("${q}").length`;
try {
  await installDesk(
    call,
    mock +
      `
    joinRoom();
    const mine = [4,7,0,3];
    snap.midi_sides = [4,7];
    snap.midi_channels = {preferred:mine,custom:true};
    Object.assign(snap.room.group.settings, {open_control:true,split_decks:{"dj-1":mine,"dj-2":[1,2,5,6]}});
    snap.view.board.decks.forEach((d,i)=>d.owner=mine.includes(i)?"dj-1":"dj-2");
    snap.token++;
  `,
    1600,
    1000,
  );
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=20`,
  });
  await until(
    `${count(".deck[data-compact]")}===4 && ${count(".thinChannel")}===4`,
  );
  assert.equal(await e(count(".deck[data-compact] .instruments")), 0);
  assert.equal(await e(count(".deck[data-compact] .deckHead")), 4);
  const fold = by("deck-fold-2");
  const thin = by("thin-channel-2");
  const wait = async () => {
    await delay(230);
  };
  for (const [w, h] of [
    [1600, 1000],
    [1280, 800],
    [1920, 1080],
  ]) {
    await size(w, h);
    await wait();
    assert.ok(
      await e(
        '[...document.querySelectorAll(".deck[data-compact] .waveSurface")].every(el=>el.getBoundingClientRect().height>=24)',
      ),
      "Compact deck waveform at " + w,
    );
    await shot("split-" + w);
    for (const side of ["L", "R"])
      await selectionOutline(edge.page, '.deck[data-jog="' + side + '"]');
    assert.ok(
      await e(
        `(()=>{const a=${fold}.getBoundingClientRect();return document.elementFromPoint(a.left+5,a.top+6)?.closest("button")===${fold}})()`,
      ),
      "Fold at " + w,
    );
  }
  const positions = () =>
    e(
      `[...document.querySelectorAll(".deckColumn")].map(col=>[...col.querySelectorAll(".deck")].map(d=>Number(d.dataset.point.slice(4))+1).join("")).join(" / ")`,
    );
  const changeOrder = async (name, value) => {
    const item = by(name);
    await until("!!" + item);
    await e(
      `${item}.value="${value}"; ${item}.dispatchEvent(new Event('change',{bubbles:true}))`,
    );
    await wait();
  };
  assert.equal(await positions(), "1357 / 2468");
  await e(by("viewPrefs") + ".click()");
  await changeOrder("deckSlots-mode", "controller");
  assert.equal(await positions(), "5126 / 8437");
  await changeOrder("deckSlots-mode", "custom");
  await changeOrder("deckSlots-1", "5");
  await changeOrder("deckSlots-2", "8");
  assert.equal(await positions(), "5317 / 8462");
  assert.deepEqual(await e("snap.midi_sides"), [4, 7]);
  await shot("positions");
  await e(by("options-Waves") + ".click()");
  await changeOrder("waveSlots-mode", "custom");
  await changeOrder("waveSlots-1", "8");
  assert.equal(
    await e('document.querySelector(".stacked > div").dataset.jog'),
    "R",
  );
  await e(by("options-Mixer") + ".click()");
  await changeOrder("channelSlots-mode", "custom");
  await changeOrder("channelSlots-1", "2");
  assert.ok(
    await e(
      '!!document.querySelector(".mixer :is(.thinChannel,.channel)[data-id=thin-channel-2]")',
    ),
  );
  await e(by("doneView") + ".click()");
  await wait();
  await e(thin + ".click()");
  await until(
    `${count(".thinChannel")}===3 && !!${fold}.closest(".deck").querySelector(".instruments")`,
  );
  await wait();
  await shot("expanded");
  await e(`${fold}.closest(".deck").querySelector(".trackInfo").dispatchEvent(
    new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:600,clientY:400})
  )`);
  const collapse = by("toggle-deck-controls");
  await until(`${collapse}?.textContent === 'Collapse deck 2'`);
  await e(collapse + ".click()");
  await until(`${count(".thinChannel")}===4`);
  assert.ok(await e(`${fold}.innerText.includes("Expand")`));
  await e(by("room") + ".click()");
  await until("!!" + by("room-settings"));
  await e(by("room-settings") + '.querySelector("summary").click()');
  await until(by("room-deck-view") + ".offsetWidth>0");
  const display = async (mode) => {
    const view = by("room-deck-view");
    await e(
      `${view}.value="${mode}"; ${view}.dispatchEvent(new Event('change',{bubbles:true}))`,
    );
    await wait();
  };
  await display("full");
  assert.equal(await e(count(".deck[data-compact]")), 0);
  assert.equal(await e(count(".thinChannel")), 0);
  await display("focus");
  assert.equal(await e(count(".deck[data-compact]")), 4);
  assert.equal(await e(count(".thinChannel")), 0);
  await e(by("back-decks") + ".click()");
  await wait();
  await shot("focus");
  assert.ok(await e("snap.room.group.settings.open_control"));
  await e("snap.room.group.settings.open_control=false;snap.token++");
  await wait();
  assert.equal(await e(count(".deck[data-compact]")), 4);
  console.log("Local room deck layout and expansion passed.");
} finally {
  await suite.removeWithRetries(edge, server);
}
