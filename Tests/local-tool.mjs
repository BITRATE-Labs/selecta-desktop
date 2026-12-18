// Exercise only the packaged CLI and generated copies. No audio files are needed.
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";
const [tag, unpacked, layout, screen] = process.argv.slice(2);
assert(
  [tag, unpacked, layout, screen].every(
    (v) => typeof v === "string" && /^[a-zA-Z0-9_-]+$/.test(v),
  ),
);
const work = path.resolve("work");
const original = path.join(work, unpacked, "Selecta");
const root = path.join(work, tag);
fs.mkdirSync(root);
const read = (file) =>
  JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const hash = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const write = (f, v) =>
  fs.writeFileSync(path.join(root, f + ".json"), JSON.stringify(v, null, 2));
const app = path.join(root, "Selecta");
fs.mkdirSync(app);
const tool = path.join(app, "SelectaTool.exe");
const data = path.join(app, "Data");
const book = path.join(data, "collection.json");
const sources = path.join(work, layout);
const copy = (dir, target, items) => {
  fs.mkdirSync(target, { recursive: true });
  for (const file of items)
    fs.copyFileSync(path.join(dir, file), path.join(target, file));
};
const parts = ["take.json", "levels.jsonl", "moves.jsonl", "display.jsonl"];
copy(original, app, ["SelectaTool.exe"]);
copy(path.join(original, "Crate"), path.join(app, "Crate"), ["crate.json"]);
copy(path.join(original, "Example"), path.join(app, "Example"), parts);
let calls = 0;
function request(args, fail = false, input) {
  const result = spawnSync(tool, args, {
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    input,
    timeout: 60000,
  });
  assert.ifError(result.error);
  assert.equal(
    result.status,
    fail ? 1 : 0,
    JSON.stringify([args, result.stderr]),
  );
  calls++;
  const report = JSON.parse(fail ? result.stderr : result.stdout);
  assert.equal(report.ok, !fail);
  if (!fail) {
    assert.equal(report.schema, 1);
    assert.equal(report.frames_per_second, 48000);
    assert(
      !/([A-Za-z]:\\\\|[\\/]Users[\\/]|"path":|"Location":)/.test(
        result.stdout,
      ),
      "private path returned",
    );
  }
  return report;
}
const run = (...args) => request(args);
const reject = (...args) => request(args, true);
const playlist = (...args) => run("playlist", ...args);
const state = () => (fs.existsSync(book) ? hash(book) : null);
function apply(...args) {
  const before = state();
  const preview = playlist(...args);
  assert(!preview.applied);
  assert.equal(state(), before, "Preview changed collection");
  const result = playlist("--apply", preview.preview, ...args);
  assert(result.applied);
  assert.deepEqual(preview.after, result.after);
  assert.deepEqual(preview.before, result.before);
  return result;
}
const crate = read(path.join(app, "Crate", "crate.json"));
const ids = crate.map((t) => t.id);
assert.equal(run("history").takes[0].take, "example");
const example = run("overlaps", "example");
assert.deepEqual(
  example.doubles.map((d) => [d.start, d.end]),
  [
    [2118621, 2648276],
    [2913103, 3177931],
  ],
);
assert.deepEqual(
  example.doubles.map((d) => d.decks),
  [
    [1, 2],
    [1, 2],
  ],
);
assert.equal(
  example.doubles.reduce((n, d) => n + d.end - d.start, 0),
  794483,
);
for (const [i, d] of example.doubles.entries()) {
  assert.deepEqual(d.ids, ids.slice(0, 2));
  assert(d.channel_peaks.every((v) => v > 0) && d.master_peak > 0);
  assert.equal(d.sections.length, 1);
  for (const s of d.sections[0].sources) {
    assert.equal(s.from.bar, i === 0 ? 33 : 45);
    assert.equal(s.from.beat, 1);
    assert(Math.abs(s.from.beats_from_drop - (i === 0 ? 0 : 48)) < 0.0001);
  }
}
write("overlaps", example);
const moves = run("moves", "example").moves;
const bass = moves.filter((m) => m.at === 2118621 && m.control === "low");
assert.deepEqual(
  bass.map((m) => [m.deck, m.who, m.value]),
  [
    [1, "host", 0],
    [2, "friend", 1],
  ],
);
const heard = run("inspect", "example", "2118621").inspection;
assert.equal(heard.sound.decks[0].low, 0);
assert.equal(heard.sound.decks[1].fader, 1);
const privateCue = run("inspect", "example", "1500000").inspection.row.levels;
assert.equal(privateCue.b, 0);
assert(privateCue.a > 0 && privateCue.phones > 0);
reject("inspect", "example", "3177931");
reject("overlaps", "..");
reject("play", "1");
assert.equal(run("tracks", "orchard").tracks[0].id, ids[0]);
assert.equal(run("playlists").native.length, 0);
const empty = playlist("create", "First", ids[0]);
assert(!fs.existsSync(data), "A read created profile data");
reject("playlist", "--apply", empty.preview, "create", "Different", ids[0]);
assert(!fs.existsSync(book));
const created = apply("create", "First", ids[0]);
const key = created.key;
const stale = playlist("delete", key);
apply("add", key, ids[1]);
assert.deepEqual(apply("add", key, ids[1]).after.ids, ids.slice(0, 2));
const before = state();
reject("playlist", "--apply", stale.preview, "delete", key);
reject("playlist", "move", key, "0", "1");
reject("playlist", "replace", key, "f".repeat(64));
assert.equal(state(), before);
assert.deepEqual(apply("move", key, "2", "1").after.ids, [ids[1], ids[0]]);
assert.deepEqual(apply("remove", key, ids[1]).after.ids, [ids[0]]);
assert.deepEqual(apply("replace", key, ...ids).after.ids, ids);
assert.equal(apply("rename", key, "First cut").after.name, "First cut");
const clone = apply("copy", key, "Second cut").after;
assert.deepEqual(clone.ids, ids);
assert.equal(apply("delete", clone.key).after, null);
const input = JSON.stringify({
  action: "replace",
  key,
  ids: [ids[2], ids[1], ids[2]],
});
const prepared = request(["playlist", "json"], false, input);
assert.deepEqual(
  request(["playlist", "--apply", prepared.preview, "json"], false, input).after
    .ids,
  [ids[2], ids[1], ids[2]],
);
assert.equal(run("playlists").native.length, 1);

// Edit a disposable copy of the synthetic XML-linked collection.
fs.copyFileSync(path.join(sources, "collection", "collection.json"), book);
const old = read(book);
const linked = run("playlists").linked_read_only;
assert.equal(linked.length, 2);
const linkedBefore = state();
reject("playlist", "rename", linked[0].key, "Attempt");
reject("playlist", "delete", linked[0].key);
assert.equal(state(), linkedBefore);
const local = apply("copy", linked[0].key, "Local snapshot").after;
assert.deepEqual(
  local.ids,
  linked[0].ids.filter((x) => /^[0-9a-f]{64}$/.test(x)),
);
const updated = read(book);
assert.equal(updated.catalog.playlists.pop().key, local.key);
assert.deepEqual(updated, old, "Playlist write changed unrelated data");
fs.copyFileSync(
  path.join(sources, "collection", "plays.log"),
  path.join(data, "plays.log"),
);
const trackResults = run("tracks");
assert(
  trackResults.tracks.some(
    (t) => t.linked_plays === 51 && t.local_plays === 1 && t.dj_plays === 52,
  ),
);
const testProfile = path.join(sources, "four");
fs.copyFileSync(path.join(testProfile, "collection.json"), book);
const own = read(path.join(testProfile, "restore.json"));
const take = own.original;
copy(
  path.join(testProfile, "Takes", take),
  path.join(data, "Takes", take),
  parts,
);
const list = run("history").takes.find((t) => t.take === take);
assert.deepEqual(
  list.review.moments.map((m) => m.at),
  own.moments,
);
assert(list.review.moments.every((m) => m.favorite && m.note));
assert.deepEqual(run("overlaps", take).review, list.review);
const session = path.join(work, screen);
const resumed = read(path.join(session, "resume.json"));
const record = resumed.saved.find((t) => t.favorite !== null);
assert(record && !record.info.wav);
copy(
  path.join(session, "Takes", record.name),
  path.join(data, "Takes", record.name),
  parts,
);
const delayed = run(
  "inspect",
  record.name,
  String(resumed.first.at),
).inspection;
assert.equal(delayed.sound.decks[1].fader, 1);
assert.equal(delayed.displayed.board.decks[1].fader, 0);
assert.equal(run("overlaps", record.name).doubles.length, 2);
assert.equal(hash(tool), hash(path.join(original, "SelectaTool.exe")));
const evidence = {
  calls,
  tool_sha256: hash(tool),
  noMedia: true,
  first: example.doubles[0].start,
  second: example.doubles[1].start,
  bass,
  privateCue,
  sections: example.doubles.map((d) =>
    d.sections[0].sources.map((s) => s.from),
  ),
  noteHistory: list.review,
  delayed: {
    rendered: delayed.sound.decks[1].fader,
    displayed: delayed.displayed.board.decks[1].fader,
  },
  rejectedStaleAndLinked: true,
  linkedCopy: local.ids,
  playlists:
    "create, add, move, remove, replace, rename, copy, delete, JSON stdin",
  passed: true,
};
write("checks", evidence);
console.log(
  "PASS",
  calls,
  "packaged CLI commands, exact doubles and annotations, native and read-only linked lists",
);
