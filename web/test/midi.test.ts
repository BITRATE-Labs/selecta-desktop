import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PracticeDesk } from "../src/practice-wasm.ts";
import { MidiPorts } from "../src/midi-ports.ts";
import { Controller, midiTargets } from "../src/midi-controls.ts";
import type { Snapshot } from "../../src/api";
import { pickupRig } from "./midi-rig.ts";

// Register the controller and pickup cases before the port and handoff cases.
import "./midi-controller-cases.ts";

function rig() {
  const sent: number[][] = [],
    received: unknown[] = [],
    changes: string[] = [];
  const port = (id: string, name: string) => ({
    id,
    name,
    state: "connected",
    connection: "closed",
    onmidimessage: null as null | ((e: unknown) => void),
    open: async () => {},
    close: async () => {},
    send: (bytes: number[]) => sent.push(bytes),
  });
  const input = port("i", "DDJ-FLX4"),
    output = port("o", "DDJ-FLX4");
  const access = {
    inputs: new Map([["i", input]]),
    outputs: new Map([["o", output]]),
    sysexEnabled: false,
    onstatechange: null as null | (() => void),
  };
  const session = new MidiPorts(
    (req) => {
      if (req.op === "detect")
        return {
          model: req.name === "DDJ-FLX4" ? "FLX4" : undefined,
          messages: [],
        };
      if (req.op === "input") received.push(req);
      return {
        model: "FLX4",
        messages:
          req.op === "connect"
            ? [[240, 1, 247]]
            : [[144, 1, req.op === "disconnect" ? 0 : 127]],
      };
    },
    () => {},
    () => changes.push("release"),
    () => {},
  );
  return { input, output, access, session, sent, received, changes };
}
test("a handoff releases holds and makes a new strip meet each level once", () => {
  const { controller, deck, snapshot, requests, send } = pickupRig();
  snapshot.view.board.decks = Array.from({ length: 8 }, (_, i) => ({
    ...deck,
    id: "track-" + i,
  })) as unknown as Snapshot["view"]["board"]["decks"];
  controller.setPickup({ mode: "instant", overrides: {} });
  send("a.touch", 1);
  send("h.fader", 0.95);
  send("a.load", 1);
  controller.handoff({ release: 1, pickup: 128, moved: 1 });
  assert.equal((requests.at(-1)?.change as { op: string }).op, "let_go");
  const count = requests.length;
  send("h.fader", 0.05);
  assert.equal(requests.length, count);
  controller.observe(snapshot);
  assert.equal(snapshot.midi_positions?.["h.fader"]?.waiting, true);
  assert.equal(snapshot.navigation?.length ?? 0, 0);
  send("h.fader", 0.8);
  send("h.fader", 0.9);
  assert.equal(requests.length, count + 2);
  const targets = midiTargets("FLX4", [7, 3, 0, 1]);
  assert.ok(targets.includes("h.fader") && targets.includes("d.low"));
  assert.ok(!targets.includes("a.fader"));
  const paired = (target: string, other: number, value = 1) =>
    controller.accept({
      target,
      other,
      value,
      bank: null,
      fine: false,
      down: true,
    });
  paired("h.copydeck", 3);
  assert.deepEqual(requests.at(-1)?.change, {
    op: "copy_deck",
    side: 3,
    id: "track-3",
    rev: 1,
    destination: 7,
    input: "midi",
    partner: { id: "track-7", rev: 1 },
  });
  paired("h.splitvocal", 0);
  assert.deepEqual(requests.at(-1)?.change, {
    op: "split",
    side: 7,
    id: "track-7",
    rev: 1,
    destination: 0,
    input: "midi",
    value: 2,
    partner: { id: "track-0", rev: 1 },
  });
  paired("mix.beattarget", 7, 0);
  assert.equal((requests.at(-1)?.change as { value: number }).value, 7);
});

test("input, feedback and shutdown use only the selected endpoints", async () => {
  const { input, access, session, sent, received, changes } = rig();
  await session.enable(access as unknown as MIDIAccess);
  assert.deepEqual(sent, []);
  input.onmidimessage!({ data: new Uint8Array([144, 11, 127]), timeStamp: 3 });
  assert.equal(received.length, 1);
  session.feedback({});
  assert.deepEqual(sent.at(-1), [144, 1, 127]);
  session.stop();
  assert.equal(input.onmidimessage, null);
  assert.deepEqual(sent.at(-1), [144, 1, 0]);
  assert.equal(access.onstatechange, null);
  assert.deepEqual(changes, ["release"]);
});
test("a disconnected input releases controls and reconnects only to the same port", async () => {
  const { input, access, session, changes } = rig();
  access.sysexEnabled = true;
  await session.enable(access as unknown as MIDIAccess);
  input.state = "disconnected";
  access.onstatechange!();
  assert.equal(input.onmidimessage, null);
  assert.deepEqual(changes, ["release"]);
  input.state = "connected";
  access.onstatechange!();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(typeof input.onmidimessage, "function");
  session.stop();
});
test("ambiguous identical units require explicit selection", async () => {
  const { access, input, session } = rig();
  access.inputs.set("i2", { ...input, id: "i2" });
  await session.enable(access as unknown as MIDIAccess);
  assert.equal(input.onmidimessage, null);
  session.stop();
});
test("deck actions carry edit identity, center EQ is neutral and disconnect releases touch", () => {
  const requests: unknown[] = [];
  const control = new Controller((r) => requests.push(r));
  const d = { id: "a track", rev: 5, playing: false, length: 300000 };
  control.observe({
    view: { board: { decks: [d], fx: "filter" } },
    pads: { shift: [], quant: [], banks: [], pages: [] },
  } as never);
  const event = (name: string, value = 1) =>
    control.accept({
      target: "a." + name,
      value,
      down: true,
      fine: false,
      bank: null,
    });
  event("play");
  event("low", 64 / 127);
  event("left16");
  event("touch");
  control.release();
  assert.deepEqual(
    requests.map((r) => {
      const { op, value, rev } = (
        r as { change: { op: string; value: number; rev: number } }
      ).change;
      return [op, value, rev];
    }),
    [
      ["play", 0, 5],
      ["low", 1, 5],
      ["beat_jump", -16, 5],
      ["touch", 1, 5],
      ["let_go", 0, 5],
    ],
  );
});

function midiDecoder() {
  const map = new PracticeDesk(
    new WebAssembly.Module(
      readFileSync(new URL("../public/listener.wasm", import.meta.url)),
    ),
    new Uint8Array(32),
  );
  return (request: import("../src/midi-ports.ts").Request) => {
    const r = map.midi(new TextEncoder().encode(JSON.stringify(request)));
    const body = new TextDecoder().decode(r.data);
    if (!r.ok) throw Error(body);
    return JSON.parse(body);
  };
}
test("an FLX6 sampler switch forgets only the mapped fourth strip and reacquires in Catch", async () => {
  const { access, input, output } = rig();
  input.name = output.name = "DDJ-FLX6-GT";
  const { controller, deck, snapshot, requests, send } = pickupRig();
  const changed: number[] = [];
  const ports = new MidiPorts(
    midiDecoder(),
    (g) => controller.accept(g),
    () => controller.release(),
    () => {},
    (h) => {
      if (h.samplerStrip !== undefined) changed.push(h.samplerStrip);
      controller.handoff(h);
    },
  );
  await ports.enable(access as unknown as MIDIAccess);
  await ports.change({
    action: "assign",
    layout: { left: [2, 3], right: [4, 1] },
  });
  assert.equal(ports.routing?.slots[3], 0);
  controller.setPickup({ mode: "catch", overrides: {} });
  const packet = (...bytes: number[]) =>
    input.onmidimessage!({ data: new Uint8Array(bytes), timeStamp: 10 });
  const move = (value: number) => {
    packet(0xb3, 19, value);
    packet(0xb3, 51, 0);
  };
  send("a.pitch", 0.5);
  move(64);
  move(32);
  deck.fader = 0.25;
  packet(0x93, 13, 127);
  assert.equal(ports.sampler, true);
  controller.observe(snapshot);
  assert.equal(snapshot.midi_positions!["a.fader"], undefined);
  assert.ok(snapshot.midi_positions!["a.pitch"]);
  const before = requests.length;
  move(64);
  move(115);
  assert.equal(requests.length, before + 2);
  packet(0x93, 13, 127);
  packet(0x83, 13, 0);
  assert.deepEqual(changed, [0, 0]);
  controller.observe(snapshot);
  assert.equal(snapshot.midi_positions!["mix.samplelevel"], undefined);
  move(114);
  assert.equal(requests.length, before + 2);
  move(32);
  assert.equal(requests.length, before + 3);
  packet(0x93, 13, 127);
  ports.stop();
  assert.equal(ports.sampler, false);
});
test("the browser remembers the order for each input and keeps selection local", async () => {
  const { access, input } = rig();
  const saved = new Map<string, import("../../src/api").DeckLayout>();
  const handoffs: number[] = [];
  const gestures: string[] = [];
  const ports = new MidiPorts(
    midiDecoder(),
    (g) => gestures.push(g.target),
    () => {},
    () => {},
    (h) => handoffs.push(h.release),
    {
      read: async (k) => saved.get(k),
      write: async (k, v) => {
        if (v) saved.set(k, v);
        else saved.delete(k);
      },
    },
  );
  const connect = () => ports.enable(access as unknown as MIDIAccess);
  const press = (v: number) =>
    input.onmidimessage!({ data: new Uint8Array([144, 11, v]), timeStamp: 10 });
  await connect();
  const layout = { left: [4, 8], right: [3] };
  await ports.change({ action: "assign", layout });
  assert.equal(handoffs.at(-1), 3);
  press(127);
  assert.equal(gestures.at(-1), "d.play");
  await ports.change({ action: "next", side: 0 });
  assert.equal(handoffs.at(-1), 8);
  press(0);
  press(127);
  assert.equal(gestures.at(-1), "h.play");
  assert.deepEqual(ports.routing?.slots.slice(0, 2), [7, 2]);
  await assert.rejects(
    ports.change({ action: "assign", layout: { left: [9], right: [2] } }),
  );
  assert.deepEqual(ports.routing?.layout, layout);
  ports.stop();
  await connect();
  assert.deepEqual(ports.routing?.slots.slice(0, 2), [3, 2]);
  ports.stop();
  input.id = "other";
  await connect();
  assert.deepEqual(ports.routing?.slots.slice(0, 2), [0, 1]);
  ports.stop();
  input.id = "i";
  await connect();
  await ports.change({ action: "reset" });
  assert.equal(saved.size, 0);
  ports.stop();
});

test("reading initial positions requires an explicit opt-in as well as permission", async () => {
  for (const permission of [false, true])
    for (const optIn of [false, true]) {
      const { session, access, sent } = rig();
      access.sysexEnabled = permission;
      await session.enable(access as unknown as MIDIAccess, optIn);
      assert.equal(
        sent.some((m) => m[0] === 240),
        permission && optIn,
      );
      session.stop();
    }
});
test("a busy port is cleaned up without opening unrelated devices", async () => {
  const { input, session, access } = rig();
  input.open = async () => {
    throw new Error("busy");
  };
  await session.enable(access as unknown as MIDIAccess);
  assert.ok(session.error);
  assert.equal(input.onmidimessage, null);
  assert.equal(access.onstatechange, null);
});
test("a late output gets lights after the input connects", async () => {
  const { session, access, output, sent } = rig();
  output.state = "disconnected";
  await session.enable(access as unknown as MIDIAccess);
  assert.equal(session.connected?.output, undefined);
  output.state = "connected";
  access.onstatechange!();
  await new Promise((r) => setTimeout(r, 0));
  session.feedback({});
  assert.deepEqual(sent.at(-1), [144, 1, 127]);
  session.stop();
});
test("an old pending open cannot take over after disconnect", async () => {
  const { session, access, input } = rig();
  let complete = () => {};
  input.open = () =>
    new Promise<void>((ok) => {
      complete = ok;
    });
  const pending = session.enable(access as unknown as MIDIAccess);
  session.stop();
  complete();
  await pending;
  assert.equal(input.onmidimessage, null);
  assert.equal(session.connected, undefined);
});
test("FLX4 color changes bypass, restore and cycle without selecting Off", () => {
  const requests: Record<string, unknown>[] = [];
  const control = new Controller((r) => requests.push(r));
  for (const [name, fx] of [
    ["colortoggle", "space"],
    ["colortoggle", "off"],
    ["colorcycle", "noise"],
  ]) {
    control.observe({
      view: { board: { decks: [{}], fx } },
      pads: { banks: [] },
    } as never);
    control.accept({
      target: "mix." + name,
      down: true,
      bank: null,
      fine: false,
      value: 1,
    });
  }
  assert.deepEqual(
    requests.map((r) => (r.change as { value: number }).value),
    [0, 2, 1],
  );
});
test("extra MIDI channels can move faders without stealing the FLX master target", () => {
  const { controller, snapshot, send, requests } = pickupRig();
  const decks = snapshot.view.board.decks;
  for (let i = 1; i < 8; i++) decks[i] = { ...decks[0], id: "track" + i };
  send("h.fader", 0.25);
  send("mix.beattarget", 4);
  send("mix.beattarget", 6);
  controller.observe(snapshot);
  assert.deepEqual(snapshot.midi_positions?.["h.fader"], {
    value: 0.25,
    pickup: "instant",
    waiting: false,
    moving: true,
  });
  assert.deepEqual(
    requests.map(({ change }) => {
      const { side, op, value } = change as Record<string, unknown>;
      return [side, op, value];
    }),
    [
      [7, "fader", 0.25],
      [0, "beat_target", 8],
      [0, "beat_target", 9],
    ],
  );
});
