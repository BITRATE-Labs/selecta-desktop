import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentGo, needOf, question } from "../src/stop-rules.ts";
import { audioNeed } from "../src/asio-rules.ts";

const deck = (playing = false, owner = null) => ({ playing, owner });
const snapshot = (decks, extra = {}) => ({
  view: { board: { decks, sampler: { mask: 0 } } },
  ...extra,
});
const room = { role: "host", group: { settings: { open_control: true } } };

test("the desk's refusals each open their own prompt", () => {
  // The sentences live in Rust. Catch a rewording on either side.
  const source = ["../desk/src/lib.rs", "../src-tauri/src/audio.rs"]
    .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"))
    .join("");
  for (const [text, need] of [
    ["Finish your recording first", "recording"],
    ["Go back to the decks first", "review"],
    ["Turn off your microphone and line inputs first", "inputs"],
  ]) {
    assert.equal(needOf(Error(text + ". More.")), need);
    assert.ok(source.includes('"' + text), text);
  }
  assert.equal(needOf("Connect a supported controller first"), undefined);
});

test("the prompt says what happens and never sounds like losing anything", () => {
  const recording = question("recording", "connect a microphone");
  assert.match(recording.title, /the recording you started/);
  assert.match(recording.why[0], /saved in Recordings/);
  for (const need of ["recording", "review", "inputs"]) {
    const q = question(need, "connect an input");
    assert.doesNotMatch(
      [q.title, ...q.why, q.keep, q.go].join(" "),
      /reset|session|discard|take\b|offline|practice/i,
    );
  }
});

test("switching audio follows the same agent rule", () => {
  const go = (s, { mic = 0, input = [], choice = {} } = {}) =>
    agentGo(audioNeed({ ...s, audio: { choice, local: { mic, input } } }));
  const playing = snapshot([deck(true)]);
  const record = [1];
  assert.equal(go(playing), "stop-decks.go");
  assert.equal(go({ ...snapshot([deck()]), room }), "stop-decks.go");
  assert.equal(
    go({ ...playing, record, recordings: { automatic: true } }),
    "stop-decks.go",
  );
  assert.equal(
    go({ ...playing, record, recordings: { automatic: false } }),
    "host.stop-decks.go",
  );
  // Live inputs stay with the DJ, even at Full and with a recording open.
  const mic = { mic: 1, choice: { microphone: "Mic" } };
  assert.equal(go({ ...playing, record }, mic), undefined);
  assert.equal(go(snapshot([deck()]), mic), undefined);
  const line = { input: [1], choice: { asio: { channels: [0] } } };
  assert.equal(go(playing, line), undefined);
  // Switched on but not connected, so nothing is heard.
  assert.equal(go(playing, { mic: 1, input: [1] }), "stop-decks.go");
});
