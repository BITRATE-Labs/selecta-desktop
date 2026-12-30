import assert from "node:assert/strict";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import {
  installDesk,
  openWindow,
  viewFixture,
  waitForDesk,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const suite = viewFixture("workspace-view", process.argv[2]);
const { server, edge, call, e, size, shot } = await openWindow(suite);
const until = waitForDesk(edge, { log: true, picture: "layout-timeout" });
const query = (q) => `document.querySelector('${q}')`;
const by = (name) => query(`[data-id="${name}"]`);
const click = async (name) => {
  await until("!!" + by(name));
  await e(by(name) + ".click()");
};
const set = async (name, value) => {
  const q = by("pref-" + name);
  await until("!!" + q);
  await e(
    `${q}.value="${value}";${q}.dispatchEvent(new Event("change",{bubbles:true}))`,
  );
  await delay(80);
};
const rect = (name) => e(query(name) + ".getBoundingClientRect().toJSON()");
const transportFacesMixer = () =>
  e(`[...document.querySelectorAll(".deckColumn .deck")].every(deck => {
    const mixer = document.querySelector(".mixer").getBoundingClientRect();
    const play = deck.querySelector(".play").getBoundingClientRect();
    const pads = deck.querySelector(".bankModes").getBoundingClientRect();
    return play.left < mixer.left ? play.left > pads.left : play.left < pads.left;
  })`);
const key = (id, key) =>
  e(
    `${by(id)}.dispatchEvent(new KeyboardEvent("keydown",{key:"${key}",bubbles:true}))`,
  );
async function resizeLibrary(delta) {
  const { left, top, width, height } = await rect('[data-id="resize-library"]');
  for (const [type, dy] of [
    ["mousePressed", 0],
    ["mouseMoved", delta],
    ["mouseReleased", delta],
  ])
    await call("Input.dispatchMouseEvent", {
      type,
      x: left + width / 2,
      y: top + height / 2 + dy,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  await delay(150);
}
async function heights() {
  return Promise.all(
    [".stacked", ".desk", ".crate"].map(
      async (name) => (await rect(name)).height,
    ),
  );
}
async function checkDivider(delta, deckChange) {
  const before = await heights();
  await resizeLibrary(delta);
  const after = await heights();
  const expected = [before[0], before[1] + deckChange, before[2] - deckChange];
  assert.equal(after[0], before[0]);
  assert.ok(
    after.every((v, i) => Math.abs(v - expected[i]) < 2.1),
    JSON.stringify({ before, after, expected }),
  );
}
try {
  await installDesk(call, mock, 1660, 1000);
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=60`,
  });
  await until("!!" + query(".current .song"));
  await e(
    'window.savedPane=document.querySelector(".current");window.savedDeck=document.querySelector("[data-point=deck0]");window.savedWave=document.querySelector(".stacked");window.savedFooter=document.querySelector("footer");true',
  );
  assert.ok((await rect(".stacked")).bottom <= (await rect(".desk")).top);
  await checkDivider(68, 68);
  await checkDivider(-44, -44);
  const waves = (await heights())[0];
  await key("resize-library", "End");
  await delay(120);
  assert.equal((await heights())[0], waves);
  const reset = async () => {
    await e(
      by("resize-library") +
        ".dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))",
    );
    await delay(150);
  };
  await reset();
  await click("size-up");
  await delay(220);
  await checkDivider(44, 44);
  await reset();
  await click("size-reset");
  await delay(220);
  await click("viewPrefs");
  await set("footerDock", "top");
  await click("options-Waves");
  await set("waveDock", "below");
  await click("options-Mixer");
  assert.ok(await transportFacesMixer());
  await set("mixerDock", "right");
  assert.ok(await transportFacesMixer());
  await set("mixerDock", "left");
  assert.ok(await transportFacesMixer());
  await click("options-Library");
  await set("libraryDock", "right");
  await click("doneView");
  await delay(260);
  await shot("side");
  const paneMode = async (name) =>
    (await e(by("panes-" + name) + ".getAttribute('aria-pressed')")) === "true";
  assert.ok(await paneMode("splitY"));
  await click("panes-splitX");
  await delay(90);
  assert.ok(await paneMode("splitX"));
  await click("panes-splitY");
  await delay(90);
  assert.ok((await rect("footer")).bottom <= (await rect(".desk")).top);
  await e('snap.audio.choice.microphone="fixture";snap.token++');
  await click("mic-options");
  await until('!!document.querySelector(".audienceMic:popover-open button")');
  const mic = await rect(".audienceMic");
  assert.ok(mic.top >= (await rect("footer")).bottom && mic.bottom <= 1000);
  await e('document.querySelector(".audienceMic").hidePopover()');
  await e("snap.audio.choice.microphone=undefined;snap.token++");
  assert.ok((await rect(".desk")).bottom <= (await rect(".stacked")).top);
  assert.ok((await rect(".mixer")).right <= (await rect(".deckColumn")).left);
  const right = await rect(".crate");
  assert.ok((await rect(".desk")).right <= right.left && right.width >= 350);
  assert.equal(
    await e(by("resize-library") + ".getAttribute('aria-orientation')"),
    "vertical",
  );
  await key("resize-library", "ArrowLeft");
  await delay(100);
  assert.ok((await rect(".crate")).width > right.width);
  const h = (await rect(".stacked")).height;
  await key("resize-waves", "ArrowUp");
  await delay(100);
  assert.ok((await rect(".stacked")).height > h);
  await size(1200, 800);
  await until(query(".workspaceBody") + '.dataset.library==="below"');
  assert.ok(await paneMode("splitX"));
  assert.ok((await rect(".crate")).top >= (await rect(".stacked")).bottom);
  await size(1660, 1000);
  await until(query(".workspaceBody") + '.dataset.library==="right"');
  await click("viewPrefs");
  await click("options-Library");
  assert.ok(await paneMode("splitY"));
  await set("libraryDock", "left");
  assert.ok((await rect(".crate")).right <= (await rect(".desk")).left);
  await set("libraryDock", "above");
  await click("doneView");
  await delay(160);
  assert.ok((await rect(".crate")).bottom <= (await rect(".desk")).top);
  assert.ok(
    await e(
      'savedDeck===document.querySelector("[data-point=deck0]") && savedWave===document.querySelector(".stacked") && savedPane===document.querySelector(".current") && savedFooter===document.querySelector("footer")',
    ),
  );
  await checkDivider(-28, 28);
  await click("panes-quad");
  await until('document.querySelectorAll(".shelf").length===4');
  const cells = await e(
    '[...document.querySelectorAll(".shelf")].map(n=>n.getBoundingClientRect().toJSON())',
  );
  assert.ok(cells.every((v) => v.width >= 300 && v.height >= 100));
  assert.ok(cells[0].right <= cells[1].left && cells[0].bottom <= cells[2].top);
  await shot("above");
} finally {
  await suite.removeWithRetries(edge, server);
}
