import type { Snapshot } from "../../src/api";
import { Controller } from "../src/midi-controls.ts";

export function pickupRig() {
  const requests: Record<string, unknown>[] = [];
  const controller = new Controller((req) => requests.push(req));
  const deck = {
    id: "track",
    rev: 1,
    length: 1000,
    range: 6,
    pitch: 0,
    low: 1,
    mid: 1,
    high: 1,
    trim: 1,
    color: 0,
    fader: 0.5,
  };
  const snapshot = {
    view: {
      board: {
        decks: [deck],
        fx: "filter",
        master: 0.75,
        cross: 0,
        sampler: { level: 0.5 },
        beat_fx: { depth: 0.5 },
      },
      phones: { level: 0.5, blend: 0.5 },
    },
    pads: { banks: [], quant: [] },
  } as unknown as Snapshot;
  controller.observe(snapshot);
  const send = (target: string, value: number) =>
    controller.accept({ target, value, bank: null, fine: false, down: true });
  return { controller, deck, snapshot, requests, send };
}
