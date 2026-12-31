// Run after npm run build. All rows and IPC are synthetic.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, call, e, shot, until, install, dispose } =
  await openDesk("hidden");
const source =
  mock +
  `
{
  const [list, empty] = catalog.playlists;
  list.ids=[id(0),id(1),id(0),id(2),id(3)];
  list.rows=list.ids.map((_,i)=>"key"+i);
  empty.ids=[];
  catalog.playlists.push({key:"mine-queue",name:"Play queue",folder:[],ids:[id(0),id(1),id(3)]});
  snap.view.board.cross=0;
  snap.view.board.decks[0].fader=0;
  snap.view.board.decks[2].playing=true;
  snap.room.online=true;
  window.ops=[];
  const bridge=window.__TAURI_INTERNALS__, run=bridge.invoke;
  bridge.invoke=async(cmd,a)=>{
    if(cmd==="waveform")return new ArrayBuffer(6000);
    if(a?.req?.cmd==="playlist"){
      ops.push(a.req);
      if(a.req.action==="insert")empty.ids.push(...a.req.ids);
      return null;
    }
    return run(cmd,a);
  };
}`;
const q = (sel) => "document.querySelector(" + JSON.stringify(sel) + ")";
const pane = '[data-pane="0"] ';
const header = (key) => pane + '[data-source="' + key + '"]';
const rows = (i, id) =>
  '[data-pane="' + i + '"] .song[data-track="' + String(id).repeat(64) + '"]';
const n = (sel) =>
  e("document.querySelectorAll(" + JSON.stringify(sel) + ").length");
const frame = () =>
  e("new Promise(done=>requestAnimationFrame(()=>setTimeout(done)))");
const click = async (sel) => {
  await until("!!" + q(sel));
  await e(q(sel) + ".click()");
  await frame();
};
const menu = async (sel) => {
  await until("!!" + q(sel));
  await e(
    q(sel) +
      ".dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:270,clientY:420}))",
  );
};
const key = async (name, code, num, modifiers = 0) => {
  for (const type of ["rawKeyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: name,
      code,
      windowsVirtualKeyCode: num,
      modifiers,
    });
  await frame();
};
async function open() {
  await navigate("library=12&playing&decks=4");
  await until("!!" + q(header("mine-1")));
  await delay(220);
}
const add = pane + '[data-id="add-playing"]';
const hide = '[data-id="hide-tracks"]',
  unhide = '[data-id="unhide-tracks"]';
async function hideFirst() {
  await menu(rows(0, 1));
  await click(hide);
  await until("!!" + q(header("hidden")) + "&&!" + q(rows(0, 1)));
}
try {
  await install(source);
  await open();
  assert.equal(await n(header("hidden")), 0);
  await click(header("recommended"));
  assert.equal(await n(add), 0);
  await click(header("mine-2"));
  await until(q(add) + "?.disabled===false");
  await click(add);
  await until("ops.length>0");
  const added = await e("ops[0]");
  assert.deepEqual(added.ids, ["2".repeat(64), "3".repeat(64)]);
  assert.equal(added.action, "insert");
  assert.equal(added.key, "mine-2");
  assert.equal(added.anchor, undefined);
  await click(header("mine-1"));
  // This one has them all. The button says so and stays clickable.
  await until(q(add) + "?.dataset.done==='true'");
  assert.equal(await e(q(add) + ".disabled"), false);
  await click(add);
  await until(q(".toast") + "?.textContent.startsWith('Already in ')");
  assert.equal(await e("ops.length"), 1);
  await shot("playing-tracks-in-playlist");
  assert.equal(await n(rows(0, 1)), 2);
  assert.equal(await n(rows(1, 1)), 1);
  await hideFirst();
  assert.equal(await n(rows(1, 1)), 0);
  assert.equal(await n(pane + ".song"), 3);
  assert.equal(await e(q(rows(0, 2)) + ".dataset.position"), "2");
  assert.equal(await e("snap.view.board.decks[0].playing"), true);
  await key("z", "KeyZ", 90, 2);
  await until("!!" + q(rows(0, 1)));
  assert.equal(await n(rows(0, 1)), 2);
  await hideFirst();
  await shot("filtered-playlist");
  await menu(rows(0, 2));
  await click('[data-id="remove-from-list"]');
  await until("ops.length===2");
  assert.deepEqual(await e("ops[1].rows"), [[1, "2".repeat(64)]]);
  await click(header("mine-queue"));
  assert.ok(
    (await e(q(pane + '[data-id="load-queue-0"]') + ".dataset.hint")).includes(
      "Late Signal",
    ),
  );
  await click(header("recommended"));
  assert.equal(await n(rows(0, 1)), 0);
  await key("k", "KeyK", 75, 2);
  await until("document.activeElement?.dataset.id==='quick-find'");
  await call("Input.insertText", { text: "Orchard Wire" });
  await delay(250);
  assert.equal(
    await e(
      "document.querySelector('.quickFind').textContent.includes('Orchard Wire')",
    ),
    false,
  );
  await key("Escape", "Escape", 27);
  if (await n("dialog[open]")) await key("Escape", "Escape", 27);
  await until("!document.querySelector('dialog[open]')");
  await open();
  await click(header("mine-1"));
  assert.equal(await n(rows(0, 1)), 0);
  assert.ok(
    await e(
      q(header("hidden")) +
        ".closest('.sourcesWindow > .sourceItem:last-child')!==null",
    ),
  );
  await click(header("hidden"));
  await until("!!" + q(rows(0, 1)));
  assert.equal(await n(pane + ".song"), 1);
  assert.equal(await n(add), 0);
  await menu(rows(0, 1));
  await until("!!" + q(unhide));
  await shot("restore-track");
  await click(unhide);
  await until("!" + q(rows(0, 1)));
  await click(header("mine-1"));
  assert.equal(await n(header("hidden")), 0);
  assert.equal(await n(rows(0, 1)), 2);
  assert.equal(await n(rows(1, 1)), 1);
  console.log(
    "Master additions, duplicates, queue position, two panes, undo, search, reload and restore passed.",
  );
} finally {
  await dispose();
}
