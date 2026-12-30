import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { browser, controls, serve } from "./cdp.mjs";

// Run against a fresh web build with node web/check-playlist.mjs [site].
const site = resolve(process.argv[2] || join(import.meta.dirname, "dist"));
const run = mkdtempSync(join(tmpdir(), "selecta-playlist-"));
const edge = await browser(join(run, "profile"), run, ["--mute-audio"]);
const server = await serve(site);
const { call, evaluate } = edge.page;
const { size, click, key, read } = controls(edge.page);
const add = '[data-pane="0"] :is([data-id=add-list],[data-id=new-list])';
async function until(condition) {
  for (let i = 0; i < 120; i++) {
    if (await evaluate(condition)) return;
    await wait(80);
  }
  throw Error("Timed out waiting for " + condition);
}
async function launch() {
  await call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port + "/app.html",
  });
  await until("!!document.querySelector('[data-id=practice-start]')");
  await click("[data-id=practice-start]");
  await until("!!document.querySelector(" + JSON.stringify(add) + ")");
}
async function create() {
  await click(add);
  if (
    await evaluate(
      "!!document.querySelector('[data-pane=\"0\"] [data-id=add-list]')",
    )
  ) {
    await until("!!document.querySelector('[data-id=new-list]')");
    await click("[data-id=new-list]");
  }
  const name = await evaluate(`(() => {
    const f = document.activeElement;
    return f.dataset.id === "playlist-name" && f.selectionStart === 0 &&
      f.selectionEnd === f.value.length ? f.value : "";
  })()`);
  assert.match(name, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d( \(\d+\))?$/);
  return name;
}
async function enter() {
  for (const type of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      text: type === "keyDown" ? "\r" : "",
    });
  await until("!document.querySelector('[data-id=playlist-name]')");
}
async function check(names) {
  const playlists = (await read("library")).catalog.playlists;
  assert.deepEqual(
    playlists.map((l) => l.name),
    names,
  );
  await until(
    `document.querySelector('[data-pane="0"] [data-list]')?.dataset.list === ${JSON.stringify(playlists[0].key)}`,
  );
}
try {
  await size(1440, 900);
  await launch();
  const first = await create();
  await enter();
  await check([first]);
  await create();
  await call("Input.insertText", { text: "Late set" });
  await enter();
  await check(["Late set", first]);
  await create();
  await key("Escape");
  await until("!document.querySelector('[data-id=playlist-name]')");
  await check(["Late set", first]);
  await launch();
  await check(["Late set", first]);
  console.log(
    "Verified playlist focus, Enter, rename, cancel and order after reload.",
  );
} finally {
  edge.close();
  server.close();
}
