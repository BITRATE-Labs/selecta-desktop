// Hear a phrase, click it on the waveform, type a name, Enter. Also with a key
// while a deck plays, alone and in a room.
// Run `npx vite build` first. Usage: node Tests/new-marker-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const HZ = 48000;
const beat = (HZ * 60) / 174;
function fixture() {
  const k = id(0);
  const mine = (catalog.local[k] = { cues: [], hidden: [], styles: {} });
  const notes = { places: [], on: {} };
  catalog.notes = { [k]: notes };
  window.requests = [];
  function put({ key, now }) {
    mine.cues = mine.cues.filter((c) => c.key !== key);
    notes.places = notes.places.filter((c) => c.key !== key);
    if (!now) return;
    const { at, end, pad: slot, name, art, memory } = now;
    (memory || slot != null ? mine.cues : notes.places).push({
      ...{ key, at, end, slot, name, art, memory },
    });
  }
  const real = __TAURI_INTERNALS__.invoke;
  __TAURI_INTERNALS__.invoke = async (cmd, a) => {
    const req = a?.req;
    if (req?.cmd === "library") return structuredClone(await real(cmd, a));
    if (req?.cmd !== "cues") return real(cmd, a);
    requests.push(req);
    if (window.fail) throw Error("Save failed");
    if (req.action === "put") req.puts.forEach(put);
    return req.puts ?? null;
  };
}

const desk = await openDesk("new-marker");
const { call, e, shot, until, navigate, install, size } = desk;
const codes = { " ": 32, Enter: 13, Escape: 27, m: 77, z: 90 };
async function key(name, modifiers = 0) {
  const text =
    name === "Enter" ? "\r" : modifiers || name.length > 1 ? "" : name;
  const base = {
    key: name,
    code:
      name === " "
        ? "Space"
        : name.length > 1
          ? name
          : "Key" + name.toUpperCase(),
    windowsVirtualKeyCode: codes[name],
    modifiers,
  };
  await call("Input.dispatchKeyEvent", {
    type: "keyDown",
    ...base,
    ...(text && { text }),
  });
  await call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
const click = (s) => e(`${q(s)}.click()`);
const box = (s) =>
  e(
    `(()=>{const r=${q(s)}.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`,
  );
const mouse = (type, x, y, buttons = 1) =>
  call("Input.dispatchMouseEvent", {
    ...{ type, x, y, buttons, button: "left", clickCount: 1 },
  });
const press = async (x, y) => {
  await mouse("mousePressed", x, y);
  await mouse("mouseReleased", x, y, 0);
};
const write = (text) => call("Input.insertText", { text });
const last = () => e("requests.at(-1)");
const count = () => e("requests.length");
const naming = `${q('[data-id="marker-name"]')}===document.activeElement`;
const wave = '[data-id="editor-wave"]';
async function open(query = "") {
  await navigate("library=1&" + query);
  await until(`!!${q('[data-id="edit0"]:enabled')}`);
  await click('[data-id="edit0"]');
  await until(`!!${q(".editorDetail canvas")}`);
  await delay(150);
}
try {
  await install(mock + `;(${fixture})()`);
  for (const [width, height] of [
    [1100, 700],
    [2560, 1440],
  ]) {
    await size(width, height);
    await open();
    // One click, the name and Enter.
    let b = await box(wave);
    const x = b.x + b.w * 0.8,
      y = b.y + b.h / 2;
    await press(x, y);
    await until(naming);
    const form = await box(".markerForm");
    assert.ok(form.y - b.y - b.h < 4, "the form is not at the waveform");
    assert.ok(form.x <= x && form.x + form.w >= x, "the form is elsewhere");
    assert.ok(form.x >= 0 && form.x + form.w <= width, "the form is cut off");
    // Space in an empty name listens. It is never part of the name.
    await key(" ");
    await until('calls.includes("cue_listen")');
    await write("Vocal in");
    await shot("new-marker-" + width);
    await key("Enter");
    await until("requests.length===1");
    const { action, puts } = await last();
    assert.equal(action, "put");
    assert.deepEqual(
      [puts[0].now.name, puts[0].now.memory, puts[0].now.pad],
      ["Vocal in", true, null],
    );
    const at = puts[0].now.at;
    assert.ok(
      Math.abs(at / beat - Math.round(at / beat)) < 0.01,
      "on a beat: " + at / beat,
    );
    await until(`!${q(".markerForm")}`);
    await until(`${q(".cueList")}.innerText.includes("Vocal in")`);

    // The waveform and the form stay while the list scrolls. Nothing else does.
    assert.deepEqual(
      await e(
        `[...document.querySelectorAll("dialog:modal, dialog:modal *")].filter(n=>/auto|scroll/.test(getComputedStyle(n).overflowY)&&n.scrollHeight>n.clientHeight+1).map(n=>n.className)`,
      ),
      [],
    );

    // Undo by key, then the same again, moved and renamed where it stands.
    await key("z", 2);
    await until("requests.length===2");
    assert.equal((await last()).puts[0].now, null);
    await press(x, y);
    await until(naming);
    await write("Drop");
    await key("Escape");
    await until(`!${q(".markerForm")}`);
    assert.equal(await count(), 2, "Escape saves nothing");
    await press(x, y);
    await until(naming);
    await click('[data-id="type-note"]');
    await click('[data-id="ink-violet"]');
    await e(`${q('[data-id="marker-name"]')}.focus()`);
    await write("Words");
    await key("Enter");
    await until("requests.length===3");
    const note = (await last()).puts[0].now;
    assert.deepEqual([note.memory, note.art.ink], [false, "violet"]);
    await until(`!${q(".markerForm")}`);
    const pin = `${wave} [data-marker^="cue:mine-"]`;
    await until(`!!${q(pin)}`);
    b = await box(pin);
    await mouse("mouseMoved", b.x, y, 0);
    await mouse("mousePressed", b.x, y);
    for (const dx of [-30, -90, -150])
      await mouse("mouseMoved", b.x + dx, y).then(() => delay(40));
    await mouse("mouseReleased", b.x - 150, y, 0);
    await until("requests.length===4");
    const moved = (await last()).puts[0];
    assert.ok(moved.now.at < moved.was.at, "dragged earlier");
    assert.equal(moved.now.name, "Words");
    await until(`${q(".markerTitle input")}?.value==="Words"`);
    await e(`${q(".markerTitle input")}.select()`);
    await write("First words");
    await key("Enter");
    await until("requests.length===5");
    assert.equal((await last()).puts[0].now.name, "First words");
    await until(`!${q(".markerForm")}`);

    // A write that fails keeps the name.
    await e("window.fail=true");
    await press(x, y);
    await until(naming);
    await write("Kept");
    await key("Enter");
    await until(`!!${q(".markerForm [role=alert]")}`);
    assert.equal(await e(`${q('[data-id="marker-name"]')}.value`), "Kept");
  }

  // While a deck plays M takes its position, also in a room.
  await size(1366, 768);
  for (const query of ["playing", "playing&room"]) {
    await open(query);
    if (query.includes("room"))
      await e(
        `joinRoom();snap.room.group.decks[0]={id:id(0),title:titles[0],artist:"",key:"4A",frames:48000*300,cue:0,drop:0,cue_source:"dj-1",focus:0,waiting:false,incomplete:false,failed:false,waiting_on:[],prepared:1,pages:1,available:[],sources:[]};snap.view.board.decks[0].playing=true;snap.token++;dispatchEvent(new Event("desk-changed"))`,
      );
    await delay(300);
    const pos = await e("snap.view.board.decks[0].pos");
    await key("m");
    await until(naming);
    await shot("new-marker-live");
    await write("Hands up");
    await key("Enter");
    await until("requests.length===1");
    const { now } = (await last()).puts[0];
    assert.equal(now.name, "Hands up");
    assert.ok(now.at >= pos - beat, "near the playhead");
    assert.equal(
      await e(`${q('[data-id="find-playhead"]')}.ariaPressed`),
      "true",
      "the view follows the deck again",
    );
  }
  // Leaving with a grid that was not saved sends nothing and changes nothing.
  await open();
  await click('[data-id="editor-grid"]');
  const grid = () => e(`${q('input[name="grid"]')}.value`);
  const before = await grid();
  await click('[data-id="grid-later"]');
  assert.notEqual(await grid(), before);
  await click('[data-id="editor-markers"]');
  assert.ok(await e(`!!${q('[data-id="saveEdit"]')}`), "the draft shows");
  await click('[data-id="editor-back"]');
  await until(`!${q(".editorWorkspace")}`);
  assert.equal(await e('calls.includes("edit")'), false);
  await click('[data-id="edit0"]');
  await until(`!!${q(".editorDetail canvas")}`);
  await click('[data-id="editor-grid"]');
  assert.equal(await grid(), before);

  // A track from the library opens in the same page, at its details.
  await navigate("library=1");
  const cell =
    '[...document.querySelectorAll(".trackCell")].find((n) => n.textContent.includes("Glass Harbour"))';
  await until(`!!${cell}`);
  await e(
    `${cell}.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:300,clientY:400}))`,
  );
  const item =
    '[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Edit track"))';
  await until(`!!${item}`);
  await e(`${item}.click()`);
  await until(`!!${q('[data-id="editor-info"][aria-pressed=true]')}`);
  await click('[data-id="editor-markers"]');
  const wide = await box(wave);
  await press(wide.x + wide.w * 0.7, wide.y + wide.h / 2);
  await until(naming);
  await write("From the library");
  await key("Enter");
  await until('requests.at(-1)?.puts?.[0].now.name==="From the library"');

  assert.deepEqual(
    desk.edge.logs.filter((l) => /Uncaught|Maximum update/.test(l)),
    [],
  );
  console.log("Naming, moving and undoing a marker on the waveform passed");
} finally {
  await desk.dispose();
}
process.exit(0);
