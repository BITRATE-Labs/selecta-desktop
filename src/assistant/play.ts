import { bpm, external, mayUse, send, type Side, type Deck } from "../api";
import { firstFreeDeck } from "../deck-load";
import { blocked } from "../control-choices";
import { samePick } from "../queue-pick";
import { analysis } from "./markers";
import { beforeDrop } from "./audio";
import { compareDrops, dropPositions } from "./timing";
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

export const sideOf = (n: unknown) => (count(n, 1, 8) - 1) as Side;
export const edit = (side: Side, d: Deck) => ({ side, id: d.id, rev: d.rev });
const pairEdit = (side: Side, d: Deck) => [side, d.id, d.rev];
const same = (a: Deck, b: Deck) => a.id === b.id && a.rev === b.rev;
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
async function prepareLoad(desk: Desk, a: Args, approve: Approval) {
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
  return { sides, tracks, original, files, points, play };
}
export async function load(desk: Desk, a: Args, approve: Approval) {
  const { sides, tracks, original, files, points, play } = await prepareLoad(
    desk,
    a,
    approve,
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
function currentDrop(desk: Desk, side: Side, deck: Deck) {
  const song = desk.read().songs[side];
  if (song?.id === deck.id && song.primary_drop != null)
    return song.primary_drop;
  if (deck.marks.drop > 0) return deck.marks.drop;
}

async function dropCheck(desk: Desk, sides: Side[]) {
  const originals = sides.map((i) => ready(desk, i));
  const targets = await Promise.all(
    originals.map(async (d, n) => {
      const side = sides[n];
      const loaded = currentDrop(desk, side, d);
      if (loaded != null) return loaded;
      const file = await analysis(
        desk,
        desk.dir.describe(desk.dir.read().track(d.id)!).id,
      );
      requireThat(
        file.deck.id === d.id &&
          file.deck.length === d.length &&
          file.deck.marks.bpm === d.marks.bpm &&
          file.deck.marks.grid === d.marks.grid,
        "The loaded grid on deck " +
          (side + 1) +
          " differs from the saved grid.",
      );
      return beforeDrop(file, 0);
    }),
  );
  function sample(n: number) {
    const side = sides[n],
      deck = side + 1;
    const d = ready(desk, side);
    const primary = currentDrop(desk, side, d);
    requireThat(
      same(originals[n], d) &&
        originals[n].marks.bpm === d.marks.bpm &&
        originals[n].marks.grid === d.marks.grid &&
        originals[n].marks.drop === d.marks.drop &&
        (primary == null || primary === targets[n]),
      "The track or grid on deck " + deck + " changed.",
    );
    requireThat(
      !d.no_tempo &&
        d.has_grid !== false &&
        targets[n] > 0 &&
        targets[n] < d.length,
      "Check the grid and primary drop on deck " + deck + ".",
    );
    requireThat(
      !(d.loop_out > d.loop_in),
      "Exit the loop on deck " + deck + " first.",
    );
    return {
      deck,
      position: d.pos,
      playing: d.playing,
      drop: targets[n],
      sourceBpm: d.marks.bpm,
      tempo: bpm(desk.read().s.view.board, side),
    };
  }
  return { originals, targets, sample };
}
export async function drops(desk: Desk, a: Args, approve: Approval) {
  only(a, "action decks phrasesBeforeDrop");
  const action = oneOf(a.action, ["compare", "cue", "start"]);
  const sides = items(a.decks, 8).map(sideOf);
  requireThat(new Set(sides).size === sides.length, "Choose each deck once.");
  const { originals, targets, sample } = await dropCheck(desk, sides);
  const rows = sides.map((_, n) => sample(n));
  if (action === "compare") {
    requireThat(a.phrasesBeforeDrop == null);
    return {
      result: {
        timing: compareDrops(rows),
        reference: rows[0].deck,
        note: "Signed times at current tempos. Paused decks assume a simultaneous start. Negative times have passed.",
      },
    };
  }
  const phrases = count(a.phrasesBeforeDrop ?? 1, 0, 8);
  const positions = dropPositions(rows, phrases);
  const start = action === "start";
  requireManual(sides, rows, start);
  const names = sides.map((i) => i + 1).join(", ");
  const label = (sides.length === 1 ? "deck " : "decks ") + names;
  const lines = sides.map(
    (i, n) =>
      "Deck " +
      (i + 1) +
      " · " +
      nameOf(desk.dir.read().track(originals[n].id)!) +
      " · " +
      seconds(positions[n]) +
      "s → drop " +
      seconds(targets[n]) +
      "s",
  );
  await approve({
    kind: "live",
    title:
      (start ? "Line up drops and start " : "Cue drops and pause ") + label,
    lines,
  });
  function checked(n: number) {
    const t = sample(n);
    requireThat(
      Math.abs(t.tempo - rows[n].tempo) < 0.001,
      "The tempo on deck " + t.deck + " changed. Check the alignment.",
    );
    return t;
  }
  const pause = sides.flatMap((side, n) => {
    const t = checked(n);
    requireThat(
      t.playing === rows[n].playing &&
        (t.playing || t.position === rows[n].position),
      "Playback on deck " + t.deck + " changed.",
    );
    return t.playing
      ? [
          {
            ...edit(side, originals[n]),
            op: "pause",
            value: 0,
            expected_playing: true,
          },
        ]
      : [];
  });
  if (pause.length) {
    await moves(desk, pause);
    await until(desk, () => sides.every((_, n) => !checked(n).playing));
    desk.record(
      "Paused " +
        (pause.length === 1 ? "deck " : "decks ") +
        pause.map((p) => p.side + 1).join(", "),
    );
  }
  const seek = sides.flatMap((side, n) => {
    const t = checked(n);
    requireThat(!t.playing, "Deck " + t.deck + " started playing.");
    return Math.abs(t.position - positions[n]) > 1
      ? [
          {
            ...edit(side, originals[n]),
            op: "seek",
            value: positions[n],
            expected_playing: false,
          },
        ]
      : [];
  });
  const positioned = (n: number) => {
    const t = checked(n);
    requireThat(!t.playing, "Deck " + t.deck + " started playing.");
    return Math.abs(t.position - positions[n]) <= 1;
  };
  if (seek.length) await moves(desk, seek);
  await until(desk, () => sides.every((_, n) => positioned(n)));
  const cued = "Lined up drops on " + label;
  if (start) {
    desk.record(cued);
    const decks = sides.map((side, n) => {
      manual(side, "play");
      requireThat(
        positioned(n),
        "Deck " + (side + 1) + " moved before playback.",
      );
      return pairEdit(side, originals[n]);
    });
    desk.account.valid();
    await send("play_all", { decks });
    await until(desk, () => sides.every((_, n) => checked(n).playing));
  }
  const completed = start
    ? "Started " + label + (sides.length > 1 ? " together" : "")
    : cued;
  const timing = compareDrops(sides.map((_, n) => checked(n)));
  return {
    receipt: completed,
    result: { completed, timing, cues: positions.map(seconds) },
  };
}

function requireManual(
  sides: Side[],
  rows: { playing: boolean }[],
  start: boolean,
) {
  for (const [n, i] of sides.entries()) {
    if (rows[n].playing) manual(i, "pause");
    manual(i, "seek");
    if (start) manual(i, "play");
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
export async function control(desk: Desk, a: Args, approve: Approval) {
  only(a, "deck action value");
  if (a.deck === "all") {
    requireThat(a.action === "pause" && a.value === undefined);
    return pauseAll(desk, approve);
  }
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
  const value = controlValue(op, d, a);
  if (
    (op === "seek" && !d.playing && Math.abs(d.pos - value) <= 3) ||
    (op === "pause" && !d.playing) ||
    (op === "play" && d.playing)
  )
    return {
      result: {
        unchanged: true,
        deck: side + 1,
        playing: d.playing,
        position: seconds(d.pos),
      },
    };
  const change =
    op.replaceAll("_", " ") +
    (a.value === undefined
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
