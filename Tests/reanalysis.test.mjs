import test from "node:test";
import assert from "node:assert/strict";
import {
  canReanalyze,
  canRevealTrack,
  reanalysisStatus,
} from "../src/reanalysis.ts";
import { gridHint } from "../src/room-cues.ts";

const song = {
  id: "a".repeat(64),
  path: "A.wav",
  marks: { bpm: 174, grid: 0 },
  tagged: true,
  has_grid: false,
  meta: { GridAnalysis: "uncertain-v2" },
};
const lib = { demos: [], practice: [] };

test("File Explorer accepts imported and linked files, never a remote or missing copy", () => {
  assert.ok(canRevealTrack(song, lib));
  assert.ok(
    canRevealTrack({ ...song, vaulted: true, privateTrack: true }, lib),
  );
  assert.ok(
    canRevealTrack(
      { ...song, id: "linked", nativeRow: "linked", source: {} },
      lib,
    ),
  );
  for (const change of [
    { id: "ref:beatport:1" },
    { path: "" },
    { unavailable: "missing" },
    { remote: true },
    { away: "elsewhere" },
    { supplier: "remote" },
    { room_row: "row" },
    { vaultEntry: "online" },
    { friendPlay: {} },
  ])
    assert.equal(canRevealTrack({ ...song, ...change }, lib), false);
  for (const source of ["demos", "practice"])
    assert.equal(canRevealTrack(song, { ...lib, [source]: [song.id] }), false);
});

test("only an owned local recording can request reanalysis", () => {
  assert.ok(canReanalyze(song, lib));
  assert.ok(canReanalyze({ ...song, vaulted: true }, lib));
  for (const change of [
    { id: "ref:beatport:1" },
    { nativeRow: "external" },
    { source: { cues: [] } },
    { path: "" },
    { remote: true },
    { away: "elsewhere" },
    { supplier: "" },
    { room_row: "r1" },
    { unavailable: "missing" },
    { vaultEntry: "online" },
  ])
    assert.equal(canReanalyze({ ...song, ...change }, lib), false);
  for (const source of ["demos", "practice"])
    assert.equal(canReanalyze(song, { ...lib, [source]: [song.id] }), false);
});

test("a tempo tag cannot mask a missing beatgrid or an uncertain result", () => {
  const status = (row) => reanalysisStatus(row, false, false, false);
  for (const GridAnalysis of ["uncertain", "uncertain-v2", "uncertain-v3"]) {
    const tagged = { ...song, meta: { GridAnalysis } };
    assert.match(status(tagged), /Tempo only.*uncertain.*Grid & cues/);
    assert.equal(status(tagged), gridHint(tagged, false));
    assert.match(
      status({ ...tagged, tagged: false }),
      /uncertain.*Grid & cues/,
    );
  }
  assert.match(status({ ...song, meta: {} }), /phrase markers need a beatgrid/);
  assert.equal(status({ ...song, has_grid: true }), undefined);
  assert.equal(status({ ...song, onGrid: true }), undefined);
  assert.match(reanalysisStatus(song, true, false, false), /queued/);
  assert.match(reanalysisStatus(song, true, false, true), /paused/);
  assert.match(reanalysisStatus(song, true, true, false), /Reanalyzing/);
});
