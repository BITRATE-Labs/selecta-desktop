import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PracticeDesk } from "../src/practice-wasm.ts";
import type { Request, Response } from "../src/midi-ports.ts";
import { Controller } from "../src/midi-controls.ts";
import { midiDecks, midiModels } from "../../src/midi-models.ts";

test("the shipped WASM maps each controller onto checked desk commands and returns real lights", () => {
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
  function checkAzPads() {
    const press = (status: number, note: number) =>
      decode({ op: "input", bytes: [status, note, 127], now: 4 }).gesture!;
    const page = press(0x93, 41);
    assert.equal(page.target, "d.page");
    assert.deepEqual(page.bank, [2, 1]);
    control.accept(page);
    const pads = ask({ cmd: "snapshot" }).pads;
    assert.equal(pads.banks[3], "jump");
    assert.equal(pads.pages[3], 1);
    for (const [note, bank] of [
      [37, "jump"],
      [34, "hot"],
      [37, "jump"],
      [34, "hot"],
    ] as const) {
      control.accept(press(0x93, note));
      const current = ask({ cmd: "snapshot" }).pads;
      assert.equal(current.banks[3], bank);
      assert.equal(current.pages[3], 0);
    }
    for (const [s, n, target, bank] of [
      [0x9c, 75, "d.shiftpad8", [2, 1]],
      [0x95, 4, "a.pad1", [1, 0]],
    ] as const) {
      const on = press(s, n);
      assert.equal(on.target, target);
      assert.deepEqual(on.bank, bank);
      assert.ok(on.down);
      const off = decode({
        op: "input",
        bytes: [s - 16, n, 64],
        now: 4,
      }).gesture!;
      assert.equal(off.target, on.target);
      assert.deepEqual(off.bank, on.bank);
      assert.equal(off.down, false);
    }
  }
  function checkDeckAssignments(az: boolean) {
    const play = az ? 0 : 11;
    const layer = az ? 21 : 60;
    const input = (bytes: number[]) => decode({ op: "input", bytes, now: 4 });
    input([0x92, layer, 127]);
    const mapped = decode({
      op: "route",
      edit: { action: "assign", layout: { left: [5, 1], right: [8, 4] } },
    });
    assert.deepEqual(mapped.routing?.slots, [4, 7, 0, 3]);
    for (const [i, letter] of [..."ehad"].entries()) {
      input([0x90 + i, layer, 127]);
      assert.equal(
        input([0x90 + i, play, 127]).gesture?.target,
        letter + ".play",
      );
      if (!az) input([0xb0 + i, 19, 10]);
      const fader = input(az ? [0xb4, 17 + i, 0] : [0xb0 + i, 51, 0]).gesture;
      assert.equal(fader?.target, letter + ".fader");
      if (az) assert.equal(fader?.value, 1);
    }
    const projected = control.observe(
      ask({ cmd: "snapshot", navigation: true }),
    );
    projected.board.decks[7].playing = true;
    const lights = decode({ op: "feedback", panel: projected }).messages;
    assert.ok(
      lights.some(
        ([channel, note, value]) =>
          channel === 0x91 && note === play && value === 127,
      ),
    );
  }
  assert.equal(decode({ op: "detect", name: "DDJ-FLX6-GT" }).model, "FLX6");
  for (const model of midiModels) {
    const az = model === "XDJ-AZ";
    const name = az ? model : "DDJ-" + model;
    assert.equal(decode({ op: "detect", name }).model, model);
    const init = decode({ op: "connect", name });
    assert.equal(init.model, model);
    if (az) assert.deepEqual(init.messages, []);
    if (model === "FLX10") checkRepeatButtons();
    const snapshot = ask({ cmd: "snapshot", navigation: true });
    const panel = control.observe(snapshot);
    const lights = decode({ op: "feedback", panel }).messages;
    assert.ok(lights.length > 0);
    if (az) {
      assert.ok(
        lights.some(([s, n, v]) => s === 0xbd && n === 0x27 && v === 127),
      );
      assert.deepEqual(decode({ op: "feedback", panel }).messages, []);
    }
    const gesture = decode({
      op: "input",
      bytes: az ? [0xb4, 70, 127] : [144, 84, 127],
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
      if (!az) decode({ op: "input", bytes: [0xb0, 0x0f, msb], now: 2 });
      const event = decode({
        op: "input",
        bytes: az ? [0xb4, 4, msb] : [0xb0, 0x2f, 0],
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
    if (az) checkAzPads();
    if (midiDecks(model) === 4) checkDeckAssignments(az);
    assert.ok(decode({ op: "disconnect" }).messages.length > 0);
  }
});
