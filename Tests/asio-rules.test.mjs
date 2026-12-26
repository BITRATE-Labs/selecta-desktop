import { test } from "node:test";
import assert from "node:assert/strict";
import {
  audioMove,
  controllerDriver,
  defaultPairs,
  interruption,
  refused,
  sameConnection,
  sounding,
  untilReady,
  windowsRoute,
} from "../src/asio-rules.ts";

const driver = "DDJ-FLX10 ASIO Driver";
const start = {
  preference: "ask",
  driver,
  current: undefined,
  busy: false,
  declined: undefined,
  dead: false,
  unsafe: false,
};

test("connecting a controller offers, switches, asks or does nothing", () => {
  for (const [change, expected] of [
    [{}, "offer"],
    [{ busy: true }, "offer"],
    [{ preference: "always" }, "switch"],
    [{ preference: "always", busy: true }, "ask"],
    [{ preference: "never" }, "none"],
    [{ preference: "never", busy: true }, "none"],
    [{ driver: undefined }, "none"],
    [{ driver: undefined, preference: "always" }, "none"],
    [{ current: driver }, "none"],
    [{ current: driver, preference: "always", busy: true }, "none"],
    [{ current: "Ableton Move" }, "offer"],
    // An answered connection never shows a second popup while sound is on.
    [{ declined: "live" }, "none"],
    [{ declined: "live", preference: "always", busy: true }, "none"],
    [{ declined: "live", preference: "always" }, "switch"],
    // A driver that took Selecta down, or just stopped, never opens unasked.
    [{ preference: "always", unsafe: true }, "offer"],
    [{ preference: "always", unsafe: true, declined: "live" }, "none"],
    // Unplugged mid-set, so sound is gone. Always reopens and Ask offers, once.
    [{ dead: true }, "offer"],
    [{ dead: true, preference: "always" }, "switch"],
    [{ dead: true, declined: "live" }, "offer"],
    [{ dead: true, declined: "dead" }, "none"],
    [{ dead: false, declined: "dead" }, "none"],
    [{ dead: true, preference: "never" }, "none"],
  ])
    assert.equal(
      audioMove({ ...start, ...change }),
      expected,
      JSON.stringify(change),
    );
});

const on = {
  running: true,
  error: "",
  choice: {},
  local: { mic: 0, input: [] },
};
const desk = () => ({
  audio: on,
  view: { board: { decks: [{ playing: false }, { playing: false }] } },
  room: { role: "solo" },
});
test("decks, samples, a recording and a room each count as interrupted", () => {
  assert.equal(interruption(desk()), "");
  assert.equal(interruption({ ...desk(), room: undefined }), "");
  for (const [patch, text] of [
    [{ view: { board: { decks: [{ playing: true }] } } }, /playing/],
    [{ plan: { decks: [{ playing: true }] } }, /playing/],
    [{ view: { board: { decks: [], sampler: { mask: 2 } } } }, /playing/],
    [{ record: [0, false, true, true, 0] }, /recording/],
    [
      { record: [0, false, true, true, 0], recordings: { automatic: true } },
      /^$/,
    ],
    [{ room: { role: "host" } }, /room/],
  ])
    assert.match(interruption({ ...desk(), ...patch }), text);
});

test("an open microphone or line input counts as sound", () => {
  const heard = (choice, local) =>
    sounding({ ...desk(), audio: { ...on, choice, local } });
  const asio = { mic: 8, channels: [0, null, null, null] };
  assert.equal(heard({ microphone: "Mic" }, { mic: 0, input: [0] }), "");
  assert.match(heard({ microphone: "Mic" }, { mic: 1, input: [0] }), /mic/);
  assert.match(heard({ asio }, { mic: 2, input: [0] }), /mic/);
  assert.match(heard({ asio }, { mic: 0, input: [1] }), /line/);
  assert.equal(heard({ asio }, { mic: 0, input: [0, 1] }), "");
  assert.equal(heard({}, { mic: 1, input: [1] }), "");
});

test("reopening an output that already stopped interrupts nothing", () => {
  const board = { decks: [{ playing: true }] };
  const s = { view: { board }, record: [0], room: { role: "host" } };
  const audio = { ...on, running: false, error: "The driver stopped" };
  assert.equal(interruption({ ...s, audio }), "");
  assert.equal(sounding({ ...s, audio }), "");
  // Between outputs there is no error yet, so the decks still count.
  audio.error = "";
  assert.match(interruption({ ...s, audio }), /playing/);
});

test("a driver that is not ready yet is tried again", async (t) => {
  // A fake clock, so a slow machine cannot use up the limit.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const tries = async (results, waiting = () => true, limit = 1000) => {
    let n = 0;
    const open = async () => {
      const r = results[Math.min(n++, results.length - 1)];
      if (r) throw r;
      return "open";
    };
    let done = false;
    const out = untilReady(open, waiting, limit, 100)
      .catch(String)
      .finally(() => (done = true));
    for (;;) {
      await new Promise(setImmediate);
      if (done) return [await out, n];
      t.mock.timers.tick(100);
    }
  };
  assert.deepEqual(await tries(["not ready", "not ready", ""]), ["open", 3]);
  // Tries at 0, 100, 200 and 300 ms, then gives up.
  assert.deepEqual(await tries(["not ready"], undefined, 300), [
    "not ready",
    4,
  ]);
  assert.deepEqual(await tries(["not ready"], () => false), ["not ready", 1]);
  assert.deepEqual(await tries(["not ready"], undefined, 0), ["not ready", 1]);
  const [why, n] = await tries([
    "Something started playing or recording. Audio unchanged.",
  ]);
  assert.ok(refused(why) && n === 1);
});

test("only the controller's own driver matches, and only once", () => {
  const others = [
    "ASIO4ALL v2",
    "Realtek ASIO",
    "Voicemeeter Virtual ASIO",
    "Ableton Move",
    "Virtual 8-channel interface • isolated",
  ];
  assert.equal(controllerDriver("FLX10", [...others, driver]), driver);
  assert.equal(controllerDriver("FLX10", others), undefined);
  assert.equal(controllerDriver("FLX4", [driver]), undefined);
  assert.equal(controllerDriver("FLX10", [driver, "DDJ-FLX10"]), undefined);
  assert.equal(controllerDriver("FLX10", ["DDJ-FLX10 Link ASIO"]), undefined);
  assert.equal(controllerDriver("FLX6", ["DDJ-FLX6-GT ASIO"]).length, 16);
  assert.equal(controllerDriver("FLX4", ["DDJ-FLX4-GT ASIO"]), undefined);
});

test("FLX10 cue opens on 3 + 4 and unknown layouts leave cue off", () => {
  assert.deepEqual(defaultPairs(driver, 4), { master: 0, phones: 1 });
  assert.deepEqual(defaultPairs(driver, 8), { master: 0, phones: null });
  assert.deepEqual(defaultPairs("DDJ-FLX4 ASIO Driver", 4), {
    master: 0,
    phones: null,
  });
});

test("a brief dropout is the same connection", () => {
  const gone = { model: "FLX10", at: 1000 };
  assert.ok(sameConnection(gone, "FLX10", 30_999));
  assert.ok(!sameConnection(gone, "FLX10", 31_000));
  assert.ok(!sameConnection(gone, "FLX4", 1001));
  assert.ok(!sameConnection(undefined, "FLX10", 0));
});

test("Windows audio returns to its last route, minus missing devices and inputs", () => {
  const route = {
    main: "Speakers",
    phones: "Shure",
    pair: 0,
    microphone: "Mic",
    speaker_cue: false,
  };
  const clean = { main: "", phones: "", pair: 0, speaker_cue: false };
  assert.deepEqual(windowsRoute(route, ["Speakers", "Shure"]), {
    ...clean,
    main: "Speakers",
    phones: "Shure",
  });
  assert.deepEqual(windowsRoute(route, ["Speakers"]), {
    ...clean,
    main: "Speakers",
  });
  assert.deepEqual(windowsRoute(route, ["Shure"]), clean);
  assert.deepEqual(windowsRoute(undefined, ["Speakers"]), clean);
});
