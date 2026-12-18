// Large, generated metadata only. The packaged tool is the entire system
// under test. Neither a real collection nor a running desktop is needed.
import { buildRoot } from "../Scripts/release-path.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import assert from "node:assert/strict";

const name = process.argv[2];
assert(name && /^[a-zA-Z0-9_-]+$/.test(name));
const root = path.resolve("work", name);
const out = path.resolve(buildRoot);
const length = process.argv.includes("--collection") ? 23047 : 4096;
const unpacked = process.argv.slice(3).find((s) => !s.startsWith("--"));
if (unpacked) assert(/^[A-Za-z0-9_-]+$/.test(unpacked));
const source = unpacked
  ? path.resolve("work", unpacked, "Selecta")
  : path.resolve(buildRoot, "Selecta");
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const read = (file) =>
  JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const json = (v) => JSON.stringify(v);
const tool = path.join(root, "SelectaTool.exe");
const data = path.join(root, "Data");
const book = path.join(data, "collection.json");
const crate = path.join(root, "Crate", "crate.json");
fs.mkdirSync(root);
fs.mkdirSync(data);
fs.mkdirSync(path.dirname(crate));
fs.copyFileSync(path.join(source, "SelectaTool.exe"), tool);
fs.copyFileSync(path.join(source, "Crate", "crate.json"), crate);
const tool_sha256 = sha(fs.readFileSync(tool));
assert.equal(
  tool_sha256,
  sha(fs.readFileSync(path.join(out, "Selecta", "SelectaTool.exe"))),
);
const template = read(crate)[0];
const entries = Array.from({ length }, (_, i) => ({
  ...template,
  path: "Generated/" + i + ".wav",
  id: sha("Selecta generated metadata " + i),
  title: "Reflection " + String(Math.floor(i / 2)).padStart(4, "0"),
  artist: i % 2 === 0 ? "Lumière" : "朝露",
}));
const ids = entries.map((t) => t.id);
const nameOfTake = "take-1700000000000-synthetic";
const collection = {
  entries,
  links: [],
  catalog: { playlists: [] },
  favorites: { [nameOfTake]: 1024 },
  moments: {
    [nameOfTake]: [
      { at: 1024, favorite: true, note: "Keep only this return." },
    ],
  },
};
fs.writeFileSync(book, json(collection), { flag: "wx" });
const state = () => sha(fs.readFileSync(book));
const elapsed = [];
function call(args, value) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const child = execFile(
      tool,
      args,
      {
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        timeout: 120000,
      },
      (error, stdout, stderr) => {
        try {
          const ms = Math.round(performance.now() - start);
          elapsed.push(ms);
          if (error && error.code !== 1) throw error;
          const answer = JSON.parse(error ? stderr : stdout);
          assert.equal(answer.ok, !error);
          assert(!stdout.includes("Generated/"), "Track paths must stay local");
          resolve(answer);
        } catch (e) {
          reject(e);
        }
      },
    );
    child.stdin.on("error", reject);
    child.stdin.end(value ? json(value) : "");
  });
}
const preview = (edit) => call(["playlist", "json"], edit);
const apply = (token, edit) =>
  call(["playlist", "--apply", token, "json"], edit);
const before = state();
const match = await call(["tracks", "Reflection 2047"]);
// Search also accepts an edit ID fragment. A numeric title can match
// other edits by hash. The exact-title pair must still be distinguishable.
const numberHits = entries.filter(
  (t) => t.id.includes("2047") || t.title.endsWith("2047"),
);
assert.deepEqual(
  match.tracks.map((t) => t.id).sort(),
  numberHits.map((t) => t.id).sort(),
);
const both = match.tracks.filter((t) => t.title === "Reflection 2047");
assert.deepEqual(both.map((t) => t.id).sort(), ids.slice(4094, 4096).sort());
const exact = await call(["tracks", ids.at(-1)]);
assert.deepEqual(
  exact.tracks.map((t) => t.id),
  [ids.at(-1)],
);
const create = { action: "create", name: "Dernier passage / 朝露", ids };
const proposed = await preview(create);
assert.equal(proposed.applied, false);
assert.deepEqual(proposed.after.ids, ids);
assert.equal(state(), before);
const saved = await apply(proposed.preview, create);
assert.equal(saved.applied, true);
assert.deepEqual(saved.after, proposed.after);
const key = saved.after.key;
const afterCreate = state();
const edits = [
  { action: "replace", key, ids: ids.toReversed() },
  { action: "replace", key, ids: [...ids.slice(1), ids[0]] },
];
const alternatives = await Promise.all(edits.map(preview));
for (const [i, a] of alternatives.entries()) {
  assert(a.ok && !a.applied);
  assert.deepEqual(a.before.ids, ids);
  assert.deepEqual(a.after.ids, edits[i].ids);
}
assert.equal(state(), afterCreate);
const results = await Promise.all(
  edits.map((edit, i) => apply(alternatives[i].preview, edit)),
);
assert.equal(results.filter((r) => r.ok && r.applied).length, 1);
const winner = results.findIndex((r) => r.ok);
const other = 1 - winner;
assert.match(
  JSON.stringify(results[other]),
  /library is in use|playlist changed/i,
);
const updated = state();
assert.notEqual(updated, afterCreate);
const stale = await apply(alternatives[other].preview, edits[other]);
assert(!stale.ok);
assert.match(JSON.stringify(stale), /playlist changed/i);
const invalid = await preview({
  ...edits[other],
  ids: [...ids, sha("absent")],
});
assert(!invalid.ok);
assert.equal(state(), updated);
const lists = (await call(["playlists"])).native;
assert.equal(lists.length, 1);
assert.equal(lists[0].name, create.name);
assert.deepEqual(lists[0].ids, edits[winner].ids);
const after = read(book);
after.catalog.playlists = [];
assert.deepEqual(after, collection);
assert(!fs.readdirSync(data).some((s) => s.endsWith(".tmp")));
const report = {
  tool_sha256,
  generated_metadata_only: true,
  edits: ids.length,
  distinct_titles: new Set(entries.map((t) => t.title)).size,
  playlists: lists.length,
  candidates: match.tracks.length,
  exact_title: both.length,
  by_id: exact.tracks.length,
  order_verified: true,
  preview_bytes: Buffer.byteLength(json(create)),
  successful_concurrent_writes: results.filter((r) => r.ok).length,
  delayed_retry_rejected: true,
  note_and_favorite_unchanged: true,
  invalid_edit_rejected: true,
  calls: elapsed.length,
  elapsed_ms: elapsed,
};
fs.writeFileSync(
  path.join(root, "large-playlist.json"),
  JSON.stringify(report, null, 2),
);
console.log("PASS", report);
