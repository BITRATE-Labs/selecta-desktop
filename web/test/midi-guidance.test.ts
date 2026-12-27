import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Snapshot } from "../../src/api";
import { Controller } from "../src/midi-controls.ts";
import type { Request, Response } from "../src/midi-ports.ts";
import { PracticeDesk, type Answer } from "../src/practice-wasm.ts";

function decode(reply: Answer) {
  const text = new TextDecoder().decode(reply.data);
  assert.ok(reply.ok, text);
  return JSON.parse(text);
}

function flx10() {
  const module = new WebAssembly.Module(
    readFileSync(new URL("../public/listener.wasm", import.meta.url)),
  );
  const desk = new PracticeDesk(module, new Uint8Array(32));
  const ports = new PracticeDesk(module, new Uint8Array(32));
  const bytes = (message: unknown) =>
    new TextEncoder().encode(JSON.stringify(message));
  const empty = new Uint8Array();
  assert.ok(desk.open(empty, empty, empty, bytes([])).ok);
  const midi = (r: Request): Response => decode(ports.midi(bytes(r)));
  const ask = (r: Record<string, unknown>) => decode(desk.request(bytes(r)));
  const control = new Controller(ask);
  const snapshot = (): Snapshot => ask({ cmd: "snapshot", navigation: true });
  const lamps = () =>
    midi({ op: "feedback", panel: control.observe(snapshot()) }).messages;
  const note = (status: number, n: number, value: number) =>
    midi({ op: "input", bytes: [status, n, value], now: 1 }).gesture;
  assert.equal(midi({ op: "connect", name: "DDJ-FLX10" }).model, "FLX10");
  return { ask, control, snapshot, lamps, note };
}

const layers = [0x90, 0x91, 0x92, 0x93];

test("FLX10 Shift Link toggles Double countdown and its lights across all four Web layers", () => {
  const { ask, control, snapshot, lamps, note } = flx10();
  const initial = lamps();
  for (const status of layers) {
    assert.ok(initial.some(([s, n, v]) => s === status && n === 74 && v === 0));
    assert.equal(note(status, 74, 127), undefined);
    assert.equal(note(status, 74, 0), undefined);
    const gesture = note(status, 67, 127);
    assert.ok(gesture);
    control.accept(gesture);
    assert.equal(note(status, 67, 0), undefined);
    const state = snapshot();
    control.observe(state);
    assert.deepEqual(
      state.navigation?.map(({ op, side }) => [op, side]),
      [["guidance", status - 0x90]],
    );
    // The view sends its current layout to the desk after handling navigation.
    const guidance = status % 2 === 0;
    ask({ cmd: "midi_view", guidance });
    const messages = lamps();
    const changed = messages.filter(
      ([s, n]) => layers.includes(s) && (n === 67 || n === 74),
    );
    assert.deepEqual(
      changed,
      layers.map((s) => [s, 67, guidance ? 127 : 0]),
    );
  }
});
