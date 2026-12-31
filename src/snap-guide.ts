import type { Board, Deck, DeckSettings, Side, Song } from "./api";
import { callPositions } from "./call-positions.ts";
import { overviewSnap, type Landing } from "./snap-overview.ts";
import type { SnapMotion } from "./snap-motion.ts";
import type { Tag } from "./mix-marks";
import {
  buttonSnap,
  busy,
  effectiveBpm,
  landmarks,
  type Point,
} from "./smart-snap.ts";
import { leadingDecks, onMaster } from "./silence-rule.ts";
import { SnapSchedule } from "./snap-schedule.ts";
import {
  atScreen,
  framesPerMs,
  horizon,
  type Anchor,
} from "./transport-view.ts";

type Pick = ReturnType<typeof buttonSnap>;
type Choice = { pick: Pick; checked: number; until: number; origin: number };
type Card = { file?: Song; tags?: Tag[]; points: Point[] };
type Source = {
  wave: Deck & { side: number; fixed: boolean };
  speed: number;
  card: Card;
  calls?: ReturnType<typeof callPositions>;
};

function sameGrid(a: Deck, b: Deck) {
  return (
    a.id === b.id &&
    a.rev === b.rev &&
    a.length === b.length &&
    a.has_grid === b.has_grid &&
    a.no_tempo === b.no_tempo &&
    a.marks.grid === b.marks.grid &&
    a.marks.cue === b.marks.cue &&
    a.marks.drop === b.marks.drop &&
    a.marks.bpm === b.marks.bpm
  );
}

function sameClock(a: Deck, b: Deck) {
  return (
    a.playing === b.playing &&
    a.starts === b.starts &&
    a.pitch === b.pitch &&
    a.held_bpm === b.held_bpm &&
    a.doubling === b.doubling &&
    a.sync === b.sync &&
    a.leader === b.leader &&
    !!busy(a) === !!busy(b)
  );
}

function sourceFor(
  previous: Source | undefined,
  board: Board,
  side: Side,
  file?: Song,
  tags?: Tag[],
) {
  const d = board.decks[side];
  if (
    previous &&
    previous.card.file === file &&
    previous.card.tags === tags &&
    sameGrid(d, previous.wave) &&
    sameClock(d, previous.wave)
  )
    return previous;
  const points = d.length ? landmarks(d, file, true, tags) : [];
  const speed = effectiveBpm(board.decks, side) / d.marks.bpm;
  return {
    wave: { ...d, side, fixed: false },
    speed,
    card: { file, tags, points },
  };
}

// The detail and whole-track lanes share a single decision for each deck.
// A motion packet only advances the chosen pair. Re-score at the first
// possible change of ordering, or immediately on a cut or control edit.
export class SnapGuide {
  private sources: Source[] = [];
  private decks: Deck[] = [];
  private choices: (Choice | undefined)[] = [];
  private master: Board["tempo_master"];
  private heard = 0;
  private clock = 0;
  private board?: Board;
  private callKey?: number;
  private hz: number;
  private choose: typeof buttonSnap;

  constructor(hz: number, choose = buttonSnap) {
    this.hz = hz;
    this.choose = choose;
  }

  update(
    board: Board,
    songs: (Song | undefined)[],
    tags: Map<string, Tag[]>,
    prefs?: DeckSettings,
  ) {
    this.board = board;
    const callKey =
      prefs &&
      [
        prefs.stop_memory,
        prefs.stop_hot,
        prefs.stop_loops,
        prefs.stop_sections,
        prefs.stop_phrases,
        prefs.stop_notes,
        !!prefs.phrase_call,
      ].reduce<number>((bits, v) => bits * 2 + Number(v !== false), 0);
    let changed =
      this.master !== board.tempo_master ||
      this.sources.length !== board.decks.length;
    this.master = board.tempo_master;
    const heard = board.decks.reduce(
      (bits, _, i) => bits | (Number(onMaster(board, i, () => false)) << i),
      0,
    );
    changed ||= this.heard !== heard;
    this.heard = heard;
    for (const [n, d] of board.decks.entries()) {
      const old = this.sources[n];
      const next = sourceFor(old, board, n as Side, songs[n], tags.get(d.id));
      if (old !== next || this.callKey !== callKey)
        next.calls =
          prefs && d.length
            ? callPositions(d, songs[n], prefs, this.hz)
            : undefined;
      if (old !== next) changed = true;
      this.sources[n] = next;
    }
    this.callKey = callKey;
    if (changed) {
      this.sources.length = board.decks.length;
      this.decks = this.sources.map((s) => s.wave);
      for (const [i, source] of this.sources.entries())
        source.speed =
          effectiveBpm(this.decks, i as Side) / source.wave.marks.bpm;
      this.choices.length = 0;
    }
  }

  advance(frame: Anchor | undefined, t: number) {
    if (!this.board) return false;
    let projecting = false;
    let elapsed: number | undefined;
    for (let i = 0; i < this.sources.length; i++) {
      const { wave, speed } = this.sources[i];
      if (!wave.length) continue;
      const last = wave.pos;
      wave.pos = this.board.decks[i].pos;
      const head = frame?.decks[i];
      if (
        frame &&
        head &&
        head.starts === wave.starts &&
        head.id === wave.id &&
        head.rev === wave.rev
      ) {
        wave.pos = atScreen(frame, wave, t);
        const age = t - frame.when;
        if (
          head.speed &&
          age < (frame.reach ?? horizon) &&
          (!head.remaining || age * framesPerMs < head.remaining)
        )
          projecting = true;
      }
      if (!wave.playing || !speed) {
        if (last !== wave.pos) this.choices.length = 0;
        continue;
      }
      const moved = (wave.pos - last) / speed;
      elapsed ??= moved;
      if (moved < 0 || Math.abs(moved - elapsed) > 1e-4)
        this.choices.length = 0;
    }
    this.clock += elapsed ?? 0;
    return projecting;
  }

  head(i: Side) {
    return this.decks[i]?.pos;
  }

  calls(i: Side) {
    return this.sources[i]?.calls;
  }

  motion(i: Side, pick: Landing): SnapMotion {
    const source = this.sources[pick.side];
    const { id, rev, starts } = source.wave;
    return {
      align: { leader: pick.side, id, rev, at: pick.at },
      value: pick.targetAt,
      ratio: this.sources[i].speed / source.speed,
      starts,
    };
  }

  near(
    i: Side,
    at: number,
    width: number,
    checking?: boolean[],
    previews?: number[],
  ) {
    const destination = this.destination(i);
    const pick = this.choices[i]?.pick;
    return overviewSnap(
      this.leading(i),
      this.master,
      i,
      (n) => this.sources[n].card.points,
      this.hz,
      {
        at,
        width,
        checking,
        previews,
        primary:
          pick && destination != null
            ? {
                side: pick.side,
                at: pick.at,
                targetAt: pick.targetAt,
                destination,
              }
            : undefined,
      },
    );
  }

  private leading(i: Side) {
    return leadingDecks(this.board!, i, this.decks);
  }

  destination(i: Side) {
    if (!this.decks[i]?.length) return;
    let choice = this.choices[i];
    if (
      !choice ||
      (this.clock !== choice.checked && this.clock >= choice.until)
    ) {
      const schedule = new SnapSchedule();
      const pick = this.choose(
        this.leading(i),
        this.master,
        i,
        (n) => this.sources[n].card.points,
        this.hz,
        schedule,
      );
      choice = {
        pick,
        checked: this.clock,
        until: this.clock + schedule.frames,
        origin: pick ? this.head(pick.side) : 0,
      };
      this.choices[i] = choice;
    }
    const { pick, origin } = choice;
    if (!pick) return;
    const source = this.sources[pick.side];
    return (
      pick.destination +
      ((source.wave.pos - origin) * this.sources[i].speed) / source.speed
    );
  }
}
