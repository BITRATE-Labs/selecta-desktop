// Four waveforms stay readable on a large screen, and the controller's
// Expand library button gives the sizes back.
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
import { mock } from "./fake-desk.mjs";

const suite = viewFixture("wave-size-view", process.argv[2]);
const { server, edge, call, e, shot, close } = await openWindow(suite);
const until = waitForDesk(edge, { log: true, picture: "wave-size-timeout" });
const heights = () =>
  e(`[".stacked", ".desk", ".crate"].map(
    (q) => document.querySelector(q).getBoundingClientRect().height)`);
const lane = async () => (await heights())[0] / 4;
const press = async (op) => {
  await e(`void(snap.navigation=[{op:"${op}",side:0,value:1}])`);
  await until("!snap.navigation");
  await delay(200);
};
async function open(width, height) {
  await installDesk(call, mock, width, height);
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=60`,
  });
  await until('!!document.querySelector(".current .song")');
  await delay(300);
}
try {
  for (const [width, height, least] of [
    [3072, 1690, 78],
    [1920, 1010, 54],
    [1366, 728, 34],
  ]) {
    await open(width, height);
    const [waves, decks, library] = await heights();
    await shot("waves-" + width);
    assert.ok(waves / 4 >= least, `${width}: ${waves / 4} px a waveform`);
    assert.ok(library >= 190, `${width}: ${library} px of library`);
    assert.ok(decks >= 266, `${width}: ${decks} px of decks`);
  }
  await open(3072, 1690);
  const before = await heights();
  await press("fullview");
  const wide = await heights();
  await shot("library-first");
  assert.ok(wide[2] > before[2] + 200, "The library grows");
  assert.ok((await lane()) < 30, "The waveforms make room");
  await press("fullview");
  assert.deepEqual(await heights(), before, "Pressed again, sizes return");
} finally {
  await close();
}
console.log("Waveform sizes passed.");
