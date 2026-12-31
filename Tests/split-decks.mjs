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
    url: `http://127.0.0.1:${server.address().port}/index.html?library=20&stems`,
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
  // A level reads the same on a collapsed channel as on an open one.
  const levelsMeet = async (label) => {
    const spans = await e(`(()=>{
      const span=(el)=>{const r=el.getBoundingClientRect();return [r.top,r.bottom]};
      const thin=[...document.querySelectorAll(".thinMeter .vu")];
      return {
        open:[...document.querySelectorAll(".channelGain .vu")].map(span),
        thin:thin.map(span),
        // Each in the middle of its own strip, which is wide enough to press.
        strips:[...document.querySelectorAll(".thinChannel")].map((el,n)=>{
          const a=el.getBoundingClientRect(),b=thin[n].getBoundingClientRect();
          return {width:a.width,off:(a.left+a.right-b.left-b.right)/2}}),
        clicks:thin.every(el=>{const r=el.getBoundingClientRect();
          return !!document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)?.closest(".thinChannel")}),
      };
    })()`);
    assert.ok(spans.open.length && spans.thin.length, label);
    for (const [top, bottom] of spans.thin) {
      const [a, b] = spans.open[0];
      assert.ok(
        Math.abs(top - a) <= 1 && Math.abs(bottom - b) <= 1 && b - a > 20,
        label + " " + JSON.stringify(spans),
      );
    }
    assert.ok(
      spans.clicks &&
        spans.strips.every((x) => x.width >= 30 && Math.abs(x.off) <= 1),
      label + " " + JSON.stringify(spans),
    );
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
    await levelsMeet("Levels at " + w);
    for (const side of ["L", "R"])
      await selectionOutline(edge.page, '.deck[data-jog="' + side + '"]');
    assert.ok(
      await e(
        `(()=>{const a=${fold}.getBoundingClientRect();return document.elementFromPoint(a.left+5,a.top+6)?.closest("button")===${fold}})()`,
      ),
      "Fold at " + w,
    );
  }
  // Studio is ready here, and one other DJ keeps the deck on Instant.
  const stems = (waiting, detail) =>
    e(`(()=>{const d=snap.view.board.decks[0];
      snap.stems={available:true,decks:n8(i=>i?null:{id:d.id,rev:d.rev,enabled:true,
        preparing:false,ready:[{from:0,until:50}]})};
      d.detail=${detail ? "{from:0,until:50}" : "null"};
      snap.room.group.decks=n8(i=>i?null:{...(snap.room.group.decks?.[0]??{}),studio_waiting:${JSON.stringify(waiting)}});
      snap.token++;dispatchEvent(new Event("desk-changed"))})()`);
  const parts = by("parts-0");
  await stems(["dj-2"], false);
  await until(parts + '.classList.contains("studioWaiting")');
  assert.equal(
    await e(parts + ".dataset.hint"),
    "Instant stems · Waiting for Friend",
  );
  await size(1600, 1000);
  await shot("studio-waiting");
  await e(parts + ".click()");
  await until(by("stem-quality-0") + "?.offsetWidth>0");
  assert.match(
    await e(by("stem-quality-0") + ".innerText"),
    /Instant here[\s\S]*Waiting for Friend/,
  );
  await shot("studio-waiting-panel");
  await e(parts + ".click()");
  await stems([], true);
  await until("!" + parts + '.classList.contains("studioWaiting")');
  await e(
    "snap.stems=null;snap.room.group.decks=n8(()=>null);snap.view.board.decks[0].detail=null;snap.token++;dispatchEvent(new Event('desk-changed'))",
  );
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
  await levelsMeet("Levels with one deck expanded");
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
