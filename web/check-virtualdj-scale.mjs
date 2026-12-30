// Run separately from unit tests. Exercises the optimized worker and the same
// identity checks used when a DJ grants access to matching music later.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { run } from "./src/decode-worker.ts";
import { selected, project } from "./src/virtualdj-data.ts";

const total = Number(process.argv[2] ?? 25000);
assert(Number.isInteger(total) && total >= 10 && total <= 100000);
const wasm = new WebAssembly.Module(
  readFileSync(new URL("./public/listener.wasm", import.meta.url)),
);
const path = (i) => "F:/Audio/" + Math.floor(i / 100) + "/Test-" + i + ".wav";
const rows = Array.from(
  { length: total },
  (_, i) =>
    '<Song FilePath="' +
    path(i) +
    '" FileSize="' +
    (i + 120000) +
    '">' +
    '<Tags Author="Artist &amp; Co" Title="Test ' +
    i +
    '"/><Infos SongLength="30"/>' +
    '<Scan Bpm="0.5" Phase="0.125"/><Poi Type="cue" Pos="1.125" Num="1"/></Song>',
);
const db = new File(
  ['<VirtualDJ_Database Version="8.5">', ...rows, "</VirtualDJ_Database>"],
  "database.xml",
);
const lists = [];
for (let i = 0; i < total; i += 100) {
  const last = Math.min(total, i + 100);
  const refs = Array.from({ length: last - i }, (_, j) => path(last - 1 - j));
  refs.push(refs[0]);
  lists.push(new File([refs.join("\r\n")], "Set " + i + ".m3u"));
}
const start = performance.now();
const parsed = await run(wasm, {
  kind: "virtualdj",
  files: selected([db, ...lists]),
});
assert(parsed.ok, parsed.error);
const mid = performance.now();
const local = Array.from({ length: total }, (_, i) => [
  "track" + i,
  "test-" + i + ".WAV",
  120000 + i,
]);
const partial = project(parsed.info, [
  ...local.slice(1),
  ["other", "test-1.wav", 120001],
]);
assert.equal(partial.summary.missing, 2);
const finish = project(parsed.info, local);
assert.equal(finish.summary.missing, 0);
assert.equal(finish.summary.records, total);
assert.equal(finish.rows.length, total);
assert.equal(finish.summary.lists, lists.length);
for (const list of finish.source.link.lists) {
  const first = Number(list.ids[0].slice(5));
  assert(Number.isInteger(first));
  assert.deepEqual(
    list.ids,
    Array.from(
      { length: list.ids.length },
      (_, j) => "track" + (first - (j % (list.ids.length - 1))),
    ),
  );
}
for (const entry of finish.rows) {
  assert.equal(entry.bpm, 120);
  assert.equal(entry.grid, 6000);
  assert.equal(entry.cues.length, 1);
  assert.equal(entry.artist, "Artist & Co");
  assert.equal(entry.title, "Test " + entry.id.slice(5));
}
console.log({
  tracks: total,
  lists: lists.length,
  databaseBytes: db.size,
  parseMs: Math.round(mid - start),
  twoMatchesMs: Math.round(performance.now() - mid),
  peakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
});
