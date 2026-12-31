import type { Board, Deck, Side } from "./api";

// -40 dB. Hardware faders can rest a hair short of the end.
const closed = 0.01;
// A fader this low is not an attempt to be heard.
const raised = 0.1;
/** How long a deck must stay silent before it says so. Quick cuts are shorter. */
const silenceDelay = 2000;
/** The same while nothing at all is heard. A cut of two beats at 174 BPM is
 * shorter. A deck that starts into the silence says so at once. */
const cutDelay = 700;

export type Silence = {
  by: "trim" | "cross" | "master";
  /** No deck reaches the master at all. */
  alone: boolean;
};

/** Board::channel_gain in engine/src/mix/tempo.rs, without the channel fader. */
export const crossGain = (cross: number, assign: Deck["assign"]) =>
  1 + Math.min(cross * assign, 0);

// A line or phono input reaches the mix whatever its deck is doing.
export const heard = (b: Board, d: Deck, line: boolean, floor = closed) =>
  (line || (d.playing && !d.holding)) &&
  d.trim > floor &&
  d.fader * crossGain(b.cross, d.assign) > floor &&
  b.master > floor;

// Use the signal path, not a sample of the meters: a quiet beat is still
// playing. A channel assigned to an external input is not playing its file.
export function onMaster(
  b: Board,
  side: number,
  line: (i: Side) => boolean,
  floor = closed,
) {
  const d = b.decks[side];
  return (
    d.length > 0 &&
    !d.key_preview &&
    d.parts !== 0 &&
    heard(b, d, false, floor) &&
    !line(side as Side)
  );
}

/** Whether this deck is all the room hears, or will be once it plays. */
export function onlySound(b: Board, side: Side, line: (i: Side) => boolean) {
  const decks = b.decks.map((d, i) =>
    i === side ? { ...d, playing: true, holding: false } : d,
  );
  return decks.every((d, i) =>
    i === side
      ? onMaster({ ...b, decks }, i, line)
      : !heard(b, d, line(i as Side)),
  );
}

/**
 * The decks `side` can line up with. While the room hears any deck, one that
 * plays unheard counts as stopped, so nothing lines up with it. With no deck
 * on Master, as in a rehearsal, every playing deck counts.
 */
export function leadingDecks(b: Board, side: Side, decks = b.decks) {
  const on = b.decks.map((_, i) => onMaster(b, i, () => false));
  if (!on.includes(true)) return decks;
  return decks.map((d, i) =>
    i === side || on[i] || !d.playing ? d : { ...d, playing: false },
  );
}

/**
 * Why a playing deck with its fader up can't be heard.
 * `cued` means this DJ hears the deck in the headphones. That explains the
 * silence only while another deck plays. A cue left on must not hide a mix
 * that nobody hears. `line` says which channels carry a line or phono input.
 */
export function silence(
  b: Board,
  i: number,
  cued: boolean,
  line: (i: Side) => boolean = () => false,
): Silence | undefined {
  const d = b.decks[i];
  if (line(i as Side) || !d.playing || d.holding || d.fader < raised) return;
  const alone = !b.decks.some((x, n) => heard(b, x, line(n as Side)));
  // Trim sits before the headphone cue, so it silences both.
  if (d.trim <= closed) return { by: "trim", alone };
  if (cued && !alone) return;
  if (crossGain(b.cross, d.assign) <= closed) return { by: "cross", alone };
  if (b.master <= closed) return { by: "master", alone };
}

export type SilenceWatch = {
  /** When the master went quiet. Unset while anything is heard. */
  quiet?: number;
  /** The cause, since when, and from when until when the deck names it. */
  muted?: Silence & { since: number; from: number; until: number };
};

/**
 * Follow one deck: pass in the last answer, get the next. While nothing is
 * heard, a notice that is on stays for a short pause. Playing again cannot
 * help, and hiding it would hide the cause.
 */
export function watchSilence(
  was: SilenceWatch,
  b: Board,
  i: number,
  cued: boolean,
  line: (i: Side) => boolean,
  now: number,
): SilenceWatch {
  const quiet = b.decks.some((x, n) => heard(b, x, line(n as Side)))
    ? undefined
    : (was.quiet ?? now);
  const old = was.muted;
  const found = silence(b, i, cued, line);
  if (found) {
    const same = old?.by === found.by && old.until === Infinity;
    const since = same ? old.since : now;
    let from = since + silenceDelay;
    if (quiet != null) from = Math.min(from, Math.max(since, quiet + cutDelay));
    // One that is on stays on when other music starts.
    if (same && old.from <= now) from = old.from;
    return { quiet, muted: { ...found, since, from, until: Infinity } };
  }
  if (quiet == null || !old || now < old.from || now >= old.until)
    return { quiet };
  const decks = b.decks.map((d, n) => (n === i ? { ...d, playing: true } : d));
  if (
    b.decks[i].playing ||
    silence({ ...b, decks }, i, cued, line)?.by !== old.by
  )
    return { quiet };
  const until = Math.min(old.until, now + silenceDelay);
  return { quiet, muted: { ...old, alone: true, until } };
}
