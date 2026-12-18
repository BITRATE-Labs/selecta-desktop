// Keep the mixer clock distinct from the WebView and from React paints.
import assert from "node:assert/strict";
import {
  anchor,
  atScreen,
  position,
  firstAfter,
} from "../src/transport-view.ts";
import { DeskRefresh } from "../src/desk-view.ts";
import { checkRoomLoad } from "./player.mjs";
const head = {
  id: "cut",
  rev: 2,
  pos: 48000,
  speed: 1,
  starts: 1,
  remaining: 0,
  loop_in: 0,
  loop_out: 0,
};
const wave = {
  side: 0,
  id: "cut",
  rev: 2,
  length: 480000,
  pos: 831,
  fixed: false,
};
const tick = (at, changes = {}) => ({
  at,
  decks: [{ ...head, pos: head.pos + at, ...changes }],
});
const a = anchor(undefined, tick(0), 100);
const b = anchor(a, tick(960), 120);
assert.equal(
  atScreen(b, wave, 115),
  48720,
  "frame requested just before an anchor",
);
assert.equal(atScreen(b, wave, 141), 49968);
assert.equal(
  atScreen(b, wave, 1200),
  48960 + 180 * 48,
  "stop guessing after 180 ms",
);
assert.equal(atScreen(b, { ...wave, fixed: true }, 130), 831);
assert.equal(atScreen(b, { ...wave, rev: 3 }, 130), 831);
assert.equal(atScreen(b, { ...wave, id: "new" }, 130), 831);
assert.equal(atScreen(b, { ...wave, length: 49000 }, 125), 49000);
assert.equal(anchor(b, tick(960), 180).when, 120);
assert.equal(
  anchor(b, tick(960 + 480), 500).when,
  500,
  "discontinuous device clock",
);
for (const changes of [
  { starts: 2 },
  { pos: 10503 },
  { speed: 0 },
  { speed: 2 },
  { loop_in: 400, loop_out: 60000 },
]) {
  const next = anchor(a, tick(960, changes), 120);
  assert.equal(atScreen(next, wave, 115), next.decks[0].pos);
}
assert.equal(
  position({ ...head, loop_in: 48000, loop_out: 49000 }, 50, 480000),
  48400,
);
assert.equal(
  position({ ...head, speed: -1, remaining: 96 }, 200, 480000),
  47904,
);
assert.equal(position({ ...head, speed: -1, pos: 500 }, 50, 480000), 0);
let clock = a;
for (let step = 1; step <= 1000; step++) {
  const t = 100 + step * 16;
  const jitter = step % 6 === 0 ? 52 : (step % 4) - 2;
  const prev = clock;
  clock = anchor(clock, tick(step * 768), t + jitter);
  const phaseError = clock.when - prev.when - 16;
  assert(Math.abs(phaseError) <= 0.481, "IPC jitter turned into motion");
}
const events = [0, 2, 2, 4, 5, 8, 9, 11, 11, 11, 16].map((at) => ({ at }));
for (let frame = -1; frame < 18; frame++) {
  const i = firstAfter(events, frame);
  assert.deepEqual(events.slice(Math.max(0, i - 4), i + 3), [
    ...events.filter((e) => e.at <= frame).slice(-4),
    ...events.filter((e) => e.at > frame).slice(0, 3),
  ]);
}
assert.equal(firstAfter([], 0), 0);
const refresh = new DeskRefresh();
const sample = {
  token: 3,
  record: [0, true, true, false, 0],
  view: {
    at: 0,
    sampled: 0,
    board: {
      decks: [
        {
          ...head,
          playing: true,
          marks: { grid: 0, bpm: 120 },
          length: 480000,
          fader: 1,
        },
      ],
    },
    phones: { cue: [false, true] },
    levels: { master: 0.75 },
  },
};
const change = (dt) => refresh.update(sample, dt, null);
assert(change(0));
sample.view.sampled += 1024;
sample.token++;
sample.view.levels.master = 0.48;
sample.view.board.decks[0].pos += 32;
sample.record[0] = 1024;
assert(change(33)); // remaining time has crossed a second
sample.view.board.decks[0].pos += 32;
assert(!change(66));
assert(!change(125));
assert(change(150));
sample.view.board.decks[0].fader = 0.6;
assert(change(160));
sample.view.phones.cue[0] = true;
assert(change(165));
sample.view.board.decks[0].pos = 72001;
assert(change(170));
sample.record[4] = 96001;
assert(change(180));
sample.record[3] = true;
assert(change(190));
sample.record = null;
sample.view.board.decks[0].playing = false;
assert(change(200));
assert(!change(4000));
sample.view.board.decks[0].pos++;
assert(change(4001));
sample.review = { key: "one", cursor: 0, playing: false, seeks: 1 };
sample.view.board.decks[0].playing = true;
assert(change(4010));
sample.token++;
assert(!change(4020));
assert(!change(5020));
sample.review.seeks++;
assert(change(5021));
sample.review.cursor++;
assert(change(5022));
sample.review.playing = true;
assert(change(5023));
sample.review.cursor++;
assert(change(5024));
sample.review.key = "two";
assert(change(5025));
sample.warning = "Offline";
assert(change(5026));
const moving = { ...tick(128), review: true, seeks: 3 };
const beforeSeek = anchor(undefined, moving, 200);
assert.equal(anchor(beforeSeek, { ...moving, seeks: 4 }, 215).when, 215);
const load = {
  exe: "app",
  from_ms: 10,
  launch_ms: 20,
  flushed_ms: 10250,
  to_ms: 10300,
  webgl: { draws: 495, ms: 10350 },
  encoder: { frames: 512 },
  loopback: { megabits_per_second: 80 },
  browser: { records: 18539, playlists: 581 },
};
checkRoomLoad(load, "app");
for (const fault of [
  { exe: "another" },
  { launch_ms: 9 },
  { flushed_ms: 10301 },
  { webgl: { ...load.webgl, ms: 10289 } },
  { loopback: { megabits_per_second: 4 } },
])
  assert.throws(
    () => checkRoomLoad({ ...load, ...fault }, "app"),
    assert.AssertionError,
  );

console.log(
  "Motion clock, discontinuities, loops, UI refresh and control changes passed",
);
