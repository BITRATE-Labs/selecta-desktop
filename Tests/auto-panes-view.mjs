// Auto in the library layouts: which panes a window size keeps, and that a
// hidden pane comes back as it was. Pass a folder to keep the pictures.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { controls } from "../web/cdp.mjs";
import { openDesk } from "./view-fixture.mjs";

const desk = await openDesk("auto-panes");
const { e, size, shot, until, navigate, install, edge, dispose } = desk;
const press = controls(edge.page).click;
const by = (id) => `document.querySelector('[data-id="${id}"]')`;
const click = (id) => e(`${by(id)}.click()`);
const pane = (n) => `document.querySelector('[data-pane="${n}"]')`;
const panes = () =>
  e(
    `[...document.querySelectorAll("[data-pane]")].filter(p=>p.offsetWidth).map(p=>p.dataset.pane).join("")`,
  );
const resize = async (width, height) => {
  await size(Math.round(width), Math.round(height));
  await delay(250);
  return panes();
};
const spot = (n) =>
  e(`(()=>{const p=${pane(n)};return {
    search:p.querySelector('[aria-label="Search"]').value,
    source:p.querySelector('[data-source][aria-pressed="true"]')?.dataset.source,
    sort:p.querySelector('[data-id="sort-artist"]').dataset.sort??"",
    selected:p.querySelector(".song.selected")?.dataset.track,
    top:p.querySelector(".songs").scrollTop}})()`);
const box = (n) =>
  e(`(()=>{const b=${pane(n)}.getBoundingClientRect();return [b.x,b.y]})()`);

try {
  await install(mock);
  await size(1920, 1080);
  await navigate("library=600");
  await until("document.querySelectorAll('[data-pane] .song').length>20");
  // Nobody chose anything yet.
  assert.equal(await e(by("panes-splitX") + ".ariaPressed"), "true");
  assert.equal(await panes(), "01");
  await click("panes-fit");
  await delay(200);
  assert.equal(await e(by("panes-fit") + ".ariaPressed"), "true");
  assert.equal(await panes(), "01");

  // Every size and text size, with a way back to where it began.
  const sizes = [
    [760, 600],
    [1100, 700],
    [1366, 768],
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ];
  const seen = {};
  for (const [text, steps] of [
    [100, 0],
    [150, 5],
    [225, 8],
  ]) {
    for (let i = 0; i < steps; i++) {
      await click("size-up");
      await delay(30);
    }
    const up = [];
    for (const [w, h] of sizes) {
      up.push(await resize(w, h));
      const [gw, gh, over] = await e(
        `(()=>{const g=document.querySelector(".paneGrid"),f=document.querySelector("footer");return [g.clientWidth,g.clientHeight,f.scrollWidth-f.clientWidth]})()`,
      );
      console.log(text + "%", w + "x" + h, up.at(-1), `grid ${gw}x${gh}`);
      assert.ok(over <= 1, "footer fits");
      await shot(`auto-${text}-${w}x${h}`);
    }
    seen[text] = up;
    const down = [];
    for (const [w, h] of sizes.toReversed()) down.unshift(await resize(w, h));
    console.log(text + "% back", down.join(" "));
    // A pane may stay a little longer than it took to appear.
    down.forEach((d, i) => assert.ok(d.length >= up[i].length));
  }
  assert.equal(seen[100][0].length, 1);
  assert.equal(seen[100][3].length, 2);
  assert.equal(seen[100][5].length, 4);
  await click("size-reset");

  // The second pane gets its own list, search, sort, selection and scroll.
  await resize(1920, 1080);
  await e(`${pane(1)}.querySelector('[data-source="all"]').click()`);
  await e(`{const f=${pane(1)}.querySelector('[aria-label="Search"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(f,"night");
    f.dispatchEvent(new Event("input",{bubbles:true}));0}`);
  await e(`${pane(1)}.querySelector('[data-id="sort-artist"]').click()`);
  await until(
    `${pane(1)}.querySelector('[data-id="sort-artist"]').dataset.sort`,
  );
  await delay(300);
  await e(`${pane(1)}.querySelectorAll(".song")[3].click()`);
  await e(`${pane(1)}.querySelector(".songs").scrollTop=2200`);
  await delay(100);
  const before = await spot(1);
  const place = await box(1);
  assert.equal(before.top, 2200);
  // Pane 1 is the last one used.
  await e(`${pane(0)}.querySelectorAll(".song")[2].click()`);
  await delay(5200);
  await e(`${pane(0)}.querySelectorAll(".song")[2].click()`);
  await shot("series-1-1920");
  for (const [w, name] of [
    [1500, "series-2-1500"],
    [1100, "series-3-1100"],
    [900, "series-4-900"],
    [760, "series-5-760"],
  ]) {
    await resize(w, 1080 - (1920 - w) / 3);
    await shot(name);
  }
  assert.equal(await panes(), "0");
  assert.equal(
    await e(by("panes-fit") + ".querySelector('small').textContent"),
    "3",
  );
  for (const [w, name] of [
    [900, "series-6-900"],
    [1100, "series-7-1100"],
    [1500, "series-8-1500"],
    [1920, "series-9-1920"],
  ]) {
    await resize(w, 1080 - (1920 - w) / 3);
    await shot(name);
  }
  assert.equal(await panes(), "01");
  assert.deepEqual(await spot(1), before);
  assert.deepEqual(await box(1), place);

  // A track that starts changes nothing. The next smaller window keeps it.
  await e(`${pane(1)}.querySelector('[data-source="mine-1"]').click()`);
  await delay(100);
  await e(`${pane(0)}.querySelectorAll(".song")[2].click()`);
  await delay(5200);
  await e(
    `snap.view.board.decks[0].id=songs[0].id;snap.view.board.decks[0].playing=true;snap.token++`,
  );
  await delay(300);
  assert.equal(await panes(), "01");
  // Nor do stops, starts and loads, one after the other.
  const still = [await box(0), await box(1), await spot(0), await spot(1)];
  for (let n = 0; n < 12; n++) {
    await e(
      `{const d=snap.view.board.decks[${n % 4}];d.playing=!d.playing;d.id=songs[${n * 7 + 5}].id;snap.token++;0}`,
    );
    await delay(80);
    assert.deepEqual(
      [await box(0), await box(1), await spot(0), await spot(1)],
      still,
    );
    assert.equal(await panes(), "01");
  }
  await e(
    `for(const d of snap.view.board.decks)d.playing=false;snap.view.board.decks[0].id=songs[0].id;snap.view.board.decks[0].playing=true;snap.token++`,
  );
  await delay(100);
  assert.equal(await resize(760, 600), "1");
  await shot("playing-list-stays-760");
  assert.equal(await resize(1920, 1080), "01");

  // Nothing moves under a pressed button.
  await e(
    `${pane(0)}.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))`,
  );
  assert.equal(await resize(760, 600), "01");
  await e(`window.dispatchEvent(new PointerEvent("pointerup"))`);
  await delay(100);
  assert.equal((await panes()).length, 1);

  // Panes chosen by hand belong to that size, also after a restart.
  await resize(1920, 1080);
  await click("panes-fit");
  assert.deepEqual(
    await e(
      `[...document.querySelectorAll(".panePicker span")].map(s=>s.textContent)`,
    ),
    ["All tracks", "Friday night · night", "All tracks", "All tracks"],
  );
  await click("show-pane-2");
  await delay(200);
  assert.equal(await panes(), "012");
  await shot("panes-by-hand");
  // The button that opened the list closes it.
  for (const open of [false, true]) {
    await press('[data-id="panes-fit"]');
    assert.equal(await e("!!document.querySelector('.panePicker')"), open);
  }
  await click("show-pane-0");
  await delay(200);
  assert.equal(await panes(), "12");
  assert.equal((await resize(760, 600)).length, 1);
  assert.equal(await resize(1920, 1080), "12");
  await delay(200);
  await navigate("library=600&again");
  await until("document.querySelectorAll('[data-pane] .song').length>20");
  await delay(200);
  assert.equal(await panes(), "12");
  await click("panes-fit");
  await click("reset-panes");
  await delay(200);
  assert.equal((await panes()).length, 2);
  assert.equal(await e("!!" + by("reset-panes")), false);

  // The same rule beside the decks, and with the chat open.
  await click("viewPrefs");
  await click("options-Library");
  await until("!!" + by("pref-libraryDock"));
  await e(
    `{const q=${by("pref-libraryDock")};q.value="right";q.dispatchEvent(new Event("change",{bubbles:true}));0}`,
  );
  await click("doneView");
  for (const [w, h] of [
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ]) {
    const side = await resize(w, h);
    const grid = await e(
      `(()=>{const g=document.querySelector(".paneGrid");return g.clientWidth+"x"+g.clientHeight})()`,
    );
    console.log("side", w + "x" + h, side, grid);
    await shot(`side-${w}x${h}`);
  }
  assert.equal(await e(by("panes-fit") + ".ariaPressed"), "true");
  await click("panes-splitX");
  await delay(200);
  assert.equal(await panes(), "01");
  assert.deepEqual(edge.logs, []);
  console.log("Auto panes passed");
} finally {
  await dispose();
}
