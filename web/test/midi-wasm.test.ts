import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PracticeDesk } from "../src/practice-wasm.ts";
import type { Request, Response } from "../src/midi-ports.ts";
import { Controller } from "../src/midi-controls.ts";

test("the shipped WASM maps all three controllers onto checked desk commands and returns real lights", () => {
  const module = new WebAssembly.Module(
    readFileSync(new URL("../public/listener.wasm", import.meta.url)),
  );
  const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
  const parse = (r: { ok: boolean; data: Uint8Array }) => {
    const value = new TextDecoder().decode(r.data);
    assert.ok(r.ok, value);
    return JSON.parse(value);
  };
  const desk = new PracticeDesk(module, new Uint8Array(32));
  const none = new Uint8Array();
  assert.ok(desk.open(none, none, none, json([])).ok);
  const ask = (r: Record<string, unknown>) => parse(desk.request(json(r)));
  const control = new Controller(ask);
  const map = new PracticeDesk(module, new Uint8Array(32));
  const decode = (r: Request): Response => parse(map.midi(json(r)));
  function checkRepeatButtons() {
    for (const [note, target] of [
      [112, "a.repeatleft"],
      [113, "a.repeatright"],
    ] as const) {
      for (const down of [true, false]) {
        const event = decode({
          op: "input",
          bytes: [down ? 0x90 : 0x80, note, down ? 127 : 70],
          now: 0,
        }).gesture!;
        assert.equal(event.target, target);
        assert.equal(event.down, down);
      }
    }
  }
  function checkDeckAssignments() {
    const input = (bytes: number[]) => decode({ op: "input", bytes, now: 4 });
    input([0x92, 60, 127]);
    const mapped = decode({
      op: "route",
      edit: { action: "assign", layout: { left: [5, 1], right: [8, 4] } },
    });
    assert.deepEqual(mapped.routing?.slots, [4, 7, 0, 3]);
    for (const [i, letter] of [..."ehad"].entries()) {
      input([0x90 + i, 60, 127]);
      assert.equal(
        input([0x90 + i, 11, 127]).gesture?.target,
        letter + ".play",
      );
      input([0xb0 + i, 19, 10]);
      assert.equal(input([0xb0 + i, 51, 0]).gesture?.target, letter + ".fader");
    }
    const projected = control.observe(
      ask({ cmd: "snapshot", navigation: true }),
    );
    projected.board.decks[7].playing = true;
    const lights = decode({ op: "feedback", panel: projected }).messages;
    assert.ok(
      lights.some(
        ([channel, note, value]) =>
          channel === 0x91 && note === 11 && value === 127,
      ),
    );
  }
  for (const model of ["FLX4", "FLX6", "FLX10"]) {
    const name = "DDJ-" + model;
    assert.equal(decode({ op: "detect", name }).model, model);
    assert.equal(decode({ op: "connect", name }).model, model);
    if (model === "FLX10") checkRepeatButtons();
    const snapshot = ask({ cmd: "snapshot", navigation: true });
    const panel = control.observe(snapshot);
    assert.ok(decode({ op: "feedback", panel }).messages.length > 0);
    const gesture = decode({
      op: "input",
      bytes: [144, 84, 127],
      now: 1,
    }).gesture!;
    assert.equal(gesture.target, "a.cue");
    control.accept(gesture);
    assert.equal(
      ask({ cmd: "snapshot" }).view.phones.cue[0],
      !snapshot.view.phones.cue[0],
    );
    control.setPickup({ mode: "catch", overrides: {} });
    const low = () => {
      const snap = ask({ cmd: "snapshot" });
      return (snap.plan ?? snap.view.board).decks[0].low;
    };
    const initial = low();
    const knob = (msb: number) => {
      decode({ op: "input", bytes: [0xb0, 0x0f, msb], now: 2 });
      const event = decode({
        op: "input",
        bytes: [0xb0, 0x2f, 0],
        now: 3,
      }).gesture!;
      assert.equal(event.target, "a.low");
      control.accept(event);
    };
    knob(10);
    assert.equal(low(), initial);
    knob(90);
    assert.ok(
      low() > 1,
      model +
        " expected high EQ after crossing " +
        initial +
        " but got " +
        low(),
    );
    control.release();
    control.setPickup({ mode: "instant", overrides: {} });
    knob(64);
    control.release();
    if (model !== "FLX4") checkDeckAssignments();
    assert.ok(decode({ op: "disconnect" }).messages.length > 0);
  }
});
