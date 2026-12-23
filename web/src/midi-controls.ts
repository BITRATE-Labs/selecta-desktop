import type {
  Snapshot,
  Side,
  PickupPreferences,
  MidiPosition,
} from "../../src/api";
import type { PadBank, Catalog } from "../../src/music";

export type Gesture = {
  target: string;
  value: number;
  down: boolean;
  bank: [number, number] | null;
  fine: boolean;
};
type Request = Record<string, unknown>;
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
  "fullview",
  "load",
  "link",
  "prevpane",
  "nextpane",
  "guidance",
  "swap",
]);
const fixed: Record<string, [string, number]> = {
  left4: ["beat_jump", -4],
  right4: ["beat_jump", 4],
  left16: ["beat_jump", -16],
  right16: ["beat_jump", 16],
  back: ["jump", -8],
  ahead: ["jump", 8],
  start: ["seek", 0],
  syncmaster: ["tempo_master", 1],
  loop: ["toggle_loop", 4],
  four: ["toggle_loop", 1],
  loopin: ["loop_in", 0],
  loopout: ["loop_out", 0],
  half: ["resize_loop", 0.5],
  double: ["resize_loop", 2],
  nudgeback: ["nudge", -0.04],
  nudgeahead: ["nudge", 0.04],
  keyreset: ["transpose", 0],
  routeleft: ["assign", -1],
  routethru: ["assign", 0],
  routeright: ["assign", 1],
  center: ["cross", 0],
  beatplus: ["beat_step", 1],
  beatminus: ["beat_step", -1],
  beattoggle: ["beat_toggle", 0],
};
function bipolar(x: number, fine: boolean) {
  const mid = fine ? 8191 : 63;
  const raw = Math.round(x * (2 * mid + 1));
  return raw < mid
    ? (raw - mid) / mid
    : raw > mid + 1
      ? (raw - mid - 1) / mid
      : 0;
}

const deckNames = ["trim", "low", "mid", "high", "color", "fader", "pitch"];
const mixNames = ["cross", "master", "beatdepth", "phones", "blend"];
export function midiTargets(model?: string) {
  if (!model || !["FLX4", "FLX6", "FLX10"].includes(model)) return [];
  const two = model === "FLX4";
  const decks = (two ? "ab" : "abcd")
    .split("")
    .flatMap((side) => deckNames.map((name) => side + "." + name));
  return decks.concat(
    mixNames.map((name) => "mix." + name),
    two ? [] : ["mix.samplelevel"],
  );
}
const continuous = new Set([
  ...midiTargets("FLX10"),
  ...Array.from("efgh").flatMap((side) =>
    deckNames.map((name) => side + "." + name),
  ),
]);
const near = (a: number, b: number) =>
  Math.abs(a - b) <= 1 / 127 + Number.EPSILON;
function software(s: Snapshot, target: string) {
  const board = s.plan ?? s.view.board;
  const [side, name] = target.split(".");
  const deck = board.decks["abcdefgh".indexOf(side)];
  switch (name) {
    case "trim":
    case "low":
    case "mid":
    case "high":
      return deck?.[name] / 2;
    case "color":
      return (deck?.color + 1) / 2;
    case "fader":
      return deck?.fader;
    case "pitch":
      return (deck?.pitch / deck?.range + 1) / 2;
    case "cross":
      return (board.cross + 1) / 2;
    case "master":
      return board.master / 1.5;
    case "samplelevel":
      return board.sampler?.level;
    case "beatdepth":
      return board.beat_fx?.depth;
    case "phones":
      return s.view.phones.level;
    case "blend":
      return s.view.phones.blend;
  }
}

export function pickupPreferences(
  input?: Partial<PickupPreferences>,
): PickupPreferences {
  const mode = input?.mode === "catch" ? "catch" : "instant";
  const overrides: PickupPreferences["overrides"] = {};
  for (const [key, value] of Object.entries(input?.overrides ?? {}))
    if (continuous.has(key) && (value === "catch" || value === "instant"))
      overrides[key] = value;
  return { mode, overrides };
}

// Keep physical holds tied to the exact track that received the press.
// Releasing a stale controller must not stop a replacement track.
export class Controller {
  private send: (req: Request) => void;
  private snapshot?: Snapshot;
  private catalog?: Catalog;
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
  private navigation: NonNullable<Snapshot["navigation"]> = [];
  private shift = Array<boolean>(8).fill(false);
  private bendOnly = Array<boolean>(8).fill(false);
  private lastFx = 1;
  private blocked = false;
  private pickup = pickupPreferences();
  private positions = new Map<
    string,
    MidiPosition & { anchor?: number; pending?: number[] }
  >();
  setPickup(input: PickupPreferences) {
    this.pickup = pickupPreferences(input);
    for (const position of this.positions.values()) {
      position.anchor = undefined;
      position.pending = undefined;
    }
  }
  private catches(s: Snapshot, target: string) {
    // The engine already holds tempo until pitch_input crosses a held BPM.
    // A second gate on parked pitch would require two separate catches.
    if (
      target.endsWith(".pitch") &&
      (s.plan ?? s.view.board).decks["abcdefgh".indexOf(target[0])]?.held_bpm !=
        null
    )
      return false;
    return (this.pickup.overrides[target] ?? this.pickup.mode) === "catch";
  }
  private moved(s: Snapshot, target: string, value: number) {
    if (!continuous.has(target)) return true;
    if (!Number.isFinite(value) || value < 0 || value > 1) return false;
    const anchor = software(s, target);
    const prior = this.positions.get(target);
    const stable =
      anchor != null && prior?.anchor != null && near(prior.anchor, anchor);
    // Only the physical control can cross the target. A mouse edit or a
    // room update invalidates the old crossing direction.
    const crossed = stable && (prior.value - anchor) * (value - anchor) <= 0;
    const gated = this.catches(s, target);
    const waiting =
      gated &&
      !(anchor != null && near(anchor, value)) &&
      !(stable && (!prior.waiting || crossed));
    // A worklet snapshot may have been requested partway through a sweep.
    // Remember only this frame's writes, never old positions from a prior sweep.
    let pending;
    if (gated && !waiting) {
      pending = prior?.pending ?? [];
      if (pending.length === 32) pending.shift();
      pending.push(value);
    }
    this.positions.set(target, { value, waiting, anchor, pending });
    return !waiting;
  }
  constructor(send: (req: Request) => void) {
    this.send = send;
  }
  setCatalog(catalog?: Catalog) {
    this.catalog = catalog;
  }
  // A controller can answer the initial position request before the next paint.
  prime(s: Snapshot) {
    this.snapshot = s;
  }
  telemetry(s: Snapshot) {
    s.midi_positions = {};
    for (const [target, { value, waiting }] of this.positions)
      s.midi_positions[target] = { value, waiting };
  }
  observe(s: Snapshot, now = performance.now()) {
    this.snapshot = s;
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
    for (const [target, pos] of this.positions) {
      const expected = software(s, target);
      const inFlight =
        expected != null &&
        pos.pending &&
        ((pos.anchor != null && near(pos.anchor, expected)) ||
          pos.pending.some((value) => near(value, expected)));
      pos.pending = undefined;
      pos.waiting =
        this.catches(s, target) &&
        !inFlight &&
        !(expected != null && near(pos.value, expected));
      if (
        pos.waiting &&
        (pos.anchor == null || expected == null || !near(expected, pos.anchor))
      )
        pos.anchor = undefined;
      if (!pos.waiting) pos.anchor = expected;
    }
    this.telemetry(s);
    if (this.navigation.length)
      s.navigation = [...(s.navigation ?? []), ...this.navigation.splice(0)];
    s.pads.shift = this.shift.slice(0, s.view.board.decks.length);
    s.pads.bend_only = this.bendOnly.slice(0, s.view.board.decks.length);
    const { board, phones, levels } = s.view;
    const jumps = this.catalog?.jumps,
      second = this.catalog?.jumps2;
    return {
      board,
      phones,
      jumps:
        jumps?.length === 8 && second?.length === 8
          ? [jumps, second]
          : undefined,
      cue_bits: board.decks.map(
        (d) =>
          this.catalog?.local?.[d.id]?.cues?.reduce(
            (mask, cue) =>
              cue.slot != null && cue.slot >= 0 && cue.slot < 16
                ? mask | (1 << cue.slot)
                : mask,
            0,
          ) ?? 0,
      ),
      level:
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
          .map((x) => x ?? 0),
      modes: s.pads.banks.map((b) => modes.indexOf(b)),
      pages: s.pads.pages,
      flash: s.pads.flash,
      shift: s.pads.shift,
      quant: s.pads.quant,
      lead: board.tempo_master,
      bend_only: s.pads.bend_only,
    };
  }
  release(side?: number) {
    if (side === undefined) this.repeats.clear();
    else this.repeats.delete(side);
    for (const key of this.positions.keys())
      if (side === undefined || key.startsWith("abcdefgh"[side] + "."))
        this.positions.delete(key);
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
    } else this.shift[side] = false;
  }
  accept(
    { target, value: x, bank, down, fine }: Gesture,
    now = performance.now(),
  ) {
    const s = this.snapshot;
    if (!s || s.review) return;
    const [letter, name] = target.split(".");
    const side = (letter === "mix" ? 0 : "abcdefgh".indexOf(letter)) as Side;
    const b = s.plan ?? s.view.board,
      d = b.decks[side];
    if (!d) return;
    if (!this.moved(s, target, x)) return;
    const identity = { side, id: d.id, rev: d.rev };
    const request = (op: string, value = 0, next_beat = false) => ({
      cmd: "control",
      change: { ...identity, op, value, next_beat, input: "midi" },
    });
    const go = (op: string, value = 0, next = false) =>
      this.send(request(op, value, next));
    if (!down && this.held.has(target)) {
      this.send(this.held.get(target)!);
      this.held.delete(target);
      return;
    }
    if (navigate.has(name)) {
      if (this.navigation.length < 64)
        this.navigation.push({
          op: letter === "mix" && name === "link" ? "linkmarks" : name,
          side,
          value: x,
        });
      return;
    }
    if (name === "shift") {
      this.shift[side] = down;
      return;
    }
    if (name === "leave" || name === "layer") {
      this.release(name === "leave" ? side : side ^ 2);
      return;
    }
    if (name === "quantize")
      return this.send({ cmd: "midi_view", side, quant: !s.pads.quant[side] });
    const monitor: Record<string, string> = {
      cue: "cue",
      mastercue: "master",
      samplecue: "sample",
      phones: "level",
      blend: "blend",
    };
    if (monitor[name])
      return this.send({ cmd: "phones", op: monitor[name], side, value: x });
    const setBank = (bank: PadBank, page: number) =>
      this.send({ cmd: "bank", side, bank, page });
    if (name.startsWith("bank")) return setBank(name.slice(4) as PadBank, 0);
    if (name === "page" && bank) return setBank(modes[bank[0]], bank[1]);
    if (name === "pageflip")
      return setBank(s.pads.banks[side], s.pads.pages[side] ^ 1);
    const pad = /^(shift)?pad([1-8])$/.exec(name);
    if (pad && down && bank) {
      const mode = modes[bank[0]],
        page = bank[1],
        slot = Number(pad[2]) - 1;
      if (!mode) return;
      if (mode !== s.pads.banks[side] || page !== s.pads.pages[side])
        setBank(mode, page);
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
        shift: !!pad[1],
      });
    }
    const center = bipolar(x, fine);
    const fx = colors.indexOf(b.fx);
    if (fx > 0) this.lastFx = fx;
    if (name.startsWith("fx")) {
      const index = colors.indexOf(
        name === "fxdub" ? "dub_echo" : name.slice(2),
      );
      if (index >= 0) go("select_fx", fx === index ? 0 : index);
      return;
    }
    if (fixed[name]) {
      if (name === "beattoggle" && this.blocked) return;
      return go(...fixed[name]);
    }
    switch (name) {
      case "play":
        if (d.length)
          go(
            d.playing && !d.holding ? "pause" : "play",
            0,
            !d.holding && s.pads.quant[side],
          );
        return;
      case "copydeck": {
        const other = side ^ 1,
          source = b.decks[other];
        if (source?.length && !d.playing)
          this.send({
            cmd: "control",
            change: {
              op: "copy_deck",
              side: other,
              id: source.id,
              rev: source.rev,
              input: "midi",
              partner: { id: d.id, rev: d.rev },
            },
          });
        return;
      }
      case "hold":
        if (!down || !d.length) return;
        if (d.playing && !d.holding) return go("return_cue");
        this.held.set(target, request("cue_off"));
        return go("cue_on");
      case "touch":
      case "reverse":
        if (!down || !d.length || (name === "touch" && this.bendOnly[side]))
          return;
        this.held.set(
          target,
          request(name === "touch" ? "let_go" : "reverse", 0),
        );
        return go(name, 1);
      case "vinyl":
        this.bendOnly[side] = !this.bendOnly[side];
        if (d.jog?.touch) go("let_go");
        return;
      case "wheel":
      case "bend":
        if (!d.length) return;
        if (name === "bend" && d.jog?.touch) go("let_go");
        return go("wheel", (x * 48000 * 1.8) / 3600);
      case "scan":
        if (d.length && d.marks.bpm > 0)
          go(
            "seek",
            Math.max(
              0,
              Math.min(d.length - 1, d.pos + (x * 360000) / d.marks.bpm),
            ),
          );
        return;
      case "repeatleft":
      case "repeatright": {
        const beats = name === "repeatleft" ? -4 : 4;
        if (!down) {
          if (this.repeats.get(side)?.beats === beats)
            this.repeats.delete(side);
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
      case "beatwheel":
        return go("beat_jump", x);
      case "return":
      case "drop":
        return go("seek", name === "drop" ? d.marks.drop : d.marks.cue);
      case "memory":
        return this.send({ cmd: "cues", ...identity, action: "memory" });
      case "prev":
      case "next":
      case "prevhot":
      case "nexthot":
        return this.send({
          cmd: "cues",
          ...identity,
          action: "adjacent",
          forward: name.startsWith("next"),
          hot_only: name.endsWith("hot"),
        });
      case "slip":
        return go("slip", Number(!d.jog?.slip));
      case "lock":
        return go("lock", Number(!d.lock));
      case "sync":
        return go("sync", Number(!d.sync));
      case "realign":
        return go("sync", d.sync && d.leader !== side ? d.leader + 2 : 1);
      case "range":
        return go("range", [6, 10, 16, 100].find((n) => n > d.range) ?? 6);
      case "reset":
        return go("tempo_lock", Number(!d.tempo_lock));
      case "pitch":
        if (d.length) go("pitch", center * d.range);
        return;
      case "trim":
      case "low":
      case "mid":
      case "high":
        return go(name, 1 + center);
      case "color":
      case "cross":
        return go(name, center);
      case "fader":
      case "assign":
        return go(name, x);
      case "master":
        return go("master", x * 1.5);
      case "samplelevel":
        return go("sample_level", x);
      case "colortoggle":
        return go("select_fx", fx > 0 ? 0 : this.lastFx);
      case "colorcycle":
        return go(
          "select_fx",
          fx > 0 ? ((fx - 1 + x + 6) % 6) + 1 : x > 0 ? 1 : 6,
        );
      case "beatcycle":
        return go("beat_select", ((b.beat_fx?.effect ?? 0) + x + 14) % 14);
      case "beatselect":
        return go("beat_select", x);
      case "beatdepth":
        return go("beat_depth", x);
      case "beattarget":
        this.blocked = x === 5;
        if (this.blocked) return go("beat_on", 0);
        return go(
          "beat_target",
          x === 6 ? b.decks.length + 1 : x === 4 ? b.decks.length : x,
        );
    }
  }
}
