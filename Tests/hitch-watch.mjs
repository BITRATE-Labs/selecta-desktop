import assert from "node:assert/strict";
import { HitchWatch, LateFrames } from "../src/hitch-watch.ts";
const watch = new HitchWatch();
assert.equal(watch.sample(0, 0, true), undefined);
assert.equal(watch.sample(16, 3, true), undefined);
assert.equal(watch.sample(325, 6, true), "UI gap 309 ms, transport reply 6 ms");
assert.equal(watch.sample(750, 404, true), undefined);
assert.equal(watch.sample(14500, 5, false), undefined);
assert.equal(watch.sample(16500, 3, true), undefined);
assert.equal(
  watch.sample(16740, 230, true),
  "UI gap 240 ms, transport reply 230 ms, 2 gaps in 16 s",
);
console.log(
  "Hitch timing ignores hidden windows and rate-limits repeated gaps.",
);

// As logged on a slow PC: a 162 ms reply that the desk had answered in 4 ms.
const cause = new HitchWatch();
cause.sample(0, 2, true, { answer: 2 });
assert.equal(
  cause.sample(202, 162, true, {
    answer: 4,
    frame: { all: 131, script: 12.4 },
  }),
  "UI gap 202 ms, transport reply 162 ms, answered in 4 ms, window busy, longest frame 131 ms with 12 ms of script",
);
for (let at = 402; at <= 10002; at += 200)
  assert.equal(cause.sample(at, 160, true, { answer: 4 }), undefined);
assert.equal(
  cause.sample(10202, 170, true, { answer: 165 }),
  "UI gap 200 ms, transport reply 170 ms, answered in 165 ms, app slow to answer, 50 gaps in 10 s",
);
// Prompt replies with nothing in them freeze the display just the same.
const held = new HitchWatch();
held.sample(0, 2, true, { answer: 2 });
assert.equal(held.sample(100, 2, true, { empty: true, answer: 2 }), undefined);
assert.equal(
  held.sample(190, 2, true, { empty: true, answer: 2 }),
  "UI gap 190 ms, transport reply 2 ms, answered in 2 ms, mixer held",
);
// A modal loop on the window's thread, not the mixer, holds a reply this long.
held.sample(12000, 2, false);
held.sample(12100, 2, true, { answer: 2 });
assert.equal(
  held.sample(14200, 2100, true, { empty: true, answer: 2071 }),
  "UI gap 2100 ms, transport reply 2100 ms, answered in 2071 ms, app slow to answer",
);

// A desk that takes 100 ms every time leaves the display standing too.
const slow = new HitchWatch();
slow.sample(0, 2, true, { answer: 2 });
assert.equal(
  slow.sample(110, 100, true, { dropped: true, answer: 100 }),
  undefined,
);
assert.equal(
  slow.sample(220, 100, true, { dropped: true, answer: 100 }),
  "UI gap 220 ms, transport reply 100 ms, answered in 100 ms, app slow to answer",
);

const alt = new HitchWatch();
alt.sample(100, 2, true);
alt.alt(120);
assert.equal(
  alt.sample(350, 6, true),
  "UI gap 250 ms, transport reply 6 ms, Alt during gap",
);
alt.sample(12000, 2, false);
alt.sample(12100, 2, true);
assert.equal(alt.sample(12350, 3, true), "UI gap 250 ms, transport reply 3 ms");

// Frames for a while, each this many ms after the one before.
const frames = new LateFrames();
let at = 1000;
frames.frame(at, false);
const draw = (ms, every, drawing = true) => {
  const seen = [];
  for (const end = at + ms; at < end;) {
    at += every;
    const report = frames.frame(at, drawing);
    if (report) seen.push(report);
  }
  return seen;
};
assert.deepEqual(draw(30000, 16), [], "nothing to say at 60 Hz");
assert.deepEqual(draw(30000, 34), [], "nor on a 30 Hz screen");
frames.frame(at, false);
assert.deepEqual(draw(10000, 80), [{ late: 125, worst: 80 }]);
// Resting or hidden: one long gap is not a late frame.
at += 9000;
frames.frame(at, false);
assert.deepEqual(draw(10000, 16), []);
console.log("Late frames are counted per ten seconds of drawing.");
