// The window decides what to save, the desk what it means. Both read
// marker-move-cases.json: engine/src/phrases.rs resolves the same edits.
// Refresh `saved` and `undone` with SELECTA_WRITE=1, then the engine's rows.
import assert from "node:assert/strict";
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { trackOverrides } from "../src/anatomy-edits.ts";
import { sections } from "../src/anatomy.ts";
import { applyEdit, markerChange, placeDrop } from "../src/assistant/audio.ts";

const path = new URL("./marker-move-cases.json", import.meta.url);
const cases = JSON.parse(readFileSync(path, "utf8"));
const hz = 48000;
const beat = 24000;
function open(c) {
  const primary = c.primary ?? c.before.find((p) => p.kind === "drop")?.at;
  const song = {
    id: "track",
    phrases: c.before,
    primary_drop: primary,
    ...(c.edits && { mine: { phrases: c.edits, primary_drop: primary } }),
  };
  const deck = {
    id: "track",
    length: c.length,
    marks: { bpm: c.bpm, grid: c.grid, cue: 0, drop: c.drop },
  };
  const draft = {
    edits: trackOverrides(song, c.drop, beat),
    primary: c.edits ? primary : c.drop || null,
    anchor: null,
  };
  return { song, deck, draft };
}
const plan = (rows, length) =>
  sections(rows, length, beat).map((s) => [
    s.name,
    s.start / beat,
    s.lines.filter((l) => !l.half).length,
  ]);
if (process.env.SELECTA_WRITE) {
  for (const c of cases) {
    const file = open(c);
    c.undone = file.draft.edits;
    c.saved = applyEdit(file.draft, placeDrop(file, c.ask)).edits;
  }
  writeFileSync(path, JSON.stringify(cases, null, 1) + "\n");
}

for (const c of cases)
  test("the edit for " + c.name + " is the one the engine checked", () => {
    const file = open(c);
    const edit = placeDrop(file, c.ask);
    const saved = applyEdit(file.draft, edit);
    assert.deepEqual(saved.edits, c.saved);
    assert.deepEqual(file.draft.edits, c.undone);
    assert.equal(saved.primary, edit.next.at);
    assert.ok(c.after.some((p) => p.at === edit.next.at && p.kind === "drop"));
  });

test("the drop starts where it was moved, and the line before it joins the build", () => {
  const by = (name) => cases.find((c) => c.name === name);
  const later = by("a detected drop, 32 beats later");
  assert.deepEqual(plan(later.before, later.length), [
    ["Intro", 0, 1],
    ["Build", 64, 2],
    ["Drop", 160, 11],
    ["Outro", 832, 2],
  ]);
  assert.deepEqual(plan(later.after, later.length), [
    ["Intro", 0, 1],
    // Its last phrase was cut short at 32 beats. Now it runs all 64.
    ["Build", 64, 2],
    ["Drop", 192, 10],
    ["Outro", 832, 2],
  ]);
  assert.ok(
    later.after.some((p) => p.at === 160 * beat && p.kind === "phrase"),
  );
  const earlier = by("a detected drop, 32 beats earlier");
  assert.deepEqual(plan(earlier.after, earlier.length).slice(1, 3), [
    ["Build", 64, 1],
    ["Drop", 128, 11],
  ]);
  // Every way of asking for the same move ends in the same markers.
  for (const name of [
    "a chosen drop that was also detected, 32 beats later",
    "8 bars later says the same",
    "the earlier of two drops still starts the section",
  ])
    assert.deepEqual(
      plan(by(name).after, later.length),
      plan(later.after, later.length),
      name,
    );
  const near = by("one beat later leaves no line behind");
  assert.ok(!near.after.some((p) => p.at === 160 * beat));
  const both = by("keep both").after.filter((p) => p.kind === "drop");
  assert.deepEqual(
    both.map((p) => p.at / beat),
    [160, 192],
  );
  const bass = by("an imported drop, 32 beats later").after;
  assert.equal(bass.find((p) => p.kind === "drop").bass_at, 200 * beat);
});

test("other markers move in one edit too, and a section can't jump another", () => {
  const file = open(cases[0]);
  const at = (n) => (n * beat) / hz;
  const rows = file.song.phrases;
  const change = (a) => markerChange(file, a, []);
  // The break lands on nothing and leaves a phrase line in the drop.
  const brk = change({ action: "move", at: at(832), by: 32 });
  assert.equal(brk.next.at, 864 * beat);
  assert.equal(brk.title, "Move break 416.0s → 432.0s");
  assert.equal(brk.reviewed, false);
  const moved = applyEdit(file.draft, brk).edits;
  assert.deepEqual(
    moved.map((e) => [e.original?.at / beat, e.replacement?.kind]),
    [
      [832, "phrase"],
      [NaN, "break"],
    ],
  );
  // A phrase takes the place of nothing and leaves nothing.
  const line = change({ action: "move", at: at(256), by: 1, unit: "bar" });
  assert.deepEqual(applyEdit(file.draft, line).edits, [
    { original: { at: 256 * beat, kind: "phrase" } },
    { replacement: { at: 260 * beat, kind: "phrase", origin: "manual" } },
  ]);
  assert.throws(
    () => change({ action: "move", at: at(832), to: at(96) }),
    /drop at 80s is in between/,
  );
  assert.throws(
    () => placeDrop(file, { at: at(860) }),
    /break at 416s is in between/,
  );
  assert.throws(() => placeDrop(file, { at: at(832) }), /break already starts/);
  assert.throws(() => placeDrop(file, { by: 700 }), /between -512/);
  assert.throws(() => placeDrop(file, { by: 0 }), /other than zero/);
  assert.throws(() => placeDrop(file, { by: 1, at: 4 }), /either/);
  assert.throws(() => placeDrop(file, { at: 4, unit: "bar" }), /distance/);
  assert.throws(() => placeDrop(file, { by: -200 }), /outside/);
  assert.throws(
    () => placeDrop(file, { action: "primary", at: at(192) }),
    /already marked/,
  );
  assert.equal(placeDrop(file, { at: at(160) }).action, "unchanged");
  const gone = change({ action: "remove", at: at(160) });
  assert.deepEqual(applyEdit(file.draft, gone).edits, [
    { original: { at: 160 * beat, kind: "drop" } },
  ]);
  assert.ok(rows.length);
});

test("choosing the second drop as primary changes nothing else", () => {
  const c = cases.find((x) => x.edits);
  const file = open({ ...c, primary: 160 * beat });
  const edit = placeDrop(file, { action: "primary", at: 96 });
  const saved = applyEdit(file.draft, edit);
  assert.equal(saved.primary, 192 * beat);
  assert.deepEqual(saved.edits, c.edits);
});
