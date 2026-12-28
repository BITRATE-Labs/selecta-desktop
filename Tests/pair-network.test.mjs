import test from "node:test";
import assert from "node:assert/strict";
import { indirectPairs } from "../src/pair-network.ts";
import { recommend } from "../src/mix-marks.ts";
import { recommendPlaylist } from "../src/playlist-recommendations.ts";
import { listeningHistory } from "../src/set-history.ts";

const mark = (...ids) => ids.map((id) => ({ id, at: 0 }));
const song = (id, bpm = 0, energy) => ({
  id,
  title: id,
  artist: "",
  path: "",
  key: "",
  marks: { bpm },
  tagged: !!bpm,
  energy,
});
const names = (result) => result.rows.map((t) => t.id);
const seed = new Set(["a"]);

test("two and three steps from a marked track count less, with no evidence from cycles or a fourth step", () => {
  const groups = [
    mark("a", "b"),
    mark("b", "c"),
    mark("c", "d"),
    mark("d", "e"),
  ];
  const links = indirectPairs(seed, { groups });
  assert.deepEqual([...links.keys()], ["c", "d"]);
  assert.ok(links.get("c").score > links.get("d").score);
  assert.match(links.get("d").reason, /through two/);
  assert.deepEqual(
    indirectPairs(seed, {
      groups: [...groups, ...groups.map((g) => g.slice().reverse())],
    }),
    links,
  );
  const shortcut = indirectPairs(seed, { groups: [...groups, mark("a", "c")] });
  assert.equal(shortcut.has("c"), false);
  assert.match(shortcut.get("d").reason, /in common/);
});

test("a popular intermediary is weaker, two independent partners are stronger", () => {
  const groups = [mark("a", "b"), mark("b", "c")];
  const strength = (extra) =>
    indirectPairs(seed, { groups: [...groups, ...extra] }).get("c").score;
  assert.ok(
    strength([]) >
      strength(Array.from({ length: 90 }, (_, i) => mark("b", "other" + i))),
  );
  assert.ok(strength([]) < strength([mark("a", "x"), mark("x", "c")]));
});

test("the same local history informs both deck and playlist recommendations without promoting unheard marks", () => {
  const history = {
    ...listeningHistory([
      { mode: "Performance", pairs: [["b", "c"]] },
      { mode: "Practice", pairs: [["c", "d"]] },
      { mode: "Review", pairs: [["d", "review"]] },
    ]),
    pairs: [["b", "c"]],
  };
  const groups = [
    mark("a", "b"),
    [{ id: "b" }, { id: "silent", offMaster: true }],
    mark("silent", "other"),
  ];
  const rows = ["d", "c", "b", "silent", "other", "review"].map((id) =>
    song(id),
  );
  const playlist = recommendPlaylist(rows, [song("a")], { groups, history });
  const decks = recommend(
    rows,
    ["a"],
    "",
    0,
    "",
    groups,
    (s) => s.key,
    [],
    new Map(),
    undefined,
    "",
    history.pairs,
    { history, discover: false },
  );
  for (const result of [playlist, decks]) {
    assert.deepEqual(names(result), ["b", "c", "d"]);
    assert.match(result.reasons.get("c"), /in common/);
    assert.match(result.reasons.get("d"), /through two/);
    assert.equal(result.badges.get("c"), undefined);
  }
});

test("recorded doubles link a deck to new partners without a saved performance", () => {
  const result = recommend(
    [song("d"), song("b"), song("c")],
    ["a"],
    "",
    0,
    "",
    [mark("c", "d")],
    (s) => s.key,
    [],
    new Map(),
    undefined,
    "",
    [
      ["a", "b"],
      ["c", "b"],
    ],
  );
  assert.deepEqual(names(result), ["b", "c", "d"]);
  assert.match(result.reasons.get("b"), /Recorded double/);
  assert.match(result.reasons.get("c"), /in common/);
  assert.match(result.reasons.get("d"), /through two/);
});

test("aliases agree across one playlist, hidden intermediaries cannot supply evidence", () => {
  const groups = [mark("seed-row", "b"), mark("b", "c"), mark("c", "d")];
  const options = { groups, bindings: { "seed-row": { id: "a" } } };
  const rows = [song("b"), song("c"), song("d")],
    playlist = [song("a"), song("a")];
  assert.deepEqual(names(recommendPlaylist(rows, playlist, options)), [
    "b",
    "c",
    "d",
  ]);
  assert.deepEqual(
    names(
      recommendPlaylist(rows, playlist, {
        ...options,
        hidden: { has: (row) => row.id === "b" },
      }),
    ),
    [],
  );
});

test("different playlist seeds can support one suggestion through different partners", () => {
  const groups = [
    mark("a", "b"),
    mark("b", "c"),
    mark("x", "y"),
    mark("y", "c"),
  ];
  const result = recommendPlaylist([song("c")], [song("a"), song("x")], {
    groups,
  });
  assert.match(result.reasons.get("c"), /2 shared/);
  const one = indirectPairs(seed, { groups }).get("c").score;
  assert.equal(
    indirectPairs(new Set(["a", "x"]), { groups }).get("c").score,
    one,
  );
  assert.ok(
    indirectPairs(new Set(["a", "x"]), { groups, playlist: true }).get("c")
      .score > one,
  );
});

test("a half-time track is a real match, energy breaks ties without overriding a direct vote", () => {
  const rows = [
    song("half", 87, 1),
    song("bright", 174, 5),
    song("close", 174, 2),
    song("direct"),
  ];
  const groups = [mark("a", "direct")];
  const deck = recommend(
    rows,
    ["a"],
    "",
    174,
    "",
    groups,
    (s) => s.key,
    [],
    new Map(),
    undefined,
    "",
    [],
    { energy: 2, history: listeningHistory([]), discover: false },
  );
  const playlist = recommendPlaylist(rows, [song("a", 174, 2)], { groups });
  for (const result of [deck, playlist]) {
    assert.deepEqual(names(result), ["direct", "close", "bright", "half"]);
    assert.match(result.reasons.get("half"), /half-time/);
    assert.match(result.reasons.get("close"), /Same energy/);
  }
});
