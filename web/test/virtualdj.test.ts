import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { run } from "../src/decode-worker.ts";
import { selected, project, type Snapshot } from "../src/virtualdj-data.ts";
import { PracticeDesk } from "../src/practice-wasm.ts";

const module = new WebAssembly.Module(
  readFileSync(new URL("../public/listener.wasm", import.meta.url)),
);
const pick = (path: string, text: string) => {
  const file = new File([text], path.split("/").at(-1)!);
  Object.defineProperty(file, "webkitRelativePath", {
    value: "VirtualDJ/" + path,
  });
  return file;
};
const path = "C:\\example\\A Test.wav";
const song = (location = path) =>
  '<Song FilePath="' +
  location +
  '" FileSize="128044"><Tags Author="Test artist" Title="Test title" User1="ignored"/><Infos SongLength="8" UserColor="4294901760"/><Scan Bpm="0.5" Phase="0.125"/><Poi Type="cue" Name="Start" Num="1"/><Poi Type="cue" Name="Drop" Pos="1.125" Num="8" Color="4294901760"/><Poi Type="loop" Pos="2" Size="4" Slot="3"/><Poi Type="action" Action="never execute"/></Song>';
const db = (body = song()) =>
  pick(
    "database.xml",
    '<VirtualDJ_Database Version="8.5">' + body + "</VirtualDJ_Database>",
  );
const list = (path: string, body: string) =>
  pick(path, "<VirtualFolder>" + body + "</VirtualFolder>");
async function read(files: File[]) {
  const done = await run(module, { kind: "virtualdj", files: selected(files) });
  assert.ok(done.ok, done.ok ? "" : done.error);
  return done.info as Snapshot;
}

test("a picked VirtualDJ folder becomes read-only lists with colors, dates and original order", async () => {
  const files = [
    db(),
    pick("settings.xml", "unrelated credentials"),
    pick("Backups/database.xml", "unrelated backup"),
    pick("MyLists/OnlineMusic/Hidden.vdjfolder", "not local"),
    pick("MyLists/order", "Zed.xml\nCue.subfolders"),
    pick("MyLists/Live.xml", "<FilterFolder/>"),
    list("MyLists/Zed.xml", '<song path="' + path + '" size="128044"/>'),
    list("Folders/Zed.vdjfolder", ""),
    list(
      "MyLists/Cue.subfolders/Repeated.xml",
      '<song idx="1" path="' +
        path +
        '" size="128044"/><song idx="0" path="C:/offline/missing.wav" title="Unavailable"/><song idx="2" path="' +
        path +
        '"/>',
    ),
    pick(
      "History/2024-01-02.m3u",
      "#EXTM3U\n#EXTVDJ:<filesize>128044</filesize>\nD:/moved/A Test.wav\n" +
        path,
    ),
    pick("Playlists/old.m3u", path),
  ];
  assert.equal(selected(files).length, 7);
  const saved = await read(files);
  assert.equal(saved.smart, 1);
  const text = JSON.stringify(saved);
  for (const secret of [
    "example",
    "User1",
    "never execute",
    "credentials",
    "backup",
    "C:",
    "D:",
    "ignored",
  ])
    assert(!text.includes(secret));
  const {
    source: { link },
    summary,
  } = project(saved, [["local", "a test.WAV", 128044]]);
  assert.equal(summary.records, 2);
  assert.equal(summary.missing, 1);
  const row = link.items.local;
  assert.equal(row.fields.Name, "Test title");
  assert.equal(row.fields.AverageBpm, "120");
  assert.equal(row.fields.Colour, "0xFF0000");
  assert.equal(row.cues[0].at, 0);
  assert.equal(row.cues[1].slot, 7);
  assert.deepEqual(row.cues[1].art, { ink: "#ff0000", icon: "mark" });
  assert.equal(row.cues[2].end, 192000);
  const [history, first, repeat] = link.lists;
  assert.equal(history.name, "2024-01-02");
  assert.deepEqual(history.folder, ["VirtualDJ history"]);
  assert.deepEqual(history.ids, ["local", "local"]);
  assert.equal(first.name, "Zed");
  assert.deepEqual(repeat.folder, ["Cue"]);
  assert.deepEqual(repeat.ids.slice(1), ["local", "local"]);
  assert.equal(link.items[repeat.ids[0]].fields.Name, "Unavailable");
  assert.equal(link.lists.length, 3);
});
test("an absent, ambiguous or off-size file never inherits timing from another edition", async () => {
  const saved = await read([db()]);
  assert.equal(project(saved, []).rows.length, 0);
  assert.equal(project(saved, [["other", "A Test.wav", 123]]).rows.length, 0);
  assert.equal(
    project(saved, [
      ["first", "A Test.wav", 128044],
      ["second", "A Test.wav", 128044],
    ]).rows.length,
    0,
  );
  assert.equal(
    project(saved, [
      ["first", "A Test.wav", 128044],
      ["first", "A Test.wav", 128044],
    ]).rows.length,
    1,
  );
  const repeated = await read([db(song() + song("D:/copy/A Test.wav"))]);
  assert.equal(
    project(repeated, [["local", "A Test.wav", 128044]]).rows.length,
    0,
  );
  const remote = await read([db(song("https://example.invalid/A Test.wav"))]);
  assert.equal(
    project(remote, [["local", "A Test.wav", 128044]]).rows.length,
    0,
  );
  assert.throws(() => selected([pick("settings.xml", "")]), /database.xml/);
  await assert.rejects(
    read([pick("database.xml", "<VirtualDJ_Database><Song>")]),
    /Incomplete VirtualDJ/,
  );
});

const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const text = (b: Uint8Array) => new TextDecoder().decode(b);
function openDesk() {
  const desk = new PracticeDesk(
    module,
    crypto.getRandomValues(new Uint8Array(32)),
  );
  const none = new Uint8Array();
  assert.ok(desk.open(none, none, none, json([])).ok);
  const ask = (o: object) => {
    const r = desk.request(json(o));
    assert.ok(r.ok, text(r.data));
    return JSON.parse(text(r.data));
  };
  const files = () => ask({ cmd: "virtualdj", action: "files" });
  const link = (rows: unknown[]) => {
    ask({ cmd: "virtualdj", action: "stage", first: true, rows });
    ask({ cmd: "virtualdj", action: "apply" });
  };
  return { desk, ask, files, link };
}

test("a tempo tag alone neither invents a grid nor replaces a known grid", async () => {
  const saved = await read([db(song().replace(' Phase="0.125"', ""))]);
  const { ask, files, link } = openDesk();
  const id = "1".repeat(64);
  const row = {
    id,
    path: "local/A Test.wav",
    title: "Local title",
    artist: "Local",
    key: "Cm",
    tagged: false,
    has_grid: false,
    marks: { bpm: 126, grid: 0, cue: 0, drop: 0 },
    meta: { Size: "128044", TotalTime: "8" },
  };
  const live = () => ask({ cmd: "row", id });
  ask({ cmd: "add_rows", rows: [row] });
  link(project(saved, files()).rows);
  assert.equal(live().marks.bpm, 120);
  assert(!live().has_grid);
  assert(live().tagged);
  link([]);
  assert.equal(live().marks.bpm, 126);
  assert(!live().tagged);
  const known = openDesk();
  known.ask({
    cmd: "add_rows",
    rows: [
      {
        ...row,
        tagged: true,
        has_grid: true,
        marks: { ...row.marks, grid: 100 },
      },
    ],
  });
  known.link(project(saved, known.files()).rows);
  const gridded = known.ask({ cmd: "row", id });
  assert.equal(gridded.marks.bpm, 126);
  assert.equal(gridded.marks.grid, 100);
});

test("negative grid origins wrap by bars and incompatible databases raise an error", async () => {
  const saved = await read([
    db(song().replace('Phase="0.125"', 'Phase="-0.125"')),
  ]);
  assert.equal(
    project(saved, [["local", "A Test.wav", 128044]]).rows[0].grid,
    90000,
  );
  await assert.rejects(
    read([pick("database.xml", '<VirtualDJ_Database Version="7"/>')]),
    /VirtualDJ 8/,
  );
});

test("the live WASM desk loads imported grid and pads, keeps edits and removes the projection without changing local tags", async () => {
  const saved = await read([db()]);
  const { desk, ask, files, link } = openDesk();
  const study = await run(module, { kind: "study", n: 0 });
  assert.ok(study.ok);
  const id = (study.info.row as { id: string }).id;
  const row = {
    id,
    path: "local/A Test.wav",
    title: "Local title",
    artist: "Local",
    key: "Cm",
    tagged: true,
    has_grid: true,
    marks: { bpm: 126, grid: 96, cue: 96, drop: 96 },
    meta: { Size: "128044", TotalTime: "8" },
  };
  ask({ cmd: "add_rows", desktop: true, rows: [row] });
  assert.deepEqual(files(), []);
  ask({ cmd: "add_rows", rows: [row] });
  const view = project(saved, files());
  assert.equal(view.rows.length, 1);
  link(view.rows);
  const live = () => ask({ cmd: "row", id });
  assert.equal(live().title, "Test title");
  assert.deepEqual(live().marks, { bpm: 120, grid: 6000, cue: 0, drop: 54000 });
  assert.throws(() => link([{ ...view.rows[0], size: 1 }]), /Music changed/);
  assert.equal(live().title, "Test title");
  const copy = desk.saved();
  assert.equal(copy?.kind, 3);
  assert.equal(JSON.parse(text(copy!.data)).entries[0].title, "Local title");
  ask({
    cmd: "control",
    change: { op: "select", side: 0, value: 0, id, rev: 0 },
  });
  desk.render(128);
  assert.deepEqual(ask({ cmd: "wanted" }), [id]);
  const data = study.data!;
  assert.ok(desk.clipBegin(data.length / 2));
  for (let at = 0; at < data.length; at += 1 << 19) {
    assert.ok(desk.clipFill(data.subarray(at, at + (1 << 19))));
    desk.render(128);
  }
  assert.ok(
    desk.clipEnd(
      json(id).slice(1, -1),
      study.wave!,
      json(study.info.analysis ?? null),
    ).ok,
  );
  desk.render(128);
  const deck = () => ask({ cmd: "snapshot" }).view.board.decks[0];
  const rev = deck().rev;
  ask({ cmd: "cues", action: "go", key: "vdj-hot-8", id, rev, side: 0 });
  desk.render(128);
  assert.equal(deck().pos, 54000);
  ask({
    cmd: "edit",
    id,
    rev,
    side: 0,
    marks: { ...deck().marks, bpm: 126, grid: 1234 },
  });
  link(view.rows);
  assert.equal(live().marks.grid, 1234);
  link([]);
  assert.equal(live().marks.grid, 1234);
  assert.equal(live().title, "Local title");
  assert.throws(
    () =>
      ask({ cmd: "cues", action: "go", key: "vdj-hot-8", id, rev, side: 0 }),
    /cue|marker/i,
  );
});
