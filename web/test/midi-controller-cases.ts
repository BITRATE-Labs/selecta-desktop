import assert from "node:assert/strict";
import test from "node:test";
import { midiTargets, pickupPreferences } from "../src/midi-controls.ts";
import type { Snapshot } from "../../src/api";
import type { Catalog } from "../../src/music";
import { response, travel, validCurve } from "../../src/input-curves.ts";
import { mismatch } from "../../src/pickup-rules.ts";
import { pickupRig } from "./midi-rig.ts";

test("the AZ eight-beat loop spans two bars and needle search stops on the last frame", () => {
  const { requests, send, deck } = pickupRig();
  send("a.eight", 1);
  send("a.needle", 1);
  send("a.needle", 0);
  assert.deepEqual(
    requests.map(({ change }) => {
      const { op, value } = change as { op: string; value: number };
      return [op, value];
    }),
    [
      ["toggle_loop", 2],
      ["seek", deck.length - 1],
      ["seek", 0],
    ],
  );
  deck.length = 0;
  send("a.needle", 1);
  assert.equal(requests.length, 3);
});

test("pad lights follow visible imports and the local changes above them", () => {
  const { controller, snapshot } = pickupRig();
  const incoming = [
    { key: "external", slot: 15 },
    { key: "hidden", slot: 1 },
    { key: "copied", slot: 2 },
    { key: "covered", slot: 3 },
  ];
  const catalog = {
    linked: { items: { track: { cues: incoming } } },
    local: {
      track: {
        cues: [{ key: "copied" }, { key: "mine", slot: 3, memory: true }],
        hidden: ["hidden"],
      },
    },
  } as unknown as Catalog;
  controller.setCatalog(catalog);
  assert.deepEqual(controller.observe(snapshot).cue_bits, [
    (1 << 15) | (1 << 3),
  ]);
  const card = {
    id: "track",
    cue_source: "dj-2",
    cue_rev: 1,
    deck_cues: {
      saved: [
        [10, null, null],
        [10, 5, null],
      ],
    },
  };
  snapshot.room = {
    role: "dj-1",
    group: { decks: [card] },
  } as unknown as Snapshot["room"];
  assert.deepEqual(controller.observe(snapshot).cue_bits, [1 << 5]);
  card.cue_rev = 0;
  assert.deepEqual(controller.observe(snapshot).cue_bits, [0]);
  snapshot.room = undefined;
  assert.deepEqual(controller.observe(snapshot).cue_bits, [
    (1 << 15) | (1 << 3),
  ]);
  controller.setCatalog(undefined);
  assert.deepEqual(controller.observe(snapshot).cue_bits, [0]);
});
test("the browser passes signed jog counts and event timing to the calibrated mixer", () => {
  const { controller, requests, snapshot } = pickupRig();
  const gesture = {
    target: "a.wheel",
    value: -7,
    bank: null,
    fine: false,
    down: true,
  };
  controller.accept(gesture, 123);
  snapshot.view.board.decks[0].playing = true;
  controller.accept({ ...gesture, target: "a.bend", value: 3 }, 132);
  assert.deepEqual(
    requests.map((r) => [
      r.turn_ms,
      r.platter,
      (r.change as { value: number }).value,
    ]),
    [
      [123, true, -7],
      [132, false, 3],
    ],
  );
});
test("ordinary cue calls use the deck preferences and hot calls stay separate", () => {
  const { requests, send } = pickupRig();
  for (const action of ["prev", "next", "prevhot", "nexthot"])
    send("a." + action, 1);
  assert.deepEqual(
    requests.map(({ cmd, action, side, forward, hot_only }) => [
      cmd,
      action,
      side,
      forward,
      hot_only,
    ]),
    [
      ["cues", "adjacent", 0, false, undefined],
      ["cues", "adjacent", 0, true, undefined],
      ["cues", "adjacent", 0, false, true],
      ["cues", "adjacent", 0, true, true],
    ],
  );
});
test("transport Cue either holds a preview or requests one timely Smart Snap", () => {
  const { controller, snapshot, requests, send } = pickupRig();
  const cue = (down: boolean, at: number) =>
    controller.accept(
      { target: "a.hold", down, value: +down, bank: null, fine: false },
      at,
    );
  cue(true, 0);
  snapshot.deck_settings = { snap_cue: true } as Snapshot["deck_settings"];
  cue(false, 5);
  assert.deepEqual(
    requests.splice(0).map((r) => (r.change as { op: string }).op),
    ["cue_on", "cue_off"],
  );
  cue(true, 10);
  cue(false, 18);
  controller.observe(snapshot, 20);
  assert.deepEqual(snapshot.navigation, [
    { op: "smart_snap", side: 0, value: 0, track: ["track", 1] },
  ]);
  assert.equal(requests.length, 0);
  delete snapshot.navigation;
  cue(true, 25);
  controller.observe(snapshot, 520);
  assert.equal(snapshot.navigation, undefined);
  send("a.start", 1);
  send("a.cue", 1);
  assert.equal((requests[0].change as { op: string }).op, "seek");
  assert.equal(requests[1].cmd, "phones");
});

function jumpRig() {
  const rig = pickupRig();
  const deck = rig.snapshot.view.board.decks[0];
  Object.assign(deck, { pos: 240000, length: 480000, marks: { bpm: 120 } });
  const hold = (direction: string, down = true, now = 0) =>
    rig.controller.accept(
      {
        target: "a.repeat" + direction,
        value: 1,
        bank: null,
        fine: false,
        down,
      },
      now,
    );
  const tick = (now: number) => rig.controller.observe(rig.snapshot, now);
  return { ...rig, deck, hold, tick };
}

test("FLX10 held jump repeats on the desktop cadence without catching up late frames", () => {
  const { hold, tick, requests } = jumpRig();
  hold("right");
  tick(214);
  assert.equal(requests.length, 1);
  tick(215);
  tick(382);
  assert.equal(requests.length, 2);
  tick(600);
  assert.equal(requests.length, 3);
  tick(1100);
  tick(1300);
  assert.equal(requests.length, 3);
  hold("left", true, 1400);
  hold("right", false, 1410);
  tick(1615);
  hold("left", false, 1616);
  tick(1830);
  assert.deepEqual(
    requests.map((r) => (r.change as { value: number }).value),
    [4, 4, 4, -4, -4],
  );
});

test("a lost FLX10 note-off cannot keep jumping for more than ten seconds", () => {
  const { hold, tick, requests } = jumpRig();
  hold("right");
  for (let now = 215; now < 10000; now += 168) tick(now);
  const count = requests.length;
  assert.equal(count, 60);
  tick(10127);
  assert.equal(requests.length, count);
});

test("FLX10 repeats stop on release, track changes, room loss and boundaries", () => {
  for (const stop of [
    (r: ReturnType<typeof jumpRig>) => r.controller.release(),
    (r: ReturnType<typeof jumpRig>) => r.controller.release(0),
    (r: ReturnType<typeof jumpRig>) => r.deck.rev++,
    (r: ReturnType<typeof jumpRig>) => (r.deck.id = "replacement"),
    (r: ReturnType<typeof jumpRig>) => (r.deck.pos = 0),
    (r: ReturnType<typeof jumpRig>) =>
      (r.snapshot.room = { online: false } as Snapshot["room"]),
    (r: ReturnType<typeof jumpRig>) => r.controller.rejected(r.requests[0]),
  ]) {
    const rig = jumpRig();
    rig.hold("left");
    stop(rig);
    rig.tick(215);
    assert.equal(rig.requests.length, 1);
  }
});

test("software locks only apply to mapped controller targets before the first input", () => {
  assert.deepEqual(midiTargets(), []);
  assert.deepEqual(midiTargets("unknown"), []);
  const two = midiTargets("FLX4");
  assert.equal(two.length, 19);
  assert.ok(!two.includes("c.pitch") && !two.includes("mix.samplelevel"));
  assert.deepEqual(midiTargets("400"), two);
  assert.deepEqual(
    midiTargets("FLX2"),
    two.filter(
      (name) =>
        !name.endsWith(".trim") &&
        name !== "mix.beatdepth" &&
        name !== "mix.blend",
    ),
  );
  for (const model of ["GRV6", "1000", "XDJ-AZ", "FLX6"]) {
    assert.deepEqual(
      midiTargets(model),
      midiTargets("FLX10").filter((name) => name !== "mix.samplelevel"),
    );
  }
  const targets = midiTargets("FLX10");
  assert.equal(new Set(targets).size, 34);
  assert.ok(targets.includes("d.pitch") && targets.includes("mix.samplelevel"));
  const sampler = midiTargets("FLX6", [3, 1, 2, 0], true);
  assert.equal(new Set(sampler).size, 28);
  assert.ok(sampler.includes("mix.samplelevel") && sampler.includes("d.fader"));
  assert.deepEqual(
    sampler.filter((t) => t.startsWith("a.")),
    ["a.pitch"],
  );
  assert.deepEqual(
    pickupPreferences({ overrides: { "a.play": "catch", "a.trim": "catch" } }),
    { mode: "instant", overrides: { "a.trim": "catch" } },
  );
});
test("input curves keep both MIDI detents neutral and leave unrelated controls alone", () => {
  const { controller, requests, send } = pickupRig();
  const cross = [44, 48, 50, 52, 56];
  const fader = [3, 10, 30, 60, 82];
  controller.setPickup({
    mode: "instant",
    overrides: {},
    curves: { "mix.cross": cross, "a.fader": fader },
  });
  send("mix.cross", 63 / 127);
  send("mix.cross", 64 / 127);
  send("mix.cross", 0.1);
  send("a.fader", 0.5);
  send("mix.master", 0.5);
  send("a.fader", 0);
  send("a.fader", 1);
  const values = requests.map(
    ({ change }) => (change as { value: number }).value,
  );
  assert.deepEqual(values.slice(0, 2), [0, 0]);
  assert(Math.abs(values[2] + 0.12) < 0.001);
  assert.deepEqual(values.slice(3), [0.3, 0.75, 0, 1]);
  controller.setPickup({
    mode: "instant",
    overrides: {},
    curves: { "mix.cross": cross },
  });
  send("a.fader", 0.1);
  assert.equal(requests.length, 7);
  send("a.fader", 0.52);
  assert.equal(requests.length, 8);
});
test("crossfader travel and replay positions round-trip through custom response curves", () => {
  const cross = [44, 48, 50, 52, 56];
  for (let n = 0; n <= 1000; n++) {
    const x = n / 1000;
    for (const points of [cross, travel, [1, 2, 50, 98, 99]]) {
      assert(Math.abs(response(response(x, points), points, true) - x) < 1e-12);
    }
  }
  for (const bad of [
    [0, 10, 50, 60, 70],
    [10, 25, 49, 55, 76],
    [3, 5, 50, 80, 80],
    [11, 50],
    null,
    {},
    ["1", 20, 50, 64, 89],
  ])
    assert(!validCurve("mix.cross", bad));
  assert.deepEqual(
    pickupPreferences({
      curves: {
        "a.play": cross,
        "mix.master": [1, 2, 3, 4, 105],
        "a.low": travel,
      },
    }).curves,
    { "a.low": travel },
  );
});
test("Instant is the default and reports normalized physical positions", () => {
  const { controller, snapshot, requests, send } = pickupRig();
  send("a.fader", 0.1);
  send("mix.cross", 0.2);
  send("a.play", 1);
  controller.observe(snapshot);
  assert.equal(requests.length, 3);
  assert.deepEqual(snapshot.midi_positions, {
    "a.fader": { value: 0.1, pickup: "instant", waiting: false, moving: true },
    "mix.cross": {
      value: 0.2,
      pickup: "instant",
      waiting: false,
      moving: true,
    },
  });
  controller.release();
  controller.observe(snapshot);
  assert.deepEqual(snapshot.midi_positions, {});
});
test("intermediate worklet replies keep a fast sweep active, but slow external drift rearms it", () => {
  const { controller, snapshot, requests, send, deck } = pickupRig();
  controller.setPickup({ mode: "catch", overrides: {} });
  send("a.fader", 0.5);
  send("a.fader", 0.65);
  send("a.fader", 0.8);
  deck.fader = 0.65;
  controller.observe(snapshot);
  send("a.fader", 0.9);
  assert.equal(requests.length, 4);
  deck.fader = 0.9;
  controller.observe(snapshot);
  for (let i = 0; i < 5; i++) {
    deck.fader -= 0.005;
    controller.observe(snapshot);
  }
  assert.equal(snapshot.midi_positions?.["a.fader"]?.waiting, true);
});
test("Catch blocks distant controls, accepts crossings and rearms after a software change", () => {
  const { controller, snapshot, requests, send, deck } = pickupRig();
  controller.setPickup({
    mode: "catch",
    overrides: { "mix.cross": "instant" },
  });
  send("a.fader", 0.1);
  send("mix.cross", 0.8);
  send("a.play", 1);
  controller.observe(snapshot);
  assert.equal(requests.length, 2);
  assert.deepEqual(snapshot.midi_positions?.["a.fader"], {
    value: 0.1,
    pickup: "catch",
    waiting: true,
    moving: false,
  });
  send("a.fader", 0.6);
  send("a.fader", 0.75);
  assert.equal(requests.length, 4);
  deck.fader = 0.75;
  controller.observe(snapshot);
  deck.fader = 0.25;
  controller.observe(snapshot);
  assert.equal(snapshot.midi_positions?.["a.fader"]?.waiting, true);
  send("a.fader", 0.6);
  assert.equal(requests.length, 4);
  send("a.fader", 0.25 + 1 / 127);
  assert.equal(requests.length, 5);
  controller.release();
  send("a.fader", 0);
  assert.equal(requests.length, 5);
});
// A 1 kHz sweep there and back against a board that applies the newest move
// every 30 ms, `lag` ms late. Returns [dropped, red marks], as desktop's test.
// The link can also stall for `stall` ms, 300 ms in.
function sweep(mode: "instant" | "catch", lag: number, stall = 0) {
  const back = 300 + stall;
  // Stalled, one slow fade: it never comes back past the held value.
  const end = stall ? 2000 : 1500;
  const path = (ms: number) =>
    stall
      ? ms / 2000
      : ms > 1000
        ? (ms - 1000) / 600
        : 1 - Math.abs(ms / 500 - 1);
  const { controller, snapshot, requests, deck } = pickupRig();
  controller.setPickup({ mode, overrides: {} });
  deck.fader = 0;
  const sent: [number, number][] = [];
  let dropped = 0,
    red = 0;
  const move = (value: number, now: number) => {
    const before = requests.length;
    controller.accept(
      { target: "a.fader", value, bank: null, fine: false, down: true },
      now,
    );
    return requests.length > before;
  };
  controller.observe(snapshot, 0);
  move(0, 0);
  for (let ms = 1; ms <= Math.max(end, back) + lag + 40; ms++) {
    const silent = Math.max(0, Math.min(ms, back) - 300);
    snapshot.room = {
      role: "solo",
      group: { people: [], stalled_ms: silent < 100 ? 0 : silent },
    } as unknown as Snapshot["room"];
    while ((ms < 300 || ms >= back) && sent.length && sent[0][0] <= ms)
      deck.fader = sent.shift()![1];
    controller.prime(snapshot);
    if (ms <= end) {
      const value = path(ms);
      if (move(value, ms)) sent.push([Math.ceil(ms / 30) * 30 + lag, value]);
      else dropped++;
    }
    controller.telemetry(snapshot, ms);
    if (mismatch(snapshot.midi_positions!["a.fader"], deck.fader) != null)
      red++;
  }
  assert.ok(dropped > 0 || Math.abs(deck.fader - path(end)) < 1e-9);
  return [dropped, red];
}
test("a lagging board is neither a red mark nor a dropped move", () => {
  for (const lag of [5, 60, 330, 500])
    for (const mode of ["instant", "catch"] as const)
      assert.deepEqual(sweep(mode, lag), [0, 0], mode + " " + lag + " ms");
});
test("a fade through a stalled link arrives whole", () => {
  for (const lag of [5, 80, 330])
    for (const stall of [90, 300, 700, 1000, 2000, 2900])
      assert.deepEqual(sweep("catch", lag, stall), [0, 0], stall + " ms");
});
test("a real disagreement still shows at once, and a refused move after 600 ms", () => {
  for (const mode of ["instant", "catch"] as const) {
    const { controller, snapshot, deck } = pickupRig();
    controller.setPickup({ mode, overrides: {} });
    const red = (now: number) => {
      controller.telemetry(snapshot, now);
      const position = snapshot.midi_positions!["a.fader"];
      return mismatch(position, deck.fader) != null;
    };
    for (let ms = 0; ms <= 300; ms++)
      controller.accept(
        {
          target: "a.fader",
          value: 0.5 + ms / 1000,
          bank: null,
          fine: false,
          down: true,
        },
        ms,
      );
    assert.equal(red(300), false);
    assert.equal(red(1000), true);
    // The board arrives, then another DJ takes it back onto the swept path.
    deck.fader = 0.8;
    assert.equal(red(1001), false);
    deck.fader = 0.6;
    assert.equal(red(1002), true);
  }
});
test("the mark follows the board on screen, not the one already planned", () => {
  const { controller, snapshot, send, deck } = pickupRig();
  send("a.fader", 0.9);
  const board = snapshot.view.board;
  snapshot.plan = {
    ...board,
    decks: [{ ...deck, fader: 0.9 }],
  } as unknown as typeof board;
  controller.observe(snapshot);
  assert.equal(snapshot.midi_positions!["a.fader"].moving, true);
});
test("with other DJs in the room, shared controls catch whatever the setting", () => {
  const people = (access: string) =>
    [
      { role: "dj-1", access: "owner" },
      { role: "dj-2", access },
    ] as unknown as NonNullable<Snapshot["room"]>["group"];
  const room = (access: string) =>
    ({
      role: "dj-1",
      online: true,
      group: { people: people(access) },
    }) as unknown as Snapshot["room"];
  for (const key of [
    "mix.cross",
    "mix.master",
    "a.fader",
    "a.trim",
    "a.low",
    "a.mid",
    "a.high",
    "a.color",
  ]) {
    const { controller, snapshot, requests, send } = pickupRig();
    controller.setPickup({ mode: "instant", overrides: { [key]: "instant" } });
    snapshot.room = room("member");
    controller.observe(snapshot);
    send(key, 0.1);
    send(key, 0.2);
    assert.equal(requests.length, 0, key);
    controller.observe(snapshot);
    assert.equal(snapshot.midi_positions![key].waiting, true, key);
    send(key, 0.6);
    assert.equal(requests.length, 1, key);
    // A listener is not a DJ, and alone the setting applies.
    for (const alone of [room("listener"), undefined]) {
      controller.release();
      snapshot.room = alone;
      controller.observe(snapshot);
      const before = requests.length;
      send(key, 0.1);
      assert.equal(requests.length, before + 1, key);
    }
  }
  const { controller, snapshot, requests, send } = pickupRig();
  snapshot.room = room("member");
  controller.observe(snapshot);
  send("mix.phones", 0.1);
  send("mix.blend", 0.1);
  assert.equal(requests.length, 2, "only this DJ hears these");
});
function checkMutedLoad(op: "align_point" | "select") {
  const { controller, snapshot, requests, send, deck } = pickupRig();
  controller.setPickup({ mode: "instant", overrides: {} });
  controller.observe(snapshot);
  const snap = { op, side: 0, mute_on_load: true };
  send("a.fader", 0.8);
  controller.softwareMove(snap, true);
  send("a.fader", 0.8);
  deck.fader = 0;
  send("a.fader", 0.4);
  assert.equal(requests.length, 1);
  controller.observe(snapshot);
  assert.equal(snapshot.midi_positions!["a.fader"].pickup, "zero");
  send("a.fader", 0);
  send("a.fader", 0.7);
  assert.equal(requests.length, 3);
  controller.softwareMove(snap, true);
  controller.softwareMove({ op: "fader", side: 0, value: 0.3 }, false);
  send("a.fader", 0.6);
  assert.equal(requests.length, 4);
}
test("a muted waveform snap requires physical zero even in Instant mode", () => {
  checkMutedLoad("align_point");
});
test("muting on load also requires the channel fader to reach zero", () => {
  checkMutedLoad("select");
});
test("a physical fader already at zero can rise on the first move after a muted start", () => {
  const { controller, requests, send, deck } = pickupRig();
  send("a.fader", 0);
  controller.softwareMove(
    { op: "align_point", side: 0, mute_on_load: true },
    true,
  );
  deck.fader = 0;
  send("a.fader", 0.25);
  assert.equal(requests.length, 2);
});
test("a moving software target cannot forge a crossing, and Catch can be enabled per control", () => {
  const { controller, snapshot, requests, send, deck } = pickupRig();
  controller.setPickup({ mode: "instant", overrides: { "a.fader": "catch" } });
  send("a.fader", 0.1);
  deck.fader = 0.2;
  controller.observe(snapshot);
  send("a.fader", 0.3);
  assert.equal(requests.length, 0);
  send("a.fader", 0.15);
  assert.equal(requests.length, 1);
});
test("a tempo fader left elsewhere never jumps after Sync", () => {
  const { controller, snapshot, send, requests } = pickupRig();
  const deck = snapshot.view.board.decks[0];
  deck.pitch = -3;
  deck.sync = true;
  deck.leader = 1;
  controller.setPickup({ mode: "catch", overrides: {} });
  send("a.pitch", 0.75);
  assert.equal(requests.length, 0);
  send("a.pitch", 0.25);
  assert.equal(requests.length, 1);
  // The fader rests in the middle. The tempo waits at 0.75.
  for (const mode of ["instant", "catch"] as const)
    for (const [moves, taken, bpm = 103] of [
      [[0.9, 0.8, 0.74], 1],
      [[0.1, 0.3, 0.495], 1],
      [[0.9, 0.8], 0],
      [[0.5, 0.505], 2],
      // The tempo equals the fader's own.
      [[0.9, 0.8, 0.49], 1, 100],
    ] as const) {
      const { controller, snapshot, send, requests } = pickupRig();
      const deck = snapshot.view.board.decks[0];
      Object.assign(deck, { marks: { bpm: 100 }, held_bpm: bpm });
      controller.setPickup({ mode, overrides: {} });
      for (const x of moves) send("a.pitch", x);
      assert.equal(requests.length, taken, mode + moves.join());
    }
});
test("a tempo fader cannot pull a deck back from its own tempo", () => {
  for (const mode of ["instant", "catch"] as const) {
    const { controller, snapshot, send, requests } = pickupRig();
    const deck = snapshot.view.board.decks[0];
    Object.assign(deck, { marks: { bpm: 100 }, pitch: 0 });
    controller.setPickup({ mode, overrides: {} });
    for (const x of [0.49, 0.5, 0.75]) send("a.pitch", x);
    const taken = requests.length;
    // The board still shows the old place, then the way back to zero.
    deck.pitch = 3;
    controller.softwareMove({ op: "reset_pitch", side: 0, value: 0 }, false);
    send("a.pitch", 0.751);
    send("a.pitch", 0.749);
    Object.assign(deck, { pitch: 0, held_bpm: 103, returning: 14400 });
    controller.softwareMove({ op: "reset_pitch", side: 0 }, false, -1000);
    send("a.pitch", 0.751);
    send("a.pitch", 0.748);
    Object.assign(deck, { held_bpm: 100, returning: undefined });
    send("a.pitch", 0.6);
    assert.equal(requests.length, taken, mode);
    send("a.pitch", 0.49);
    assert.equal(requests.length, taken + 1, mode);
  }
});
test("the tempo reset button turns on and off", () => {
  const { send, requests, deck } = pickupRig();
  const sent = () => {
    const { op, value } = requests.at(-1)!.change as {
      op: string;
      value: number;
    };
    return [op, value];
  };
  for (const [state, value] of [
    [{ tempo_lock: false }, 1],
    [{ tempo_lock: true }, 0],
    // Synced, so it does not play at its own tempo.
    [{ tempo_lock: true, sync: true, leader: 1 }, 1],
  ] as const) {
    Object.assign(deck, state);
    send("a.reset", 1);
    assert.deepEqual(sent(), ["tempo_lock", value]);
  }
});
test("Sync blinks on a deck moved by hand, and one press puts it back", () => {
  const { controller, snapshot, send, requests, deck } = pickupRig();
  Object.assign(snapshot.view.board, { decks: [deck, { ...deck }] });
  const press = (sync: boolean, loose: boolean, leader: 0 | 1) => {
    Object.assign(deck, { sync, loose, leader });
    send("a.sync", 1);
    return (requests.at(-1)!.change as { value: number }).value;
  };
  assert.equal(press(true, true, 1), 3);
  assert.equal(press(true, true, 0), 1);
  assert.equal(press(false, true, 0), 1);
  assert.equal(press(true, false, 1), 0);
  assert.equal(press(false, false, 1), 1);
  for (const [at, blink] of [
    [0, false],
    [23999, false],
    [24000, true],
    [48000, false],
  ] as const) {
    snapshot.view.at = at;
    assert.equal(controller.observe(snapshot).blink, blink);
  }
});
test("each continuous hardware control uses its own normalized software range", () => {
  const { controller, requests, send } = pickupRig();
  controller.setPickup({ mode: "catch", overrides: {} });
  for (const key of [
    "a.trim",
    "a.low",
    "a.mid",
    "a.high",
    "a.color",
    "a.fader",
    "a.pitch",
    "mix.cross",
    "mix.master",
    "mix.samplelevel",
    "mix.beatdepth",
    "mix.phones",
    "mix.blend",
  ]) {
    const before = requests.length;
    send(key, 0.1);
    assert.equal(requests.length, before, key);
    send(key, 0.495);
    assert.equal(requests.length, before + 1, key);
  }
});
