/* global window, Event, localStorage, structuredClone, process, console */
// Real library rows, deck and settings in an isolated window with a fake desk.
// Run after building the desktop frontend.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openMarkerDesk } from "./marker-desk.mjs";

function fixture() {
  const { invoke } = window.__TAURI_INTERNALS__;
  const { snap } = window;
  snap.room.online = true;
  const defaults = {
    stop_memory: true,
    stop_hot: false,
    stop_loops: true,
    stop_sections: false,
    stop_notes: false,
  };
  Object.assign(snap.deck_settings, defaults);
  const ops = (window.ops = []);
  const wake = (window.wake = () => {
    snap.token++;
    window.dispatchEvent(new Event("desk-changed"));
  });
  const edit = (window.edit = () => {
    snap.generation++;
    wake();
  });
  let cat;
  let createdAt;
  window.libraryReads = { full: 0, delta: 0 };
  function saveNote(q) {
    ops.push(q);
    if (window.refuse) throw "Busy";
    if (q.list)
      cat.playlists.find((l) => l.key === q.list).notes[q.row] = q.text;
    else (cat.notes[q.id] ??= {}).track = q.text;
    edit();
    return null;
  }
  function playlist(q) {
    ops.push(q);
    const list = cat.playlists.find((l) => l.key === q.key);
    switch (q.action) {
      case "create": {
        const key = "mine-new";
        cat.playlists.unshift({
          key,
          name: q.name,
          ids: [],
          rows: [],
          folder: [],
        });
        createdAt = snap.generation;
        edit();
        return { created: key };
      }
      case "remove_rows":
        for (const [index] of q.rows.toSorted(([i], [j]) => j - i)) {
          list.ids.splice(index, 1);
          delete list.notes[list.rows.splice(index, 1)[0]];
        }
        break;
      case "restore":
        list.ids = q.before;
        list.rows = q.keys;
        Object.assign(list.notes, q.notes);
        break;
      case "place": {
        const moved = list.rows.splice(q.from, 1)[0];
        const id = list.ids.splice(q.from, 1)[0];
        const to = list.rows.indexOf(q.anchor.row) + Number(q.anchor.after);
        list.rows.splice(to, 0, moved);
        list.ids.splice(to, 0, id);
        break;
      }
      case "folder_new": {
        const key = "mine-folder";
        cat.folders.push({ key, name: q.name });
        edit();
        return { created: key };
      }
      case "folder_name":
        cat.folders.find((f) => f.key === q.key).name = q.name;
        break;
      case "folder_move":
        list.group = q.group;
        break;
      case "folder_delete":
        cat.folders = cat.folders.filter((f) => f.key !== q.key);
        break;
      case "merge":
        cat.playlists = cat.playlists.filter((l) => l.key !== q.from);
        break;
      default:
        throw "Unexpected playlist action " + q.action;
    }
    edit();
    return null;
  }
  function selectDeck(q, c) {
    ops.push(q);
    const d = snap.view.board.decks[c.side];
    d.id = c.id;
    d.rev++;
    d.length = 48000 * 300;
    wake();
    return null;
  }

  function deckSetting(q) {
    ops.push(q);
    const settings = JSON.parse(localStorage["test.settings"]);
    settings.values[q.setting] = q.on;
    localStorage["test.settings"] = JSON.stringify(settings);
    snap.deck_settings[q.setting] = q.on;
    wake();
    return null;
  }

  async function library(cmd, a, q) {
    if (createdAt != null && createdAt === q.since) {
      window.libraryReads.delta++;
      const { key, name, ids, rows } = cat.playlists[0];
      return {
        generation: snap.generation,
        tracks: [],
        lists: [{ key, name, ids, rows, created: true }],
      };
    }
    const r = await invoke(cmd, a);
    window.libraryReads.full++;
    if (!cat) {
      cat = window.cat = structuredClone(r.catalog);
      const list = cat.playlists[0],
        [one, two] = list.ids;
      list.ids = [one, two, one];
      list.rows = ["0000000000000001", "0000000000000002", "0000000000000003"];
      list.notes = { [list.rows[0]]: "Opening", [list.rows[2]]: "Encore" };
      cat.notes = { [one]: { track: "Play late" } };
      cat.folders = [{ key: "mine-weekend", name: "Weekend" }];
      cat.playlists[1].name = list.name;
      cat.playlists[1].from = "Other computer";
      cat.linked.items[two] = {
        fields: { Comments: "Imported comment" },
        issue: "",
        cues: [],
        tempos: [],
        markers: [],
      };
    }
    return { ...r, generation: snap.generation, catalog: structuredClone(cat) };
  }

  window.__TAURI_INTERNALS__.invoke = async (cmd, a) => {
    const q = a?.req,
      kind = q?.cmd,
      c = q?.change;
    if (kind === "control" && c.op === "select") return selectDeck(q, c);
    if (kind === "deck_setting") return deckSetting(q);
    if (kind === "cues" && q.action === "note") return saveNote(q);
    if (kind === "reveal_track") {
      ops.push(q);
      return null;
    }
    if (kind === "playlist") return playlist(q);
    if (kind === "library") return library(cmd, a, q);
    const r = await invoke(cmd, a);
    return kind === "settings" ? { ...r, defaults } : r;
  };
}

const { discard, server, edge } = await openMarkerDesk(
  "selecta-playlist-",
  process.argv[2],
);
try {
  const { call, evaluate: e, shot } = edge.page;
  const node = (selector) =>
    "document.querySelector(" + JSON.stringify(selector) + ")";
  const byId = (id) => '[data-id="' + id + '"]';
  const wait = async (test) => {
    for (let n = 0; n < 120; n++) {
      if (await e("!!(" + test + ")")) return;
      await delay(50);
    }
    await shot("timeout");
    throw Error("Timed out waiting for " + test);
  };
  const click = async (selector) => {
    await wait(node(selector));
    await e(node(selector) + ".click()");
    await delay(100);
  };
  const input = async (selector, text) => {
    await e(node(selector) + ".focus();" + node(selector) + ".select()");
    await call("Input.insertText", { text });
    await delay(100);
  };
  const key = async (key, code, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type,
        key,
        code: key,
        windowsVirtualKeyCode: code,
        modifiers,
      });
    await delay(100);
  };
  const pane = '[data-pane="0"] ';
  const row = (n) => pane + '.song[data-position="' + n + '"]';
  const track = (n) => row(n) + " .comments .libraryNote";
  const note = (n) => row(n) + " .playlistNote .libraryNote";
  const card = ".libraryNoteCard textarea";
  const deck = ".deck.a .trackInfo .libraryNote";
  const search = pane + ".search input";
  const text = (selector) => e(node(selector) + ".textContent");
  const shows = (selector, what) =>
    wait(node(selector) + "?.textContent===" + JSON.stringify(what));
  const last = () => e("ops.at(-1)");
  const open = async (selector, was) => {
    await click(selector);
    await wait(node(card) + "===document.activeElement");
    assert.equal(await e(node(card) + ".value"), was);
  };
  await call("Page.enable");
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: mock + "\n;(" + fixture.toString() + ")()",
  });
  await call("Page.navigate", {
    url:
      "http://127.0.0.1:" +
      server.address().port +
      "/index.html?empty&library=" +
      (Number(process.argv[3]) || 24),
  });
  await wait(node(pane + '[data-source="mine-1"]'));
  await click(pane + byId("columns"));
  assert.equal(await e("!!" + node(byId("field-playlistNote"))), false);
  await click(byId("field-comments"));
  await click(byId("close-columns"));
  await click(pane + '[data-source="mine-1"]');
  await click(pane + byId("columns"));
  await click(byId("field-playlistNote"));
  await click(byId("close-columns"));
  await shows(note(1), "Opening");
  await shows(note(3), "Encore");
  assert.equal(await text(track(3)), "Play late");
  assert.equal(await text(track(2)), "Imported comment");
  assert.equal(await e(node(track(2)) + ".matches('.inherited')"), true);
  const before = await e("ops.length");
  await open(track(2), "Imported comment");
  await click(byId("note-done"));
  assert.equal(
    await e("ops.length"),
    before,
    "Viewing a comment must not copy it into the library",
  );
  await open(track(2), "Imported comment");
  await input(card, "Buildup");
  await key("Escape", 27);
  assert.equal(await text(track(2)), "Imported comment");
  await click(row(2));
  await e("snap.navigation=[{op:'load',side:0,value:0}];wake()");
  await shows(deck, "Imported comment");
  await open(deck, "Imported comment");
  await input(card, "Buildup");
  await key("Enter", 13, 2);
  await shows(note(2), "Buildup");
  assert.equal((await last()).was, "");
  await open(note(2), "Buildup");
  await key("Escape", 27);
  assert.equal(await e(node(note(2)) + ".matches('.inherited')"), true);
  assert.equal((await last()).id, await e("cat.playlists[0].ids[1]"));
  await click(pane + byId("sort-playlistNote"));
  await input(search, "encore");
  await wait("document.querySelectorAll('" + pane + ".song').length===1");
  assert.equal(
    await e(node(note(3)) + ".hasAttribute('data-agent-secret')"),
    true,
  );
  await open(note(3), "Encore");
  assert.equal(
    await e("!!" + node(card) + ".closest('[data-agent-secret]')"),
    true,
  );
  await input(card, "Finale");
  await e("window.refuse=true");
  await click(byId("note-done"));
  await shows(".libraryNoteCard [role=alert]", "Busy");
  assert.equal(await e(node(card) + ".value"), "Finale");
  await e("window.refuse=false");
  await click(byId("note-done"));
  const written = await last();
  assert.equal(written.list, "mine-1");
  assert.equal(written.row, "0000000000000003");
  assert.equal(written.was, "Encore");
  assert.equal(written.text, "Finale");
  assert.equal(written.id, undefined);
  await input(search, "Play late");
  await shows(note(1), "Opening");
  await shows(note(3), "Finale");
  await input(search, "");
  await click(row(3));
  await e("snap.navigation=[{op:'load',side:0,value:0}];wake()");
  await shows(deck, "Finale");
  assert.ok(
    await e(
      "(() => {const el=" +
        node(deck) +
        "; const text=document.createRange(); text.selectNodeContents(el); return el.offsetWidth <= text.getBoundingClientRect().width + 12})()",
    ),
    "Short notes only occupy the text and button padding",
  );
  assert.ok(
    await e(
      node(deck) +
        ".offsetHeight<=" +
        node(".deck.a .trackInfo .trackArtist") +
        ".offsetHeight+1",
    ),
    "The note must fit on the artist line",
  );
  assert.equal(
    await e(node(deck) + ".hasAttribute('data-agent-secret')"),
    true,
  );
  await open(deck, "Finale");
  await input(card, "Reprise");
  await key("Enter", 13, 2);
  await shows(deck, "Reprise");
  await shows(note(3), "Reprise");
  assert.equal((await last()).row, "0000000000000003");
  await e("cat.playlists[0].rows.reverse();edit()");
  await shows(note(1), "Reprise");
  assert.equal(await text(deck), "Reprise");
  await e("snap.view.board.decks[0].rev++;wake()");
  await shows(deck, "Play late");
  await e("cat.notes[cat.playlists[0].ids[0]].track='';edit()");
  await shows(deck, "Set note");
  assert.equal(await e(node(deck) + ".getAttribute('aria-label')"), "Set note");
  await open(deck, "");
  await input(card, "Play late");
  await key("Enter", 13, 2);
  await shows(deck, "Play late");
  assert.equal((await last()).was, "");
  assert.equal((await last()).id, await e("cat.playlists[0].ids[0]"));
  await shot("notes");
  await input(search, "reprise");
  await wait("document.querySelectorAll('" + pane + ".song').length===1");
  await click(row(1));
  const removedId = await e(node(row(1)) + ".dataset.track");
  await key("Delete", 46);
  await wait(node(byId("confirm-remove-rows")));
  await click(byId("confirm-remove-rows"));
  await wait(node(byId("undo")));
  const removed = await last();
  assert.equal(removed.action, "remove_rows");
  assert.deepEqual(removed.rows, [[0, removedId]]);
  assert.equal(removed.keys[0], written.row);
  await click(byId("undo"));
  await shows(note(1), "Reprise");
  const restored = await last();
  assert.equal(restored.action, "restore");
  assert.deepEqual(restored.keys, removed.keys);
  assert.deepEqual(restored.notes, { [written.row]: "Reprise" });
  await input(search, "");

  // Native drag payloads contain the row address but never note text.
  const drag = async (start, finish) =>
    e(
      "((a,b)=>{const dataTransfer=new DataTransfer();const clientY=b.getBoundingClientRect().top+2;const drag=(el,type)=>el.dispatchEvent(new DragEvent(type,{dataTransfer,clientY,bubbles:true,cancelable:true}));drag(a,'dragstart');drag(b,'dragover');drag(b,'drop');return dataTransfer.types.map(t=>dataTransfer.getData(t))})(" +
        node(start) +
        "," +
        node(finish) +
        ")",
    );
  const payload = await drag(row(1), ".deck.b");
  assert.ok(!payload.some((v) => v.includes("Reprise")));
  await shows(".deck.b .trackInfo .libraryNote", "Reprise");
  await drag(row(1), row(3));
  await wait("ops.at(-1).action==='place'");
  const moved = await last();
  assert.equal(moved.row, written.row);
  assert.equal(moved.anchor.row, "0000000000000001");
  await shows(note(2), "Reprise");
  assert.equal(await text(".deck.b .trackInfo .libraryNote"), "Reprise");

  const list1 = pane + '[data-list="mine-1"]';
  const list2 = pane + '[data-list="mine-2"]';
  const folder = pane + '[data-group="mine-folder"]';
  const menu = async (selector) => {
    await wait(node(selector));
    await e(
      node(selector) +
        ".dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:120,clientY:500}))",
    );
    await delay(120);
  };
  await shows(list2 + " .playlistOrigin", "Other computer");
  await menu(row(2));
  await click(byId("reveal-track"));
  const reveal = await last();
  assert.equal(reveal.cmd, "reveal_track");
  assert.equal(reveal.id, await e("cat.playlists[0].ids[1]"));
  assert.ok(!("path" in reveal));
  await wait("!" + node(byId("reveal-track")));
  await click(pane + byId("add-list"));
  await click(byId("new-folder"));
  await input(byId("folder-name"), "Dance");
  await click(byId("save-list"));
  await shows(folder + " span", "Dance");
  assert.equal((await last()).action, "folder_new");
  assert.equal(await text(pane + "[data-group] span"), "Dance");
  await shows(note(2), "Reprise");
  await drag(list1, folder);
  await wait("ops.at(-1).action==='folder_move'");
  assert.equal((await last()).key, "mine-1");
  assert.equal((await last()).group, "mine-folder");
  await click(folder);
  await wait("!" + node(list1));
  await click(folder);
  await wait(node(list1));
  await menu(folder);
  await click(byId("rename-folder"));
  await input(byId("folder-name"), "Night");
  await click(byId("save-list"));
  await shows(folder + " span", "Night");
  await menu(list1);
  await wait(node(byId("playlist-folder")));
  await e(
    "((s)=>{s.value='';s.dispatchEvent(new Event('change',{bubbles:true}))})(" +
      node(byId("playlist-folder")) +
      ")",
  );
  await wait("cat.playlists[0].group===''");
  await menu(list1);
  await e(
    "((s)=>{s.value='mine-folder';s.dispatchEvent(new Event('change',{bubbles:true}))})(" +
      node(byId("playlist-folder")) +
      ")",
  );
  await wait("cat.playlists[0].group==='mine-folder'");
  await shot("folders");
  await menu(folder);
  await click(byId("delete-folder"));
  await click(byId("save-list"));
  await wait("!" + node(folder));
  await wait(node(list1));
  await menu(list2);
  await click(byId("merge-list"));
  await wait("!" + node(list1));
  const merged = await last();
  assert.equal(merged.action, "merge");
  assert.equal(merged.key, "mine-2");
  assert.equal(merged.from, "mine-1");
  assert.equal(await e("!!" + node(list2 + " .playlistOrigin")), false);

  const reads = await e("libraryReads.full");
  await click(pane + byId("add-list"));
  await click(byId("new-list"));
  await input(byId("playlist-name"), "Fresh list");
  const created = node(pane + '[data-list="mine-new"]');
  await e(`(() => {
    const start = performance.now();
    const observer = new MutationObserver(() => {
      if (!${created}) return;
      observer.disconnect();
      requestAnimationFrame(() => { window.createMs = performance.now() - start });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    ${node(byId("save-list"))}.click();
  })()`);
  await wait("window.createMs !== undefined");
  console.log(
    "New playlist visible in",
    await e("Math.round(createMs)"),
    "ms on the fixture desk",
  );
  assert.deepEqual(await e("libraryReads"), { full: reads, delta: 1 });

  const button = (label) =>
    "[...document.querySelectorAll('button')].find(b=>b.innerText.includes(" +
    JSON.stringify(label) +
    "))";
  await e(button("File") + ".click()");
  await wait(button("Settings…"));
  await e(button("Settings…") + ".click()");
  await click(byId("settings-decks"));
  for (const [name, initial] of Object.entries({
    memory: true,
    hot: false,
    loops: true,
    sections: false,
    notes: false,
  })) {
    const box = byId("stop-" + name);
    const reset = byId("reset-stop_" + name);
    assert.equal(await e(node(box) + ".checked"), initial);
    await click(box);
    await wait(node(box) + ".checked!==" + initial);
    await click(reset);
    await wait(node(box) + ".checked===" + initial);
    await wait("!" + node(reset));
    const command = await last();
    assert.equal(command.setting, "stop_" + name);
    assert.equal(command.on, initial);
  }
  await shot("stops");
  assert.deepEqual(edge.logs, []);
  console.log(
    "Repeated tracks, note editing, search, Undo, deck and playlist drags, folders, Merge and all five Reset controls passed",
  );
} finally {
  await edge.close();
  server.close();
  await discard();
}
