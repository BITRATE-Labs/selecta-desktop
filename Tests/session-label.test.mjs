import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPendingLabel,
  labelSet,
  queueLabel,
  importLabels,
} from "../src/session-label.ts";
import { readSets, saveSet } from "../src/set-history.ts";

const hz = 48000;
const section = (id, start, end) => ({
  id,
  start: start * hz,
  end: end * hz,
  side: 0,
});
const take = {
  name: "take-1000-abcd",
  info: { frames: 200 * hz, replay: true, wav: true, actor: "solo" },
  passages: [
    section("test", 0, 4),
    section("a", 30, 105),
    section("b", 70, 145),
    section("c", 140, 160),
    section("outro", 190, 194),
  ],
};
function storage() {
  const db = new Map();
  return {
    getItem: (key) => db.get(key) ?? null,
    setItem: (key, value) => db.set(key, value),
  };
}
test("live label changes apply to one session, trim tests and learn only qualifying overlaps", async () => {
  const db = storage();
  queueLabel(db, take.name, "Practice");
  queueLabel(db, take.name, "Performance");
  await importLabels(db, take.name, async () =>
    assert.fail("never read the open take"),
  );
  await importLabels(db, undefined, async (key) => {
    assert.equal(key, take.name);
    return take;
  });
  await importLabels(db, undefined, async () => assert.fail("already saved"));
  const [saved] = readSets(db);
  assert.equal(saved.mode, "Performance");
  assert.equal(saved.start, 30 * hz);
  assert.equal(saved.end, 160 * hz);
  assert.deepEqual(saved.tracks, ["a", "b", "c"]);
  assert.deepEqual(saved.pairs, [["a", "b"]]);
});
test("reclassifying respects the DJ's trim, accepted markers and minimum overlap", () => {
  const db = storage();
  const draft = {
    frames: 200 * hz,
    start: 50 * hz,
    end: 150 * hz,
    mode: "Review",
    gap: 10,
    edge: 30,
    minimum: 38,
    accepted: ["keep"],
  };
  saveSet(take.name, draft, [], db, take.passages);
  labelSet(db, take, "Performance");
  const [saved] = readSets(db);
  assert.equal(saved.start, draft.start);
  assert.equal(saved.end, draft.end);
  assert.deepEqual(saved.accepted, draft.accepted);
  assert.deepEqual(saved.pairs, []);
});
test("a pending auto import cannot overwrite edits saved while reading, and retries unavailable files", async () => {
  const db = storage();
  queueLabel(db, take.name, "Performance");
  await importLabels(db, undefined, async () => null);
  await importLabels(db, undefined, async () => {
    labelSet(db, take, "Practice");
    return take;
  });
  assert.equal(readSets(db)[0].mode, "Practice");
});
test("audio-only session can be labeled without inventing play history", () => {
  const db = storage();
  labelSet(
    db,
    { ...take, passages: [], info: { ...take.info, replay: false } },
    "Performance",
  );
  assert.deepEqual(readSets(db)[0].tracks, []);
});

test("Performance remembers when it was armed and excludes practice and dead air", async () => {
  const db = storage();
  queueLabel(db, take.name, "Practice", 0);
  queueLabel(db, take.name, "Performance", 100 * hz);
  queueLabel(db, take.name, "Performance", 123 * hz);
  await importLabels(db, undefined, async () => take);
  const [s] = readSets(db);
  assert.deepEqual([s.start, s.end], [100 * hz, 160 * hz]);
  assert.deepEqual(s.pairs, []);
});
test("returning to practice closes the live portion", async () => {
  const db = storage();
  queueLabel(db, take.name, "Performance", 15 * hz);
  queueLabel(db, take.name, "Practice", 115 * hz);
  await importLabels(db, undefined, async () => take);
  const [s] = readSets(db);
  assert.deepEqual(
    [s.mode, s.start, s.end],
    ["Performance", 30 * hz, 115 * hz],
  );
});

test("A later tap of Performance never replaces a longer set with a few seconds", () => {
  for (const stop of [false, true]) {
    const db = storage();
    queueLabel(db, take.name, "Performance", 30 * hz);
    queueLabel(db, take.name, "Practice", 145 * hz);
    queueLabel(db, take.name, "Performance", 190 * hz);
    if (stop) queueLabel(db, take.name, "Practice", 194 * hz);
    applyPendingLabel(db, take);
    const [saved] = readSets(db);
    assert.deepEqual([saved.start, saved.end], [30 * hz, 145 * hz]);
    assert.equal(saved.mode, "Performance");
  }
});
test("A longer later set wins without including the intervening practice", () => {
  const db = storage();
  queueLabel(db, take.name, "Performance", 0);
  queueLabel(db, take.name, "Practice", 4 * hz);
  queueLabel(db, take.name, "Performance", 70 * hz);
  applyPendingLabel(db, take);
  const [saved] = readSets(db);
  assert.deepEqual([saved.start, saved.end], [70 * hz, 160 * hz]);
});
test("only a sustained mix in Performance becomes a set by itself", () => {
  const mix = (seconds) => ({
    ...take,
    info: { ...take.info, frames: seconds * hz },
    passages: ["a", "b", "c", "d"].map((id, i) =>
      section(id, (i * seconds) / 4, ((i + 1) * seconds) / 4),
    ),
  });
  const mark = (recording, mode) => {
    const db = storage();
    queueLabel(db, take.name, mode);
    applyPendingLabel(db, recording);
    const [saved] = readSets(db);
    assert.equal(saved.mode, mode);
    return saved.set;
  };
  assert.equal(mark(mix(20 * 60), "Performance"), true);
  assert.equal(mark(mix(20 * 60), "Practice"), "possible");
  assert.ok(!mark(mix(8 * 60), "Performance"));
  assert.ok(!mark(mix(8 * 60), "Practice"));
  // One long track is not a set either.
  assert.ok(
    !mark(
      { ...mix(60 * 60), passages: [section("a", 0, 3600)] },
      "Performance",
    ),
  );
  const db = storage();
  labelSet(db, mix(3 * 60), "Performance");
  assert.equal(readSets(db)[0].set, true);
});
test("a recording from before set marks keeps its history but is no set", async () => {
  const db = storage();
  const before = {
    ...take,
    info: { ...take.info, frames: 1200 * hz },
    passages: ["a", "b", "c", "d"].map((id, i) =>
      section(id, i * 300, i * 300 + 300),
    ),
  };
  // Closed by the old version, first read by the new one.
  for (const label of ["Practice", { start: 0 }]) {
    db.setItem(
      "selecta-recording-labels-v1",
      JSON.stringify({ [take.name]: label }),
    );
    db.setItem("selecta-reviewed-sets-v1", "[]");
    await importLabels(db, undefined, async () => before);
    const [saved] = readSets(db);
    assert.equal(saved.mode, label === "Practice" ? label : "Performance");
    assert.deepEqual(saved.tracks, ["a", "b", "c", "d"]);
    assert.ok(!saved.set);
  }
  await importLabels(db, undefined, async () => assert.fail("already read"));
  labelSet(db, before, "Performance");
  assert.equal(readSets(db)[0].set, true);
});
test("opening a just closed performance consumes its pending label before background indexing", async () => {
  const db = storage();
  queueLabel(db, take.name, "Performance", 90 * hz);
  applyPendingLabel(db, take);
  assert.equal(readSets(db)[0].start, 90 * hz);
  await importLabels(db, undefined, async () => assert.fail("already labeled"));
});
