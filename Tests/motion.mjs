// Keep the mixer clock distinct from the WebView and from React paints.
import assert from "node:assert/strict";
import console from "node:console";
import {
  anchor,
  atScreen,
  position,
  firstAfter,
  reachAfter,
  readingTime,
} from "../src/transport-view.ts";
import { DeskRefresh } from "../src/desk-view.ts";
import {
  pointerTravel,
  rimImpulse,
  flickTracker,
  spinSpeed,
} from "../src/scratch.ts";
import { checkRoomLoad } from "./player.mjs";
import { pausedScrub } from "../src/paused-scrub.ts";

{
  for (const fine of [false, true]) {
    const move = pausedScrub(0, fine);
    const top = (fine ? 0.6 : 2.5) * 48;
    const steps = [];
    let prev = 0;
    for (let t = 0; t < 500; t += 16) {
      move.aim(480000, t);
      const next = move.tick(t);
      assert.equal(next.land, false);
      steps.push(next.at - prev);
      prev = next.at;
    }
    assert.ok(steps[0] > 0 && steps[0] < steps[4] && steps[4] < steps[9]);
    assert.ok(steps.every((n) => n > 0 && n <= Math.ceil(top * 16)));
    assert.ok(Math.abs(steps.at(-1) - top * 16) < 1);
    assert.deepEqual(move.tick(500), { at: 480000, land: true });
    assert.equal(move.tick(600), undefined);
    move.aim(479990, 700);
    assert.deepEqual(move.tick(700), { at: 479990, land: false });
  }

  const short = pausedScrub(0, false);
  short.aim(78000, 0);
  for (let t = 0; t < 900; t += 20) {
    const step = short.tick(t);
    assert.ok(!step.land && step.at <= 78000);
  }
  assert.equal(short.tick(900).at, 78000);

  const reverse = pausedScrub(480000, false);
  reverse.aim(0, 0);
  const first = reverse.tick(0).at;
  const late = reverse.tick(400).at;
  assert.ok(first - late < 48 * 48 * 2.5);
  reverse.aim(960000, 470);
  assert.ok(reverse.tick(480).at > late);
  assert.equal(reverse.tick(501).land, false);
}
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
// A friend's mouse moves the pointers, not the desk.
group.pointers = [{ role: "dj-2", seq: 1 }];
assert(!checkRoom(1000));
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

// Pointer distance, including the last movement before release, is applied
// once. These positions remain independent of delayed transport readings.
{
  const detail = (fine = false) =>
    pointerTravel(400, 240000, 480000, 180, false, fine, 0);
  const a = detail(),
    b = detail();
  for (let x = 400; x <= 600; x += 5) a.move(x, 0, x * 6);
  assert.equal(a.move(603, 0, 4000), b.move(603, 0, 11));
  assert.equal(a.move(603, 0, 4050), 240000 - 203 * 180);
  assert.equal(a.coast(4050), 0);
  assert.equal(b.coast(11), -5);
  assert.equal(b.coast(100), 0);
  assert.equal(b.move(2400, 0, 104), 0);
  assert.equal(b.move(2399, 0, 107), 180);
  assert.equal(b.move(-9999, 0, 108), 479999);
  assert.equal(b.move(-9998, 0, 119), 479819);
  const precise = detail(true);
  assert.equal(precise.move(500, 0, 20), 237840);
  assert.equal(precise.coast(20), 0);
  assert.equal(precise.move(400, 0, 400), 240000);
  const absolute = pointerTravel(10, 10, 480000, 8000, true, false, 0);
  assert.equal(absolute.move(50, 299999, 20), 299999);
  assert.equal(absolute.coast(20), 0);
  const small = pointerTravel(10, 10, 480000, 8000, true, true, 0);
  assert.equal(small.move(50, 299999, 20), 1930);
  assert.equal(small.move(10, 1000, 1000), 10);
  const tuned = pointerTravel(400, 240000, 480000, 180, false, false, 0, 50);
  assert.equal(tuned.move(600, 0, 20), 222000);
  assert.equal(tuned.coast(20, 650, 50), -2.5);
  assert.equal(tuned.coast(20, 650, 140), -7);
  assert.equal(rimImpulse(10, false), -240);
  assert.equal(rimImpulse(10, true, 50), 120);
  assert.equal(rimImpulse(100000, true), 2160);
  assert.equal(rimImpulse(-100000, true), -2160);
  const sample = flickTracker(10, 0);
  sample.move(46, 60);
  assert.equal(sample.speed(60), 600);
  assert.equal(spinSpeed(sample.speed(60), 650, 100), 0);
  assert.ok(spinSpeed(sample.speed(60), 550, 100) < 0);
  sample.move(45, 61);
  assert.equal(sample.speed(62), 0);
}

console.log(
  "Motion clock, discontinuities, loops, UI refresh and control changes passed",
);
