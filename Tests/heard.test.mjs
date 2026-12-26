// What a listener sees: only the songs they can hear, held through quick
// cuts, each with one colour and one name for as long as it is there.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Heard,
  ROW,
  RULE,
  Visit,
  bands,
  heights,
  labelled,
  nameplate,
  pose,
  rememberSimple,
  simpleWanted,
  slot,
} from "../src/heard.ts";

const A = "a",
  B = "b",
  C = "c";
const deck = (id, level, playing = true) => ({ id, level, playing });
// Steps `heard` through `ms` and logs who came and went.
function run(ms, at, every = 100, heard = new Heard(), from = 0) {
  const log = [];
  for (let t = from; t <= from + ms; t += every) {
    const before = heard.live().map((k) => k.id);
    const { d, m = 1 } = at(t);
    heard.step(d, m, t);
    const after = heard.live().map((k) => k.id);
    for (const id of after) if (!before.includes(id)) log.push([t, "in", id]);
    for (const id of before) if (!after.includes(id)) log.push([t, "out", id]);
  }
  return { heard, log, ids: heard.live().map((k) => k.id) };
}

test("a loaded, paused or faded-out track is never shown", () => {
  const { ids } = run(20000, () => ({
    d: [deck(A, 0.5), deck(B, 0), deck(C, 0.6, false), deck("", 0)],
  }));
  assert.deepEqual(ids, [A]);
});
test("nothing is shown while the master is down", () => {
  assert.deepEqual(run(5000, () => ({ d: [deck(A, 0.5)], m: 0 })).ids, []);
});
test("a song enters after 400 ms of sound", () => {
  const { log } = run(5000, () => ({ d: [deck(A, 0.5)] }), 16);
  assert.equal(log.length, 1);
  assert.ok(log[0][0] >= RULE.enterMs && log[0][0] < RULE.enterMs + 40);
});
test("stabs and scratches on another deck never enter", () => {
  const { log } = run(
    20000,
    // Six seconds of it, then a rest: a loop that goes on is music.
    (t) => ({
      d: [deck(A, 0.5), deck(B, t % 9000 < 6000 && t % 500 < 150 ? 0.5 : 0)],
    }),
    16,
  );
  assert.deepEqual(
    log.map((x) => x[2]),
    [A],
  );
});
test("chopping the crossfader changes neither who is shown nor the colours", () => {
  const colours = new Set();
  const { heard, log } = run(
    20000,
    (t) => {
      const cut = t > 5000 && t % 1000 < 500;
      return {
        d: [deck(A, cut ? 0 : 0.5), deck(B, t > 5000 && !cut ? 0 : 0.5)],
      };
    },
    16,
  );
  for (const k of heard.live()) colours.add(k.color);
  assert.deepEqual(
    log.map((x) => x[1]),
    ["in", "in"],
  );
  assert.equal(colours.size, 2);
});
test("a three second drop-out stays; a song gone for longer leaves", () => {
  const drop = run(12000, (t) => ({
    d: [deck(A, t > 5000 && t < 8000 ? 0 : 0.5)],
  }));
  assert.equal(drop.log.length, 1);
  const gone = run(14000, (t) => ({
    d: [deck(A, 0.5), deck(B, t < 5000 ? 0.5 : 0)],
  }));
  const [at, what, id] = gone.log.at(-1);
  assert.deepEqual([what, id], ["out", B]);
  assert.ok(at - 5000 >= RULE.holdMs && at - 5000 < 6000, String(at - 5000));
});
test("an unloaded song leaves at once and is gone after its exit", () => {
  const { heard } = run(3000, () => ({ d: [deck(A, 0.5)] }));
  heard.step([deck(B, 0)], 1, 3100);
  assert.equal(heard.live().length, 0);
  assert.equal(heard.tracks.get(A).leaving, true);
  run(RULE.outMs + 200, () => ({ d: [deck(B, 0)] }), 50, heard, 3150);
  assert.equal(heard.tracks.size, 0);
});
test("a song that comes back while it leaves turns round in the same colour", () => {
  const { heard } = run(3000, () => ({ d: [deck(A, 0.5)] }), 16);
  const { color } = heard.tracks.get(A);
  run(300, () => ({ d: [] }), 16, heard, 3016);
  const half = heard.tracks.get(A).grow;
  assert.ok(half > 0 && half < 1);
  run(700, () => ({ d: [deck(A, 0.5)] }), 16, heard, 3332);
  assert.equal(heard.tracks.get(A).leaving, false);
  assert.ok(heard.tracks.get(A).grow > half);
  assert.equal(heard.tracks.get(A).color, color);
});
test("the same song on two decks is one rider on the louder deck", () => {
  const { heard } = run(3000, () => ({ d: [deck(A, 0.3), deck(A, 0.5)] }));
  assert.equal(heard.live().length, 1);
  assert.equal(heard.tracks.get(A).deck, 1);
});
test("a colour stays while its song moves decks and others come and go", () => {
  const { heard } = run(3000, () => ({ d: [deck(A, 0.5), deck(B, 0.5)] }));
  const color = heard.tracks.get(B).color;
  assert.notEqual(heard.tracks.get(A).color, color);
  run(
    9000,
    () => ({ d: [deck(C, 0.5), deck("", 0), deck(B, 0.5)] }),
    100,
    heard,
    3100,
  );
  assert.deepEqual(
    heard.live().map((k) => k.id),
    [B, C],
  );
  assert.equal(heard.tracks.get(B).color, color);
  assert.notEqual(heard.tracks.get(C).color, color);
});
test("a blend shows one song growing while the other shrinks", () => {
  const mix = (x) => () => ({ d: [deck(A, 0.5 * (1 - x)), deck(B, 0.5 * x)] });
  const { heard } = run(6000, mix(0.2));
  const [a, b] = [heard.tracks.get(A).size, heard.tracks.get(B).size];
  assert.ok(a > b);
  run(6000, mix(0.8), 100, heard, 6100);
  assert.ok(heard.tracks.get(A).size < a);
  assert.ok(heard.tracks.get(B).size > b);
  assert.ok(heard.tracks.get(B).size > heard.tracks.get(A).size);
});
test("sparse music is shown: a kick, a clap loop or a chopped vocal", () => {
  const gated = (on, every) => (t) => (t % every < on ? 0.5 : 0);
  // On its own it is all there is to hear, so it comes quickly.
  for (const [on, every] of [
    [250, 1000],
    [200, 500],
    [60, 480],
  ]) {
    const beat = gated(on, every);
    for (const step of [16, 100]) {
      const { log } = run(32000, (t) => ({ d: [deck(A, beat(t))] }), step);
      assert.equal(log.length, 1, `${on}/${every} at ${step}`);
      assert.ok(log[0][0] < 2500, String(log[0][0]));
    }
  }
  // Beside a steady song it has to go on for longer.
  for (const [on, every] of [
    [240, 500],
    [250, 1000],
  ]) {
    const beat = gated(on, every);
    const { log } = run(
      60000,
      (t) => ({ d: [deck(A, 0.5), deck(B, beat(t))] }),
      16,
    );
    assert.deepEqual(
      log.map((x) => x[2]),
      [A, B],
    );
    assert.ok(log[1][0] < 10000, String(log[1][0]));
  }
});
test("one click is not a song", () => {
  const { log } = run(9000, (t) => ({ d: [deck(A, t < 100 ? 0.8 : 0)] }), 16);
  assert.deepEqual(log, []);
});
test("two copies of a song out of step do not swap decks on every hit", () => {
  const heard = new Heard();
  const drum = (t) => 0.05 + 0.6 * Math.exp(-(t % 480) / 90);
  const moves = [];
  let last;
  const play = (from, ms, a, b) => {
    for (let t = from; t < from + ms; t += 16) {
      heard.step([deck(A, a * drum(t)), deck(A, b * drum(t + 240))], 1, t);
      const now = heard.tracks.get(A)?.deck;
      if (last !== undefined && now !== last) moves.push(t);
      last = now;
    }
  };
  play(0, 30000, 1, 1);
  assert.deepEqual(moves, []);
  // A real handover moves it once, to the louder copy.
  play(30000, 5000, last ? 0.8 : 0.2, last ? 0.2 : 0.8);
  assert.equal(moves.length, 1);
  assert.equal(moves[0] < 32000, true);
});
test("more songs than fit: the four shown do not blink in and out", () => {
  const ids = [..."abcdefgh"];
  for (const n of [5, 6, 8]) {
    const drift = (t) => ({
      d: ids
        .slice(0, n)
        .map((id, i) => deck(id, 0.4 + 0.08 * Math.sin(t / 4000 + i * 2))),
    });
    const { log, heard } = run(120000, drift, 50);
    assert.deepEqual(
      log.map((x) => x[1]),
      ["in", "in", "in", "in"],
    );
    assert.equal(heard.tracks.size, RULE.most);
  }
});
test("a clearly louder fifth song takes a place, with an exit and entrance", () => {
  const heard = new Heard();
  let most = 0;
  let turned = false;
  const at = (t) => ({
    d: [..."abcde"].map((id, i) =>
      deck(id, [0.5, 0.5, 0.5, 0.2][i] ?? (t > 5000 ? 0.6 : 0)),
    ),
  });
  for (let t = 0; t < 12000; t += 16) {
    const grow = heard.tracks.get("d")?.grow;
    const { d } = at(t);
    heard.step(d, 1, t);
    most = Math.max(most, heard.tracks.size);
    const k = heard.tracks.get("d");
    if (k?.bumped && k.grow > grow) turned = true;
  }
  assert.equal(most, RULE.most);
  assert.equal(turned, false);
  assert.deepEqual([...heard.tracks.keys()], ["a", "b", "c", "e"]);
});
test("every song keeps a band, and the pile stays under the names", () => {
  const full = { size: 1, grow: 1 },
    quiet = { size: 0.45, grow: 1 };
  assert.deepEqual(bands([full], 226, 260), [226]);
  for (const songs of [
    [full, quiet, quiet, quiet],
    [quiet, full],
    [full, full, full, full],
  ]) {
    const b = bands(songs, 226, 130);
    assert.ok(b.reduce((x, y) => x + y) < 130.01);
    // Even its quietest part is 0.3 of the band.
    assert.ok(Math.min(...b) * 0.3 > 4, String(b));
  }
  const [big, small] = bands([full, quiet], 226, 200);
  assert.ok(big > small * 2);
  assert.deepEqual(bands([{ size: 1, grow: 0 }], 195, 0), [0]);
});
test("a name leaves before the others move, and arrives into free space", () => {
  for (let grow = 0; grow <= 1; grow += 0.02)
    for (const still of [false, true]) {
      const { room, alpha } = nameplate(grow, still);
      if (alpha > 0) assert.equal(room, 1);
    }
  assert.deepEqual(nameplate(1, false), { room: 1, alpha: 1 });
  assert.deepEqual(nameplate(0, false), { room: 0, alpha: 0 });
  assert.ok(ROW.top + RULE.most * ROW.height < 195);
});
test("labels follow a handover: mixing in, now playing, fading out", () => {
  const { heard } = run(3000, () => ({ d: [deck(A, 0.5)] }));
  const label = (id) => heard.tracks.get(id).label;
  assert.equal(label(A), "Now playing");
  run(3000, () => ({ d: [deck(A, 0.5), deck(B, 0.1)] }), 100, heard, 3100);
  assert.equal(label(A), "Now playing");
  assert.equal(label(B), "Mixing in");
  run(6000, () => ({ d: [deck(A, 0.05), deck(B, 0.5)] }), 100, heard, 6200);
  assert.equal(label(A), "Fading out");
  assert.equal(label(B), "Now playing");
});
test("a teased song that never led is fading out, not mixing in", () => {
  // A silent finish, and one that is only turned down, stay truthful.
  for (const end of [0, 0.03]) {
    const heard = new Heard();
    const said = [];
    for (let t = 0; t < 16000; t += 50) {
      const tease = t < 3000 ? 0 : t < 6000 ? 0.2 : end;
      heard.step([deck(A, 0.5), deck(B, 0.5), deck(C, tease)], 1, t);
      const k = heard.tracks.get(C);
      if (k && said.at(-1)?.[1] !== k.label) said.push([t, k.label]);
    }
    assert.deepEqual(said.map((x) => x[1]).slice(0, 2), [
      "Mixing in",
      "Fading out",
    ]);
    assert.ok(said[1][0] < 8500, String(said[1][0]));
    if (!end) assert.equal(said.length, 2);
  }
});
test("everything cut to silence is fading out", () => {
  const { heard } = run(8000, (t) => ({
    d: [A, B, C].map((id, i) => deck(id, t > i * 1000 && t < 5000 ? 0.5 : 0)),
  }));
  assert.deepEqual(
    heard.live().map((k) => k.label),
    ["Fading out", "Fading out", "Fading out"],
  );
});
test("after a hard cut the words catch up in about a second", () => {
  const cut = (t) => ({
    d: [deck(A, t < 5000 ? 0.5 : 0), deck(B, t < 5000 ? 0 : 0.5)],
  });
  const { heard } = run(6100, cut, 16);
  assert.equal(heard.tracks.get(A).label, "Fading out");
  assert.equal(heard.tracks.get(B).label, "Now playing");
});
test("chops and clap loops do not make the words flicker", () => {
  for (const [on, every] of [
    [500, 1000],
    [250, 1000],
  ]) {
    const heard = new Heard();
    let changes = 0,
      last = "";
    for (let t = 0; t < 40000; t += 16) {
      const hit = t % every < on;
      heard.step([deck(A, 0.5), deck(B, hit ? 0.5 : 0)], 1, t);
      const now = heard.tracks.get(B)?.label ?? "";
      if (now && last && now !== last) changes++;
      last = now;
    }
    assert.ok(changes <= 1, String(changes));
  }
});
test("three equal songs are all playing, none of them fading out", () => {
  const { heard } = run(4000, () => ({ d: [deck(A, 0.5)] }));
  run(4000, () => ({ d: [deck(A, 0.5), deck(B, 0.5)] }), 100, heard, 4100);
  const all = () => ({ d: [deck(A, 0.5), deck(B, 0.5), deck(C, 0.45)] });
  run(8000, all, 100, heard, 8200);
  assert.deepEqual(
    heard.live().map((k) => k.label),
    ["Now playing", "Now playing", "Now playing"],
  );
});
test("a quiet layer stops saying mixing in after thirty seconds", () => {
  const { heard } = run(40000, () => ({ d: [deck(A, 0.5), deck(B, 0.1)] }));
  // Both started together, so B arrived as the newcomer and never led.
  assert.equal(heard.tracks.get(B).label, "Now playing");
});
test("coming back to a hidden tab drops songs that ended meanwhile", () => {
  const { heard } = run(3000, () => ({ d: [deck(A, 0.5), deck(B, 0)] }));
  run(1200, () => ({ d: [deck(A, 0), deck(B, 0.5)] }), 16, heard, 300000);
  assert.deepEqual(
    heard.live().map((k) => k.id),
    [B],
  );
});

test("a private or untitled track never gives its title away", () => {
  const song = { title: "Unreleased", artist: "Somebody" };
  assert.deepEqual(labelled(song), song);
  const secret = { title: "Secret song", artist: "", secret: true };
  assert.deepEqual(labelled({ ...song, privateTrack: true }), secret);
  assert.deepEqual(labelled({ ...song, privateList: true }), secret);
  assert.deepEqual(labelled({ title: "  ", artist: "Somebody" }), secret);
  assert.deepEqual(labelled(undefined), secret);
  assert.ok(
    !JSON.stringify(labelled({ ...song, privateTrack: true })).includes("Un"),
  );
});

test("the simple view is the default, and the choice is remembered", () => {
  const saved = new Map();
  const store = {
    getItem: (k) => saved.get(k) ?? null,
    setItem: (k, v) => saved.set(k, v),
  };
  assert.equal(simpleWanted(store), true);
  rememberSimple(false, store);
  assert.equal(simpleWanted(store), false);
  rememberSimple(true, store);
  assert.equal(simpleWanted(store), true);
  const blocked = {
    getItem() {
      throw Error("blocked");
    },
    setItem() {
      throw Error("blocked");
    },
  };
  assert.equal(simpleWanted(blocked), true);
  rememberSimple(false, blocked);
});
test("only a listener without a deck sees the simple page", () => {
  const me = "dj-9";
  const sees = (s, joining) => new Visit().simple(s, joining, true);
  const seat = (access, decks = [], extra = {}) => ({
    room: {
      role: me,
      group: { people: [{ role: me, access }], ended: null },
      ...extra,
    },
    view: { board: { decks } },
  });
  assert.equal(sees(seat("listener"), false), true);
  for (const access of ["member", "moderator", "owner"])
    assert.equal(sees(seat(access), false), false);
  assert.equal(sees(seat("listener", [{ owner: me }]), false), false);
  assert.equal(sees(seat("listener", [{ owner: "dj-1" }]), false), true);
  // Passed to this person by name: they need the deck to accept it.
  const passed = { owner: "dj-1", offered: true, recipient: me };
  assert.equal(sees(seat("listener", [passed]), false), false);
  assert.equal(
    sees(seat("listener", [{ ...passed, recipient: null }]), false),
    true,
  );
  // Replays and solo practice keep the desk, except on the way into a room.
  assert.equal(sees({ ...seat("listener"), review: {} }, false), false);
  const solo = { room: { role: "solo" }, view: { board: { decks: [] } } };
  assert.equal(sees(solo, false), false);
  assert.equal(sees(solo, true), true);
  assert.equal(sees(seat("member"), true), false);
});

test("a listener keeps the simple page when the list of people empties", () => {
  const me = "dj-9";
  const desk = (people, role = me) => ({
    room: { role, group: people && { people } },
    view: { board: { decks: [] } },
  });
  const listener = [{ role: me, access: "listener" }];
  const visit = new Visit();
  assert.equal(visit.simple(desk([]), false, true), false);
  assert.equal(visit.simple(desk(listener), false, true), true);
  // The room ended, then a rejoin under a new role, then Leave.
  assert.equal(visit.simple(desk([]), false, true), true);
  assert.equal(visit.simple(desk(listener, "dj-4"), false, true), true);
  assert.equal(visit.simple(desk(undefined, "solo"), false, true), true);
  // Given DJ access, they get the desk, also once that room ends.
  assert.equal(visit.simple(desk(listener), false, true), true);
  const dj = [{ role: me, access: "member" }];
  assert.equal(visit.simple(desk(dj), false, true), false);
  assert.equal(visit.simple(desk([]), false, true), false);
  // Leaving from the DJ view returns to practice, with no simple page.
  assert.equal(visit.simple(desk(listener), false, false), true);
  assert.equal(visit.simple(desk(undefined, "solo"), false, false), false);
  assert.equal(visit.simple(desk(undefined, "solo"), false, true), false);
});

test("songs share the lane evenly and arrive from the right", () => {
  assert.equal(slot(0, 1), 0.5);
  assert.deepEqual([slot(0, 2), slot(1, 2)], [0.27, 0.73]);
  assert.deepEqual([slot(0, 4), slot(3, 4)], [0.125, 0.875]);
  const start = pose(0, false, false),
    middle = pose(0.5, false, false),
    end = pose(1, false, false);
  assert.ok(start.x > middle.x && middle.x > 0);
  assert.ok(middle.lift > 0);
  assert.deepEqual(end, { x: 0, lift: 0, tilt: 0, alpha: 1 });
  const out = pose(0.5, true, false);
  assert.ok(out.x < 0 && out.lift < 0);
});
test("reduced motion only fades", () => {
  for (const leaving of [false, true])
    for (const grow of [0, 0.3, 0.7, 1])
      assert.deepEqual(pose(grow, leaving, true), {
        x: 0,
        lift: 0,
        tilt: 0,
        alpha: grow,
      });
});

test("a wave is read from the four-byte picture at a steady rate", () => {
  const bins = new Uint8Array(400 * 4);
  bins.fill(255, 200 * 4);
  const h = heights(bins, 40);
  assert.equal(h.length, 40 * RULE.rate);
  assert.ok(h[5 * RULE.rate] === 0);
  assert.ok(h[30 * RULE.rate] > 0.9 && h[30 * RULE.rate] <= 1);
  assert.equal(heights(new Uint8Array(), 40).length, 0);
  assert.equal(heights(bins, 0).length, 0);
});
