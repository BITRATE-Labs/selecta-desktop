import { external, mayUse, send, type Side, type Deck } from "../api";
import { blocked } from "../control-choices";
import { samePick } from "../queue-pick";
import {
  count,
  frames,
  hz,
  items,
  numberIn,
  oneOf,
  only,
  requireThat,
  seconds,
  type Args,
} from "./input";
import { nameOf } from "./library";
import { receipt, stale, type Desk, type State } from "./desk";
import type { Approval } from "./turn";

export const sideOf = (n: unknown) => (count(n, 1, 8) - 1) as Side;
export const edit = (side: Side, d: Deck) => ({ side, id: d.id, rev: d.rev });
export const pairEdit = (side: Side, d: Deck) => [side, d.id, d.rev];
export const same = (a: Deck, b: Deck) => a.id === b.id && a.rev === b.rev;
export function permitted(state: State, i: Side) {
  const { s, shown, auto } = state,
    d = s.view.board.decks[i];
  const planned = s.plan?.decks[i] ?? d;
  return (
    shown.includes(i) &&
    !s.review &&
    !auto.on &&
    !external(s.audio, i) &&
    !s.copying?.[i] &&
    !s.checking?.[i] &&
    same(d, planned) &&
    [d, planned].every(
      (t) =>
        mayUse(t, s) &&
        (!t.owner || t.owner === s.room?.role) &&
        !t.holding &&
        !t.offered &&
        !t.jog?.touch &&
        !t.jog?.frames &&
        !t.jog?.reverse,
    )
  );
}
export function ready(desk: Desk, i: Side, expected?: Deck) {
  const state = desk.read(),
    d = state.s.view.board.decks[i];
  requireThat(
    permitted(state, i) && d.length && desk.dir.read().track(d.id),
    "Choose a visible, loaded deck you control, with Auto Mix off.",
  );
  if (expected)
    requireThat(same(d, expected) && d.playing === expected.playing, stale);
  return d;
}
export async function until(desk: Desk, predicate: () => boolean, ms = 5000) {
  const end = performance.now() + ms;
  for (;;) {
    desk.account.valid();
    if (predicate()) return;
    requireThat(
      performance.now() < end,
      "The deck did not reach the expected state. Check the decks before retrying.",
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}
export function manual(side: Side, op: string) {
  requireThat(
    !blocked("control", { change: { side, op } }),
    "That control is locked to hardware.",
  );
}
export async function moves(
  desk: Desk,
  actions: (ReturnType<typeof edit> & {
    op: string;
    value: number;
    align?: object;
    expected_mix?: number[];
    expected_playing: boolean;
    expected_reference?: boolean;
  })[],
  revision?: number,
) {
  for (const a of actions) manual(a.side, a.op);
  const answer = await desk.account.ask<{
    ok: boolean;
    results?: { accepted: boolean }[];
  }>("assistant_moves", {
    actions,
    revision,
    approved: true,
  });
  if (!answer?.ok) {
    for (const [n, a] of actions.entries())
      if (answer?.results?.[n]?.accepted)
        desk.record("Deck " + (a.side + 1) + " · " + a.op.replaceAll("_", " "));
    const failed =
      actions.find((_, n) => !answer?.results?.[n]?.accepted) ?? actions[0];
    requireThat(
      false,
      "Deck " +
        (failed.side + 1) +
        " refused " +
        failed.op.replaceAll("_", " ") +
        ". Read the current decks before continuing.",
    );
  }
}
function playingDecks(desk: Desk) {
  const state = desk.read();
  return state.shown.filter(
    (side) => state.s.view.board.decks[side].playing && permitted(state, side),
  );
}

async function pauseAll(desk: Desk, approve: Approval) {
  const sides = playingDecks(desk);
  requireThat(
    sides.length,
    "No playing decks are available to pause. Check Auto Mix and deck ownership.",
  );
  const tracks = sides.map((side) => {
    manual(side, "pause");
    return ready(desk, side);
  });
  const names = sides.map((i) => i + 1).join(", ");
  await approve({
    kind: "live",
    title: (sides.length === 1 ? "Pause deck " : "Pause decks ") + names,
    lines: tracks.map((t) => nameOf(desk.dir.read().track(t.id)!)),
  });
  requireThat(playingDecks(desk).join() === sides.join(), stale);
  await moves(
    desk,
    sides.map((side, i) => ({
      ...edit(side, ready(desk, side, tracks[i])),
      op: "pause",
      value: 0,
      expected_playing: true,
    })),
  );
  return receipt(
    (sides.length === 1 ? "Paused deck " : "Paused decks ") + names,
  );
}

function controlValue(op: string, d: Deck, a: Args) {
  if (op === "unload")
    requireThat(!d.playing, "Pause the track before ejecting it.");
  const simple = ["play", "pause", "unload", "return_cue"].includes(op);
  if (simple) requireThat(a.value === undefined);
  if (simple) return 0;
  switch (op) {
    case "seek": {
      const at = frames(a.value);
      requireThat(at < d.length, "Seek within the track.");
      return at;
    }
    case "pitch":
      return numberIn(a.value, -d.range, d.range);
    case "sync":
      return count(a.value, 0, 1);
    default:
      return numberIn(a.value, 0, op === "fader" ? 1 : 2);
  }
}
const controls = [
  "play",
  "pause",
  "return_cue",
  "seek",
  "sync",
  "unload",
  "fader",
  "low",
  "mid",
  "high",
  "trim",
  "pitch",
] as const;
type Control = (typeof controls)[number];
type Target = { side: Side; deck: Deck; value: number };

const settled = (op: Control, { deck, value }: Target) =>
  (op === "seek" && !deck.playing && Math.abs(deck.pos - value) <= 3) ||
  (op === "pause" && !deck.playing) ||
  (op === "play" && deck.playing) ||
  (["fader", "low", "mid", "high", "trim"].includes(op) &&
    deck[op as "fader"] === value);

function changeText(op: Control, value: number, given: boolean) {
  const name = op.replaceAll("_", " ");
  if (!given) return name;
  return op === "seek"
    ? name + " to " + seconds(value) + "s"
    : name + " → " + value;
}

/** One command for one deck or for several at once. */
export async function control(desk: Desk, a: Args, approve: Approval) {
  only(a, "deck decks action value");
  requireThat((a.deck == null) !== (a.decks == null), "Name deck or decks.");
  if (a.deck === "all") {
    requireThat(a.action === "pause" && a.value === undefined);
    return pauseAll(desk, approve);
  }
  const op = oneOf(a.action, controls);
  const sides =
    a.decks != null ? items(a.decks, 8).map(sideOf) : [sideOf(a.deck)];
  requireThat(new Set(sides).size === sides.length, "Choose each deck once.");
  // Check every deck before the first one changes.
  const all = sides.map((side): Target => {
    const deck = ready(desk, side);
    manual(side, op);
    return { side, deck, value: controlValue(op, deck, a) };
  });
  const targets = all.filter((t) => !settled(op, t));
  if (!targets.length)
    return {
      result: {
        unchanged: true,
        decks: all.map(({ side, deck }) => ({
          deck: side + 1,
          playing: deck.playing,
          position: seconds(deck.pos),
        })),
      },
    };
  const label =
    (targets.length === 1 ? "Deck " : "Decks ") +
    targets.map((t) => t.side + 1).join(", ");
  const title =
    label + " · " + changeText(op, targets[0].value, a.value !== undefined);
  await approve({
    kind: "live",
    title,
    lines: targets.map((t) => nameOf(desk.dir.read().track(t.deck.id)!)),
  });
  for (const { side, deck } of targets) {
    const latest = ready(desk, side, deck);
    if (op in deck)
      requireThat(deck[op as keyof Deck] === latest[op as keyof Deck], stale);
  }
  if (op === "play" && targets.length > 1) {
    // Starts on one frame. Separate presses would not.
    await send("play_all", {
      decks: targets.map((t) => pairEdit(t.side, t.deck)),
    });
    await until(desk, () => targets.every((t) => ready(desk, t.side).playing));
  } else
    await moves(
      desk,
      targets.map(({ side, deck, value }) => ({
        ...edit(side, deck),
        op,
        value,
        expected_playing: deck.playing,
      })),
    );
  return receipt(title);
}

type Pair = { source: Side; target: Side; a: Deck; b: Deck };
function checkPair(desk: Desk, p: Pair) {
  desk.account.valid();
  const a = ready(desk, p.source),
    b = ready(desk, p.target);
  requireThat(
    same(p.a, a) &&
      same(p.b, b) &&
      a.playing &&
      b.playing &&
      !a.loop_out &&
      !b.loop_out,
    stale,
  );
  return { a, b };
}
function checkMix(p: Pair, a: Deck, b: Deck) {
  requireThat(
    a.low === p.a.low &&
      b.low === p.b.low &&
      a.fader === p.a.fader &&
      b.fader === p.b.fader,
    "The mix changed. Bass was left alone.",
  );
}
async function swap(desk: Desk, p: Pair, next: boolean) {
  const { a, b } = checkPair(desk, p);
  checkMix(p, a, b);
  manual(p.source, "low");
  manual(p.target, "low");
  await send("mix_pair", {
    action: "bass",
    decks: [pairEdit(p.source, a), pairEdit(p.target, b)],
    on: p.target,
    next_beat: next,
  });
}

function transitionPoints(
  a: Args,
  { a: from, b: to }: Pair,
  transition: string,
) {
  const at = frames(a.sourceAt),
    value = frames(a.targetAt);
  requireThat(
    from.playing &&
      !to.playing &&
      !from.loop_out &&
      !to.loop_out &&
      at > from.pos &&
      at < from.length &&
      value < to.length,
    "Choose a playing source, an upcoming point and a paused incoming deck.",
  );
  if (transition === "bass_swap")
    requireThat(
      (at - from.pos) / hz <= 120,
      "Choose a point within the next two minutes.",
    );
  return { at, value };
}
export async function mix(
  desk: Desk,
  a: Args,
  approve: Approval,
  bassOnly: boolean,
) {
  only(
    a,
    bassOnly
      ? "sourceDeck targetDeck"
      : "sourceDeck targetDeck sourceAt targetAt transition",
  );
  const source = sideOf(a.sourceDeck),
    target = sideOf(a.targetDeck);
  requireThat(source !== target, "Choose two different decks.");
  const from = ready(desk, source),
    to = ready(desk, target);
  const p = { source, target, a: from, b: to };
  const pair = `deck ${source + 1} to deck ${target + 1}`;
  const lines = [from, to].map((d) => nameOf(desk.dir.read().track(d.id)!));
  const transition = bassOnly
    ? "bass_swap"
    : oneOf(a.transition ?? "together", ["together", "bass_swap"]);
  if (transition === "bass_swap") {
    manual(source, "low");
    manual(target, "low");
    lines.push("Lower the first deck’s bass and raise the second’s.");
  }
  if (bassOnly) {
    checkPair(desk, p);
    await approve({ kind: "live", title: "Swap bass on the next beat", lines });
    await swap(desk, p, true);
    return receipt("Bass swap requested from " + pair);
  }
  const { at, value } = transitionPoints(a, p, transition);
  const title = `Align ${pair}`;
  lines.push(
    `${seconds(at)}s → ${seconds(value)}s`,
    "Start the incoming deck now at its current fader level." +
      (transition === "bass_swap" ? " Swap bass when the points meet." : ""),
  );
  await approve({ kind: "live", title, lines });
  const outgoing = ready(desk, source, from);
  const incoming = ready(desk, target, to);
  requireThat(
    outgoing.pos < at && !outgoing.loop_out && !incoming.loop_out,
    stale,
  );
  checkMix(p, outgoing, incoming);
  await moves(desk, [
    {
      ...edit(target, to),
      op: "align_point",
      value,
      expected_playing: false,
      expected_mix: [from.fader, from.low, to.fader, to.low],
      align: { leader: source, id: from.id, rev: from.rev, at },
    },
  ]);
  await until(desk, () => ready(desk, target).playing);
  checkPair(desk, p);
  if (transition === "bass_swap") {
    desk.record("Aligned " + pair);
    await until(
      desk,
      () => {
        const { a, b } = checkPair(desk, p);
        checkMix(p, a, b);
        if (a.pos < at) return false;
        requireThat(
          a.pos - at < hz / 4 && Math.abs(b.pos - value) < hz / 4,
          "The alignment changed. Bass was left alone.",
        );
        return true;
      },
      130000,
    );
    await swap(desk, p, false);
    return receipt("Swapped bass from " + pair);
  }
  return receipt("Aligned " + pair);
}
export async function autoMix(desk: Desk, a: Args, approve: Approval) {
  only(a, "enabled");
  const { enabled } = a;
  requireThat(typeof enabled === "boolean");
  const { auto, s } = desk.read(),
    pick = auto.queue;
  if (enabled === auto.on) return { result: { unchanged: true, enabled } };
  if (enabled)
    requireThat(
      pick &&
        desk.dir.read().track(pick.id) &&
        s.room?.role === "solo" &&
        s.room.online &&
        s.view.board.decks.filter((d) => d.playing).length === 1,
      "Play one solo deck and put a playable track in the queue.",
    );
  await approve({
    kind: "live",
    title: enabled ? "Start Auto Mix" : "Stop Auto Mix",
    lines: enabled
      ? [
          "Fade through the queue, starting with " +
            nameOf(desk.dir.read().track(pick!.id)!),
        ]
      : [],
  });
  const current = desk.read().auto;
  requireThat(
    current.on === auto.on && (!enabled || samePick(pick!, current.queue)),
    stale,
  );
  current.toggle();
  await until(desk, () => desk.read().auto.on === enabled);
  return receipt("Auto Mix " + (enabled ? "on" : "off"));
}
