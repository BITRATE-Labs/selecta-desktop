import { external, mayUse, send, type Side, type Deck } from "../api";
import { firstFreeDeck } from "../deck-load";
import { blocked } from "../control-choices";
import { samePick } from "../queue-pick";
import { analysis } from "./markers";
import { beforeDrop } from "./audio";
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
import { nameOf, playable } from "./library";
import { receipt, stale, type Desk, type State } from "./desk";
import type { Approval } from "./turn";

const sideOf = (n: unknown) => (count(n, 1, 8) - 1) as Side;
const edit = (side: Side, d: Deck) => ({ side, id: d.id, rev: d.rev });
const pairEdit = (side: Side, d: Deck) => [side, d.id, d.rev];
const same = (a: Deck, b: Deck) => a.id === b.id && a.rev === b.rev;
function permitted(state: State, i: Side) {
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
function ready(desk: Desk, i: Side, expected?: Deck) {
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
async function until(desk: Desk, predicate: () => boolean, ms = 5000) {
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
function manual(side: Side, op: string) {
  requireThat(
    !blocked("control", { change: { side, op } }),
    "That control is locked to hardware.",
  );
}
async function moves(
  desk: Desk,
  actions: (ReturnType<typeof edit> & {
    op: string;
    value: number;
    align?: object;
    expected_mix?: number[];
    expected_playing: boolean;
  })[],
) {
  for (const a of actions) manual(a.side, a.op);
  const answer = await desk.account.ask<{ ok: boolean }>("assistant_moves", {
    actions,
    approved: true,
  });
  requireThat(
    answer?.ok,
    "A deck refused a move. Check the current state before continuing.",
  );
}
export async function load(desk: Desk, a: Args, approve: Approval) {
  only(a, "tracks decks phrasesBeforeDrop playTogether");
  const refs = items(a.tracks, 4),
    tracks = desk.dir.selection(refs);
  requireThat(tracks.every(playable), "Choose local playable tracks.");
  requireThat(a.playTogether == null || typeof a.playTogether === "boolean");
  const play = a.playTogether === true;
  const empty = (i: Side) =>
    permitted(desk.read(), i) && firstFreeDeck(desk.read().s, [i]) === i;
  const sides = a.decks
    ? items(a.decks, 4).map(sideOf)
    : desk.read().shown.filter(empty).slice(0, tracks.length);
  requireThat(
    sides.length === tracks.length &&
      new Set(sides).size === sides.length &&
      sides.every(empty),
    "Free one visible deck for each track. Stop Auto Mix first.",
  );
  const original = sides.map((i) => desk.read().s.view.board.decks[i]);
  const files: Awaited<ReturnType<typeof analysis>>[] = [];
  for (const ref of refs) files.push(await analysis(desk, ref));
  const points =
    a.phrasesBeforeDrop == null
      ? []
      : files.map((file) => beforeDrop(file, count(a.phrasesBeforeDrop, 0, 8)));
  for (const side of sides) {
    if (play) manual(side, "play");
    if (points.length) manual(side, "seek");
  }
  const lines = sides.map(
    (i, n) =>
      `Deck ${i + 1} · ${nameOf(tracks[n])}` +
      (points.length ? ` · ${seconds(points[n])}s` : ""),
  );
  await approve({
    kind: play ? "live" : "change",
    title: play ? "Load and start together" : "Load paused",
    lines,
  });
  requireThat(
    sides.every(
      (i, n) =>
        empty(i) && same(original[n], desk.read().s.view.board.decks[i]),
    ) && refs.every((ref, n) => desk.dir.track(ref).path === tracks[n].path),
    stale,
  );
  for (const [n, i] of sides.entries()) {
    desk.account.valid();
    requireThat(
      desk.read().put(i, tracks[n], "stage"),
      "Loading stopped. Check the decks. No group start was sent.",
    );
  }
  await until(
    desk,
    () =>
      sides.every((i, n) => {
        const d = desk.read().s.view.board.decks[i];
        if (d.rev === original[n].rev || !d.length) return false;
        requireThat(d.id === files[n].deck.id && !d.playing, stale);
        return permitted(desk.read(), i);
      }),
    20000,
  );
  const loaded = sides.map((i, n) => {
    const d = ready(desk, i);
    requireThat(
      !d.playing &&
        d.id === files[n].deck.id &&
        d.length === files[n].deck.length &&
        (!points.length ||
          JSON.stringify(d.marks) === JSON.stringify(files[n].deck.marks)),
      stale,
    );
    return d;
  });
  if (play)
    desk.record("Loaded paused on decks " + sides.map((i) => i + 1).join(", "));
  if (points.length) {
    await moves(
      desk,
      sides.map((side, n) => ({
        ...edit(side, loaded[n]),
        op: "seek",
        value: points[n],
        expected_playing: false,
      })),
    );
    await until(desk, () =>
      sides.every(
        (i, n) => Math.abs(ready(desk, i, loaded[n]).pos - points[n]) <= 1,
      ),
    );
  }
  if (play) {
    const decks = sides.map((i, n) => {
      manual(i, "play");
      const d = ready(desk, i, loaded[n]);
      requireThat(
        !d.playing && (!points.length || Math.abs(d.pos - points[n]) <= 1),
        stale,
      );
      return pairEdit(i, d);
    });
    desk.account.valid();
    await send("play_all", { decks });
    await until(desk, () =>
      sides.every((i, n) => {
        const d = desk.read().s.view.board.decks[i];
        requireThat(same(loaded[n], d), stale);
        return d.playing;
      }),
    );
  }
  return receipt(
    (play ? "Started together on decks " : "Loaded paused on decks ") +
      sides.map((i) => i + 1).join(", "),
  );
}
export async function control(desk: Desk, a: Args, approve: Approval) {
  only(a, "deck action value");
  const side = sideOf(a.deck),
    d = ready(desk, side);
  const op = oneOf(a.action, [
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
  ]);
  manual(side, op);
  if (op === "unload")
    requireThat(!d.playing, "Pause the track before ejecting it.");
  const simple = ["play", "pause", "unload", "return_cue"].includes(op);
  if (simple) requireThat(a.value === undefined);
  const value = simple
    ? 0
    : op === "seek"
      ? frames(a.value)
      : op === "pitch"
        ? numberIn(a.value, -d.range, d.range)
        : op === "sync"
          ? count(a.value, 0, 1)
          : numberIn(a.value, 0, op === "fader" ? 1 : 2);
  requireThat(op !== "seek" || value < d.length, "Seek within the track.");
  const change =
    op.replaceAll("_", " ") +
    (simple
      ? ""
      : op === "seek"
        ? " to " + seconds(value) + "s"
        : " → " + value);
  const title = "Deck " + (side + 1) + " · " + change;
  await approve({
    kind: "live",
    title,
    lines: [nameOf(desk.dir.read().track(d.id)!)],
  });
  const latest = ready(desk, side, d);
  if (op in d)
    requireThat(d[op as keyof Deck] === latest[op as keyof Deck], stale);
  await moves(desk, [
    { ...edit(side, d), op, value, expected_playing: d.playing },
  ]);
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
