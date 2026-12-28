// The same synthetic host and stdin/stdout protocol as check-computer.mjs.
// Keep everything else off stdout, including the one-time code.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, controls } from "./cdp.mjs";

const origin = process.env.SELECTA_BROWSER_TEST_ORIGIN;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const { code, id } = JSON.parse(readFileSync(0, "utf8"));
const work = join(import.meta.dirname, "../work");
mkdirSync(work, { recursive: true });
const out = mkdtempSync(join(work, "visit-"));
let edge;
try {
  edge = await browser(out, out, [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--no-proxy-server",
  ]);
  const { call, evaluate } = edge.page;
  const { click, read, until } = controls(edge.page);
  await call("Page.enable");
  const wait = async (name, ready) => {
    const end = Date.now() + 12000;
    while (Date.now() < end) {
      if (await ready()) return;
      await delay(80);
    }
    throw Error("Timed out waiting for " + name);
  };
  const element = (selector) =>
    "document.querySelector(" + JSON.stringify(selector) + ")";
  const visible = (selector) =>
    wait(selector, () => evaluate("!!" + element(selector)).catch(() => false));
  const press = async (text) => {
    const button =
      "[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.textContent.trim()===" +
      JSON.stringify(text) +
      ")";
    await wait(text, () => evaluate("!!" + button));
    await evaluate(button + ".click()");
  };
  const practice = async () => {
    await visible("[data-id=practice-start]");
    await click("[data-id=practice-start]");
    await visible("#root .deck");
  };
  await call("Page.navigate", { url: origin + "/app" });
  await practice();
  await press("My computer");
  const input = 'dialog.computerVisit input[aria-label="Browser code"]';
  await visible(input);
  await click(input);
  await call("Input.insertText", { text: code });
  await press("Connect");
  const label = "dialog.computerVisit [role=status] strong";
  await visible(label);
  assert.equal(
    await evaluate("document.querySelectorAll('.computerTrack').length"),
    0,
  );
  console.log(await evaluate(element(label) + ".textContent"));

  const titles = () =>
    evaluate(
      "[...document.querySelectorAll('.computerTrack strong')].map(el=>el.textContent)",
    );
  await visible(".computerTrack");
  assert.deepEqual(await titles(), ["linked", "Tide"]);
  await click("dialog.computerVisit input[type=search]");
  await call("Input.insertText", { text: "tIdE" });
  await press("Search");
  await wait("one matching track", async () => (await titles()).length === 1);
  assert.deepEqual(await titles(), ["Tide"]);
  await press("Load B");
  const loaded = await until(
    "track on B",
    ({ view }) =>
      view.board.decks[1].id === id && view.board.decks[1].length > 0,
  );
  assert.notEqual(loaded.view.board.decks[0].id, id);
  const library = await read("library");
  assert.deepEqual(
    library.songs.map((s) => s.id),
    [id],
  );
  assert(library.catalog.private_tracks.includes(id));
  // Loading closes the picker, not the visit. The menu must still work
  // after the last empty-library shortcut disappears.
  await click("[data-id=menu-Library]");
  await click("[data-id=visit-computer]");
  await visible(".computerTrack");
  assert.deepEqual(await titles(), ["linked", "Tide"]);
  await click('dialog.computerVisit button[aria-label="Hide"]');
  await read("cues", { action: "note", id, was: "", text: "visit only" });
  assert.equal((await read("library")).catalog.notes[id].track, "visit only");
  const rev = loaded.view.board.decks[1].rev;
  await read("control", { change: { op: "play", id, side: 1, value: 1, rev } });
  await until("playing", ({ view }) => view.board.decks[1].playing);
  console.log("played");

  await wait(
    "desktop withdrawal",
    async () => !(await read("library")).songs.length,
  );
  const deck = (await read("snapshot")).view.board.decks[1];
  assert.equal(deck.id, id);
  assert(deck.playing);
  await call("Page.reload");
  await practice();
  const restored = JSON.stringify(await read("library"));
  assert(!restored.includes(id) && !restored.includes("visit only"));
  assert(!JSON.stringify(await read("snapshot")).includes(id));
  assert(
    await evaluate(
      "!JSON.stringify([localStorage,sessionStorage]).includes(" +
        JSON.stringify(id) +
        ")",
    ),
  );
  console.log("ended");
} finally {
  edge?.close();
  if (edge) {
    await delay(500);
    rmSync(out, { recursive: true, force: true, maxRetries: 9 });
  }
}
