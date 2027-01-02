import assert from "node:assert/strict";
import test from "node:test";
import {
  waveStart,
  playheadPercent,
  mixDiamonds,
  mixHint,
  nearestSection,
  waveClick,
  wavePoints,
  waveSections,
  nearestNote,
  sectionLabelLeft,
  visibleSections,
  waveNotes,
  sectionHint,
} from "../src/wave-markers.ts";
import { sections } from "../src/anatomy.ts";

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
  const points = [{ at: 30000 }, { at: 31000 }];
  assert.equal(hit(306, { points }), 31000);
});

test("hidden marks and crowded estimates cannot steal clicks", () => {
  assert.equal(hit(102), 10000);
  assert.equal(hit(105), 10500);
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
  assert.match(nearestSection(lane, x, 10).hint, /^Bass · .*drop$/);
  assert.equal(nearestSection(lane, x, 30), undefined);
  const estimate = nearestSection(lane, (at) => at / 100, 105);
  assert.equal(estimate.at, 10500, "a cue beside it doesn't hide it");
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

test("a drop has one opening and closing edge across repeated drops, half lines and a rest", () => {
  const rows = [
    "intro",
    "drop",
    "phrase",
    "drop",
    "break",
    "phrase",
    "drop",
    "break",
  ].map((kind, i) => ({ at: 32 * i, kind, origin: "detected" }));
  const map = waveSections(rows, true, false, sections(rows, 256, 1));
  assert.deepEqual(
    map.map((p) => p.phase),
    ["rest", "start", "inside", "inside", "end", "rest", "start", "end"],
  );
  assert.match(sectionHint(map[1]), /^Drop starts · Drop 1/);
  assert.match(sectionHint(map[4]), /^Drop ends · Break 1/);
  assert.match(sectionHint(map.at(-1)), /^Drop ends · Outro 1/);
  assert.equal(map[1].label, undefined);
  assert.deepEqual(
    map.map((p) => p.at),
    rows.map((p) => p.at),
  );
  assert.equal(
    waveSections([{ ...rows[1], origin: "estimated" }], true, false)[0].phase,
    "rest",
  );
});

// Fixed glyph sizes make these geometry checks independent of installed fonts.
const plan = (song, h = 72, span = 500, overview = false) =>
  waveNotes(song, 500, h, span, overview, (s) => 7 * s.length);
const song = {
  mine: { cues: [{ key: "pad", at: 100, name: "Mix", slot: 0 }] },
  notes: {
    on: {
      pad: { text: "Fade\nslowly" },
      place: { text: "Leave room", hover: true },
    },
    places: [{ key: "place", at: 280, name: "Brass", end: 320 }],
  },
};

test("a tag changes from name and note to name to icon only as zoom changes", () => {
  const right = structuredClone(song);
  for (const c of right.mine.cues)
    c.art = { ink: "mint", icon: "mark", side: "right" };
  const at = (span) => {
    const [n] = plan(right, 72, span);
    return [n.name, n.note, n.width];
  };
  assert.deepEqual(at(500), ["Mix", "Fade slowly", 137]);
  assert.deepEqual(at(1000), ["Mix", "", 48]);
  assert.deepEqual(at(2000), ["", "", 22]);
  assert.deepEqual(at(4000), ["", "", 0]);
  const [free] = plan(song, 72, 2000);
  assert.deepEqual([free.name, free.left], ["Mix", true]);
  const flags = plan(song);
  for (const scroll of [0, 21, 100, 128]) {
    const tip = nearestNote(flags, (at) => at - scroll, 166 - scroll, 10, 72);
    assert.deepEqual(tip, { at: 100, hint: "Mix\nFade\nslowly" });
  }
  const [, place] = flags;
  assert.equal(place.width, 22);
  assert.equal(place.note, "");
  assert.equal(place.art.icon, "note");
  assert.deepEqual(
    nearestNote(flags, (n) => n, 291, 8, 72),
    { at: 280, hint: "Brass\nLeave room" },
  );
  assert.equal(
    nearestNote(flags, (n) => n, 291, 40, 72),
    undefined,
  );
  assert.equal(nearestNote(flags, (n) => n, 280, 40, 72).at, 280);
});

test("private places are not cue clicks, including a ranged place on an overview", () => {
  const points = wavePoints(song.mine);
  const notes = plan(song, 80, 500, true);
  assert.deepEqual(
    points.map((p) => p.at),
    [100],
  );
  assert.deepEqual(
    notes.map((p) => p.width),
    [0, 0],
  );
  const d = { ...lane, span: 500, length: 500, points, notes, sections: [] };
  assert.equal(waveClick(d, 0, 280, 3, false, undefined), undefined);
  assert.equal(waveClick(d, 0, 100, 3, false, undefined), 100);
});

test("every tag stands at the top, and short lanes drop the text that doesn't fit", () => {
  const [pad] = plan(song, 49);
  assert.equal(pad.note, "Fade slowly");
  assert.equal(nearestNote([pad], (x) => x, 120, 5, 49).at, 100);
  assert.equal(
    nearestNote([pad], (x) => x, 120, 40, 49),
    undefined,
  );
  assert.equal(plan(song, 15)[0].width, 0);
});

test("a pad's tag has its number, and a plain memory cue needs no tag", () => {
  const cue = (key, at, more) => ({ key, at, slot: null, ...more });
  const star = { ink: "red", icon: "star" };
  const rows = plan({
    source: {
      cues: [
        cue("plain", 50, { art: { ink: "red", icon: "mark" } }),
        cue("named", 100, { name: "Mix" }),
        cue("pad", 200, { slot: 2 }),
        cue("chosen", 300, { slot: 3, art: star }),
        cue("loop icon", 350, { slot: 4, art: { ink: "gold", icon: "loop" } }),
        cue("loop", 400, { slot: 5, end: 420 }),
        cue("colored loop", 450, {
          ...{ slot: 6, end: 470, art: { ink: "#ff8c00", icon: "loop" } },
        }),
      ],
    },
  });
  assert.deepEqual(
    rows.map((n) => [n.key, n.sign, n.width > 0]),
    [
      ["plain", "▼", false],
      ["named", "▼", true],
      ["pad", "3", true],
      ["chosen", undefined, true],
      ["loop icon", undefined, true],
      ["loop", "6", true],
      ["colored loop", "7", true],
    ],
  );
});

test("an estimated phrase stays beside a cue, however close", () => {
  const sections = waveSections(
    [{ at: 10000, kind: "phrase", origin: "estimated" }],
    true,
    false,
  );
  for (const at of [10000, 10090, 10500, 10800])
    for (const cues of [{ points: [{ at }] }, { points: [], cue: at }]) {
      const marks = { ...lane, sections, ...cues };
      assert.equal([...visibleSections(marks, (x) => x / 100)].length, 1);
    }
});

test("a phrase name keeps its side until something covers it", () => {
  for (const px of [499, 480, 300, 20])
    assert.equal(sectionLabelLeft(px, 60, []), px + 7);
  assert.equal(sectionLabelLeft(300, 60, [[310, 320]]), 233);
  assert.equal(sectionLabelLeft(40, 60, [[50, 60]]), undefined);
});

test("coincident markers keep all visible names and suppress hidden text", () => {
  const same = plan({
    ...song,
    mine: { cues: [{ key: "plain", at: 280, name: "" }] },
  });
  assert.deepEqual(
    same.map((n) => n.width),
    [0, 22],
  );
  const shared = plan({
    ...song,
    mine: { ...song.mine, hidden: ["secret"] },
    source: {
      cues: [
        { key: "other", at: 100, name: "Second" },
        { key: "secret", at: 100, name: "Hidden" },
      ],
    },
  });
  assert.deepEqual(
    shared.map((n) => n.key),
    ["pad", "other", "place"],
  );
  assert.equal(shared[1].width, 0);
  assert.equal(
    nearestNote(shared, (x) => x, 103, 5, 72).hint,
    "Mix\nFade\nslowly\nSecond",
  );
});

test("wave labels use the shared section boundaries, including half phrases", () => {
  const rows = [0, 32, 64].map((at) => ({
    at,
    kind: at ? "phrase" : "drop",
    origin: "manual",
  }));
  const labels = waveSections(rows, true, true, sections(rows, 128, 1));
  assert.equal(sectionHint(labels[1]), "Drop 1/2");
  assert.deepEqual(
    labels.map((p) => p.label),
    ["Drop 1/2", "Drop 1/2", "Drop 2/2"],
  );
});

test("mix hover keeps the actual capture separate from the phrase it marks", () => {
  const mix = { side: 1, pos: 812 };
  const tags = [{ at: 100, color: "blue", mix }];
  const project = () => 25;
  const get = () => mixHint(tags, project, [90, 36], true, 25, 18);
  assert.equal(get().at, 100);
  assert.equal(get().mark.mix, mix);
  mix.pos = Number.NaN;
  assert.deepEqual(get(), { at: 100, hint: "Mix mark · On master" });
});

test("overlapping mix marks identify the original route at their individual positions", () => {
  const tags = [
    { at: 0, color: "red" },
    { at: 0, color: "blue", offMaster: true },
  ];
  const project = (at) => at;
  for (const overview of [true, false]) {
    const dots = [...mixDiamonds(tags, project, 100, 26, overview ? 3.5 : 5)];
    const hints = dots.map(({ x, y }) =>
      mixHint(tags, project, [100, 26], overview, x, y),
    );
    assert.deepEqual(hints, [
      { at: 0, hint: "Mix mark · On master" },
      { at: 0, hint: "Mix mark · Off master" },
    ]);
    assert.equal(
      mixHint(tags, project, [100, 26], overview, 35, 15),
      undefined,
    );
  }
});
