import { act, blank, issue, type Side, type Snapshot } from "./api";
import { restWave } from "./wave-follow";

// What the DJ just asked of a deck, before the desk has answered. It never
// outlives an answer: the first snapshot that plans the press, shows something
// else on the deck or reports a refusal ends it, and so does the clock below.
type Press = {
  id: string;
  rev: number;
  playing: boolean;
  quantize: boolean;
  notice?: number;
  until: number;
};
// A desk alone plans an accepted press at once. A room only says so when it
// lands, up to a beat later.
const answers = { alone: 100, room: 1500 };
// A start waits this long for a track that is still loading.
const loads = 2000;
const presses = new Map<Side, Press>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
export function onPress(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const pressOn = (i: Side) => presses.get(i);

const plannedOn = (s: Snapshot, i: Side) => {
  const d = s.view.board.decks[i];
  const plan = s.plan?.decks[i];
  return plan?.id === d.id ? plan.playing : d.playing;
};
/** Whether the deck plays once everything asked of it has happened. */
export function willPlay(s: Snapshot, i: Side, press = presses.get(i)) {
  const d = s.view.board.decks[i];
  return press && press.id === d.id && press.rev === d.rev
    ? press.playing
    : plannedOn(s, i);
}
/** Whether a press or a planned start or stop has yet to be heard. */
export const awaited = (s: Snapshot) =>
  presses.size > 0 ||
  s.view.board.decks.some((d, i) => plannedOn(s, i as Side) !== d.playing);

/** Before a new snapshot is shown. */
export function answerPresses(s: Snapshot, now: number) {
  let refused = false;
  for (const [i, press] of presses) {
    const d = s.view.board.decks[i];
    if (press.id !== d.id || press.rev !== d.rev) presses.delete(i);
    else if (plannedOn(s, i) === press.playing) presses.delete(i);
    else if (
      now > press.until ||
      s.press?.side === i ||
      s.room?.notice !== press.notice
    ) {
      presses.delete(i);
      refused = true;
    }
  }
  if (refused) tell();
}

const shared = (s: Snapshot) => !!s.room && s.room.role !== "solo";
const deadline = (s: Snapshot, i: Side) =>
  performance.now() +
  (shared(s) ? answers.room : answers.alone) +
  (s.view.board.decks[i].length ? 0 : loads);
function begin(s: Snapshot, i: Side, playing: boolean, quantize: boolean) {
  const d = s.view.board.decks[i];
  const press: Press = {
    id: d.id,
    rev: d.rev,
    playing,
    quantize,
    notice: s.room?.notice,
    until: Infinity,
  };
  presses.set(i, press);
  // A desk alone stops with the press. Otherwise the place is known before.
  if (d.playing && !playing && !quantize && !shared(s)) restWave(i);
  tell();
  return press;
}

/** A controller's press, which the desk already took. */
export type DeskPress = { sides: Side[]; playing: boolean; quantize: boolean };
export function pressedOnDesk(s: Snapshot, press: DeskPress) {
  for (const i of press.sides)
    if (s.view.board.decks[i].id !== blank)
      begin(s, i, press.playing, press.quantize).until = deadline(s, i);
}

/** Play or pause. A second press while a start still waits cancels it. */
export function pressPlay(s: Snapshot, i: Side, quantize: boolean) {
  const d = s.view.board.decks[i];
  const playing = !willPlay(s, i);
  // A deck that is about to stop goes on from there. A room's clock keeps a
  // stop that waits for the beat, and would refuse this.
  if (d.playing && playing) {
    if (shared(s) && presses.get(i)?.quantize) return;
    quantize = false;
  }
  // Only its own DJ can take back a start in a room.
  if (!d.playing && !playing && d.owner && d.owner !== s.room?.role) return;
  const done =
    d.playing || playing
      ? act(i, d, playing ? "play" : "pause", 0, quantize)
      : issue("stop_all", { decks: [[i, d.id, d.rev]], sampler: false });
  if (d.id === blank || s.review) return;
  follow(s, i, begin(s, i, playing, quantize), done);
}
function follow(s: Snapshot, i: Side, press: Press, done: Promise<unknown>) {
  void done.then((taken) => {
    if (presses.get(i) !== press) return;
    if (taken) press.until = deadline(s, i);
    else {
      presses.delete(i);
      tell();
    }
  });
}

/** Play all and Stop all show on every deck they start or stop. */
export function pressAll(
  s: Snapshot,
  sides: Side[],
  playing: boolean,
  done: Promise<unknown>,
) {
  for (const i of sides)
    if (willPlay(s, i) !== playing)
      follow(s, i, begin(s, i, playing, false), done);
}
