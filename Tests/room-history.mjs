// Room history must be useful without importing a friend's music or opening an audio file.
import { buildRoot } from "../Scripts/release-path.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const [trial, source = buildRoot + "/Selecta"] = process.argv.slice(2);
assert(trial && /^[a-zA-Z0-9_-]+$/.test(trial));
const folder = path.resolve("work", trial);
const from = path.resolve(
  buildRoot + "/Evidence/RoomDouble/friend-first/friend",
);
const read = (f) =>
  JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const report = read(path.join(from, "trial.json"));
const id = report.take;
assert(/^take-[0-9]+-[a-f0-9]+$/.test(id));
fs.mkdirSync(folder);
const crate = path.join(folder, "Crate");
fs.mkdirSync(crate);
const history = path.join(folder, "Data", "Takes", id);
fs.mkdirSync(history, { recursive: true });
const records = [
  "room.json",
  "moves.jsonl",
  "levels.jsonl",
  "display.jsonl",
  "take.json",
];
for (const name of records)
  fs.copyFileSync(path.join(from, name), path.join(history, name));
const labels = read(path.join(history, "room.json"));
const songs = read(path.join(source, "Crate", "crate.json"));
const own = songs.filter((t) => report.local.includes(t.id));
assert.equal(own.length, 2);
const [remote, local] = report.selected;
assert(own.some((t) => t.id === local));
assert(!own.some((t) => t.id === remote));
// Save a different current title. The overlap must identify the historical edit.
const current = own.find((t) => t.id === local);
current.title = "New local title";
fs.writeFileSync(path.join(crate, "crate.json"), JSON.stringify(own));
const tool = path.join(folder, "SelectaTool.exe");
fs.copyFileSync(path.join(source, "SelectaTool.exe"), tool);
function query(args, ok = true) {
  const r = spawnSync(tool, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
  assert.ifError(r.error);
  assert.equal(r.status, ok ? 0 : 1, r.stderr);
  const raw = ok ? r.stdout : r.stderr;
  const obj = JSON.parse(raw);
  assert.equal(obj.ok, ok);
  assert(!/selecta2\/|"path":|[A-Za-z]:\\\\|invite":/i.test(raw));
  return obj;
}
const tracks = query(["tracks"]).tracks;
assert(!tracks.some((t) => t.id === remote));
assert.equal(tracks.find((t) => t.id === local).title, current.title);
const details = query(["overlaps", id]);
assert.equal(details.doubles.length, 2);
assert.deepEqual(details.doubles[0].ids, [remote, local]);
for (const song of labels.tracks) {
  assert.equal(details.edits[song.id]?.title, song.title);
  assert.equal(details.edits[song.id]?.artist, song.artist);
}
const changes = query(["moves", id]);
const position = query(["inspect", id, String(details.doubles[0].start)]);
for (const q of [details, changes, position]) assert.deepEqual(q.room, labels);
const names = Object.fromEntries(labels.people.map((x) => [x.role, x.name]));
const switches = changes.moves.filter((m) => m.control === "low");
assert.equal(switches.length, 2);
assert(switches.every((m) => m.at === details.doubles[0].start && m.quantized));
assert.deepEqual(switches.map((m) => names[m.who]).sort(), ["Friend", "Host"]);
assert.deepEqual(labels.leaders, [[0, "dj-1"]]);
assert.equal(read(path.join(history, "take.json")).actor, "dj-2");
query(["playlist", "create", "Unavailable edit", remote], false);
assert(!fs.existsSync(path.join(folder, "Data", "collection.json")));
for (const name of records)
  assert.equal(
    hash(fs.readFileSync(path.join(from, name))),
    hash(fs.readFileSync(path.join(history, name))),
  );
const summary = {
  tool_sha256: hash(fs.readFileSync(tool)),
  without_audio: true,
  local_count: tracks.length,
  remote_imported: false,
  recorded_edits: details.edits,
  doubles: details.doubles.length,
  names,
  leaders: labels.leaders,
  simultaneous_bass_moves: switches.map((m) => [m.at, m.who, m.deck, m.value]),
  unavailable_playlist_refused: true,
};
fs.writeFileSync(
  path.join(folder, "history.json"),
  JSON.stringify(summary, null, 2),
);
console.log("PASS room titles and DJ assignments from replay alone");
