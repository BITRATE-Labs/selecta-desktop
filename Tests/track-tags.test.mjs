import assert from "node:assert/strict";
import test from "node:test";
import {
  withTrackTags,
  tagTargets,
  tagOption,
  validParents,
  groupTags,
  tagChanges,
  withoutTag,
  addDrumAndBass,
  tagState,
} from "../src/track-tags.ts";
import { matchesGenre } from "../src/mix-marks.ts";
const definitions = [
  { id: "bass", name: "DnB", color: "#52afff" },
  { id: "a", name: "Jungle", color: "#ff9966", parent: "bass" },
  { id: "b", name: "Liquid", color: "#437fea", parent: "bass" },
  { id: "c", name: "Late", color: "#14ffff", parent: "a" },
  { id: "other", name: "Set closer", color: "#8090dd" },
];
const tags = {
  revision: 8,
  definitions,
  assigned: { one: ["c", "b"], two: ["other", "b"] },
};
const songs = [
  { id: "one", title: "Test", path: "a.wav", meta: { Genre: "Ambient" } },
  { id: "two", title: "Test", path: "b.wav" },
  {
    id: "three",
    title: "Test",
    path: "c.wav",
    meta: { Genre: "Drum & Bass; Breaks" },
  },
  { id: "four", title: "Test", path: "d.wav", meta: { Genre: "Jungle" } },
];
function library(labels = tags) {
  return { songs, catalog: { track_tags: labels } };
}
test("genres remain intact, tags may overlap and parent matches include descendants", () => {
  const lib = withTrackTags(library());
  const [one, two, three, four] = lib.songs;
  assert.equal(one.meta.Genre, "Ambient");
  assert.ok(matchesGenre(one, "ambient"));
  assert.ok(matchesGenre(one, tagOption("bass")));
  assert.ok(matchesGenre(one, tagOption("a")));
  assert.ok(matchesGenre(one, tagOption("b")));
  assert.ok(!matchesGenre(two, tagOption("a")));
  assert.ok(matchesGenre(two, tagOption("bass")));
  assert.ok(matchesGenre(three, tagOption("bass")));
  assert.ok(!matchesGenre(three, tagOption("b")));
  assert.ok(matchesGenre(four, tagOption("bass")));
  assert.ok(matchesGenre(four, tagOption("a")));
  assert.equal(four.tags, undefined);
  assert.equal(songs[0].tags, undefined);
  assert.deepEqual(
    one.tags.map((tag) => tag.name),
    ["Late", "Liquid"],
  );
  assert.deepEqual(
    groupTags(definitions).find(({ tag }) => tag.id === "c").path,
    "DnB / Jungle / Late",
  );
});
test("personal tags stay with the exact file through a linked library resolution", () => {
  const row = JSON.stringify(["row", "a.wav"]);
  const lib = library({ ...tags, assigned: { [row]: ["c"], one: ["other"] } });
  lib.catalog.native_ids = { row: { id: "one" } };
  const [one, two] = withTrackTags(lib).songs;
  assert.deepEqual(one.tags.map((tag) => tag.id).sort(), ["c", "other"]);
  assert.deepEqual(tagTargets([one, one], lib), [
    { key: "one", aliases: [row] },
  ]);
  assert.equal(two.tags, undefined);
  lib.catalog.native_ids.row.id = "two";
  assert.equal(withTrackTags(lib).songs[1].tags, undefined);
  assert.deepEqual(tagTargets([{ ...two, remote: true }], lib), []);
});
test("mixed memberships can be selected, cleared or left unchanged", () => {
  const rows = withTrackTags(library()).songs.slice(0, 2);
  assert.equal(tagState(rows, "other"), "mixed");
  assert.equal(tagState(rows, "b"), true);
  assert.equal(tagState(rows, "bass"), false);
  assert.deepEqual(tagChanges(rows, definitions, { other: true, b: false }), {
    add: ["other"],
    remove: ["b"],
  });
  assert.deepEqual(tagChanges(rows, definitions, {}), { add: [], remove: [] });
});
test("parent choices never create a cycle, deletion promotes children, defaults reuse names", () => {
  assert.deepEqual(
    validParents(definitions, "a")
      .map((t) => t.id)
      .sort(),
    ["b", "bass", "other"],
  );
  const next = withoutTag(definitions, "a");
  assert.equal(next.find((t) => t.id === "c").parent, "bass");
  const dnb = addDrumAndBass(definitions);
  assert.equal(dnb.filter((t) => t.name === "DnB").length, 1);
  assert.ok(dnb.some((t) => t.name === "Color DnB" && t.parent === "bass"));
  assert.deepEqual(addDrumAndBass(dnb), dnb);
});
