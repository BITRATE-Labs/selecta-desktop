import test from "node:test";
import assert from "node:assert/strict";
import { recordingCopies } from "../src/recording-copies.ts";
const row = (id, rate, ext = "mp3") => ({
  id,
  path: id + "." + ext,
  title: "Stay (Extended Mix)",
  artist: "A",
  meta: { ISRC: "US-ABC-26-00123", TotalTime: "280", BitRate: rate },
});
test("prefer lossless and then bitrate, preserve alternate files", () => {
  const a = row("a", "128"),
    b = row("b", "320000"),
    c = row("c", "", "flac");
  assert.deepEqual(recordingCopies([a, b]).rows, [b]);
  const result = recordingCopies([a, b, c]);
  assert.deepEqual(result.rows, [c]);
  assert.deepEqual(result.others, [a, b]);
});
test("keep edits, unverified matches, private and unavailable files distinct", () => {
  const a = row("a", "128"),
    b = row("b", "320");
  for (const patch of [
    { title: "Stay (Radio Edit)" },
    { meta: {} },
    { privateTrack: true },
    { unavailable: "Offline" },
    { meta: { ...b.meta, TotalTime: "279" } },
    { beatport: { state: "separate", id: "1" } },
  ]) {
    assert.equal(recordingCopies([a, { ...b, ...patch }]).rows.length, 2);
  }
});

test("one local Windows file can appear in several DJ collections without an ISRC", () => {
  const a = {
    ...row("traktor:track:1", ""),
    path: "D:/Tracks/Stay.wav",
    meta: {},
    nativeRow: "traktor:track:1",
  };
  const b = {
    ...a,
    id: "itunes:track:9",
    nativeRow: "itunes:track:9",
    path: "d:\\Tracks\\Stay.wav",
    title: "Stay",
  };
  const copies = recordingCopies([a, b]);
  assert.deepEqual(copies.rows, [a]);
  assert.deepEqual(copies.others, [b]);
  assert.deepEqual(copies.groups.get(a.id), [a, b]);
  assert.equal(copies.groups.get(a.id), copies.groups.get(b.id));
  for (const patch of [
    { privateList: true },
    { privateTrack: true },
    { unavailable: "Offline" },
    { path: "D:/Other/Stay.wav" },
  ]) {
    assert.equal(recordingCopies([a, { ...b, ...patch }]).rows.length, 2);
  }
});

test("discovery uses audio comparisons even across filenames and encodings", () => {
  const a = { ...row("a", "192"), meta: {}, title: "Untitled" };
  const b = { ...row("b", "", "flac"), meta: {}, title: "Track 01" };
  const c = { ...row("c", "256"), meta: {}, title: "Another file" };
  const privateRow = { ...row("p", ""), privateTrack: true };
  const links = [
    ["a", "b"],
    ["c", "a"],
    ["c", "p"],
  ];
  const result = recordingCopies([a, b, c, privateRow], links);
  assert.deepEqual(result.rows, [b, privateRow]);
  assert.deepEqual(result.others, [a, c]);
  assert.deepEqual(
    recordingCopies(
      [a, c, privateRow],
      [
        ["a", "p"],
        ["p", "c"],
      ],
    ).rows,
    [a, c, privateRow],
  );
});

test("a playable copy wins over missing store references, including split mix and filename tags", () => {
  const store = {
    ...row("bp:1", ""),
    path: "",
    unavailable: "No local file",
    beatport: { id: "1", state: "missing" },
    title: "Signal",
    artist: "Group",
    meta: { Mix: "Original Mix", TotalTime: "221" },
  };
  const another = {
    ...store,
    id: "rb:2",
    beatport: { id: "2", state: "missing" },
  };
  const local = {
    ...row("track", "320"),
    artist: "GROUP",
    title: "Group - Signal (Original Mix)",
    meta: { TotalTime: "221" },
  };
  const file = { ...local, artist: "", id: "file", path: "file.wav" };
  const vip = { ...local, id: "vip", path: "vip.flac", title: "Signal VIP" };
  const edit = {
    ...store,
    id: "rb:3",
    meta: { ...store.meta, Mix: "Radio Edit" },
  };
  const result = recordingCopies([store, vip, another, local, file, edit]);
  assert.deepEqual(result.rows, [file, vip, edit]);
  assert.deepEqual(result.others, [store, another, local]);
  assert.equal(result.copies.get(file.id), 4);
  assert.equal(result.groups.get(store.id)[0], file);
  assert.deepEqual(recordingCopies([store, another]).rows, [store]);
  assert.deepEqual(
    recordingCopies([store, { ...store, id: "rb:4", meta: {} }]).rows.length,
    2,
  );
});

test("weak metadata does not conflate two local recordings or a separately tagged mix", () => {
  const a = { ...row("a", ""), meta: { TotalTime: "180" } };
  const b = { ...row("b", ""), meta: { TotalTime: "180" } };
  assert.deepEqual(recordingCopies([a, b]).rows, [a, b]);
  assert.equal(recordingCopies([a, b], [["a", "b"]]).groups.get("a").length, 2);
  const native = { ...b, nativeRow: "rb:7", title: "A - Stay (Extended Mix)" };
  assert.deepEqual(recordingCopies([a, native]).rows, [a]);
  const privateCopy = { ...native, privateList: true };
  assert.equal(recordingCopies([a, privateCopy]).groups.size, 0);
  assert.deepEqual(
    recordingCopies([a, { ...native, meta: { ...native.meta, Mix: "Live" } }])
      .rows.length,
    2,
  );
});

test("weak, contradictory or explicitly disconnected matches stay separate", () => {
  const a = row("a", "128");
  const b = row("b", "320");
  for (const patch of [
    { meta: { ...b.meta, ISRC: "US-ABC-26-00456" } },
    { meta: { ...b.meta, TotalTime: "0" } },
    { meta: { ...b.meta, Mix: "Club Mix" } },
    { remote: true },
    { beatport: { id: "1", state: "review" }, unavailable: "Check this copy" },
  ])
    assert.equal(recordingCopies([a, { ...b, ...patch }]).rows.length, 2);
});
