import type { Deck, PhraseMarker, Side } from "../api";
import { isDrop } from "../drop-timing.ts";
import {
  bar as barFrames,
  controls,
  numbered,
  onDeck,
  sideNumber,
  type ClockDeck,
  type Cue,
  type Draft,
  type MixerControl,
  type Move,
} from "./automation.ts";
import {
  frames,
  Guidance,
  hz,
  items,
  numberIn,
  object,
  oneOf,
  only,
  requireThat,
  seconds,
  word,
  type Args,
} from "./input.ts";
import { matchPitch, sharesBeat, type MusicClock } from "./mix-plan.ts";

// Musical time is in bars. Bar 0 is the moment the meeting points of all the
// decks sound together. Bars turn into source frames once, in `resolve`.

const levels = ["fader", "low", "mid", "high"] as const;
type Levels = Record<(typeof levels)[number], number>;
export type Part = Partial<Levels> & {
  /** 1-8, as the DJ counts. */
  deck: number;
  track: string;
  meet: "drop" | number;
  enter?: number;
  leave?: number;
};
export type Shift = {
  deck: number;
  control: MixerControl;
  to: number;
  bar: number;
  bars: number;
};
/** What is saved. It has the form of the tool's arguments, so `readShape` also
 * checks a saved plan. */
export type Shape = {
  name?: string;
  lead: number;
  decks: Part[];
  moves: Shift[];
};

/** A deck as it is now, or as it will be once its track is loaded. */
export type Source = MusicClock & { phrases?: PhraseMarker[] };
export type Setup = Levels & {
  deck: ClockDeck;
  position: number;
  pitch: number;
};
type Lane = {
  side: Side;
  deck: Deck;
  /** Absent on a deck that is already playing. */
  enter?: number;
  leave?: number;
  from: Record<MixerControl, number>;
  moves: Shift[];
};
export type Transition = {
  /** The native request, without its revision. */
  draft: Required<Draft>;
  setup: Setup[];
  /** Playing decks to take off Tempo Sync. It would pull them to the nearest
   * beat when the master changes, and the meeting points are not on one. */
  unsync: Side[];
  notes: string[];
  /** Source frames on the reference: bar 0 and the length of one bar. */
  zero: number;
  bar: number;
  bpm: number;
  startsAtBar: number;
  /** Never before bar 0, also when the last event is. */
  endsAtBar: number;
  lanes: Lane[];
};

const slack = 1e-9;
const tidy = (n: number) => Math.round(n * 100) / 100 || 0;
/** A real minus sign, as the panel and the model both show it to the DJ. */
export const barLabel = (n: number) => String(tidy(n)).replace("-", "−");
const barText = (n: number) => "bar " + barLabel(n);
const named = (rows: { side: Side }[]) => {
  const n = rows.map((r) => r.side + 1);
  return n.length === 1
    ? "deck " + n[0]
    : "decks " + n.slice(0, -1).join(", ") + " and " + n.at(-1);
};
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

// ---- Arguments ----

function level(value: unknown, control: MixerControl, deck: number) {
  const max = control === "fader" ? 1 : 2;
  requireThat(
    typeof value === "number" && value >= 0 && value <= max,
    `Set ${control} on deck ${deck} between 0 and ${max}.`,
  );
  return value;
}
const barNumber = (value: unknown) => numberIn(value, -128, 512);

function readPart(
  data: unknown,
  identify: (track: unknown, side: Side) => string,
): Part {
  const v = object(data);
  only(v, "deck track meet enter leave fader low mid high");
  const side = sideNumber(v.deck),
    deck = side + 1;
  const part: Part = {
    deck,
    track: identify(v.track, side),
    meet:
      v.meet == null || v.meet === "drop" ? "drop" : numberIn(v.meet, 0, 86400),
  };
  if (v.enter != null) part.enter = barNumber(v.enter);
  if (v.leave != null) part.leave = barNumber(v.leave);
  for (const key of levels)
    if (v[key] != null) part[key] = level(v[key], key, deck);
  return part;
}
function readShift(data: unknown): Shift {
  const v = object(data);
  only(v, "deck control to bar bars");
  const deck = sideNumber(v.deck) + 1;
  const control = oneOf(v.control, controls);
  return {
    deck,
    control,
    to: level(v.to, control, deck),
    bar: barNumber(v.bar),
    // Quick, but too slow to click.
    bars: numberIn(v.bars ?? 1 / 16, 1 / 64, 512),
  };
}
function checkOverlap(moves: Shift[]) {
  const ends = new Map<string, number>();
  for (const { deck, control, bar, bars } of moves) {
    const key = deck + control;
    requireThat(
      bar >= (ends.get(key) ?? -Infinity) - slack,
      `Two ${control} moves on deck ${deck} overlap at ${barText(bar)}. End the first one before the next begins.`,
    );
    ends.set(key, bar + bars);
  }
}

/** `identify` gives the track ID for a reference, or for what is on the deck
 * when the plan names no track. */
export function readShape(
  a: Args,
  identify: (track: unknown, side: Side) => string,
): Shape {
  only(a, "name lead decks moves");
  const decks = items(a.decks, 4).map((d) => readPart(d, identify));
  const twice = decks.find((d, i) => decks.some((e, j) => j < i && same(d, e)));
  requireThat(!twice, `Name deck ${twice?.deck} only once.`);
  const rows = a.moves ?? [];
  requireThat(
    Array.isArray(rows) && rows.length <= 48,
    "Use at most 48 moves. Leave out the smallest ones.",
  );
  const moves = rows.map(readShift).sort((x, y) => x.bar - y.bar);
  for (const m of moves)
    requireThat(
      decks.some((d) => same(d, m)),
      `Deck ${m.deck} has a move but is not in the plan. Add it to decks.`,
    );
  checkOverlap(moves);
  return {
    ...(a.name != null && { name: word(a.name, 60) }),
    lead: numberIn(a.lead ?? 16, 1, 128),
    decks,
    moves,
  };
}
const same = (a: { deck: number }, b: { deck: number }) => a.deck === b.deck;

// ---- Decks on one timeline ----

type Row = Source & { part: Part; side: Side; bar: number };
type Track = Row &
  Lane & {
    /** Source frames on this deck: bar 0 and the length of one plan bar. */
    zero: number;
    width: number;
    pitch: number;
  };

/** This deck can't carry the clock. `reach` is the last bar it plays. */
class Unfit extends Guidance {
  reach: number;
  constructor(reach: number, message: string) {
    super(message);
    this.reach = reach;
  }
}

/** The only source of bar lengths here. A deck whose bars can't be trusted is
 * refused in this one place. */
function barOf({ deck }: Source, n: number) {
  requireThat(
    !deck.no_tempo && deck.marks.bpm > 0,
    `The tempo on deck ${n} is unknown. Set it or choose another track.`,
  );
  requireThat(
    deck.has_grid !== false,
    `Deck ${n} has no beatgrid. Set one or choose another track.`,
  );
  return barFrames(deck);
}
function readRow(part: Part, source: Source): Row {
  const { deck, speed } = source,
    n = part.deck;
  const bar = barOf(source, n);
  requireThat(speed > 0 && speed < Infinity, `Check the tempo on deck ${n}.`);
  requireThat(
    !(deck.loop_out > deck.loop_in),
    `Exit the loop on deck ${n} first.`,
  );
  return { ...source, part, side: (n - 1) as Side, bar };
}
const dropOf = ({ drop, phrases, deck }: Source) =>
  drop ?? phrases?.find(isDrop)?.at ?? deck.marks.drop;
const linesOf = (r: Source) =>
  [
    dropOf(r),
    ...(r.phrases ?? []).filter((p) => p.kind !== "hype").map((p) => p.at),
  ].sort((a, b) => a - b);

function meetingPoint(r: Row) {
  const { meet, deck: n } = r.part;
  const { length, marks } = r.deck;
  let at: number;
  if (meet === "drop") {
    at = dropOf(r);
    requireThat(
      at > 0,
      `Deck ${n} has no drop. Set one, or give meet in source seconds.`,
    );
  } else {
    // Times shown to the model are rounded. Go back to the exact line, or to
    // the beat it means.
    const wanted = frames(meet),
      beat = r.bar / 4;
    at =
      linesOf(r).find((p) => p > 0 && Math.abs(p - wanted) <= 3) ??
      marks.grid + Math.round((wanted - marks.grid) / beat) * beat;
  }
  requireThat(
    at > -1 && at < length,
    `Choose a meeting point inside the track on deck ${n}.`,
  );
  return Math.max(0, Math.round(at));
}

/** A playing deck can't be moved, so its place at bar 0 is a fact. */
function placeAtZero(r: Row, ref: Row, zero: number) {
  const at = r.deck.pos + ((zero - ref.deck.pos) / ref.speed) * r.speed;
  const wanted = r.part.meet === "drop" ? meetingPoint(r) : frames(r.part.meet);
  requireThat(
    Math.abs(at - wanted) <= r.bar / 16,
    `Deck ${r.part.deck} is already playing and does not reach its meeting point together with deck ${ref.part.deck}. ` +
      (at < 0
        ? `Its music begins after bar 0. Choose a later meeting point on deck ${ref.part.deck}.`
        : at < r.deck.length
          ? `Use meet:${seconds(at)} for it, or realign the decks first.`
          : "Its music ends before bar 0."),
  );
  return at;
}
function matched(r: Row, ref: Row) {
  const { speed } = r;
  const pitch =
    r === ref || r.deck.playing
      ? undefined
      : matchPitch(ref.speed * ref.deck.marks.bpm, r.deck);
  // Already there. Use the speed the desk reports, which may be rounded.
  return pitch == null || Math.abs(1 + pitch / 100 - speed) < 1e-6
    ? { speed, pitch: 100 * (speed - 1) }
    : { speed: 1 + pitch / 100, pitch };
}
/** Where the levels of a deck begin, given what plays now. */
function entryLevels(part: Part, deck: Deck | undefined, joining: boolean) {
  const from = { fader: joining ? 0 : 1, low: 1, mid: 1, high: 1 };
  for (const key of levels)
    from[key] = deck?.playing ? deck[key] : (part[key] ?? from[key]);
  return from;
}
function track(
  r: Row,
  ref: Row,
  zero: number,
  moves: Shift[],
  joining: boolean,
): Track {
  const { part, deck } = r;
  const { speed, pitch } = matched(r, ref);
  const fixed = deck.playing || deck.sync || deck.tempo_lock;
  if (!sharesBeat(ref, { deck, speed }))
    throw new Unfit(
      -Infinity,
      `Deck ${part.deck} can't share a beat with deck ${ref.part.deck}. ` +
        (fixed
          ? "Match its tempo first, or turn off its tempo sync and lock."
          : "Choose a track closer in tempo."),
    );
  const own = moves.filter((m) => same(m, part));
  const from = entryLevels(part, deck, joining);
  return {
    ...r,
    speed,
    pitch,
    zero:
      r === ref
        ? zero
        : deck.playing
          ? placeAtZero(r, ref, zero)
          : meetingPoint(r),
    width: (ref.bar / ref.speed) * speed,
    leave: leaveOf(part.leave, own),
    from: { ...from, trim: deck.trim },
    moves: own,
  };
}
/** A quick swap at the bar where the deck leaves still finishes. */
function leaveOf(leave: number | undefined, moves: Shift[]) {
  if (leave == null) return;
  const last = Math.max(leave, ...moves.map(endOf));
  return last - leave <= 0.25 + slack ? last : leave;
}

const endOf = (m: Shift) => m.bar + m.bars;
const musicEnd = (t: Track) => (t.deck.length - t.zero) / t.width;
const gone = (t: Track) => Math.min(t.leave ?? Infinity, musicEnd(t));
const lastOf = (t: Track) =>
  Math.max(t.enter ?? -Infinity, t.leave ?? -Infinity, ...t.moves.map(endOf));
const frameAt = (t: Track, bar: number) =>
  Math.max(0, Math.round(t.zero + bar * t.width));
/** Where `t` is when the reference plays `frame`. */
const across = (t: Track, ref: Track, frame: number) =>
  t.zero + ((frame - ref.zero) / ref.width) * t.width;
/** Whether the decks meet beat on beat. At half or double time the beats of the
 * faster one count. */
function onBeat(t: Track, ref: Track) {
  const beat = Math.min(t.bar, t.width) / 4;
  const beats = (r: Track, length: number) =>
    (r.zero - r.deck.marks.grid) / length;
  const off = beats(t, beat) - beats(ref, (beat * ref.width) / t.width);
  return Math.abs(off - Math.round(off)) <= 1 / 64;
}

// ---- Entries ----

/** The start of a new plan, or the earliest event a running mix leaves time
 * for. */
type Clock = { now?: number; soonest: number };

function clockOf(ref: Row, zero: number, margin: number): Clock {
  if (!ref.deck.playing) return { soonest: -Infinity };
  const now = (ref.deck.pos - zero) / ref.bar;
  return { now, soonest: now + (margin * hz * ref.speed) / ref.bar };
}
/** The last bar that will do for the first event of a running mix. A deck may
 * enter late, but one that leads up to bar 0 has to be there by then. */
const firstDue = ({ decks, moves, lead }: Shape, rows: Row[]) =>
  Math.min(
    ...moves.map((m) => m.bar),
    ...decks.map((p) => p.leave ?? Infinity),
    ...rows.map(({ deck, part }) =>
      !deck.playing && (part.enter ?? -lead) < 0 ? 0 : Infinity,
    ),
  );
/** Seconds until an offered point is used. The model has to answer and the DJ
 * may have to agree. */
const reply = 15;
function tooLate(
  shape: Shape,
  rows: Row[],
  ref: Row,
  { now, soonest }: Clock,
): never {
  const { pos, length, marks } = ref.deck;
  // One bar more, so that a deck can still enter on a whole bar.
  const ahead = soonest - now! + 1 - Math.min(0, firstDue(shape, rows));
  const last = Math.max(
    0,
    ...shape.moves.map(endOf),
    ...shape.decks.flatMap((p) => [p.enter ?? 0, p.leave ?? 0]),
  );
  const after = (from: number) => {
    const line =
      marks.grid + Math.ceil((from - marks.grid) / ref.bar) * ref.bar;
    return [...linesOf(ref).filter((at) => at >= from), line].find(
      (at) => at + last * ref.bar < length - hz,
    );
  };
  const near = pos + ahead * ref.bar;
  const next = after(near + reply * hz * ref.speed) ?? after(near);
  const n = ref.side + 1;
  throw new Guidance(
    `It is too late for this plan on deck ${n}. ` +
      (next == null
        ? "Its music ends too soon to do it later. Use fewer bars or another track."
        : `The next point with enough time is at ${seconds(next)} s. Use meet:${seconds(next)} for deck ${n}.`),
  );
}
/** A fade that starts on a paused deck is lost. The track would drop in loud. */
function checkFade(t: Track, enter: number) {
  const rise = t.moves.some(
    (m) =>
      m.control === "fader" &&
      m.bar < enter - slack &&
      m.to > levelAt(t, "fader", m.bar),
  );
  requireThat(
    !rise,
    `The music on deck ${t.side + 1} lets it enter at ${barText(enter)} at the earliest. Begin its fader move there or later.`,
  );
}
function entry(t: Track, lead: number, soonest: number, notes: string[]) {
  if (t.deck.playing) return;
  const wanted = t.part.enter ?? -lead;
  // A track that begins exactly on a beat may miss it by a rounded frame.
  const reach = Math.ceil(((-1 - t.zero) / t.width) * 4 - slack) / 4 || 0;
  const enter = Math.max(wanted, reach);
  if (enter >= soonest) {
    if (enter > wanted) {
      checkFade(t, enter);
      notes.push(
        `Deck ${t.side + 1} enters at ${barText(enter)}, because its music does not reach back to ${barText(wanted)}.`,
      );
    }
    return enter;
  }
  const first = Math.min(
    t.leave ?? Infinity,
    wanted < 0 ? 0 : Infinity,
    ...t.moves.map((m) => m.bar),
  );
  const next = [1, 4]
    .map((n) => Math.ceil(soonest * n) / n)
    .find((at) => at <= first);
  if (next != null)
    notes.push(
      `Deck ${t.side + 1} enters at ${barText(next)}, because ${barText(wanted)} is too close or has passed.`,
    );
  return next;
}

// ---- Checks ----

function levelAt(t: Lane, control: MixerControl, bar: number) {
  let value = t.from[control];
  for (const m of t.moves) {
    if (m.control !== control) continue;
    if (bar <= m.bar) break;
    const done = (bar - m.bar) / m.bars;
    value = done > 1 - slack ? m.to : value + (m.to - value) * done;
  }
  return value;
}
const active = (t: Track, bar: number) =>
  bar >= (t.enter ?? -Infinity) && bar < gone(t);
const volume = (t: Track, bar: number) =>
  active(t, bar) ? levelAt(t, "fader", bar) * levelAt(t, "trim", bar) : 0;
const heard = (t: Track, bar: number) =>
  volume(t, bar) *
    Math.max(
      ...(["low", "mid", "high"] as const).map((c) => levelAt(t, c, bar)),
    ) >
  0.01;

function checkTrack(t: Track, tracks: Track[], start: number) {
  const n = t.side + 1,
    { leave } = t,
    last = lastOf(t);
  const early = t.moves.find((m) => m.bar < start - slack);
  requireThat(
    !early,
    `The ${early?.control} move on deck ${n} at ${barText(early?.bar ?? 0)} comes before the start at ${barText(start)}. Move it later, or start earlier if the music allows it.`,
  );
  requireThat(
    last < musicEnd(t),
    `The music on deck ${n} ends at ${barText(musicEnd(t))}, before its last event at ${barText(last)}. Finish earlier or choose an earlier meeting point.`,
  );
  if (leave == null) return;
  requireThat(
    leave > (t.enter ?? start),
    `Deck ${n} leaves at ${barText(leave)}, before it plays. Choose a later bar.`,
  );
  requireThat(
    t.moves.every((m) => endOf(m) <= leave + slack),
    `Deck ${n} leaves at ${barText(leave)}, before its last move ends. Let it leave later.`,
  );
  requireThat(
    levelAt(t, "fader", leave) < 0.0001 ||
      tracks.every((o) => o === t || gone(o) <= leave),
    `Deck ${n} is still up when it leaves at ${barText(leave)}. Bring its fader to 0 by then.`,
  );
}

/** Between two of these, every level is a straight line. */
function breakpoints(tracks: Track[], start: number, last: number) {
  const all = tracks.flatMap((t) => [
    t.enter ?? start,
    gone(t),
    ...t.moves.flatMap((m) => [m.bar, endOf(m)]),
  ]);
  return [...new Set([start, ...all, last])]
    .filter((b) => b >= start && b <= last)
    .sort((a, b) => a - b);
}
type Span = { from: number; to: number; at: number };
const spansOf = (points: number[]): Span[] =>
  points.map((from, i) => {
    const to = points[i + 1] ?? Infinity;
    return { from, to, at: to === Infinity ? from : (from + to) / 2 };
  });

function checkAudible(tracks: Track[], points: number[], launching: boolean) {
  const last = points.at(-1)!;
  // Silence before the first sound and after the last one is no gap.
  const inside = points.filter(
    (b) =>
      (b !== points[0] || !launching || points.length === 1) &&
      (b !== last || tracks.some((t) => active(t, b))),
  );
  const middles = spansOf(points)
    .slice(0, -1)
    .map((s) => s.at);
  const silent = [...inside, ...middles]
    .sort((a, b) => a - b)
    .find((b) => !tracks.some((t) => heard(t, b)));
  requireThat(
    silent == null,
    `Nothing is audible at ${barText(silent ?? 0)}. Keep a fader up, overlap the fades, or let every deck leave there.`,
  );
}

/** Joining muted is the default, so a missing fader move is easy to overlook. */
function checkHeard(tracks: Track[], spans: Span[]) {
  const mute = tracks.find(
    (t) => t.enter != null && !spans.some((s) => heard(t, s.at)),
  );
  if (!mute) return;
  const fader = tidy(levelAt(mute, "fader", mute.enter!));
  throw new Guidance(
    `Deck ${mute.side + 1} is never heard while it plays. It enters with its fader at ${fader}. Give it a fader level, or a move that brings it up.`,
  );
}

function crowded(tracks: Track[], spans: Span[]) {
  const notes: string[] = [];
  const bass = (t: Track, at: number) =>
    volume(t, at) * levelAt(t, "low", at) >= 0.5;
  let run: { from: number; decks: Set<Track> } | undefined;
  for (const s of [...spans, undefined]) {
    const full = s ? tracks.filter((t) => bass(t, s.at)) : [];
    if (s && full.length > 1) {
      run ??= { from: s.from, decks: new Set() };
      for (const t of full) run.decks.add(t);
      continue;
    }
    const to = s?.from ?? Infinity;
    // A quick swap at each end is still an overlap of two bars.
    if (run && to - run.from > 2.25)
      notes.push(
        `${capital(named(tracks.filter((t) => run!.decks.has(t))))} have full bass together from ${barText(run.from)}` +
          (to < Infinity ? ` to ${barText(to)}` : "") +
          ". Swap the bass so one deck has the low end.",
      );
    run = undefined;
  }
  const open = (t: Track, at: number) =>
    active(t, at) &&
    controls.every(
      (c) => levelAt(t, c, at) >= (c === "trim" ? t.from.trim : 1) - 0.01,
    );
  const loud = spans.find(
    (s) => tracks.filter((t) => open(t, s.at)).length > 2,
  );
  if (loud)
    notes.push(
      `${capital(named(tracks.filter((t) => open(t, loud.at))))} are fully up at ${barText(loud.from)} with no trim or EQ cut. Lower some of them.`,
    );
  return notes;
}
function leftPlaying(tracks: Track[], last: number) {
  const left = tracks.filter((t) => active(t, last));
  if (!left.length) return "No deck is left playing.";
  return (
    "Left playing: " +
    left
      .map(
        (t) =>
          `deck ${t.side + 1} (${levels
            .map((c) => `${c} ${tidy(levelAt(t, c, last))}`)
            .join(", ")})`,
      )
      .join("; ") +
    "."
  );
}

// ---- Native events ----

function stepsOf(tracks: Track[], ref: Track): Move[] {
  const steps = tracks
    .flatMap((t) => {
      const lanes = new Map<MixerControl, Omit<Move, "position">>();
      return t.moves.map((m) => {
        const before = lanes.get(m.control);
        const step = {
          deck: onDeck(t.side, t.deck),
          control: m.control,
          // Two bars that should be equal can round to different frames.
          start: Math.max(before?.end ?? 0, frameAt(ref, m.bar)),
          end: frameAt(ref, endOf(m)),
          from: before?.to ?? t.from[m.control],
          to: m.to,
        };
        lanes.set(m.control, step);
        return step;
      });
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);
  return numbered(steps);
}
function startCue(t: Track, ref: Track): Cue {
  const deck = onDeck(t.side, t.deck),
    enter = t.enter!;
  // The desk refuses a place before the first sample, even by a rounding error.
  const opens = ref.zero - (t.zero / t.width) * ref.width;
  const at = Math.max(frameAt(ref, enter), Math.ceil(opens + 0.001));
  return enter < 0
    ? { deck, at, action: "start", point: t.zero, meets: ref.zero }
    : {
        deck,
        at,
        action: "start",
        point: Math.round(across(t, ref, at)),
        meets: at,
      };
}
function cuesOf(tracks: Track[], ref: Track, launched: Track[]) {
  const starts = tracks
    .filter((t) => t.enter != null && !launched.includes(t))
    .map((t) => startCue(t, ref));
  // The reference carries the clock, so it stops after everything else.
  const stops = tracks
    .filter((t) => t.leave != null)
    .sort((a, b) => Number(a === ref) - Number(b === ref))
    .map((t): Cue => ({
      deck: onDeck(t.side, t.deck),
      at: frameAt(ref, t.leave!),
      action: "stop",
    }));
  return [...starts, ...stops].sort((a, b) => a.at - b.at);
}
function setupOf(t: Track, ref: Track): Setup {
  const { fader, low, mid, high } = t.from;
  const at = across(t, ref, frameAt(ref, t.enter!));
  return {
    deck: onDeck(t.side, t.deck),
    position: Math.max(0, Math.round(at)),
    pitch: t.pitch,
    fader,
    low,
    mid,
    high,
  };
}

// ---- Resolve ----

/** The clock deck stops last. With its fader down it can run on unheard. */
function stay(ref: Track, last: number, notes: string[]) {
  const { leave } = ref;
  if (leave == null || leave >= last || levelAt(ref, "fader", leave) > 0.0001)
    return;
  ref.leave = last;
  if (last - leave > 0.25 && last < musicEnd(ref))
    notes.push(
      `Deck ${ref.side + 1} runs on in silence to ${barText(last)}, because it carries the clock.`,
    );
}
function checkReference(ref: Track, start: number, last: number) {
  if ((ref.enter ?? start) > start)
    throw new Unfit(
      -Infinity,
      "No deck plays from the start to the last event. Let one enter first and stay until the end.",
    );
  const reach = Math.min(
    ref.leave ?? Infinity,
    (ref.deck.length - hz - ref.zero) / ref.width,
  );
  if (reach < last - slack)
    throw new Unfit(
      reach,
      `No deck plays from the start to the last event at ${barText(last)}. Deck ${ref.side + 1} gets furthest, to ${barText(Math.floor(reach * 4) / 4)}. End the plan by then, or keep that deck playing longer with its fader at 0.`,
    );
}
function extraNotes(tracks: Track[], ref: Track) {
  const notes: string[] = [];
  if (tracks.some((t) => Math.abs(t.width / t.bar - 1) > 0.1))
    notes.push(
      `Bars are counted on deck ${ref.side + 1}. Another deck counts them at half or double time.`,
    );
  const kept = tracks.filter(
    (t) =>
      t.deck.playing &&
      levels.some((c) => Math.abs((t.part[c] ?? t.from[c]) - t.from[c]) > 0.01),
  );
  if (kept.length)
    notes.push(
      `The levels on ${named(kept)} stay as they are, because the music is already playing. Use moves to change them.`,
    );
  return notes;
}

function build(
  shape: Shape,
  rows: Row[],
  on: Row,
  margin: number,
  cued?: Transition,
): Transition {
  const zero = meetingPoint(on),
    joining = on.deck.playing;
  const clock = clockOf(on, zero, margin);
  if (firstDue(shape, rows) < clock.soonest) tooLate(shape, rows, on, clock);
  const tracks = rows.map((r) => track(r, on, zero, shape.moves, joining));
  const ref = tracks[rows.indexOf(on)];
  const notes = extraNotes(tracks, ref);
  for (const [i, t] of tracks.entries()) {
    const soonest = Math.max(clock.soonest, cued?.lanes[i].enter ?? -Infinity);
    t.enter = entry(t, shape.lead, soonest, notes);
    if (t.enter == null && !t.deck.playing) tooLate(shape, rows, on, clock);
  }
  const start = clock.now ?? Math.min(...tracks.map((t) => t.enter!));
  for (const t of tracks) checkTrack(t, tracks, start);
  const last = Math.max(...tracks.map(lastOf));
  requireThat(last > -Infinity, "Add a move, or a deck that enters or leaves.");
  stay(ref, last, notes);
  checkReference(ref, start, last);
  const points = breakpoints(tracks, start, last);
  const spans = spansOf(points);
  checkAudible(tracks, points, !joining);
  checkHeard(tracks, spans);
  const launched = joining ? [] : tracks.filter((t) => t.enter === start);
  return {
    draft: {
      reference: onDeck(ref.side, ref.deck),
      launch: launched.map((t) => onDeck(t.side, t.deck)),
      cues: cuesOf(tracks, ref, launched),
      steps: stepsOf(tracks, ref),
    },
    setup: tracks.filter((t) => !t.deck.playing).map((t) => setupOf(t, ref)),
    unsync: tracks.every((t) => onBeat(t, ref))
      ? []
      : tracks.filter((t) => t.deck.playing && t.deck.sync).map((t) => t.side),
    notes: [...notes, ...crowded(tracks, spans), leftPlaying(tracks, last)],
    zero,
    bar: ref.width,
    bpm: ref.speed * ref.deck.marks.bpm,
    startsAtBar: joining
      ? Math.min(
          ...tracks.flatMap((t) => [
            t.enter ?? 0,
            ...t.moves.map((m) => m.bar),
          ]),
        )
      : start,
    endsAtBar: Math.max(0, last),
    lanes: tracks.map(({ side, deck, enter, leave, from, moves }) => ({
      side,
      deck,
      enter,
      leave,
      from,
      moves,
    })),
  };
}

/** Turn a plan into frames for the decks as they are now. Ask again after a
 * load or a wait. `margin` is the time in seconds a running mix must leave
 * before the first event. No deck enters before the place it was `cued` to. */
export function resolve(
  shape: Shape,
  read: (side: Side) => Source,
  margin = 4,
  cued?: Transition,
): Transition {
  const rows = shape.decks.map((p) => readRow(p, read((p.deck - 1) as Side)));
  const playing = rows.filter((r) => r.deck.playing);
  requireThat(
    rows.length > 1 || playing.length,
    "Name at least two decks, or one that is already playing.",
  );
  let unfit: Unfit | undefined;
  // Only a deck that runs from the first moment can carry the clock.
  for (const ref of playing.length ? playing : rows)
    try {
      return build(shape, rows, ref, margin, cued);
    } catch (e) {
      if (!(e instanceof Unfit)) throw e;
      if (!unfit || e.reach > unfit.reach) unfit = e;
    }
  throw unfit!;
}

// ---- For the model and the panel ----

/** The plan with the levels it was drawn with. One that was left out depends on
 * what plays, and that can change before the start. */
export const asDrawn = (shape: Shape, { lanes }: Transition): Shape => ({
  ...shape,
  decks: shape.decks.map((p, n) => {
    const { fader, low, mid, high } = lanes[n].from;
    return { ...p, fader, low, mid, high };
  }),
});

/** The same for a plan that is not worked out yet. `read` gives a deck that has
 * its track. */
export function asAsked(
  shape: Shape,
  read: (part: Part) => Deck | undefined,
): Shape {
  const joining = shape.decks.some((p) => read(p)?.playing);
  return {
    ...shape,
    decks: shape.decks.map((p) => ({
      ...p,
      ...entryLevels(p, read(p), joining),
    })),
  };
}

/** What a paused deck still needs before the start, in the order it has to
 * happen. `speed` is the one it has now, also while it follows another deck. */
export function adjustments(s: Setup, { deck, speed }: Source) {
  const list: { op: string; value: number }[] = [];
  const add = (op: string, value: number) => list.push({ op, value });
  // Tempo Sync would move the deck to the nearest beat as it starts.
  if (deck.sync) add("sync", 0);
  if (Math.abs(1 + s.pitch / 100 - speed) > 1e-6) {
    // The desk holds a synced tempo until a reset, which leaves the pitch at 0.
    const held = deck.sync || deck.held_bpm != null;
    if (held) add("reset_pitch", 0);
    if (!held || s.pitch) add("pitch", s.pitch);
  }
  for (const key of levels)
    if (Math.abs(deck[key] - s[key]) > 0.0001) add(key, s[key]);
  // The desk refuses a move or a start behind the deck, even by a part of a frame.
  if (deck.pos !== s.position) add("seek", s.position);
  return list;
}

/** The same plan after its moves were edited on the running clock. */
export function edited(
  t: Transition,
  { steps }: Draft,
  read: (side: Side) => Deck,
): Transition {
  const movesOf = (side: Side) =>
    steps
      .filter((s) => s.deck.side === side)
      .map(({ control, start, end, to }) => ({
        deck: side + 1,
        control,
        to,
        bar: barAt(t, start),
        bars: (end - start) / t.bar,
      }))
      .sort((a, b) => a.bar - b.bar);
  const lanes = t.lanes.map((lane) => ({
    ...lane,
    moves: movesOf(lane.side),
  }));
  for (const side of new Set(steps.map((s) => s.deck.side)))
    if (!lanes.some((l) => l.side === side)) {
      const deck = read(side);
      lanes.push({ side, deck, from: deck, moves: movesOf(side) });
    }
  const ends = lanes.flatMap((l) => l.moves.map(endOf));
  return { ...t, lanes, endsAtBar: Math.max(t.endsAtBar, ...ends) };
}

/** The bar the reference is in, for a playhead. */
export const barAt = (t: Transition, position: number) =>
  (position - t.zero) / t.bar;

const nameOfControl = (c: MixerControl) => (c === "low" ? "bass" : c);
function eventsOf({ enter, leave, moves, side }: Lane) {
  const deck = side + 1;
  return [
    ...(enter == null ? [] : [{ bar: tidy(enter), deck, what: "start" }]),
    ...moves.map((m) => ({
      bar: tidy(m.bar),
      deck,
      what: `${nameOfControl(m.control)} to ${tidy(m.to)}`,
      ...(m.bars >= 0.25 && { bars: tidy(m.bars) }),
    })),
    ...(leave == null ? [] : [{ bar: tidy(leave), deck, what: "stop" }]),
  ];
}
/** Where the plan is and what comes next, in one line. */
export function progress(t: Transition, position: number) {
  const bar = barAt(t, position);
  const all = t.lanes.flatMap((lane) => {
    const deck = "deck " + (lane.side + 1);
    return [
      ...(lane.enter == null ? [] : [{ bar: lane.enter, text: deck + " in" }]),
      ...lane.moves.map((m) => ({
        bar: m.bar,
        text: `${deck} ${nameOfControl(m.control)} to ${tidy(m.to)}`,
        deck,
        bass:
          m.control === "low"
            ? Math.sign(m.to - levelAt(lane, "low", m.bar))
            : undefined,
      })),
      ...(lane.leave == null ? [] : [{ bar: lane.leave, text: deck + " out" }]),
    ].map((e) => ({ deck: "", bass: undefined, ...e, bar: tidy(e.bar) }));
  });
  const at = Math.min(...all.map((e) => e.bar).filter((b) => b > bar));
  const next = all.filter((e) => e.bar === at);
  const up = next.find((e) => e.bass === 1);
  const swap = up && next.some((e) => e.bass === -1);
  const what = [
    ...(swap ? ["bass to " + up.deck] : []),
    ...next.filter((e) => !swap || e.bass == null).map((e) => e.text),
  ];
  return (
    capital(barText(Math.floor(bar))) +
    " · " +
    (what.length
      ? what.slice(0, 2).join(", ") + " at " + barLabel(at)
      : "last move")
  );
}

/** Straight lines between these points give the fader and bass over time. */
function pointsOf(lane: Lane, from: number, to: number) {
  const start = lane.enter ?? from,
    end = lane.leave ?? to;
  const bars = lane.moves
    .flatMap((m) => [m.bar, endOf(m)])
    .filter((b) => b > start && b < end)
    .sort((a, b) => a - b);
  return [...new Set([start, ...bars, end])].map((bar) => ({
    bar: tidy(bar),
    fader: tidy(levelAt(lane, "fader", bar)),
    bass: tidy(levelAt(lane, "low", bar)),
  }));
}
export function describe(t: Transition) {
  const { startsAtBar, endsAtBar, lanes, setup } = t;
  return {
    startsAtBar: tidy(startsAtBar),
    endsAtBar: tidy(endsAtBar),
    bpm: tidy(t.bpm),
    decks: lanes.map((lane) => {
      const cued = setup.find((s) => s.deck.side === lane.side);
      return {
        deck: lane.side + 1,
        ...(cued
          ? { entersAtBar: tidy(lane.enter!), startAt: seconds(cued.position) }
          : { alreadyPlaying: true }),
        ...(lane.leave != null && { leavesAtBar: tidy(lane.leave) }),
        points: pointsOf(lane, startsAtBar, endsAtBar),
      };
    }),
    // Stable, so moves in the same bar keep their order.
    events: lanes.flatMap(eventsOf).sort((a, b) => a.bar - b.bar),
    notes: t.notes,
  };
}
