import assert from "node:assert/strict";
import test from "node:test";
import {
  waveStart,
  playheadPercent,
  mixDiamonds,
  nearestSection,
  waveClick,
  wavePoints,
  waveSections,
} from "../src/wave-markers.ts";

test("mix diamonds center pairs and grow sideways in two rows", () => {
  const layout = (count) =>
    [
      ...mixDiamonds(
        Array.from({ length: count }, (_, i) => ({ at: 50, color: String(i) })),
        (at) => at,
        100,
        30,
        3.5,
      ),
    ].map(({ x, y }) => [x, y]);
  assert.deepEqual(layout(1), [[50, 15]]);
  assert.deepEqual(layout(2), [
    [50, 10.5],
    [50, 19.5],
  ]);
  assert.deepEqual(layout(3), [
    [45.5, 10.5],
    [45.5, 19.5],
    [54.5, 15],
  ]);
  assert.deepEqual(layout(4), [
    [45.5, 10.5],
    [45.5, 19.5],
    [54.5, 10.5],
    [54.5, 19.5],
  ]);
});

test("mix diamonds stay inside short waveforms at both ends without moving cue times", () => {
  const tags = [0, 100, 0, 100, 0, -1, 101].map((at, i) => ({
    at,
    color: String(i),
  }));
  const dots = [...mixDiamonds(tags, (at) => at, 100, 16, 5)];
  assert.deepEqual(
    dots.map((d) => d.color),
    ["0", "2", "4", "1", "3"],
  );
  for (const { x, y, radius } of dots) {
    assert.ok(x >= radius + 0.75 && x <= 100 - radius - 0.75);
    assert.ok(y >= radius + 0.75 && y <= 16 - radius - 0.75);
  }
  assert.deepEqual(
    tags.map((t) => t.at),
    [0, 100, 0, 100, 0, -1, 101],
  );
});

const lane = {
  w: 500,
  h: 80,
  span: 50000,
  length: 50000,
  overview: true,
  cue: 0,
  drop: 40000,
  markers: true,
  points: [{ at: 10000 }, { at: 30000, hot: true }],
  sections: waveSections(
    [
      { at: 10500, kind: "phrase", origin: "estimated" },
      { at: 20000, kind: "drop", origin: "detected", bass_at: 22000 },
      { at: 20700, kind: "phrase", origin: "estimated" },
    ],
    true,
    true,
  ),
};
const hit = (x, changes = {}, y = 40, from = 0) =>
  waveClick({ ...lane, ...changes }, from, x, y, false, undefined);

test("overview chooses the closest visible mark within eight CSS pixels", () => {
  assert.equal(hit(8), 0);
  assert.equal(hit(8.1), undefined);
  assert.equal(hit(392), undefined);
  assert.equal(hit(220), 22000);
  assert.equal(hit(300), 30000);
  assert.equal(hit(199), 20000);
  assert.equal(hit(192, { w: 1000 }), 10000);
  assert.equal(hit(208, { w: 1000 }), 10500);
  assert.equal(hit(106, { points: [{ at: 10000 }, { at: 11000 }] }), 11000);
});

test("hidden marks and suppressed automatic points cannot steal clicks", () => {
  assert.equal(hit(105), 10000);
  assert.equal(hit(207), 20000);
  assert.equal(hit(300, { markers: false }), undefined);
  assert.equal(hit(500, { drop: 50000 }), undefined);
});

test("detail only accepts an explicit marker flag in the grabbed view", () => {
  const detail = { overview: false, span: 25000 };
  assert.equal(hit(100, detail, 40, 5000), undefined);
  assert.equal(hit(100, detail, 4, 5000), 10000);
  assert.equal(hit(100, detail, 78, 5000), 10000);
  assert.equal(hit(0, detail, 2, 10050), undefined);
});

test("Shift bypasses marker snapping and blank detail clicks stay inert", () => {
  assert.equal(waveClick(lane, 0, 304, 40, false, 31000), 30000);
  assert.equal(waveClick(lane, 0, 304, 40, true, 30400), 30400);
  assert.equal(waveClick(lane, 0, 310, 40, false, 31000), 31000);
  const detail = { ...lane, overview: false };
  assert.equal(waveClick(detail, 0, 304, 40, false, 31000), undefined);
  assert.equal(waveClick(detail, 0, 304, 3, true, 30400), undefined);
});

test("deck and preview share cue overrides, art and delayed bass pips", () => {
  const art = { icon: "star", ink: "red" };
  const imported = { icon: "mark", ink: "sky" };
  const edits = {
    cues: [{ at: 40, slot: 0, key: "mine" }],
    styles: { mine: art },
    hidden: ["removed"],
  };
  const source = {
    cues: [
      { at: 10, key: "removed" },
      { at: 20, key: "memory", art: imported },
      { at: 30, key: "old", slot: 0 },
    ],
  };
  const points = wavePoints(edits, source);
  assert.deepEqual(
    points.map((p) => [p.at, p.hot]),
    [
      [20, false],
      [40, true],
    ],
  );
  assert.equal(points[0].art, imported);
  assert.equal(points[1].art, art);
  // The DJ's own look replaces the one that came with the cue.
  edits.styles.memory = art;
  assert.equal(wavePoints(edits, source)[0].art, art);
  assert.equal(lane.sections[1].bass_at, 22000);
});

test("diamond visibility, labels and cue visibility work independently", () => {
  const rows = [
    { at: 0, kind: "drop", origin: "manual", bass_at: 12200 },
    { at: 15500, kind: "build", origin: "detected" },
    { at: 15600, kind: "drop", origin: "manual" },
  ];
  const sections = waveSections(rows, true, false);
  assert.deepEqual(
    sections.map((p) => p.label),
    [undefined, undefined, undefined],
  );
  assert.equal(hit(0, { sections, markers: false }), 0);
  assert.equal(hit(122, { sections, markers: false }), 12200);
  assert.equal(hit(156, { sections, markers: false }), 15600);
  const labels = waveSections(rows, false, true);
  assert.deepEqual(
    labels.map((p) => p.label),
    ["P1 · D1", "P2", "P3 · D2"],
  );
  assert.equal(hit(122, { sections: labels }), undefined);
  assert.equal(hit(156, { sections: labels }), undefined);
  assert.equal(hit(400, { sections: [] }), undefined);
  assert.deepEqual(waveSections(rows, false, false), []);
});

test("hover and save share the visible bass hit even with its drop off-screen", () => {
  const x = (frame) => (frame - 21000) / 100;
  assert.equal(nearestSection(lane, x, 10).at, 22000);
  assert.match(nearestSection(lane, x, 10).hint, /Bass .*drop .*detected/);
  assert.equal(nearestSection(lane, x, 30), undefined);
  assert.equal(
    nearestSection(lane, (at) => at / 100, 105),
    undefined,
  );
});

test("stacked playhead keeps the playing sample under the same pixel at every zoom", () => {
  assert.equal(waveStart(100, 20), 90);
  for (const [input, expected] of [
    [0, 10],
    [25.2, 25],
    [50, 50],
    [98, 90],
  ]) {
    const percent = playheadPercent(input);
    assert.equal(percent, expected);
    for (const span of [16, 64, 1024]) {
      const start = waveStart(3, span, percent / 100);
      assert.equal(start + (span * percent) / 100, 3);
    }
  }
});
