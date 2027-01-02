import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PracticeDesk } from "../src/practice-wasm.ts";
import type { Request, Response } from "../src/midi-ports.ts";
import { Controller } from "../src/midi-controls.ts";
import {
  type DenonModel,
  type MidiModel,
  type NumarkModel,
  isDenon,
  isNumark,
  midiDecks,
  midiModelLabel,
  midiModels,
} from "../../src/midi-models.ts";

function denonControls(model: DenonModel) {
  if (model === "DN-MC6000" || model === "MC6000MK2") {
    return {
      layer: [0x91, model === "DN-MC6000" ? 3 : 9],
      play: [0x91, 67],
      fader: [0xb0, 5],
      turn: [0xb0, 84],
      forward: 0,
      load: [0x91, 98],
      press: [0x90, 40],
      confirm: "browsepress",
      back: [0x90, 48],
      jump: null,
      lit: [0xb1, 74, 39],
    };
  }
  if (model === "MC7000" || model === "MCX8000") {
    const load = [0x9f, 4];
    return {
      layer: [0x92, 8],
      play: [0x92, 0],
      fader: [0xb0, 28],
      turn: [0xbf, 0],
      forward: 1,
      load,
      press: load,
      confirm: "load",
      back: [0x9f, 7],
      jump: [0x96, 9, 20],
      lit: [0x92, 0, 127],
    };
  }
  return {
    layer: model === "SCLIVE4" ? [0x94, 31] : [0x9f, 30],
    play: [0x94, 10],
    fader: [0xb0, 14],
    turn: [0xbf, 5],
    forward: 1,
    load: [0x9f, 1],
    press: [0x9f, 6],
    confirm: "browsepress",
    back: [0x9f, 3],
    jump: [0x94, 14, 15],
    lit: [0x94, 10, 127],
  };
}
type DenonControls = ReturnType<typeof denonControls>;
type AlphaThetaModel = Exclude<MidiModel, DenonModel | NumarkModel>;

function browseControls(model: AlphaThetaModel) {
  if (model === "XDJ-AZ")
    return {
      turn: [0xb0, 79, 1],
      status: 0x90,
      note: 51,
      action: "mix.browsepress",
      back: 50,
    };
  const perDeck = model === "FLX10" || model === "1000";
  return {
    turn: [0xb6, 64, 1],
    status: 0x96,
    note: perDeck ? 70 : 65,
    action: perDeck ? "a.load" : "mix.browsepush",
    back: perDeck || model === "FLX6" || model === "GRV6" ? 101 : null,
  };
}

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

  const assignmentInput = (bytes: number[]) =>
    decode({ op: "input", bytes, now: 4 });
  function checkRouteFollow(layer: number) {
    assignmentInput([0x92, layer, 127]);
    const assign = (left: number[]) =>
      decode({
        op: "route",
        edit: { action: "assign", layout: { left, right: [8, 4] } },
      });
    const mapped = assign([5, 1]);
    assert.deepEqual(mapped.routing?.slots, [4, 7, 0, 3]);
    const follow = (deck: number, from: number) =>
      decode({
        op: "route",
        edit: { action: "follow", side: 0, deck, from },
      });
    const from = mapped.routing!.active[0] === 0 ? 5 : 1;
    const to = from === 1 ? 5 : 1;
    // Both decks have their own strip, so a load moves neither.
    assert.deepEqual(follow(to, from).routing?.slots, [4, 7, 0, 3]);
    assert.deepEqual(follow(from, to).routing?.slots, [4, 7, 0, 3]);
    // A deck without a strip comes under the platter.
    const third = assign([5, 1, 6]).routing!;
    const active = third.active[0]!;
    const { slots } = follow(6, third.slots[active]! + 1).routing!;
    assert.equal(slots[active], 5);
    assert.deepEqual(assign([5, 1]).routing?.slots, [4, 7, 0, 3]);
  }
  function checkAssignedStrips(az: boolean, layer: number, play: number) {
    for (const [i, letter] of [..."ehad"].entries()) {
      assignmentInput([0x90 + i, layer, 127]);
      assert.equal(
        assignmentInput([0x90 + i, play, 127]).gesture?.target,
        letter + ".play",
      );
      if (!az) assignmentInput([0xb0 + i, 19, 10]);
      const fader = assignmentInput(
        az ? [0xb4, 17 + i, 0] : [0xb0 + i, 51, 0],
      ).gesture;
      assert.equal(fader?.target, letter + ".fader");
      if (az) {
        assert.equal(fader?.value, 0);
        for (const level of [16, 64, 127, 0]) {
          assert.equal(
            assignmentInput([0xb4, 17 + i, level]).gesture?.value,
            level / 127,
          );
        }
      }
    }
  }
  function checkAzMixer() {
    for (const level of [0, 64, 127]) {
      for (const [cc, target] of [
        [11, "mix.cross"],
        [24, "mix.master"],
      ] as const) {
        const axis = assignmentInput([0xb4, cc, level]).gesture!;
        assert.equal(axis.target, target);
        assert.equal(axis.value, level / 127);
      }
    }
  }
  function checkDeckAssignments(az: boolean) {
    const play = az ? 0 : 11;
    const layer = az ? 21 : 60;
    checkRouteFollow(layer);
    checkAssignedStrips(az, layer, play);
    if (az) checkAzMixer();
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

  const denonInput = (...bytes: number[]) =>
    decode({ op: "input", bytes, now: 2 });
  const denonSnapshot = () => ask({ cmd: "snapshot", navigation: true });
  function checkDenonDeck({ layer, play, fader }: DenonControls) {
    assert.deepEqual(denonInput(...layer, 127).routing?.active, [2, 1]);
    denonInput(...layer, 0);
    assert.equal(denonInput(...play, 127).gesture?.target, "c.play");
    assert.equal(denonInput(...play, 0).gesture, undefined);
    for (const value of [0, 64, 127]) {
      const g = denonInput(...fader, value).gesture!;
      assert.equal(g.target, "a.fader");
      assert.equal(g.value, value / 127);
    }
  }
  function checkDenonNavigation({
    turn,
    forward,
    load,
    press,
    confirm,
    back,
  }: DenonControls) {
    control.observe(denonSnapshot());
    // The replacement menu accepts the encoder press or a second Load on
    // the same deck. Back cancels independently of the highlighted action.
    const tap = (key: number[]) => {
      control.accept(denonInput(...key, 127).gesture!);
      assert.equal(denonInput(...key, 0).gesture, undefined);
    };
    tap(load);
    control.accept(denonInput(...turn, forward).gesture!);
    tap(press);
    const view = denonSnapshot();
    const panel = control.observe(view);
    assert.deepEqual(
      view.navigation.map((n: { op: string }) => n.op),
      ["load", "browse", confirm],
    );
    assert.equal(view.navigation[0].side, 2);
    assert.equal(view.navigation[1].value, 1);
    if (confirm === "load") assert.equal(view.navigation[2].side, 2);
    tap(load);
    control.accept(denonInput(...turn, 127).gesture!);
    tap(back);
    const cancel = denonSnapshot();
    control.observe(cancel);
    assert.deepEqual(
      cancel.navigation.map((n: { op: string }) => n.op),
      ["load", "browse", "backview"],
    );
    assert.equal(cancel.navigation[1].value, -1);
    return { panel, cancel };
  }
  function checkDenonPads(
    [status, mode, pad]: number[],
    cancel: ReturnType<typeof denonSnapshot>,
  ) {
    const jump = denonInput(status, mode, 127).gesture!;
    assert.equal(jump.target, "c.bankjump");
    control.accept(jump);
    assert.equal(denonSnapshot().pads.banks[2], "jump");
    const hit = denonInput(status, pad, 127).gesture!;
    assert.equal(hit.target, "c.pad1");
    const sent: Record<string, unknown>[] = [];
    const burst = new Controller((req) => sent.push(req));
    cancel.pads.banks[2] = "hot";
    burst.prime(cancel);
    burst.accept(jump);
    burst.accept(hit);
    assert.deepEqual(
      sent.map(({ cmd, side, bank, slot }) => [cmd, side, bank, slot]),
      [
        ["bank", 2, "jump", undefined],
        ["pad", 2, "jump", 0],
      ],
    );
  }
  function checkDenon(model: DenonModel) {
    const name = midiModelLabel(model);
    assert.equal(decode({ op: "detect", name }).model, model);
    const init = decode({ op: "connect", name });
    assert.equal(init.model, model);
    assert.deepEqual(init.messages, []);
    const keys = denonControls(model);
    checkDenonDeck(keys);
    const { panel, cancel } = checkDenonNavigation(keys);
    if (keys.jump) checkDenonPads(keys.jump, cancel);
    panel.board.decks[2].playing = true;
    const output = decode({ op: "feedback", panel }).messages;
    assert.ok(
      output.some((p) => p.every((v, i) => v === keys.lit[i])),
      model,
    );
    assert.deepEqual(decode({ op: "feedback", panel }).messages, []);
    assert.ok(decode({ op: "disconnect" }).messages.length > 0);
    control.release();
  }

  function checkNumark(model: NumarkModel) {
    const name = midiModelLabel(model);
    assert.equal(decode({ op: "detect", name }).model, model);
    const init = decode({ op: "connect", name });
    assert.equal(init.model, model);
    for (const m of init.messages)
      assert.deepEqual([m[0], m.at(-1)], [0xf0, 0xf7]);
    const input = (...bytes: number[]) =>
      decode({ op: "input", bytes, now: 0 }).gesture;
    const last = midiDecks(model) - 1;
    const side = "abcd"[last];
    assert.equal(input(0x90 + last, 0, 127)?.target, side + ".play");
    assert.equal(input(0x80 + last, 0, 0), undefined);
    assert.equal(input(0x9f, 2 + last, 127)?.target, side + ".load");
    assert.equal(input(0xbf, 0, 127)?.value, -1);
    const panel = control.observe(ask({ cmd: "snapshot", navigation: true }));
    panel.board.decks[last].playing = true;
    const lights = decode({ op: "feedback", panel }).messages;
    assert.ok(
      lights.some(([s, n, v]) => s === 0x90 + last && n === 0 && v === 127),
      model,
    );
    assert.deepEqual(decode({ op: "feedback", panel }).messages, []);
    assert.ok(decode({ op: "disconnect" }).messages.length > 0);
  }

  function checkJogMeasurement() {
    const first = decode({
      op: "input",
      bytes: [0xb0, 34, 68],
      now: 0,
      measure: { side: null, ticks: 0 },
    });
    assert.deepEqual(first.turn, { side: 0, ticks: 4 });
    assert.equal(first.gesture, undefined);
    for (const bytes of [
      [0x90, 0, 127],
      [0xb1, 34, 69],
      [0xb0, 19, 127],
    ]) {
      const next = decode({ op: "input", bytes, now: 1, measure: first.turn });
      assert.deepEqual(next.turn, first.turn);
      assert.equal(next.gesture, undefined);
    }
    assert.deepEqual(
      decode({
        op: "input",
        bytes: [0xb0, 33, 63],
        now: 2,
        measure: first.turn,
      }).turn,
      { side: 0, ticks: 3 },
    );
  }
  function checkBrowse(model: AlphaThetaModel) {
    const { turn: bytes, status, note, action, back } = browseControls(model);
    const turn = decode({ op: "input", bytes, now: 3 });
    assert.equal(turn.gesture?.target, "mix.browse", model);
    const press = decode({ op: "input", bytes: [status, note, 127], now: 4 });
    assert.equal(press.gesture?.target, action, model);
    assert.equal(
      decode({ op: "input", bytes: [status - 0x10, note, 0], now: 5 }).gesture,
      undefined,
    );
    if (back !== null) {
      assert.equal(
        decode({ op: "input", bytes: [status, back, 127], now: 6 }).gesture
          ?.target,
        "mix.backview",
        model,
      );
      decode({ op: "input", bytes: [status, back, 0], now: 7 });
    }
  }
  function checkLightsAndCue(az: boolean) {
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
  }
  function checkEqPickup(model: AlphaThetaModel, az: boolean) {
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
  }

  function checkAlphaTheta(model: AlphaThetaModel) {
    const az = model === "XDJ-AZ";
    const name = az ? model : "DDJ-" + model;
    assert.equal(decode({ op: "detect", name }).model, model);
    const init = decode({ op: "connect", name });
    checkJogMeasurement();
    assert.equal(init.model, model);
    if (az) assert.deepEqual(init.messages, []);
    if (model === "FLX10") checkRepeatButtons();
    if (model !== "FLX2") checkBrowse(model);
    checkLightsAndCue(az);
    checkEqPickup(model, az);
    if (az) checkAzPads();
    if (midiDecks(model) === 4) checkDeckAssignments(az);
    assert.ok(decode({ op: "disconnect" }).messages.length > 0);
  }

  assert.equal(decode({ op: "detect", name: "DDJ-FLX6-GT" }).model, "FLX6");
  for (const model of midiModels) {
    if (isDenon(model)) checkDenon(model);
    else if (isNumark(model)) checkNumark(model);
    else checkAlphaTheta(model);
  }
});
