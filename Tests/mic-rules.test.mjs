import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { audienceMic, micFill } from "../src/mic-rules.ts";

const desk = (audio = {}, local = {}, role = "solo", mic) => ({
  room: { role, online: true },
  view: { board: { mic } },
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

test("in a room it is one mic for all, and anyone may turn it off", () => {
  const mine = audienceMic(
    desk({}, { mic: 1 }, "dj-1", { who: "dj-1", mode: 1 }),
  );
  assert.ok(mine.live && !mine.other);
  const none = { choice: { microphone: "" } };
  const other = desk(none, {}, "dj-1", { who: "dj-2", mode: 2 });
  assert.equal(audienceMic(other).other, "dj-2");
  assert.equal(audienceMic(other).hint, "Turn off");
  other.room.online = false;
  assert.equal(audienceMic(other), undefined);
  other.room.online = true;
  other.room.group = { people: [{ role: "dj-1", access: "listener" }] };
  assert.equal(audienceMic(other), undefined);
  assert.ok(!audienceMic({ ...desk(), room: undefined }).other);
});

test("a mic makes a recording WAV only in Solo, not in a room", async () => {
  globalThis.window = { addEventListener() {} };
  const { outputFiles } = await build({
    entryPoints: ["src/api.ts"],
    bundle: true,
    write: false,
    format: "esm",
  });
  const { wavOnly } = await import(
    "data:text/javascript;base64," +
      Buffer.from(outputFiles[0].contents).toString("base64")
  );
  const driver = { choice: { asio: { mic: 0, channels: [] } } };
  assert.ok(wavOnly(desk({}, { mic: 1 })));
  assert.ok(wavOnly(desk(driver)));
  assert.ok(!wavOnly(desk({}, { mic: 1 }, "dj-1")));
  assert.ok(!wavOnly(desk(driver, {}, "dj-1")));
});

test("an unplugged mic says so", () => {
  const m = audienceMic(desk({ mic_error: "Microphone unplugged" }));
  assert.equal(m.label, "Microphone unplugged");
  assert.equal(m.hint, "Microphone unplugged");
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
