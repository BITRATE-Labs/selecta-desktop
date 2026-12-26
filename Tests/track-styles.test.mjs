import test from "node:test";
import assert from "node:assert/strict";
import { suggestStyles } from "../src/track-styles.ts";

const track = (meta) => ({ meta, marks: { bpm: 174 } });

for (const [genre, group, expected] of [
  ["Drum & Bass", "Jump-Up", "Jump Up"],
  ["DRUM AND BASS", "Liquid", "Liquid"],
  ["Drum n Bass", "Dance Floor", "Dancefloor"],
  ["D&B", "NEURO FUNK", "Neurofunk"],
  ["DnB", "jumpup", "Jump Up"],
  ["Liquid Funk", "Dancefloor", "Dancefloor"],
  ["DnB > Liquid", "", "Liquid"],
  ["Dancefloor Drum & Bass", "", "Dancefloor"],
  ["Drum & Bass (Jump Up)", "", "Jump Up"],
  ["Drum & Bass - Neurofunk", "", "Neurofunk"],
]) {
  test(`extract a standalone tag from ${genre} / ${group}`, () => {
    assert.deepEqual(suggestStyles(track({ Genre: genre, Grouping: group })), [
      expected,
    ]);
  });
}
test("merge explicit source tags without rewriting local custom genres", () => {
  const song = track({ Genre: "Halftime; My 4AM tag", Grouping: "Neurofunk" });
  song.source = {
    fields: {
      Genre: "Drum & Bass",
      MyTag: "Dancefloor | neuro-funk",
      Subgenre: "Liquid",
    },
  };
  const before = structuredClone(song);
  const result = suggestStyles(song);
  assert.deepEqual(
    new Set(result),
    new Set(["Neurofunk", "Dancefloor", "Liquid"]),
  );
  assert.deepEqual(song, before);
  song.meta.Genre += "; " + result.join("; ");
  assert.deepEqual(suggestStyles(song), []);
});
test("handles repeated aliases, existing tags and normalized Unicode", () => {
  assert.deepEqual(
    suggestStyles(
      track({
        Genre: "Drum & Bass; jump-up | LIQUID FUNK",
        Tags: "Jump Up, liquid, Neuro‑Funk, neurofunk",
      }),
    ),
    ["Neurofunk"],
  );
});
test("structured comments can carry more than one style", () => {
  for (const Comments of [
    "#jumpup #liquid",
    "Style: Jump Up; Liquid",
    "Subgenre: Jump Up, Liquid",
  ]) {
    assert.deepEqual(suggestStyles(track({ Genre: "DnB", Comments })), [
      "Jump Up",
      "Liquid",
    ]);
  }
});
test("specific styles stand alone without tempo or a parent genre", () => {
  assert.deepEqual(
    suggestStyles({ source: { fields: { Styles: "Liquid Funk, Neurofunk" } } }),
    ["Liquid", "Neurofunk"],
  );
});
test("ambiguous terms require an explicit drum and bass context", () => {
  for (const Genre of ["", "House", "Breaks", "Dubstep", "EDM"]) {
    assert.deepEqual(
      suggestStyles(track({ Genre, Grouping: "Liquid; Dance Floor; Jump Up" })),
      [],
    );
  }
});
test("ignore prose, negation, references to other tracks, and partial words", () => {
  for (const value of [
    "not liquid",
    "-liquid",
    "DnB; -jump-up",
    "no jump up",
    "Not DnB / Liquid",
    "avoid #neurofunk",
    "not liquid or dancefloor",
    "not: liquid, jump up",
    "neurofunk?",
    "liquidation",
    "dancefloor edit",
    "Neurofunk remix",
    "Mix with #liquid",
    "try liquid next",
    "no #liquid #jumpup",
    "https://example.com/neurofunk",
  ]) {
    for (const key of ["Comments", "Grouping"])
      assert.deepEqual(
        suggestStyles(track({ Genre: "DnB", [key]: value })),
        [],
        value,
      );
  }
});
test("names, file paths, non-style metadata and BPM never imply a style", () => {
  assert.deepEqual(
    suggestStyles({
      ...track({
        Genre: "Drum & Bass",
        Album: "Liquid Funk",
        Label: "Neurofunk",
      }),
      title: "Jump Up",
      artist: "Neurofunk",
      path: "/Liquid Funk/Dancefloor.flac",
    }),
    [],
  );
});
test("missing, incomplete and malformed fields abstain", () => {
  for (const song of [
    {},
    { source: {} },
    { meta: { Genre: null, Grouping: 123, Comments: ["#neurofunk"] } },
  ])
    assert.deepEqual(suggestStyles(song), []);
});
