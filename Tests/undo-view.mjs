// Removing rows from an own playlist, and Undo in its message. Headless Edge,
// fake backend. Run `npx vite build` first. Where rows return in a list that
// changed is tested in room/src/playlists.rs.
// Usage: node Tests/undo-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, installDesk, waitForDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("undo", process.argv[2]);
const server = await suite.serve();
let edge;
// Row 3 of Practice has no file and is hidden. Row 6 is a copy of row 1.
const source = `${mock}
{const {invoke}=window.__TAURI_INTERNALS__;window.asked=[];let list;
 window.changePractice=()=>{list.ids=list.ids.slice(1);snap.generation++};
 window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  const q=a?.req;
  if(q?.cmd==="playlist"){asked.push(q);
   if(q.action==="remove_rows")list.ids=list.ids.filter((_,i)=>!q.rows.some(([at])=>at===i));
   if(q.action==="restore")list.ids=q.before;
   snap.generation++;return null;}
  const r=await invoke(cmd,a);
  if(q?.cmd!=="library")return r;
  if(!list){list=r.catalog.playlists[0];list.name="Practice";list.ids=list.ids.slice(0,8);
   list.ids[2]="unavailable-0";list.ids[5]=list.ids[0];}
  return {...structuredClone(r),generation:snap.generation};}}`;
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await installDesk(call, source);
  const until = waitForDesk(edge, { picture: "undo-timeout" });
  const mouse = async (selector, modifiers = 0, button = "left") => {
    const [x, y] = await e(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x+Math.min(r.width/2,60),r.y+r.height/2]})()`,
    );
    const at = { x, y, modifiers };
    await call("Input.dispatchMouseEvent", { ...at, type: "mouseMoved" });
    if (button)
      for (const type of ["mousePressed", "mouseReleased"])
        await call("Input.dispatchMouseEvent", {
          ...at,
          type,
          button,
          clickCount: 1,
        });
    await delay(150);
  };
  const press = async (key, code, modifiers = 0, text) => {
    for (const type of ["keyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type,
        key,
        code: key.length === 1 ? "Key" + key.toUpperCase() : key,
        windowsVirtualKeyCode: code,
        modifiers,
        ...(type === "keyDown" && text ? { text } : {}),
      });
    await delay(150);
  };
  const pane = '[data-pane="0"] ';
  const ctrl = 2;
  const row = (n) => `${pane}.song[data-position="${n}"]`;
  const tracks = `[...document.querySelectorAll('${pane}.song')].map(r=>r.dataset.position+r.dataset.track).join()`;
  const count = (n) =>
    until(`document.querySelectorAll('${pane}.song').length===${n}`);
  const text = `document.querySelector(".undoToast [role=status]")?.innerText`;
  const gone = `!document.querySelector(".undoToast")`;
  const button = "[data-id=undo]";
  const notice = (words) =>
    e(
      `window.dispatchEvent(new CustomEvent("notice",{detail:${JSON.stringify(words)}}))`,
    );
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?empty&linked`,
  });
  await until(`!!document.querySelector('${pane}[data-source="mine-1"]')`);
  await e(`document.querySelector('${pane}[data-source="mine-1"]').click()`);
  await count(7);
  const before = await e(tracks);

  async function checkPlaylistShortcuts() {
    const selected = () =>
      e(`document.querySelectorAll('${pane}.song.selected').length`);
    const edits = await e("asked.length");
    await mouse(row(1));
    assert.equal(await selected(), 1);
    for (const key of ["a", "Delete"])
      await e(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown",
        {key:"${key}",ctrlKey:${key === "a"},bubbles:true,cancelable:true}))`);
    await delay(120);
    assert.equal(await selected(), 1, "synthetic Select all");
    await press("Delete", 46, 8);
    assert.equal(await e("asked.length"), edits, "synthetic or shifted Delete");

    // The window handles the shortcut first. Keep the browser away from
    // the system clipboard even if that handler stops recognizing a key.
    const shortcut = async (key, code) => {
      await e(
        'document.addEventListener("keydown",e=>e.preventDefault(),{capture:true,once:true})',
      );
      await press(key, code, ctrl);
    };
    await shortcut("a", 65);
    assert.equal(await selected(), 7);
    const ids = await e(
      `[...document.querySelectorAll('${pane}.song')].map(r=>r.dataset.track)`,
    );
    await shortcut("c", 67);
    await mouse(row(2));
    await shortcut("v", 86);
    await until("!!document.querySelector('[data-id=add-duplicates]')");
    await press("Delete", 46);
    assert.equal(
      await e("asked.length"),
      edits,
      "Delete behind duplicate dialog",
    );
    await e("document.querySelector('[data-id=add-duplicates]').click()");
    await until(`asked.length===${edits + 1}`);
    const insert = await e("asked.at(-1)");
    assert.equal(insert.action, "insert");
    assert.deepEqual(insert.ids, ids, "copied visible occurrences in order");
    assert.equal(insert.allow_duplicates, true);
  }
  await checkPlaylistShortcuts();

  async function removeSelected() {
    await press("Delete", 46);
    await until('document.activeElement.dataset.id==="cancel-remove-rows"');
    await mouse("[data-id=confirm-remove-rows]");
  }

  // Delete takes three rows, one of them a copy. The hidden row keeps its place.
  await mouse(row(1));
  await mouse(row(4), ctrl);
  await mouse(row(6), ctrl);
  const edits = await e("asked.length");
  await press("Delete", 46);
  await until('document.activeElement.dataset.id==="cancel-remove-rows"');
  assert.match(
    await e('document.querySelector("dialog[open] p").textContent'),
    /3 tracks.*Practice/,
  );
  await shot("confirm-remove");
  await press("Delete", 46);
  await until('document.activeElement.dataset.id==="cancel-remove-rows"');
  await press("Escape", 27);
  await until('!document.querySelector("dialog[open]")');
  assert.ok(
    await e('!!document.activeElement.closest(".shelf.current")'),
    "Escape returns the keyboard to the playlist",
  );
  await press("Delete", 46);
  await until('document.activeElement.dataset.id==="cancel-remove-rows"');
  await mouse("[data-id=cancel-remove-rows]");
  assert.equal(
    await e("asked.length"),
    edits,
    "cancel must not edit the playlist",
  );
  assert.equal(await e(tracks), before);
  await removeSelected();
  await until(`${text}==="Removed 3 tracks from Practice"`);
  await count(4);
  assert.deepEqual(
    await e("asked.at(-1).rows.map(([at])=>at)"),
    [0, 3, 5],
    "rows count the hidden one",
  );
  // The row that takes the first one's place has the focus.
  const focused = `[document.activeElement.dataset.position,document.activeElement.className].join(" ").trim()`;
  assert.equal(await e(focused), "1 song selected");
  // A later message leaves Undo alone and does not cover it.
  await notice("Added to Warm up");
  await delay(100);
  await shot("undo");
  assert.ok(
    await e(
      `document.querySelector(".toast:not(.undoToast)").getBoundingClientRect().bottom<=document.querySelector(".undoToast").getBoundingClientRect().top`,
    ),
    "the messages overlap",
  );
  await e(
    `addEventListener("focusin",(e)=>window.stolen||=e.target.dataset.id==="undo")`,
  );
  await mouse(button);
  await until(gone);
  await until(`${tracks}===${JSON.stringify(before)}`);
  assert.deepEqual(await e("asked.at(-1).rows"), [0, 3, 5]);
  assert.equal(await e("asked.at(-1).before.length"), 8);
  assert.ok(!(await e("window.stolen")), "the click took focus");

  // The menu, for one row. The message stays under the mouse, and 5 seconds
  // after it by the page's own clock. Then the removal stays.
  let asked = await e("asked.length");
  await mouse(row(2), 0, "right");
  await e(`document.querySelector("[data-id=remove-from-list]").click()`);
  await until(`${text}==="Removed 1 track from Practice"`);
  await count(6);
  await mouse(button, 0, "");
  await delay(5400);
  assert.equal(await e(gone), false, "gone under the mouse");
  await e(
    `window.left=performance.now();new MutationObserver(()=>{if(${gone})window.went??=performance.now()}).observe(document.body,{childList:true,subtree:true})`,
  );
  await mouse(row(4), 0, "");
  await until(gone);
  assert.ok((await e("went-left")) >= 5000, "gone too soon");
  await mouse(row(4));
  await press("z", 90, ctrl);
  assert.equal(await e("asked.length"), ++asked, "undone after the message");

  // Ctrl+Z belongs to a text field first. In the list it is Undo, once.
  await removeSelected();
  await until(`${text}==="Removed 1 track from Practice"`);
  await count(5);
  asked++;
  await mouse(button, 0, "");
  await e(`document.querySelector('${pane}.search input').focus()`);
  await press("z", 90, ctrl);
  assert.equal(await e("asked.length"), asked, "taken from the text field");
  await call("Input.insertText", { text: "Track" });
  await e("document.activeElement.blur()");
  await press("z", 90, ctrl);
  await count(6);
  assert.equal(
    await e(`document.querySelector('${pane}.search input').value`),
    "Track",
    "typing undone too",
  );
  await press("z", 90, ctrl);
  assert.equal(await e("asked.length"), ++asked);

  // Tab goes from the list to the button, focus holds the message, and Enter
  // gives the focus back.
  await mouse(row(4));
  await removeSelected();
  await count(5);
  await mouse(row(1));
  await e("void(window.kept=document.activeElement)");
  await press("Tab", 9);
  assert.equal(await e("document.activeElement.dataset.id"), "undo");
  await delay(5400);
  assert.equal(await e(gone), false, "gone while focused");
  await press("Enter", 13, 0, "\r");
  await count(6);
  assert.ok(await e(`document.activeElement===kept&&${gone}`));

  // Every deletion needs its own confirmation, including the last row.
  await mouse(row(7));
  await removeSelected();
  await count(5);
  assert.equal(await e(focused), "6 song selected", "after the last row");
  await removeSelected();
  await count(4);
  assert.equal(await e(focused), "5 song selected", "after another Delete");
  await press("z", 90, ctrl);
  await count(5);

  // A tap holds the message like the mouse, and a tap elsewhere lets it go.
  await mouse(row(4));
  await removeSelected();
  await count(4);
  await call("Emulation.setTouchEmulationEnabled", { enabled: true });
  const tap = async (selector) => {
    const [x, y] = await e(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x+20,r.y+r.height/2]})()`,
    );
    for (const [type, touchPoints] of [
      ["touchStart", [{ x, y }]],
      ["touchEnd", []],
    ])
      await call("Input.dispatchTouchEvent", { type, touchPoints });
  };
  await tap(".undoToast");
  await delay(5400);
  assert.equal(await e(gone), false, "gone after a tap");
  await tap(row(1));
  await until(gone);
  await call("Emulation.setTouchEmulationEnabled", { enabled: false });
  // A refresh while the question is open must not remove the next track.
  const prior = await e("asked.length");
  await mouse(row(1));
  await press("Delete", 46);
  await until('document.activeElement.dataset.id==="cancel-remove-rows"');
  await e("changePractice()");
  await until('!document.querySelector("[data-id=confirm-remove-rows]")');
  assert.equal(
    await e("asked.length"),
    prior,
    "edited after a playlist change",
  );
  assert.deepEqual(edge.logs, []);
  console.log("Undo: rows, messages, time, focus and keys");
} finally {
  await suite.removeWithRetries(edge, server);
}
