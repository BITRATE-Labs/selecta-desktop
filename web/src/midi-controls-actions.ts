import type { Snapshot, Side } from "../../src/api";
import { tempoLocked } from "../../src/pickup-rules.ts";
export type Gesture = {
  other?: number;
  target: string;
  value: number;
  down: boolean;
  bank: [number, number] | null;
  fine: boolean;
};
export type Request = Record<string, unknown>;

export const fixed: Record<string, [string, number]> = {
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
  eight: ["toggle_loop", 2],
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

/** Resolve the planned deck once. A later release keeps the original identity. */
export function bindControl(
  s: Snapshot,
  g: Gesture,
  now: number,
  send: (req: Request) => void,
) {
  const { target, value: x, bank, down, fine } = g;
  const [letter, name] = target.split(".");
  const side = (letter === "mix" ? 0 : "abcdefgh".indexOf(letter)) as Side;
  const b = s.plan ?? s.view.board,
    d = b.decks[side];
  if (!d) return;
  const identity = { side, id: d.id, rev: d.rev };
  const request = (op: string, value = 0, next_beat = false) => ({
    cmd: "control",
    change: { ...identity, op, value, next_beat, input: "midi" },
  });
  const go = (op: string, value = 0, next = false) =>
    send(request(op, value, next));
  const center = bipolar(x, fine);
  return {
    s,
    b,
    d,
    side,
    name,
    target,
    other: g.other,
    x,
    down,
    bank,
    now,
    identity,
    go,
    send,
    request,
    center,
  };
}

export type Control = NonNullable<ReturnType<typeof bindControl>>;
type Action = (control: Control) => void;

function play({ d, s, side, go }: Control) {
  if (d.length)
    go(
      d.playing && !d.holding ? "pause" : "play",
      0,
      !d.holding && s.pads.quant[side],
    );
}

function copyDeck({ side, b, d, send, other: mapped }: Control) {
  const other = mapped ?? side ^ 1,
    source = b.decks[other];
  if (other !== side && source?.length && !d.playing)
    send({
      cmd: "control",
      change: {
        op: "copy_deck",
        side: other,
        id: source.id,
        rev: source.rev,
        input: "midi",
        ...(side !== (other ^ 1) && { destination: side }),
        partner: { id: d.id, rev: d.rev },
      },
    });
}
const split =
  (value: number): Action =>
  ({ side, b, identity, send, other }) => {
    const destination = other ?? side ^ 2;
    const partner = b.decks[destination];
    if (destination === side || !partner) return;
    send({
      cmd: "control",
      change: {
        ...identity,
        op: "split",
        value,
        input: "midi",
        partner: { id: partner.id, rev: partner.rev },
        ...(destination !== (side ^ 2) && { destination }),
      },
    });
  };

function wheel({ d, name, x, go, request, send, now }: Control) {
  if (!d.length) return;
  if (name === "bend" && d.jog?.touch) go("let_go");
  send({
    ...request("wheel", x),
    turn_ms: now,
    platter: !d.playing || (name === "wheel" && !!d.jog?.touch),
  });
}

function scan({ d, x, go }: Control) {
  if (d.length && d.marks.bpm > 0)
    go(
      "seek",
      Math.max(0, Math.min(d.length - 1, d.pos + (x * 360000) / d.marks.bpm)),
    );
}

function adjacent({ send, side, name }: Control) {
  return send({
    cmd: "cues",
    side,
    action: "adjacent",
    forward: name.startsWith("next"),
    ...(name.endsWith("hot") && { hot_only: true }),
  });
}

function sync({ name, go, d, side }: Control) {
  if (name === "sync" && d.sync && !d.loose) return go("sync");
  return go("sync", d.sync && d.leader !== side ? d.leader + 2 : 1);
}

const gain: Action = ({ name, go, center }) => go(name, 1 + center);
const bipolarAxis: Action = ({ name, go, center }) => go(name, center);
const linearAxis: Action = ({ name, go, x }) => go(name, x);

// Commands that need the current deck and board, but no controller history.
const actions: Record<string, Action> = {
  play,
  copydeck: copyDeck,
  splitdrums: split(1),
  splitvocal: split(2),
  splitinst: split(4),
  wheel,
  bend: wheel,
  scan,
  beatwheel: ({ x, go }) => go("beat_jump", x),
  needle: ({ go, d, x }) => {
    if (d.length) go("seek", x * (d.length - 1));
  },
  return: ({ go, d }) => go("seek", d.marks.cue),
  drop: ({ go, d }) => go("seek", d.marks.drop),
  memory: ({ identity, send }) =>
    send({ cmd: "cues", ...identity, action: "memory" }),
  prev: adjacent,
  next: adjacent,
  prevhot: adjacent,
  nexthot: adjacent,
  slip: ({ d, go }) => go("slip", Number(!d.jog?.slip)),
  lock: ({ d, go }) => go("lock", Number(!d.lock)),
  sync,
  realign: sync,
  range: ({ go, d }) =>
    go("range", [6, 10, 16, 100].find((n) => n > d.range) ?? 6),
  reset: ({ go, d, side }) => go("tempo_lock", Number(!tempoLocked(d, side))),
  pitch: ({ go, d, center }) => {
    if (d.length) go("pitch", center * d.range);
  },
  trim: gain,
  low: gain,
  mid: gain,
  high: gain,
  color: bipolarAxis,
  cross: bipolarAxis,
  fader: linearAxis,
  assign: linearAxis,
  master: ({ go, x }) => go("master", x * 1.5),
  samplelevel: ({ go, x }) => go("sample_level", x),
  beatcycle: ({ b, go, x }) =>
    go("beat_select", ((b.beat_fx?.effect ?? 0) + x + 14) % 14),
  beatselect: ({ go, x }) => go("beat_select", x),
  beatdepth: ({ go, x }) => go("beat_depth", x),
};

export function applyControl(control: Control) {
  if (Object.hasOwn(actions, control.name)) actions[control.name](control);
}
