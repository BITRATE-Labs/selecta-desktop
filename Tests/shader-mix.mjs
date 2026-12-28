// The Director against made-up mixes: tracks built from a list of sections and
// a DJ who moves faders, EQ, loops and tempo at known beats. What counts is
// what the room hears: no drop from a cued deck, none that was called off, and
// the right one on its frame.
import assert from "node:assert/strict";
import console from "node:console";
import { URL } from "node:url";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { director, MOSH, SHATTER, suits } from "../src/shader/director.ts";
import { cells, defaultSplit } from "../src/shader/cells.ts";
import { nextLanding } from "../src/shader/mix.ts";
import { replay } from "../src/shader/replay.ts";
import { landingsOf, listener } from "../src/shader/signals.ts";
import { coverTint, keyTint, tintOf, wearTints } from "../src/shader/tint.ts";
import { analyse, music } from "../src/stage-music.ts";

// Every motion preserves the same share for each deck. Test several points
// around the cycle with unequal levels, including a pause in the middle.
for (const count of [2, 3, 4])
  for (const mode of ["fixed", "rotate", "drift"]) {
    const parts = cells(),
      voices = Array.from({ length: count }, (_, i) => ({
        joins: true,
        stays: true,
        loud: 1 - i * 0.18,
        id: String(i),
      }));
    const split = { ...defaultSplit, mode, bars: 8, edge: 0, tint: 50 };
    const { meet, at } = parts.state;
    const marks = [];
    for (let step = 0; step <= 8; step++) {
      parts.frame(step ? 4 : 32, voices, split);
      const here = [...meet];
      parts.frame(0, voices, split);
      assert.deepEqual([...meet], here);
      marks.push(here[2]);
      const seen = Array(count).fill(0);
      for (let i = 0; i < 10000; i++) {
        const x = ((i % 100) + 0.5) / 50 - 1,
          y = (Math.floor(i / 100) + 0.5) / 50 - 1;
        const turn =
          Math.atan2(x - meet[0], y - meet[1]) / (2 * Math.PI) - meet[2];
        let n = 0;
        while (n + 1 < count && at[3 * n + 3] <= turn - Math.floor(turn)) n++;
        seen[n]++;
      }
      seen.forEach((total, i) =>
        assert.ok(
          Math.abs(total / 10000 - at[i * 3 + 2]) < 0.013,
          mode + " area",
        ),
      );
    }
    assert.ok(Math.abs(marks[0] - marks.at(-1)) < 0.00001);
    if (mode === "fixed") assert.equal(new Set(marks).size, 1);
    if (mode === "rotate")
      assert.ok(Math.abs(marks[2] - marks[0] - 0.25) < 0.00001);
    if (mode === "drift") assert.ok(marks[2] > marks[0] && marks[6] < marks[0]);
    assert.deepEqual(parts.state.division, split);
    parts.frame(1, voices, { ...split, mode: "off" });
    assert.equal(parts.state.decks.length, count);
    assert.equal(parts.state.division.mode, "off");
    parts.frame(0, voices);
    assert.deepEqual(parts.state.division, defaultSplit);
  }

const ids = Object.keys(suits).sort();
const bpm = 174,
  beat = (48000 * 60) / bpm,
  PER = 8;
/** "64 full, 32 quiet" as a waveform: peak, bass, mids and highs. */
function track(...sections) {
  const bytes = [];
  for (const [beats, kind] of sections)
    for (let i = 0; i < beats * PER; i++)
      bytes.push(
        ...(kind === "full" ? [240, 220, 160, 150] : [130, 18, 110, 90]),
      );
  return { bins: Uint8Array.from(bytes), beats: bytes.length / 4 / PER };
}
const long = () => track([400, "full"]);
/** Its drop is at beat 64. */
const riser = () => track([64, "quiet"], [336, "full"]);

let clock = 1e7,
  loads = 0;
/**
 * Plays `beats` of a mix. Each deck starts as given; `moves(b, decks, desk)` is
 * the DJ, called at 60 a second with the beats that have passed. `now` in the
 * log is beats of real time at the starting tempo.
 */
function mix(beats, given, moves = () => {}, { seed = 1, deaf = false } = {}) {
  const ears = listener(),
    direct = director(seed),
    desk = { cross: 0 },
    smooth = [],
    smoothGain = [];
  const decks = given.map((d) => ({
    ...{ id: "t" + ++loads, rev: 1, at: 0, fader: 0, low: 1, speed: 1 },
    ...{ playing: true, loop: null, assign: 0, drop: 0, parts: 31 },
    ...d,
  }));
  const log = [];
  clock += 1e5;
  Object.assign(music, { decks: [], lead: -1, showBeat: 0, playing: false });
  for (let f = 0; f < (beats * 60 * 60) / bpm; f++) {
    const now = (f * bpm) / 3600,
      t = clock + (f * 1000) / 60;
    moves(now, decks, desk);
    const raws = decks.map((d) => {
      const i = Math.floor(d.at * PER) * 4,
        side = d.assign * desk.cross;
      if (!d.playing || !d.speed || i < 0) return [0, 0, 0];
      const gain = d.fader * (side < 0 ? 1 + side : 1);
      const at = (k) => ((d.track.bins[i + k] ?? 0) / 255) * gain;
      return [Math.max(at(2), at(1) * d.low), at(1) * d.low, at(3)];
    });
    if (f % 2 === 0) {
      const db = (k) =>
        Math.max(
          -110,
          20 * Math.log10(Math.hypot(...raws.map((r) => r[k])) + 1e-6) - 12,
        );
      const [low, high] = [deaf ? -80 : db(1), db(2)];
      const row = [low, low, low, high, high, high, high, high];
      ears.hear(
        {
          hops: f % 6 ? [row, row, row] : [row, row, row, row],
          ...{ fine: Array(64).fill(-30), wave: Array(256).fill(0) },
        },
        t,
      );
    }
    analyse(music, {
      ...{ t, count: decks.length, cross: desk.cross },
      master: Math.max(...raws.map((r) => r[0])),
      spectrum: Array(30).fill(raws.some((r) => r[0] > 0.001) ? -20 : -120),
      view: (i) => {
        const d = decks[i],
          raw = raws[i][0],
          v = smooth[i] ?? 0;
        smooth[i] = v + (raw - v) * (raw > v ? 0.24 : 0.046);
        const tempo = d.tempo ?? 1;
        return {
          ...{ index: i, id: d.id, rev: d.rev, playing: d.playing, raw },
          ...{ length: d.track.beats * beat, pos: d.at * beat, grid: 0 },
          ...{
            bpm: bpm * tempo,
            beat: d.gridless ? 0 : beat,
            drop: d.drop * beat,
          },
          ...{ level: smooth[i], heard: true },
          ...{
            speed: d.speed * tempo,
            fader: d.fader,
            low: d.low,
            parts: d.parts,
          },
          ...{
            loop_in: (d.loop?.[0] ?? 0) * beat,
            loop_out: (d.loop?.[1] ?? 0) * beat,
          },
          ...{ bins: d.blind ? undefined : d.track.bins, key: d.key ?? "" },
          hasGrid: d.hasGrid,
          tints: d.tints,
        };
      },
    });
    const feed = ears.frame(t, music),
      plan = direct(feed.signal, ids);
    log.push({
      ...{ now, s: { ...feed.signal }, plan, music: music.playing },
      ...{ tints: [...feed.tints], cells: cellsOf(feed) },
      decks: decks.map((d, i) => ({
        ...{ at: d.at, low: d.low, playing: d.playing, track: d.track },
        audible: music.decks[i].audible,
        // Off for longer than one meter reading.
        gain: (smoothGain[i] = Math.max(
          d.playing ? d.fader * Math.min(1, 1 + d.assign * desk.cross) : 0,
          (smoothGain[i] ?? 0) - 0.12,
        )),
      })),
    });
    for (const d of decks) {
      if (!d.playing) continue;
      const before = d.at;
      d.at += (d.speed * (d.tempo ?? 1) * bpm) / 3600;
      if (d.loop && before < d.loop[1] && d.at >= d.loop[1])
        d.at -= d.loop[1] - d.loop[0];
    }
  }
  check(log);
  return read(log);
}
/** The cells by track: their size, colours and place. */
const cellsOf = ({ cells: { decks, at, inks, meet } }) => ({
  meet: [...meet],
  /** How they were at the last drop. */
  then: at.slice(12).join(),
  list: decks.map((deck, i) => ({
    ...{ deck, from: at[i * 3], lit: at[i * 3 + 1], size: at[i * 3 + 2] },
    ink: [...inks.slice(i * 6, i * 6 + 6)],
  })),
});
/** Two colours nobody takes for one. */
const differ = (a, b) => {
  const [x, y] = [a, b].map((c) =>
    c.slice(0, 3).map((v) => v / Math.max(...c.slice(0, 3))),
  );
  return Math.hypot(...x.map((v, i) => v - y[i])) > 0.5;
};
/** True of any mix at all. */
function check(log) {
  let changed = -99;
  // Cells grow and shrink. None is ever there or gone from one picture to the
  // next, none changes its colour, and the logo never covers where they meet.
  log.forEach(({ cells: { list, meet } }, i) => {
    assert.ok(list.length <= 4);
    assert.ok(
      !list.length || Math.abs(list.reduce((a, c) => a + c.size, 0) - 1) < 1e-5,
    );
    assert.ok(meet[3] === 0 || meet[1] < -0.55, "the point is behind the logo");
    list.forEach((c, n) => {
      assert.ok(!n || c.from >= list[n - 1].from);
      for (const o of list.slice(0, n))
        assert.ok(differ(c.ink, o.ink), "alike");
    });
    if (!i) return;
    const was = log[i - 1].cells.list;
    for (const c of list) {
      const old = was.filter((o) => o.deck === c.deck);
      const near = Math.min(...old.map((o) => Math.abs(o.size - c.size)));
      if (was.length)
        assert.ok(near < 0.1 || c.size < 0.1, `jumps to ${c.size}`);
      if (
        old.length === 1 &&
        list.filter((o) => o.deck === c.deck).length === 1
      )
        assert.ok(
          c.size < 0.1 ||
            c.ink.every((x, k) => Math.abs(x - old[0].ink[k]) < 1e-4),
          "another colour",
        );
    }
    for (const o of was)
      if (!list.some((c) => c.deck === o.deck))
        assert.ok(o.size < 0.01 || !list.length, `gone at ${o.size}`);
  });
  log.forEach(({ s, plan, now }, i) => {
    assert.ok(plan.mix >= 0 && plan.mix <= 1);
    assert.notEqual(plan.from, plan.scene);
    const was = log[i - 1]?.plan;
    if (!was) return;
    if (was.opens) assert.ok(was.mix <= 0.76, "opened early " + was.mix);
    // A wind-up that is called off goes back; it never counts as a change.
    const back = was.opens && was.from === plan.scene && !plan.from,
      hit = was.from && plan.flew === 0,
      // A drop out of nowhere starts well open.
      hit0 = !was.from && plan.flew === 0;
    if (was.opens && !plan.opens && !back)
      assert.ok(s.drops > log[i - 1].s.drops, "opened without a hit");
    if (back) assert.ok(was.mix < 0.06, "shut with a jump, " + was.mix);
    // It never runs backwards or skips, but for the hit.
    if (was.from && plan.from && !plan.opens)
      assert.ok(plan.mix > was.mix - 1e-6 && plan.mix - was.mix < 0.12);
    if (plan.from && !was.from) assert.ok(plan.mix < 0.06 || hit0);
    const began = plan.scene !== was.scene && !back;
    if ((hit && was.opens) || (began && !plan.opens)) {
      assert.ok(now - changed > 13, `changed at ${changed} and ${now}`);
      changed = now;
    }
  });
}
function read(log) {
  const events = [];
  const add = (kind, i, more) =>
    events.push({ kind, now: log[i].now, ...more });
  for (let i = 1; i < log.length; i++) {
    const [a, b] = [log[i - 1], log[i]];
    if (b.s.moments > a.s.moments)
      add(b.s.moment, i, { deck: b.s.momentDeck, frame: i });
    if (b.plan.opens && !a.plan.opens) add("grow", i);
    if (a.plan.opens && !b.plan.opens)
      add(b.plan.scene === a.plan.scene ? "open" : "shut", i);
    else if (b.plan.scene !== a.plan.scene && !b.plan.opens)
      add("change", i, { how: b.plan.kind });
  }
  const list = (...kinds) => events.filter((e) => kinds.includes(e.kind));
  return { log, events, list, at: (n) => log.findLast((x) => x.now <= n) };
}
const kinds = (m) => m.events.map((e) => e.kind).join(" ");
// The first deck has played a while; the second comes in at 16, drops at 80.
const L = 80;
const blend = (change = () => {}, second = {}, more) =>
  mix(
    112,
    [
      { track: long(), at: 40, fader: 1 },
      { track: riser(), at: -16, ...second },
    ],
    (b, decks, desk) => {
      decks[1].fader = Math.max(0, Math.min(1, (b - 24) / 8));
      change(b, decks, desk);
    },
    more,
  );
/** Does one thing once, when beat `at` comes. */
const once = (at, act) => {
  let done = false;
  return (b, ...rest) => {
    if (!done && b >= at) {
      done = true;
      act(...rest);
    }
  };
};
const dim = (s) => s.punch <= 0.5;
/** Pictures that are fully black, the way show.ts decides it. */
const black = (m) => m.log.filter(({ s }) => s.due < 0.4 && !dim(s)).length;
const ms = (beats) => (beats * 60000) / bpm;
const size = (x, deck) => x.cells.list.find((c) => c.deck === deck)?.size ?? 0;
const hold = (from, to, act) => (b, decks) =>
  b >= from && b < to && act(decks[1]);

// --- A cued deck that nobody hears plays through its drop.
{
  const m = blend((b, d) => (d[1].fader = 0));
  assert.equal(
    m.list("drop", "double", "grow", "swap", "cut", "gone").length,
    0,
  );
  assert.ok(m.log.every(({ s }) => s.cells < 2 && s.into < 0 && s.due === 99));
}
// --- The build comes in and its drop is heard.
{
  const m = blend();
  const [grow] = m.list("grow"),
    [open] = m.list("open"),
    [drop] = m.list("drop");
  assert.equal(m.list("drop", "double").length, 1);
  assert.ok(Math.abs(grow.now - (L - 16)) < 0.5, "began at " + grow.now);
  assert.ok(Math.abs(ms(drop.now - L)) < 34, "landed at " + drop.now);
  assert.equal(open.now, drop.now, "opens on the hit");
  assert.equal(m.list("shut").length, 0);
  assert.equal(drop.deck, 1);
  // Its cell opens with the fader and grows as its bass comes in.
  const [before, after] = [m.at(L - 4), m.at(L + 6)].map((x) => size(x, 1));
  assert.ok(m.at(L - 4).s.into === 1 && before > 0.01, "" + before);
  assert.equal(m.at(20).s.cells, 1);
  assert.ok(after > before + 0.2, `${before} to ${after}`);
  // Limit flashing saves up for it, and scenes wind up.
  assert.ok(
    m.log.every(({ now, s }) => now < L - 4 || now > L - 0.1 || s.due < 4.1),
  );
  assert.ok(m.at(L - 2).s.calm < 0.3, "the other deck still plays its bass");
  // Seconds are real seconds.
  assert.ok(Math.abs(m.at(L - 16).s.dueSec - ms(16) / 1000) < 0.05);
}
// --- The outgoing track is in its own breakdown: twice as long.
{
  const a = { track: track([80, "full"], [200, "quiet"]), at: 40, fader: 1 };
  const m = mix(100, [a, { track: riser(), at: -16 }], (b, d) => {
    d[1].fader = Math.min(1, Math.max(0, (b - 20) / 8));
  });
  const [grow] = m.list("grow");
  assert.ok(Math.abs(grow.now - (L - 32)) < 0.5, "began at " + grow.now);
  assert.ok(Math.abs(ms(m.list("drop")[0].now - L)) < 100);
  assert.equal(m.list("open").length, 1);
}

// --- Everything that calls a drop off, eight beats before it.
const off = L - 8;
for (const [name, moves, second] of [
  ["fader down", hold(off, 999, (d) => (d.fader = 0))],
  [
    "crossfader away",
    (b, d, desk) => (desk.cross = b >= off ? -1 : 0),
    { assign: 1 },
  ],
  ["a four-beat loop", once(off, (d) => (d[1].loop = [56, 60]))],
  ["a jump back", once(off, (d) => (d[1].at -= 32))],
  ["a jump past it", once(off, (d) => (d[1].at += 20))],
  ["backwards", once(off, (d) => (d[1].speed = -1))],
  ["a brake", hold(off, 999, (d) => (d.speed = Math.max(0, d.speed - 0.02)))],
  ["stopped", once(off, (d) => (d[1].playing = false))],
  [
    "ejected",
    once(off, (d) =>
      Object.assign(d[1], {
        id: "x" + ++loads,
        track: long(),
        at: 0,
        playing: false,
      }),
    ),
  ],
]) {
  const m = blend(moves, second);
  const fired = m.list("drop", "double").filter((e) => e.now < 110);
  assert.equal(fired.length, 0, `${name}: ${kinds(m)}`);
  assert.equal(m.list("grow").filter((e) => e.now < off).length, 1, name);
  const shut = m.list("shut")[0];
  assert.ok(shut && shut.now - off < 5, `${name}: shut at ${shut?.now}`);
  assert.equal(m.list("open").length, 0, name);
  // The scene that was on is back, and nothing was used up.
  const old = m.at(L - 17).plan.scene;
  assert.equal(m.log.find((x) => x.now >= shut.now).plan.scene, old, name);
  assert.ok(m.at(L - 0.2).s.due === 99, name + ": no scene winds up");
}
// --- Called off at the last moment: the meters have not settled yet.
for (const left of [1, 0.5]) {
  const m = blend(hold(L - left, 999, (d) => (d.fader = 0)));
  assert.equal(m.list("drop", "double").length, 0, left + ": " + kinds(m));
}
// --- A second drop right behind the first: the picture does not go black for it.
{
  const two = () => track([32, "full"], [32, "quiet"], [200, "full"]);
  const m = mix(84, [
    { track: two(), at: 0, fader: 1 },
    { track: two(), at: -1, fader: 1 },
  ]);
  assert.equal(m.list("drop", "double").length, 1, kinds(m));
  const hit = m.log.findIndex(({ s }) => s.drops);
  assert.ok(m.log.slice(hit).every(({ s }) => s.due === 99));
}
// --- The jump back is a second chance, on its own bar line.
{
  const m = mix(
    140,
    [
      { track: long(), at: 40, fader: 1 },
      { track: riser(), at: -16 },
    ],
    (b, d) => {
      d[1].fader = Math.max(0, Math.min(1, (b - 24) / 8));
      if (b >= off && b < off + 0.017) d[1].at -= 32;
    },
  );
  const drops = m.list("drop");
  assert.equal(drops.length, 1, kinds(m));
  assert.ok(Math.abs(drops[0].now - (L + 32)) < 1.1, "" + drops[0].now);
  assert.equal(m.list("grow").length, 2);
}
// --- A loop let go four beats out: too late to wind up again, the hit cuts.
{
  const m = blend((b, d) => (d[1].loop = b >= 68 && b < 78 ? [52, 60] : null));
  assert.equal(m.list("grow").length <= 2, true);
  assert.equal(m.list("drop").length, 1, kinds(m));
  const last = m.log.find((x) => x.s.drops);
  assert.ok(last.decks[1].at - 64 < 0.2 && last.decks[1].at > 63.8);
}
// --- Six per cent faster: the hit moves, and it is still on the frame.
{
  const m = blend(once(off, (d) => (d[1].tempo = 1.06)));
  const [drop] = m.list("drop");
  assert.ok(Math.abs(ms(drop.now - (off + 8 / 1.06))) < 34, "" + drop.now);
  assert.equal(m.list("shut").length, 0);
}
// --- A nudge of a few per cent to line it up is not a reason to stop.
{
  const m = blend(
    hold(off, off + 2, (d) => (d.speed = 1.03)),
    {},
  );
  assert.equal(m.list("open").length, 1);
  assert.equal(m.list("shut").length, 0);
}
// --- The bass is cut through the drop and comes in eight beats late.
{
  const m = blend((b, d) => {
    d[1].low = b > 20 && b < L + 8 ? 0 : 1;
    d[0].low = b < L + 8 ? 1 : 0;
  });
  assert.equal(m.list("drop", "double").length, 0, kinds(m));
  assert.equal(m.list("swap").length, 1, kinds(m));
  assert.ok(Math.abs(m.list("swap")[0].now - (L + 8)) < 0.2);
  // Scenes wind up in case it is swapped on the beat, but nothing goes black.
  assert.ok(m.log.every(({ now, s }) => now > L + 8 || s.due > 8 || dim(s)));
  assert.ok(m.log.every(({ now, s }) => now < L || s.due === 99));
  assert.equal(m.list("shut").length, 1);
}
// --- The bass is swapped on the drop itself, the way it is mostly done.
{
  const m = blend((b, d) => {
    d[1].low = b > 20 && b < L ? 0 : 1;
    d[0].low = b < L ? 1 : 0;
  });
  assert.equal(m.list("drop").length, 1, kinds(m));
  assert.ok(Math.abs(ms(m.list("drop")[0].now - L)) < 60);
  assert.equal(m.list("open").length, 1);
  assert.equal(m.list("swap").length, 0);
  assert.ok(Math.abs(m.at(L - 4).s.due - 4) < 0.1, "scenes wind up for it");
  assert.equal(m.list("drop").length && m.at(L + 0.2).s.punch, 1);
}
// --- The same with the old bass out two beats early: black before the hit.
{
  const m = blend((b, d) => {
    d[1].low = b > 20 && b < L ? 0 : 1;
    d[0].low = b < L - 2 ? 1 : 0;
  });
  assert.equal(m.list("drop").length, 1, kinds(m));
  assert.ok(black(m) >= 7, "" + black(m));
}
// --- Everything pulled out for the last beats: dark, and it still lands.
for (const out of [1, 2, 4]) {
  const m = blend((b, d) => {
    if (b >= L - out && b < L) d[0].fader = d[1].fader = 0;
    else if (b > 32) d[0].fader = d[1].fader = 1;
  });
  assert.equal(m.list("drop").length, 1, out + ": " + kinds(m));
  assert.ok(ms(m.list("drop")[0].now - L) < 80);
  assert.equal(m.list("open").length, 1, out + ": " + kinds(m));
  assert.ok(m.at(L - out / 2).s.hush && black(m) >= 7, out + "");
  assert.ok(Math.abs(m.at(L - 0.5).s.due - 0.5) < 0.1);
}
// --- A track teased far below the other one gets no drop.
for (const fader of [0.05, 0.1]) {
  const m = blend((b, d) => (d[1].fader = Math.min(d[1].fader, fader)));
  assert.equal(m.list("grow", "drop", "double").length, 0, kinds(m));
  assert.ok(m.log.every(({ s }) => s.due === 99));
}
// --- A loop roll into the drop keeps the window, and so does the hit. Rolled
// on for too long, it closes.
for (const [from, long, slip] of [
  [4, 4, true],
  [1, 1, true],
  [4, 2, false],
  [2, 30, false],
]) {
  let ghost;
  const m = blend((b, d) => {
    if (b < L - from) return;
    if (!ghost) ghost = d[1].at - b;
    if (b < L - from + long) d[1].loop ??= [Math.floor(d[1].at), 0];
    else if (d[1].loop) {
      d[1].loop = null;
      if (slip) d[1].at = ghost + b;
    }
    if (d[1].loop) d[1].loop[1] = d[1].loop[0] + 1;
  });
  const name = `roll ${from} ${long} ${slip}: ` + kinds(m);
  if (long > 8) {
    assert.equal(m.list("open").length, 0, name);
    assert.equal(m.list("shut").length, 1, name);
    continue;
  }
  assert.equal(m.list("shut").length, 0, name);
  assert.equal(m.list("open").length, 1, name);
  const { decks } = m.log[m.list("drop")[0].frame];
  assert.ok(Math.abs(ms(decks[1].at - 64)) < 60, name + decks[1].at);
  if (slip) assert.ok(black(m) >= 7, name);
}
// --- Its bass is there all along and another deck falls quiet on the beat:
// the scene opens, without the full black and flash.
{
  const m = mix(
    100,
    [
      { track: track([120, "full"], [200, "quiet"]), at: 40, fader: 1 },
      { track: riser(), at: -16 },
    ],
    (b, d) => (d[1].fader = Math.max(0, Math.min(0.8, (b - 24) / 8))),
  );
  assert.equal(m.list("open").length, 1, kinds(m));
  assert.ok(m.at(L + 0.2).s.punch < 0.6, "" + m.at(L + 0.2).s.punch);
}
// --- The old track is out before the drop: still the new one's own colour.
for (const early of [4, 8, 16]) {
  const m = blend((b, d) => (d[0].fader = b < L - early ? 1 : 0));
  assert.equal(m.list("drop").length, 1, kinds(m));
  assert.ok(m.at(L + 0.5).plan.tinted, early + " beats");
}
// --- One deck alone whose build keeps a kick: the waveform is enough.
{
  const light = track([64, "full"], [64, "quiet"], [128, "full"]);
  for (let i = 64 * PER; i < 128 * PER; i++) light.bins[i * 4 + 1] = 110;
  const m = mix(140, [{ track: light, at: 0, fader: 1 }]);
  const [drop] = m.list("drop").filter((e) => e.now > 100);
  assert.ok(Math.abs(ms(drop.now - 128)) < 60, "" + drop.now);
  assert.ok(black(m) >= 7);
}
// --- The fader goes up on the drop, without a build anyone heard.
{
  const m = blend((b, d) => {
    d[1].fader = b < L ? 0 : 1;
    d[0].fader = b < L ? 1 : 0;
  });
  assert.equal(m.list("drop").length, 1, kinds(m));
  assert.ok(ms(m.list("drop")[0].now - L) < 120, "" + m.list("drop")[0].now);
  assert.equal(m.list("grow", "cut").length, 0);
}
// --- Nothing to go by.
for (const [name, second] of [
  ["no waveform", { blind: true }],
  ["no grid", { gridless: true }],
  ["a tempo without a grid", { hasGrid: false }],
]) {
  const m = blend(undefined, second);
  assert.equal(m.list("grow", "drop", "double").length, 0, name + kinds(m));
  assert.ok(
    size(m.at(60), 1) > 0.01 && m.at(60).s.into === 1,
    name + ": still has a cell",
  );
}
// --- A drop mark in the wrong place: the waveform is right.
{
  const m = blend(undefined, { drop: 56 });
  assert.ok(Math.abs(ms(m.list("drop")[0].now - L)) < 34);
}
// --- With a kick all through, the waveform cannot tell. The mark can, but only
// where the bass really grows.
for (const drop of [64, 40]) {
  const even = track([64, "full"], [336, "full"]);
  for (let i = 0; i < 64 * PER; i++) even.bins[i * 4 + 1] = 150;
  const m = blend(undefined, { track: even, drop });
  assert.equal(m.list("drop", "open").length, drop === 64 ? 2 : 0, kinds(m));
}
// --- The waveform promises bass and none comes.
{
  const m = blend(undefined, {}, { deaf: true });
  assert.equal(m.list("drop", "double", "open").length, 0, kinds(m));
  assert.equal(m.list("shut").length, 1);
}
// --- Two drops at once, and two that are not.
for (const apart of [0, 2]) {
  const m = mix(
    112,
    [
      {
        track: track([80, "full"], [40, "quiet"], [200, "full"]),
        at: 40,
        fader: 1,
      },
      { track: riser(), at: -16 - apart },
    ],
    (b, d) => (d[1].fader = Math.max(0, Math.min(1, (b - 24) / 8))),
  );
  assert.equal(m.list("double").length, apart ? 0 : 1, kinds(m));
  assert.equal(m.list("drop", "double").length, 1, kinds(m));
  assert.ok(Math.abs(ms(m.list("drop", "double")[0].now - L)) < 100);
  if (!apart) {
    const { plan, s } = m.at(L + 0.3);
    assert.ok(
      plan.flew >= 0 || plan.force > 0 || plan.scene === "glitch",
      "the halves slam shut, or a full break",
    );
    // Each track keeps its own cell, before the hit and after.
    const hit = m.list("double")[0].frame;
    for (let f = hit - 60; f < hit + 480; f++)
      assert.equal(m.log[f].s.cells, 2, "both stay, " + (f - hit));
    assert.ok(Math.abs(size(m.at(L + 8), 0) - 0.5) < 0.1);
    assert.equal(s.broke, 0, "two are not broken into shards");
    assert.ok(s.drops === 1);
  }
}
// --- Cut from one deck to the other in a beat, by either fader.
for (const byCross of [false, true]) {
  const m = mix(
    64,
    [
      { track: long(), at: 40, fader: 1, assign: -1 },
      { track: long(), at: 40, assign: 1 },
    ],
    (b, d, desk) => {
      if (byCross) {
        d[1].fader = b > 38 ? 1 : 0;
        desk.cross = b < 40 ? -1 : 1;
      } else {
        d[0].fader = b < 40 ? 1 : 0;
        d[1].fader = b < 40 ? 0 : 1;
      }
    },
  );
  assert.equal(m.list("cut").length, 1, kinds(m));
  assert.ok(m.list("cut")[0].now - 40 < 0.6, "" + m.list("cut")[0].now);
  assert.equal(m.list("gone", "drop", "swap").length, 0, kinds(m));
  const change = m.list("change").find((e) => e.now === m.list("cut")[0].now);
  // The picture breaks on that very frame and is gone within a beat.
  assert.ok(change.how === SHATTER || change.how === MOSH, "" + change.how);
  const gone = m.log.find((x) => x.now > change.now && !x.plan.from);
  assert.ok(gone.now - change.now < 1.1, "" + gone.now);
}
// --- A long blend without a drop: changes on phrase lines, then it is over.
{
  const m = mix(
    192,
    [
      { track: long(), at: 0, fader: 1 },
      { track: long(), at: 0 },
    ],
    (b, d) => {
      d[1].fader = Math.max(0, Math.min(1, (b - 40) / 32));
      d[0].fader = Math.max(0, Math.min(1, (136 - b) / 32));
    },
  );
  assert.equal(m.list("gone").length, 1, kinds(m));
  assert.ok(Math.abs(m.list("gone")[0].now - 137) < 3);
  assert.equal(m.list("cut", "drop", "double", "grow", "swap").length, 0);
  for (const { now } of m.list("change")) {
    const line = Math.min(now % 32, 32 - (now % 32));
    assert.ok(line < 5, "changed at " + now);
  }
  // The cell goes over from one side to the other.
  assert.ok(size(m.at(50), 1) < 0.3 && size(m.at(130), 1) > 0.7);
}
// --- A fader that is only tapped changes no colours for good.
{
  const m = blend((b, d) => (d[1].fader = b > 30 && b < 30.7 ? 1 : 0));
  assert.equal(
    m.list("grow", "drop", "cut", "gone", "swap").length,
    0,
    kinds(m),
  );
  assert.equal(m.at(50).s.cells, 1);
}
// --- Three decks at once: nobody can say whose drop it will be.
{
  const m = mix(112, [
    { track: long(), at: 40, fader: 1 },
    { track: long(), at: 40, fader: 1 },
    { track: riser(), at: -16, fader: 1 },
  ]);
  assert.equal(m.list("grow").length, 0, kinds(m));
  assert.equal(m.list("drop").length, 1, "it still lands: " + kinds(m));
  assert.equal(m.list("drop")[0].deck, 2);
}
// --- Two, three and four tracks, each with a cell as large as it is heard. They
// come in one by one, all with the same cover, and leave one by one.
for (const count of [2, 3, 4]) {
  const same = [0.6, 0.05, 0.9, 0.3, 0.02, 0.5];
  const m = mix(
    count * 32 + 40,
    Array.from({ length: count }, (_, i) => ({
      ...{ track: long(), at: 40, fader: +!i, tints: same },
    })),
    (b, d) =>
      d.forEach((x, i) => {
        const out = b - count * 32 - 8 * i;
        x.fader = b < i * 16 ? 0 : i < count - 1 && out > 0 ? 0 : 1;
      }),
  );
  for (let n = 0; n < count; n++) {
    const { list } = m.at(n * 16 + 14).cells;
    assert.equal(list.length, n + 1);
    for (const c of list)
      assert.ok(Math.abs(c.size - 1 / (n + 1)) < 0.06, "" + c.size);
  }
  // The part of the picture is the size it was given.
  const { list, meet } = m.at(count * 16 + 10).cells,
    seen = list.map(() => 0);
  for (let i = 0; i < 40000; i++) {
    const [x, y] = [
      ((i % 200) + 0.5) / 100 - 1,
      (Math.floor(i / 200) + 0.5) / 100 - 1,
    ];
    const turn = Math.atan2(x - meet[0], y - meet[1]) / (2 * Math.PI) - meet[2];
    seen[list.findLastIndex((c) => c.from <= turn - Math.floor(turn))] +=
      1 / 40000;
  }
  list.forEach((c, i) =>
    assert.ok(Math.abs(seen[i] - c.size) < 0.015, `${seen[i]} for ${c.size}`),
  );
  // Each one out: squeezed to nothing within four beats, and only one is left.
  for (let n = 0; n < count - 1; n++)
    assert.equal(size(m.at(count * 32 + 8 * n + 6), n), 0);
  assert.equal(m.log.at(-1).cells.list.length, 1);
  assert.equal(
    m.log.at(-1).cells.list[0].lit,
    0,
    "alone it has no colour of its own",
  );
}
// --- A cell follows the fader, the crossfader and the bass.
for (const [name, act] of [
  ["fader", (d) => (d[1].fader = 0.4)],
  ["crossfader", (_, desk) => (desk.cross = -0.6)],
  ["bass", (d) => (d[1].low = 0)],
]) {
  const m = mix(
    64,
    [
      { track: long(), at: 40, fader: 1 },
      { track: long(), at: 40, fader: 1, assign: 1 },
      { track: long(), at: 40, fader: 1 },
    ],
    (b, d, desk) => b > 32 && act(d, desk),
  );
  assert.ok(
    size(m.at(30), 1) > 0.28 && size(m.at(60), 1) < 0.22,
    name + size(m.at(60), 1),
  );
}
// --- Four that stop together make room for the next one.
{
  const m = mix(
    112,
    Array.from({ length: 4 }, () => ({ track: long(), at: 40, fader: 1 })),
    (b, d) => {
      if (b >= 32 && b < 40) d.forEach((x) => (x.playing = false));
      if (b >= 40 && !d[0].playing)
        Object.assign(d[0], {
          ...{ id: "next", track: long(), at: 40, playing: true },
        });
    },
  );
  assert.equal(m.at(30).s.cells, 4);
  assert.equal(m.log.at(-1).s.cells, 1, "the old ones are still there");
}
// --- Two even tracks: the music in them moves no border.
{
  const m = mix(96, [
    { track: long(), at: 40, fader: 1 },
    { track: long(), at: 40.5, fader: 1 },
  ]);
  const sizes = m.log.filter((x) => x.now > 16).map((x) => size(x, 0));
  assert.ok(Math.max(...sizes) - Math.min(...sizes) < 0.02);
}
// --- A level that hovers around audible opens no cell again and again.
for (const [low, high] of [
  [0.01, 0.045],
  [0.02, 0.09],
]) {
  const m = mix(
    96,
    [
      { track: long(), at: 40, fader: 1 },
      { track: long(), at: 40 },
    ],
    (b, d) => (d[1].fader = b % 1.4 < 0.7 ? high : low),
  );
  let turns = 0;
  m.log.forEach(
    ({ s }, i) => (turns += +(i > 0 && s.cells !== m.log[i - 1].s.cells)),
  );
  assert.ok(turns <= 2, `${high}: ${turns} times`);
}
// --- A drop on top of two or three others breaks the cells into shards.
for (const count of [2, 3]) {
  const m = mix(112, [
    ...Array.from({ length: count }, () => ({
      track: long(),
      at: 40,
      fader: 1,
    })),
    { track: riser(), at: -16, fader: 1 },
  ]);
  assert.equal(m.at(L + 0.3).s.broke, 1, "" + count);
  // Whatever the borders do from there, a shard is still the same track's.
  assert.equal(m.at(L + 0.3).cells.then, m.at(L + 8).cells.then);
  assert.notEqual(m.at(L - 1).cells.then, m.at(L + 8).cells.then);
}
// --- A third deck that is quiet, has no bass or comes in late takes nothing
// from the drop of the second.
for (const [name, third, moves] of [
  ["quiet", { fader: 0.06 }],
  ["no bass", { fader: 0.6, low: 0 }],
  ["late", {}, (b, d) => (d[2].fader = b < L - 4 ? 0 : 1)],
]) {
  const m = mix(
    112,
    [
      { track: long(), at: 40, fader: 1 },
      { track: riser(), at: -16 },
      { track: long(), at: 40, ...third },
    ],
    (b, d) => {
      d[1].fader = Math.max(0, Math.min(1, (b - 24) / 8));
      moves?.(b, d);
    },
  );
  assert.equal(m.list("open").length, 1, name + ": " + kinds(m));
  assert.ok(Math.abs(ms(m.list("drop")[0].now - L)) < 34, name);
}
// --- Paused in the build: the count waits.
{
  const m = blend((b, d) => d.forEach((x) => (x.playing = b < off)));
  assert.equal(m.list("drop", "double", "cut", "gone").length, 0, kinds(m));
}

// --- A drunk DJ, two hundred times.
let landed = 0;
for (let seed = 1; seed <= 200; seed++) {
  let r = seed * 7919;
  const rand = () => (r = (r * 48271) % 2147483647) / 2147483647;
  const some = () =>
    track(
      ...Array.from({ length: 12 }, (_, i) => [
        16 * Math.ceil(rand() * 3),
        i % 2 ? "quiet" : "full",
      ]),
    );
  const start = () => ({
    ...{ track: some(), at: 4 * Math.floor(rand() * 16), low: 1 },
    ...{ fader: rand() > 0.4 ? 1 : 0, assign: Math.floor(rand() * 3) - 1 },
  });
  let next = 4;
  const m = mix(
    96,
    Array.from({ length: 2 + (seed % 3) }, start),
    (b, decks, desk) => {
      if (b < next) return;
      next = b + rand() * 8;
      const d = decks[Math.floor(rand() * decks.length)];
      const act = Math.floor(rand() * 10);
      if (act < 3) d.fader = rand() > 0.5 ? rand() : Math.round(rand());
      else if (act < 5) d.low = Math.round(rand());
      else if (act === 5) desk.cross = Math.round(rand() * 2 - 1);
      else if (act === 6) d.playing = !d.playing;
      else if (act === 7) d.at = 4 * Math.floor(rand() * 40);
      else if (act === 8)
        d.loop = d.loop ? null : [Math.floor(d.at), Math.floor(d.at) + 4];
      else if (act === 9)
        Object.assign(d, {
          id: "f" + ++loads,
          track: some(),
          at: 0,
          loop: null,
        });
    },
    { seed },
  );
  for (const e of m.list("drop", "double")) {
    const { decks, music: on, s } = m.log[e.frame],
      { audible, gain, low, at, track: t } = decks[e.deck];
    const near = landingsOf(t.bins, PER, 0).some((b) => Math.abs(b - at) < 1);
    assert.ok(on, "a drop in silence");
    // Bass that comes back by hand is a drop too, but the ears must say so.
    if (!near) {
      assert.equal(e.kind, "drop");
      assert.ok(s.bass > 0.1, `seed ${seed}: nothing heard at ${e.now}`);
      continue;
    }
    landed++;
    assert.ok(
      audible > 0.3 && gain > 0 && low >= 0.5,
      `seed ${seed}: a drop nobody heard`,
    );
  }
}
assert.ok(landed > 40, landed + " landings");

// --- Recorded sets, where they are cut: work/slices is not in the repository.
let [opened, closed, hits] = [0, 0, 0];
/** Seconds of landings that must be caught: one deck alone, and three. */
const known = { d3: 9.1, full: 4.4 };
const folder = new URL("../work/slices/", import.meta.url);
for (const name of existsSync(folder) ? readdirSync(folder) : []) {
  const file = new URL(name + "/slice.json", folder);
  if (!existsSync(file)) continue;
  const slice = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(music, { decks: [], lead: -1, showBeat: 0, playing: false });
  const sound = replay(slice),
    direct = director(1);
  let was, plan;
  const at = [],
    bass = [],
    heard = [];
  for (let f = 0; f < slice.seconds * 60; f++) {
    const { signal: s } = sound.at((f * 1000) / 60),
      now = direct(s, ids);
    if (was && s.drops > was.drops) at.push(f / 60);
    // A track that came in and dropped: the room heard it, on its beat.
    if (was?.intro[s.momentDeck] && s.drops > was.drops && was.due < 1) {
      const d = music.decks[s.momentDeck];
      hits++;
      assert.ok(d.audible >= 0.5 && was.due < 0.2, name + " at " + f / 60);
    }
    // Whatever set it off, some deck the room hears is at a landing. Where no
    // waveform says so, the bass must have been away and come back. A slice
    // that starts from silence may take its first bass for one.
    bass.push(s.bass);
    if (
      was &&
      s.drops > was.drops &&
      f > 300 &&
      !music.decks.some(
        (d) => d.audible >= 0.5 && Math.abs(nextLanding(d) - d.beats) < 1,
      )
    )
      heard.push(f);
    if (plan?.opens && !now.opens) {
      if (now.scene === plan.scene) opened++;
      else closed++;
      assert.equal(now.scene === plan.scene, s.drops > was.drops, name);
    }
    was = { due: s.due, drops: s.drops, intro: { [s.dueDeck]: true } };
    plan = now;
  }
  const mean = (from, to) => {
    const part = bass.slice(from, to);
    return part.reduce((a, b) => a + b) / part.length;
  };
  for (const f of heard)
    assert.ok(
      mean(f - 41, f) < 0.45 &&
        mean(f - 300, f) < 0.45 &&
        mean(f, f + 20) > 0.65,
      name + ": no landing at " + f / 60,
    );
  if (known[name])
    assert.ok(
      at.some((t) => Math.abs(t - known[name]) < 0.3),
      `${name}: drops at ${at}`,
    );
}
if (hits)
  console.log(
    `real sets: ${hits} drops promised and heard, ${opened} scenes opened on one, ${closed} closed again`,
  );

// --- Colours.
assert.equal(keyTint("8A").length, 6);
assert.deepEqual(keyTint("8A"), keyTint("Am"));
assert.deepEqual(keyTint("2A"), keyTint("E♭m"));
assert.notDeepEqual(keyTint("8A"), keyTint("8B"));
assert.equal(keyTint(""), undefined);
{
  // A track without a cover or a key wears the logo that is worn.
  const plain = tintOf(1);
  const ink = [0, 1, 2, 3].map((x) => [x, x, x]);
  wearTints(ink);
  assert.deepEqual(tintOf(0), ink.slice(0, 2).flat());
  assert.deepEqual(tintOf(1), ink.slice(2).flat());
  assert.deepEqual(tintOf(0, "8A"), keyTint("8A"));
  wearTints();
  assert.deepEqual(tintOf(1), plain);
}
{
  const px = (...list) =>
    list.flatMap(([n, ...c]) =>
      Array(n)
        .fill([...c, 255])
        .flat(),
    );
  const [r, g, b, , , blue] = coverTint(
    px([100, 220, 30, 20], [60, 20, 40, 200], [96, 128, 128, 128]),
  );
  assert.ok(r > 0.9 && g < 0.1 && b < 0.1 && blue > 0.9);
  assert.equal(
    coverTint(px([256, 90, 90, 92])),
    undefined,
    "a grey cover has none",
  );
}
console.log(
  `Mixes: blends, ${landed} drops by a drunk DJ, every way out and no false hits passed`,
);
