import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  agentGo,
  needOf,
  ownPads,
  ownPlaying,
  question,
  whole,
} from "../src/stop-rules.ts";
import { audioNeed } from "../src/asio-rules.ts";

const deck = (playing = false, owner = null) => ({ playing, owner });
const snapshot = (decks, extra = {}) => ({
  view: { board: { decks, sampler: { mask: 0 } } },
  ...extra,
});
const room = { role: "host", group: { settings: { open_control: true } } };

test("only this DJ's decks stop in a room, even with open control", () => {
  const decks = [deck(true, "host"), deck(true, "friend"), deck(false, "host")];
  assert.deepEqual(ownPlaying(snapshot(decks, { room })), [0]);
  assert.deepEqual(ownPlaying(snapshot(decks)), [0, 1]);
  assert.deepEqual(
    ownPlaying(snapshot(decks, { room: { role: "solo" } })),
    [0, 1],
  );
});

test("a deck about to start counts, and pads only outside a room", () => {
  const s = snapshot([deck(), deck()], {
    plan: { decks: [deck(), deck(true)], sampler: { mask: 4 } },
  });
  assert.deepEqual(ownPlaying(s), [1]);
  assert.equal(ownPads(s), true);
  assert.equal(ownPads({ ...s, room }), false);
});

test("the desk's refusals each open their own prompt", () => {
  // The sentences live in Rust. Catch a rewording on either side.
  const source = ["desk/src/lib.rs", "src-tauri/src/desk/hardware.rs"]
    .map((f) => readFileSync(new URL("../" + f, import.meta.url), "utf8"))
    .join("");
  for (const [text, need] of [
    ["Stop the decks first", "decks"],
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
  const playing = snapshot([deck(true, "host")], {
    record: [1],
    recordings: { automatic: true },
  });
  const solo = question("decks", "map your controller", playing);
  assert.equal(solo.title, "Stop the decks to map your controller?");
  assert.match(
    solo.why[0],
    /tracks stay loaded\. Selecta keeps recording your set\.$/,
  );
  assert.equal(solo.why.length, 1);
  const mine = { ...playing, recordings: { automatic: false } };
  assert.match(
    question("decks", "map your controller", mine).why[0],
    /tracks stay loaded and the recording you started keeps going\.$/,
  );
  const shared = question("decks", "map your controller", { ...playing, room });
  assert.match(shared.why[1], /stay in the room\. Only your decks stop/);
  const recording = question("recording", "connect a microphone", playing);
  assert.match(recording.title, /the recording you started/);
  assert.match(recording.why[0], /saved in Recordings/);
  for (const need of ["decks", "recording", "review", "inputs", "both"]) {
    const q = question(need, "map your controller", playing);
    assert.doesNotMatch(
      [q.title, ...q.why, q.keep, q.go].join(" "),
      /reset|session|discard|take\b|offline|practice/i,
    );
  }
});

test("music and a live input are one question, and only the DJ answers it", () => {
  const playing = snapshot([deck(true)]);
  assert.equal(whole("inputs", playing), "both");
  assert.equal(whole("inputs", snapshot([deck()])), "inputs");
  assert.equal(whole("decks", playing), "decks");
  const both = question("both", "map your controller", playing);
  assert.equal(both.title, "Stop the decks to map your controller?");
  assert.match(both.why.join(" "), /microphone or line input also goes silent/);
  assert.equal(agentGo("both"), undefined);
  assert.equal(agentGo("inputs"), undefined);
  assert.equal(agentGo("decks"), "stop-decks.go");
  assert.equal(agentGo("recording"), "host.stop-decks.go");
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
