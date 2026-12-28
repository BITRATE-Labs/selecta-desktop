// Keep the mixer clock distinct from the WebView and from React paints.
import assert from "node:assert/strict";
import {
  anchor,
  atScreen,
  position,
  firstAfter,
  reachAfter,
  readingTime,
} from "../src/transport-view.ts";
import { DeskRefresh } from "../src/desk-view.ts";
import { chase, SCRUB_MAX, SCRUB_MULTIPLIER } from "../src/scratch.ts";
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
// A window that reads every 4 ms answer 160 ms late, as on a slow laptop, must
// keep the waveform moving and in place instead of stopping it.
{
  let frame;
  for (let sent = 0; sent < 3000; sent += 200) {
    const read = readingTime(sent, sent + 160, 4);
    const reach = reachAfter(frame, sent + 160 - read);
    frame = anchor(frame, tick((sent + 2) * 48), read, reach);
    // Until the next answer is read, 200 ms later.
    for (const t of [sent + 170, sent + 359])
      assert.equal(atScreen(frame, wave, t), 48000 + t * 48);
  }
  // Prompt reports bring the short limit back, and it never runs away.
  for (let n = 0; n < 200; n++)
    frame = { ...frame, reach: reachAfter(frame, 1) };
  assert.ok(frame.reach < 183);
  assert.equal(reachAfter(frame, 9000), 980);
  assert.equal(readingTime(100, 260, 90), undefined, "a slow desk is vague");
  assert.equal(readingTime(100, 260), undefined, "unknown answer time");
  assert.equal(readingTime(100, 120), 110);
}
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
// A busy worker can receive multiple mixer reports before painting a frame
// whose timestamp predates those reports. At 4 beats, 180 BPM and 1920 px,
// snapping ahead by 10 ms shifts the whole lane by 14.4 px.
const burst = anchor(b, tick(1440), 130);
assert.equal(atScreen(burst, wave, 115), 48720, "retain continuous playback");
assert.equal(atScreen(burst, wave, 125), 49200, "advance a full 10 ms");
const largeBlock = anchor(a, tick(1920), 140);
assert.equal(atScreen(largeBlock, wave, 110), 48480, "40 ms mixer block");
const seek = anchor(b, tick(960, { pos: 12000 }), 121);
assert.equal(atScreen(seek, wave, 115), 12000, "seek at the same mixer frame");
const resumed = anchor(seek, tick(1440, { pos: 12480 }), 130);
assert.equal(atScreen(resumed, wave, 105), 12000, "never rewind past a seek");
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
// An open mic, on air or off, is no change to the desk.
sample.audio = { mic_peak: 0.01, local: { mic: 0 } };
assert(change(67));
sample.audio.mic_peak = 0.02;
assert(!change(99));
sample.audio.local.mic = 1;
assert(change(100));
delete sample.audio;
assert(change(101));
assert(!change(215));
assert(change(216));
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
// A room counts bytes on every snapshot. That alone is no reason to draw the
// whole window again, but the counts may not go stale either.
sample.room = {
  online: true,
  rtt_ms: 1,
  group: {
    sent: 0,
    received: 0,
    buffer_ms: 90,
    correction: 0,
    people: [{ name: "One", rtt_ms: 1 }],
    decks: [{ available: [0, 1], focus: 0, prepared: 1, waiting: true }, null],
  },
};
assert(change(4002));
sample.room.group.sent += 900;
sample.room.group.buffer_ms = 88;
sample.room.group.decks[0].available[1] = 2;
sample.room.group.people[0].rtt_ms = 2;
assert(!change(4003));
sample.room.group.decks[0].waiting = false;
assert(change(4004));
sample.room.online = false;
assert(change(4005));
assert(change(4125));
// Stable rooms only need a periodic statistics update. A load, a completed
// buffer or a changed control must never wait behind that slower refresh.
const parked = new DeskRefresh();
const group = sample.room.group;
group.transfers = [];
const ready = group.decks[0];
ready.pages = ready.prepared = 10;
const checkRoom = (ms) => parked.update(sample, ms, null);
assert(checkRoom(0));
group.people[0].rtt_ms++;
group.received += 100;
assert(!checkRoom(115));
assert(!checkRoom(999));
assert(checkRoom(1000));
sample.view.board.decks[0].fader = 0.8;
assert(checkRoom(1001));
group.phase = "reconnecting";
assert(checkRoom(1002));
ready.waiting = true;
assert(checkRoom(1003));
ready.waiting = false;
ready.prepared = 8;
assert(checkRoom(1004));
ready.prepared++;
assert(!checkRoom(1118));
assert(checkRoom(1119));
ready.prepared++;
assert(checkRoom(1120));
assert(!checkRoom(1235));
group.transfers.push({ to: "friend" });
assert(checkRoom(1236));
assert(checkRoom(1351));
group.transfers = [];
group.decks = [null, null];
assert(checkRoom(1352));
assert(!checkRoom(1467));
sample.room.arriving = [ready];
assert(checkRoom(1468));
assert(checkRoom(1583));
delete sample.room;
assert(change(4126));
sample.review = { key: "one", cursor: 0, playing: false, seeks: 1 };
sample.view.board.decks[0].playing = true;
assert(change(4010));
sample.token++;
assert(!change(4020));
assert(!change(5020));
sample.review.timeline_loading = true;
assert(change(5020));
assert(!change(5020));
sample.review.timeline_loading = false;
assert(change(5020));
// A stalled recording can start buffering, recover or report a read error
// without advancing the recorded cursor or changing transport state.
sample.review.buffering = true;
assert(change(5021));
assert(!change(5022));
sample.review.buffering = false;
assert(change(5023));
sample.review.playback_issue = "Recording unavailable";
assert(change(5024));
assert(!change(5025));
delete sample.review.playback_issue;
assert(change(5026));
sample.review.seeks++;
assert(change(5027));
sample.review.cursor++;
assert(change(5028));
sample.review.playing = true;
assert(change(5029));
sample.review.cursor++;
assert(change(5030));
sample.review.key = "two";
assert(change(5031));
sample.warning = "Offline";
assert(change(5032));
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

// The detail drag is a position target: a still pointer stops the music, and
// every dragged pixel is paid in full, even past the speed clamp.
{
  const fpp = 180;
  const run = (moves) => {
    const travel = chase(240000, 480000, fpp, 48000);
    let moved = 0,
      top = 0,
      speed = 0;
    for (let t = 0; t < 400; t++) {
      travel.drag(moves[t] ?? 0);
      // The engine ran the last speed for 17 ms of a 16 ms prediction.
      moved += (speed * 48000 * 17) / 1000;
      speed = travel.tick(17, 20);
      top = Math.max(top, Math.abs(speed));
    }
    return { moved, top, speed };
  };
  const slow = run(Array(50).fill(-4));
  assert.ok(Math.abs(slow.moved + 200 * fpp * SCRUB_MULTIPLIER) < 1);
  assert.ok(slow.top < 1 && slow.speed === 0);
  const flick = run([300, 300, 300]);
  assert.ok(Math.abs(flick.moved - 900 * fpp * SCRUB_MULTIPLIER) < 1);
  assert.equal(flick.top, SCRUB_MAX);
  assert.equal(flick.speed, 0);
  // Held still far from the grab: nothing owed, nothing moves.
  const held = chase(240000, 480000, fpp, 48000);
  held.drag(-400);
  for (let t = 0; t < 100; t++) held.tick(17, 20);
  const still = [0, 1, 2].map(() => held.tick(17, 20));
  assert.deepEqual(still, [0, 0, 0]);
  // Owing past the start of the track would only leave a dead zone.
  const edge = chase(1000, 480000, fpp, 48000);
  edge.drag(-500);
  assert.equal(edge.owed, -1000);
  edge.drag(500);
  assert.equal(edge.owed, 500 * fpp - 1000);
  // A fast rewind can outrun the 7x audio preview. Pointerup includes the
  // final movement even when no animation frame ran for it.
  const rewind = chase(310000, 480000, 400, 48000);
  rewind.drag(-400);
  assert.equal(rewind.tick(16, 20), -SCRUB_MAX);
  assert.equal(rewind.finish(-80), 118000);
  assert.equal(rewind.finish(-2000), 0);
  assert.equal(rewind.finish(2000), 479999);

  // The track keeps playing between pointer-down and the drag threshold.
  // A 4 ms dispatch delay also lets the previous speed run into each tick.
  const playing = chase(head.pos, wave.length, fpp, 48000);
  playing.drag(40);
  let actual = head.pos + 80 * 48,
    previous = 1;
  for (let t = 0; t < 24; t++) {
    const report = anchor(
      undefined,
      tick(t * 768, {
        pos: actual - previous * 48 * 3,
        speed: previous,
        remaining: t ? 4000 : 0,
      }),
      100 + t * 16 - 3,
    );
    const rendered = atScreen(report, wave, 100 + t * 16);
    assert.ok(Math.abs(rendered - actual) < 0.01);
    const speed = playing.tick(16, 20, { ...report.decks[0], pos: rendered });
    actual += 48 * (previous * 4 + speed * 12);
    previous = speed;
  }
  assert.ok(
    Math.abs(actual - (head.pos + 40 * fpp)) < 1,
    "a held drag must settle at the grabbed frame despite ongoing playback",
  );
  assert.equal(previous, 0);
  // A blocked renderer can miss the entire mixer lease. A fresh report
  // after expiry can show normal playback or a stationary deck.
  const stalled = chase(head.pos, wave.length, fpp, 48000);
  stalled.drag(40);
  assert.equal(stalled.tick(16, 20), SCRUB_MAX);
  const stopped = { pos: head.pos + 40 * fpp, speed: 0, remaining: 0 };
  assert.equal(
    stalled.tick(208, 90, stopped),
    0,
    "a delayed tick must not reverse from the target",
  );
  const stale = chase(head.pos, wave.length, fpp, 48000);
  stale.drag(40);
  stale.tick(16, 20);
  assert.equal(
    stale.tick(200, 90),
    0,
    "hold instead of extrapolating beyond the lease",
  );
  assert.equal(stale.tick(16, 20, stopped), 0, "resume from actual position");
  // A report for the previous velocity can arrive after the pointer turns.
  // It must not drive a second correction in the old direction.
  const reversing = chase(head.pos, wave.length, fpp, 48000);
  reversing.drag(40);
  assert.equal(reversing.tick(16, 20), SCRUB_MAX);
  reversing.drag(-40);
  const reverse = reversing.tick(16, 20, {
    pos: head.pos - 2000,
    speed: -1,
    remaining: 4000,
  });
  assert.ok(reverse < 0);
}

console.log(
  "Motion clock, discontinuities, loops, UI refresh and control changes passed",
);
