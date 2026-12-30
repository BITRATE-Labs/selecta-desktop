import type { Snapshot, PickupPreferences } from "../../src/api";
import { links, type PadBank, type Catalog } from "../../src/music.ts";
import { cues } from "../../src/markers.ts";

import { Pickup } from "./midi-controls-pickup.ts";
import type { Handoff } from "./midi-ports";
import {
  applyControl,
  bindControl,
  fixed,
  type Gesture,
  type Request,
  type Control,
} from "./midi-controls-actions.ts";
export type { Gesture } from "./midi-controls-actions.ts";
export { midiTargets, pickupPreferences } from "./midi-controls-pickup.ts";

const modes: PadBank[] = [
  "hot",
  "fx",
  "jump",
  "sampler",
  "keyboard",
  "fx2",
  "loop",
  "key",
];
const colors = [
  "off",
  "filter",
  "space",
  "dub_echo",
  "crush",
  "pitch",
  "noise",
];
const navigate = new Set([
  "browse",
  "zoom",
  "view",
  "backview",
  "browsepress",
  "browsepush",
  "fullview",
  "load",
  "prevpane",
  "nextpane",
  "guidance",
  "swap",
]);
const monitor: Record<string, string> = {
  cue: "cue",
  mastercue: "master",
  samplecue: "sample",
  phones: "level",
  blend: "blend",
};

function roomCueBits(s: Snapshot, i: number) {
  const deck = s.view.board.decks[i];
  if (!s.room || s.room.role === "solo") return;
  const card = s.room.group?.decks?.[i];
  if (card?.id !== deck.id) return 0;
  if (card.cue_source === s.room.role) return;
  if (card.cue_rev != null && card.cue_rev !== deck.rev) return 0;
  return (card.deck_cues?.saved ?? []).reduce(
    (mask, [, slot]) => (slot == null ? mask : mask | (1 << slot)),
    0,
  );
}

function channelLevels({ board, levels }: Snapshot["view"]) {
  return (
    levels?.pre_fader ??
    [
      levels?.a,
      levels?.b,
      levels?.c,
      levels?.d,
      levels?.e,
      levels?.f,
      levels?.g,
      levels?.h,
    ]
      .slice(0, board.decks.length)
      .map((level) => level ?? 0)
  );
}

function jumpPages(catalog?: Catalog) {
  const jumps = catalog?.jumps,
    second = catalog?.jumps2;
  return jumps?.length === 8 && second?.length === 8
    ? [jumps, second]
    : undefined;
}

// Keep physical holds tied to the exact track that received the press.
// Releasing a stale controller must not stop a replacement track.
export class Controller {
  private send: (req: Request) => void;
  private snapshot?: Snapshot;
  private catalog?: Catalog;
  private padLights = new Map<string, number>();
  private held = new Map<string, Request>();
  private repeats = new Map<
    number,
    {
      req: Request;
      id: string;
      rev: number;
      beats: number;
      next: number;
      until: number;
    }
  >();
  rejected(req: Request) {
    for (const [side, repeat] of this.repeats)
      if (repeat.req === req) this.repeats.delete(side);
  }
  private navigation: (NonNullable<Snapshot["navigation"]>[number] & {
    until?: number;
  })[] = [];
  private shift = Array<boolean>(8).fill(false);
  private bendOnly = Array<boolean>(8).fill(false);
  private lastFx = 1;
  private blocked = false;

  private pickup = new Pickup();
  softwareMove(change: unknown, pickup: boolean) {
    this.pickup.softwareMove(change, pickup);
  }
  setPickup(input: PickupPreferences) {
    this.pickup.configure(input, this.snapshot);
  }
  constructor(send: (req: Request) => void) {
    this.send = send;
  }
  setCatalog(catalog?: Catalog) {
    this.catalog = catalog;
    this.padLights.clear();
  }
  private cueBits(s: Snapshot, i: number) {
    const deck = s.view.board.decks[i];
    if (!deck.length) return 0;
    const room = roomCueBits(s, i);
    if (room !== undefined) return room;
    const cached = this.padLights.get(deck.id);
    if (cached != null) return cached;
    const mine = this.catalog?.local?.[deck.id];
    const source = {
      cues: links(this.catalog).flatMap(
        ({ link }) => link.items[deck.id]?.cues ?? [],
      ),
    };
    let mask = 0;
    for (const { slot } of cues({ mine, source })) {
      if (slot != null && slot >= 0 && slot < 16) mask |= 1 << slot;
    }
    this.padLights.set(deck.id, mask);
    return mask;
  }
  // A controller can answer the initial position request before the next paint.
  prime(s: Snapshot) {
    this.snapshot = s;
  }
  telemetry(s: Snapshot, at = performance.now()) {
    this.pickup.telemetry(s, at);
  }
  private repeatJumps(s: Snapshot, now: number) {
    // Match Desk::repeat_jumps. Drive repeats from fresh snapshots so a
    // suspended tab cannot keep moving a deck or replay a backlog on resume.
    for (const [side, repeat] of this.repeats) {
      const deck = (s.plan ?? s.view.board).decks[side];
      if (
        s.review ||
        s.room?.online === false ||
        now >= repeat.until ||
        now - repeat.next > 300 ||
        !deck?.length ||
        deck.id !== repeat.id ||
        deck.rev !== repeat.rev
      ) {
        this.repeats.delete(side);
        continue;
      }
      if (now < repeat.next) continue;
      const end = deck.pos + (repeat.beats * 60 * 48000) / deck.marks.bpm;
      if (!(end >= 0 && end < deck.length)) {
        this.repeats.delete(side);
        continue;
      }
      repeat.next = now + 168;
      this.send(repeat.req);
    }
  }
  observe(s: Snapshot, now = performance.now()) {
    this.snapshot = s;
    this.repeatJumps(s, now);
    this.telemetry(s, now);
    if (this.navigation.length)
      for (const { until, ...intent } of this.navigation.splice(0)) {
        if (until == null || now <= until) (s.navigation ??= []).push(intent);
      }
    s.pads.beat_blocked = this.blocked;
    s.pads.shift = this.shift.slice(0, s.view.board.decks.length);
    s.pads.bend_only = this.bendOnly.slice(0, s.view.board.decks.length);
    const { board, phones } = s.view;
    return {
      board,
      phones,
      jumps: jumpPages(this.catalog),
      cue_bits: board.decks.map((_, i) => this.cueBits(s, i)),
      level: channelLevels(s.view),
      modes: s.pads.banks.map((b) => modes.indexOf(b)),
      pages: s.pads.pages,
      flash: s.pads.flash,
      shift: s.pads.shift,
      quant: s.pads.quant,
      guidance: s.pads.guidance,
      lead: board.tempo_master,
      bend_only: s.pads.bend_only,
      blink: s.view.at % 48000 >= 24000,
    };
  }
  release(side?: number) {
    if (side === undefined) this.repeats.clear();
    else this.repeats.delete(side);
    this.pickup.release(side);
    for (const [key, req] of this.held)
      if (side === undefined || key.startsWith("abcdefgh"[side] + ".")) {
        this.held.delete(key);
        this.send(req);
      }
    if (side === undefined) {
      this.navigation = [];
      this.shift.fill(false);
      this.bendOnly.fill(false);
      this.blocked = false;
    } else {
      this.shift[side] = false;
      this.navigation = this.navigation.filter((n) => n.side !== side);
    }
  }
  handoff({ release, pickup, samplerStrip }: Handoff) {
    for (let i = 0; i < 8; i++) if (release & (1 << i)) this.release(i);
    this.pickup.reassign(pickup);
    if (samplerStrip !== undefined) this.pickup.samplerChanged(samplerStrip);
  }

  private local({ s, name, target, side, down, x }: Control) {
    if (!down && this.held.has(target)) {
      this.send(this.held.get(target)!);
      this.held.delete(target);
      return true;
    }
    if (navigate.has(name)) {
      if (this.navigation.length < 64)
        this.navigation.push({
          op: name,
          side,
          value: x,
        });
      return true;
    }
    if (name === "shift") {
      this.shift[side] = down;
      return true;
    }
    if (name === "leave" || name === "layer") {
      this.release(name === "leave" ? side : side ^ 2);
      return true;
    }
    if (name === "quantize") {
      this.send({ cmd: "midi_view", side, quant: !s.pads.quant[side] });
      return true;
    }
    if (!monitor[name]) return false;
    this.send({ cmd: "phones", op: monitor[name], side, value: x });
    return true;
  }
  private pads(event: Control) {
    const { name, bank, side, s, down } = event;
    const setBank = (bank: PadBank, page: number) => {
      this.send({ cmd: "bank", side, bank, page });
      // Some controllers send the same notes in every mode. A pad can
      // arrive after the mode button but before the next desk snapshot.
      s.pads.banks[side] = bank;
      s.pads.pages[side] = page;
      return true;
    };
    if (name.startsWith("bank")) return setBank(name.slice(4) as PadBank, 0);
    if (name === "page" && bank) return setBank(modes[bank[0]], bank[1]);
    if (name === "pageflip")
      return setBank(s.pads.banks[side], s.pads.pages[side] ^ 1);

    const pad = /^(shift)?pad([1-8])$/.exec(name);
    if (!pad || !down) return false;
    const mode = bank ? modes[bank[0]] : s.pads.banks[side];
    const page = bank ? bank[1] : s.pads.pages[side];
    if (!mode) return true;
    if (mode !== s.pads.banks[side] || page !== s.pads.pages[side])
      setBank(mode, page);
    this.pressPad(event, mode, page, Number(pad[2]) - 1, !!pad[1]);
    return true;
  }
  private pressPad(
    { request, target, identity }: Control,
    mode: PadBank,
    page: number,
    slot: number,
    shift: boolean,
  ) {
    if (["fx", "fx2", "keyboard"].includes(mode)) {
      const index = slot + 1 + 8 * page + (mode === "fx2" ? 16 : 0);
      this.held.set(
        target,
        request(mode === "keyboard" ? "keyboard" : "pad_fx", -index),
      );
    }
    return this.send({
      cmd: "pad",
      ...identity,
      bank: mode,
      page,
      slot,
      down: true,
      shift,
    });
  }

  private repeat({ d, s, now, side, name, down, request }: Control) {
    const beats = name === "repeatleft" ? -4 : 4;
    if (!down) {
      if (this.repeats.get(side)?.beats === beats) this.repeats.delete(side);
      return;
    }
    if (!d.length || s.room?.online === false) return;
    const req = request("beat_jump", beats);
    this.repeats.set(side, {
      req,
      id: d.id,
      rev: d.rev,
      beats,
      next: now + 215,
      until: now + 10000,
    });
    return this.send(req);
  }

  private cue({ d, down, go, target, request, s, side, now }: Control) {
    if (!down || !d.length) return;
    if (s.deck_settings?.snap_cue) {
      if (this.navigation.length < 64)
        this.navigation.push({
          op: "smart_snap",
          until: now + 450,
          side,
          value: 0,
          track: [d.id, d.rev],
        });
      return;
    }
    if (d.playing && !d.holding) return go("return_cue");
    this.held.set(target, request("cue_off"));
    return go("cue_on");
  }
  private motion({ d, side, down, go, target, request, name }: Control) {
    if (!down || !d.length || (name === "touch" && this.bendOnly[side])) return;
    this.held.set(target, request(name === "touch" ? "let_go" : "reverse", 0));
    return go(name, 1);
  }
  private setBeatTarget({ x, other, go, b }: Control) {
    this.blocked = x === 5;
    if (this.blocked) return go("beat_on", 0);
    return go(
      "beat_target",
      x === 6 ? b.decks.length + 1 : x === 4 ? b.decks.length : (other ?? x),
    );
  }
  private directAction(event: Control) {
    const { b, go, name } = event;
    const fx = colors.indexOf(b.fx);
    if (fx > 0) this.lastFx = fx;
    if (name.startsWith("fx")) {
      const index = colors.indexOf(
        name === "fxdub" ? "dub_echo" : name.slice(2),
      );
      if (index >= 0) go("select_fx", fx === index ? 0 : index);
      return true;
    }
    if (fixed[name]) {
      if (name !== "beattoggle" || !this.blocked) go(...fixed[name]);
      return true;
    }
    return this.selectColor(event, fx);
  }
  private selectColor({ name, go, x }: Control, fx: number) {
    if (name === "colortoggle") go("select_fx", fx > 0 ? 0 : this.lastFx);
    else if (name === "colorcycle")
      go("select_fx", fx > 0 ? ((fx - 1 + x + 6) % 6) + 1 : x > 0 ? 1 : 6);
    else return false;
    return true;
  }
  accept(gesture: Gesture, now = performance.now()) {
    const s = this.snapshot;
    if (!s || s.review) return;
    const event = bindControl(
      s,
      this.pickup.shapeInput(gesture),
      now,
      this.send,
    );
    if (!event || !this.pickup.moved(s, event.target, event.x, now)) return;
    if (this.local(event) || this.pads(event) || this.directAction(event))
      return;
    return this.deckAction(event);
  }
  private deckAction(event: Control) {
    const { name, d, go, side } = event;
    switch (name) {
      case "hold":
        return this.cue(event);
      case "touch":
      case "reverse":
        return this.motion(event);
      case "vinyl":
        this.bendOnly[side] = !this.bendOnly[side];
        if (d.jog?.touch) go("let_go");
        return;
      case "repeatleft":
      case "repeatright":
        return this.repeat(event);
      case "beattarget":
        return this.setBeatTarget(event);
      default:
        return applyControl(event);
    }
  }
}
