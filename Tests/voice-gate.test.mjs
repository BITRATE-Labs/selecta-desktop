import { test } from "node:test";
import assert from "node:assert/strict";
import { VoiceGate } from "../src/voice-gate.ts";
import {
  at,
  dice,
  loudness,
  mix,
  music,
  quiet,
  RATE,
  rms,
  speech,
  typing,
} from "./voice-sounds.mjs";
const ms = RATE / 1000;
const ahead = 40 * ms;
/** 10 ms at a time, with the page answering as it does. */
function run(gate, input, allow = () => "voice") {
  const sound = new Float32Array(input.length);
  const open = [];
  let loud = false;
  for (let i = 0; i + 480 <= input.length; i += 480) {
    const mode = allow(i / RATE);
    if (mode) gate.allow(mode);
    gate.process(input.subarray(i, i + 480), sound.subarray(i, i + 480));
    const r = gate.report();
    open.push(r.open);
    loud ||= r.loud;
  }
  return { sound, open, loud };
}
const fresh = (settings) => {
  const gate = new VoiceGate(RATE);
  if (settings) gate.set({ threshold: null, hang: 400, gain: 1, ...settings });
  return gate;
};
const share = (open) => open.filter(Boolean).length / open.length;
const lead = 2 * RATE;
const talk = (() => {
  const { sound, words } = speech(8);
  const input = mix(
    quiet(2 + sound.length / RATE + 1),
    at(sound, -26, loudness(sound)),
    lead,
  );
  return { input, words: words.map((w) => w.map((n) => n + lead)) };
})();

test("speech keeps its first sound and stays whole", () => {
  const { sound } = run(fresh(), talk.input);
  for (const [from, to] of talk.words) {
    const said = talk.input.subarray(from, to);
    const heard = sound.subarray(from + ahead, to + ahead);
    const start = 60 * ms;
    assert.ok(
      rms(heard.subarray(0, start)) > 0.7 * rms(said.subarray(0, start)),
      "a word lost its start",
    );
    assert.ok(rms(heard) > 0.97 * rms(said), "a word lost sound");
  }
});
test("short pauses stay open, and it closes 400 to 450 ms after the end", () => {
  const { sound } = speech(1);
  const word = at(sound, -26, loudness(sound)).subarray(0, 300 * ms);
  const input = quiet(4);
  input.set(mix(input.slice(RATE, RATE + 300 * ms), word), RATE);
  input.set(mix(input.slice(RATE, RATE + 300 * ms), word), RATE + 600 * ms);
  const { open } = run(fresh(), input);
  assert.ok(open.slice(105, 190).every(Boolean));
  let last = 0;
  for (let i = 0; i < input.length; i += 480)
    if (rms(input.subarray(i, i + 480)) > 0.0025) last = i / 480 + 1;
  const closed = open.lastIndexOf(true) + 1;
  assert.ok(closed - last >= 38 && closed - last <= 46, String(closed - last));
});
test("silence never opens it and typing hardly does", () => {
  assert.equal(share(run(fresh(), quiet(20)).open), 0);
  for (const level of [-56, -46])
    assert.ok(share(run(fresh(), at(typing(30), level)).open) < 0.05);
});
test("music in the room does not open it, and speech over it gets through", () => {
  for (const below of [30, 20, 12]) {
    const bleed = at(music(20), -26 - below);
    assert.ok(share(run(fresh(), bleed).open) < 0.05, `${below} dB`);
    const input = mix(
      talk.input,
      at(music(talk.input.length / RATE), -26 - below),
    );
    const { open } = run(fresh(), input);
    let lost = 0;
    let frames = 0;
    for (const [from, to] of talk.words)
      for (let i = Math.ceil(from / 480) + 4; i < to / 480; i++, frames++)
        if (!open[i]) lost++;
    assert.ok(lost / frames < 0.05, `${below} dB lost ${lost / frames}`);
  }
});
test("louder music cannot hold it open", () => {
  const input = mix(talk.input.slice(0, 6 * RATE), quiet(6));
  const longer = new Float32Array(16 * RATE);
  longer.set(input);
  const { open } = run(fresh(), mix(longer, at(music(12), -30), 4 * RATE));
  assert.ok(open.slice(200, 400).some(Boolean));
  assert.ok(share(open.slice(800)) < 0.05);
});
test("sound without a breath is the room, and a loud room says so", () => {
  const drone = new Float32Array(30 * RATE);
  const rnd = dice();
  for (let i = 0; i < drone.length; i++) {
    const swell = Math.floor(i / (0.12 * RATE)) % 2 ? 1 : 0.02;
    drone[i] = 0.2 * swell * (rnd() * 2 - 1);
  }
  const { open } = run(fresh(), drone);
  assert.ok(share(open.slice(0, 1000)) > 0.5);
  assert.ok(share(open.slice(1200)) < 0.1);
  assert.equal(run(fresh(), at(music(10), -8)).loud, true);
});
test("a page that stops answering closes it within half a second", () => {
  const { sound } = run(fresh(), at(music(3), -20), (t) =>
    t < 1 ? "talk" : undefined,
  );
  assert.ok(rms(sound.subarray(RATE, 1.4 * RATE)) > 0.02);
  assert.equal(rms(sound.subarray(1.52 * RATE)), 0);
});
test("push to talk: the sound before the key counts, and mute is at once", () => {
  const input = at(music(3), -20);
  const { sound } = run(fresh(), input, (t) =>
    t >= 1 && t < 2 ? "talk" : "off",
  );
  assert.equal(rms(sound.subarray(0, RATE)), 0);
  // The look-ahead: what was said 32 ms before the key is already there.
  assert.ok(rms(sound.subarray(RATE + 10 * ms, RATE + 40 * ms)) > 0.02);
  // Letting go still plays what was said until then.
  assert.ok(rms(sound.subarray(2 * RATE, 2 * RATE + 35 * ms)) > 0.02);
  assert.equal(rms(sound.subarray(2 * RATE + 60 * ms)), 0);
  const gate = fresh();
  gate.allow("talk");
  const out = new Float32Array(4800);
  gate.process(input.subarray(0, 4800), out);
  gate.cut();
  gate.process(input.subarray(4800, 9600), out);
  assert.equal(rms(out.subarray(10 * ms)), 0);
});
test("opening and closing never jump", () => {
  const steady = new Float32Array(2 * RATE).fill(0.5);
  const { sound } = run(fresh(), steady, (t) =>
    t >= 0.5 && t < 1 ? "talk" : "off",
  );
  for (let i = 1; i < sound.length; i++)
    assert.ok(Math.abs(sound[i] - sound[i - 1]) < 0.002);
});
test("a level the DJ set is kept", () => {
  const gate = fresh({ threshold: -20 });
  assert.equal(share(run(gate, talk.input).open.slice(0, 200)), 0);
  assert.equal(gate.report().threshold, -20);
  assert.ok(share(run(fresh({ threshold: -45 }), talk.input).open) > 0.4);
});
