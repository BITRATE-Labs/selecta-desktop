import assert from "node:assert/strict";
import { test } from "node:test";
import { audienceMic, micFill } from "../src/mic-rules.ts";

const desk = (audio = {}, local = {}, role = "solo") => ({
  room: { role },
  audio: {
    separate: true,
    ...audio,
    choice: { microphone: "Studio mic", ...audio.choice },
    local: { mic: 0, ...local },
  },
});

test("the button is there once a mic is chosen, open or not", () => {
  assert.equal(audienceMic(desk({ choice: { microphone: "" } })), undefined);
  assert.equal(audienceMic(desk({ mic_open: false })).label, "Audience mic");
  const asio = { microphone: "", asio: { mic: 0 } };
  assert.equal(audienceMic(desk({ choice: asio })).label, "Audience mic");
});

test("one click goes on air as last time, Talkover at first", () => {
  assert.equal(audienceMic(desk()).mode, 2);
  assert.equal(audienceMic(desk({ mic_mode: 1 })).mode, 1);
  for (const mic of [1, 2]) {
    const on = audienceMic(desk({}, { mic }));
    assert.equal(on.label, "On air");
    assert.ok(on.live);
  }
});

test("a room says why the mic waits", () => {
  const m = audienceMic(desk({}, {}, "dj-1"));
  assert.ok(m.blocked);
  assert.equal(m.hint, "Audience mic works in Solo for now.");
  assert.equal(audienceMic({ ...desk(), room: undefined }).blocked, false);
});

test("an unplugged mic says so and that the music goes on", () => {
  const m = audienceMic(
    desk({ mic_error: "Microphone unplugged. Music keeps playing." }),
  );
  assert.equal(m.label, "Microphone unplugged");
  assert.match(m.hint, /Music keeps playing/);
});

test("the mic in the speakers is called out", () => {
  const speakers = { separate: false, choice: { speaker_cue: true } };
  assert.ok(audienceMic(desk(speakers, { mic_cue: true })).loud);
  assert.ok(!audienceMic(desk(speakers)).loud);
  assert.ok(!audienceMic(desk({}, { mic_cue: true })).loud);
});

test("the meter spans 60 dB after the level slider", () => {
  assert.equal(micFill(0, 1), 0);
  assert.equal(micFill(1, 1), 1);
  assert.equal(micFill(1, 0), 0);
  assert.ok(Math.abs(micFill(0.001, 1)) < 1e-9);
  assert.ok(Math.abs(micFill(0.1, 0.1) - 1 / 3) < 1e-9);
  assert.equal(micFill(1, 1.5), 1);
});
