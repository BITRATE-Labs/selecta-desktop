import test from "node:test";
import assert from "node:assert/strict";
import {
  computerOrigin,
  computerSong,
  isComputer,
  timeLeft,
  withLocal,
} from "../src/computer-rows.ts";

const file = "ab".repeat(32);
const row = (key, rest) => ({
  key,
  title: "Tide",
  artist: "Lake",
  musical_key: "8A",
  ...rest,
});

test("a row names its computer and never passes for a local track", () => {
  const song = computerSong("00ff", row("rb:12", { bpm: 174, seconds: 300 }));
  assert.equal(song.id, "pc:00ff:rb:12");
  assert.deepEqual(computerOrigin(song.id), { computer: "00ff", key: "rb:12" });
  assert.equal(song.remote, true);
  assert.equal(song.path, "");
  assert.equal(song.marks.bpm, 174);
  assert.equal(song.meta.TotalTime, "300");
  for (const id of [file, "rb:12", "room:x", "pc:00ff"])
    assert.equal(computerOrigin(id), undefined);
  assert.equal(isComputer("rb:12"), false);
});

test("a row without a file keeps the reason", () => {
  const cloud = computerSong("1", row("ref:x", { unavailable: "Streaming" }));
  assert.equal(cloud.unavailable, "Streaming");
  assert.equal(cloud.tagged, false);
  assert.equal(computerSong("1", row("a")).unavailable, undefined);
});

test("the local copy stands in for the same file", () => {
  const marks = { bpm: 174, grid: 512, cue: 0, drop: 0 };
  const mine = { manual: false, cues: [], hidden: [] };
  const own = { id: file, title: "Mine", has_grid: true, marks, mine };
  const show = (listed, song, connected) => {
    const remote = computerSong("1", listed);
    const map = new Map(song ? [[file, song]] : []);
    return withLocal([listed], [remote], map, connected)[0] === song;
  };
  const exact = row(file, { id: file, bpm: 174 });
  const linked = row("rb:1", { id: file });
  assert.equal(show(exact, own, true), true);
  // The file behind a linked row may have changed there. Ask while possible.
  assert.equal(show(linked, own, true), false);
  assert.equal(show(linked, own, false), true);
  assert.equal(show(row("rb:1"), own, false), false);
  // A bare or missing file here still goes to the other computer.
  const bare = { id: file, marks: { ...marks, grid: 0 } };
  assert.equal(show(exact, bare, true), false);
  assert.equal(show(exact, bare, false), true);
  // A grid without cues does too, also when only the grid was edited here.
  assert.equal(show(exact, { ...own, mine: undefined }, true), false);
  const pinned = { ...mine, manual: true, pinned: ["grid"] };
  assert.equal(show(exact, { ...own, mine: pinned }, true), false);
  const cued = { ...pinned, cues: [{ at: 1 }] };
  assert.equal(show(exact, { ...own, mine: cued }, true), true);
  const synced = {
    ...mine,
    cues: [{ key: "mine-1", at: 2 }],
    hidden: ["gone"],
  };
  const notes = { when: { "mine-1": {}, gone: {} } };
  assert.equal(show(exact, { ...own, mine: synced, notes }, true), false);
  assert.equal(
    show(
      exact,
      { ...own, mine: synced, notes, source: { cues: [{ key: "local" }] } },
      true,
    ),
    true,
  );
  assert.equal(
    show(exact, { ...own, ...bare, mine, has_grid: false }, true),
    false,
  );
  assert.equal(show(exact, { ...own, unavailable: "Gone" }, true), false);
  assert.equal(show(exact, undefined, false), false);
  // One marked private here shows its mark, so a room still asks for it.
  for (const mark of ["privateTrack", "privateList"]) {
    assert.equal(show(linked, { ...own, [mark]: true }, true), true);
    assert.equal(show(exact, { ...bare, [mark]: true }, true), true);
  }
});

test("time left reads in minutes", () => {
  assert.equal(timeLeft(65), "1:05");
});
