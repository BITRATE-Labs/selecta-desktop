import { blank, bpm, type Side, type Deck, type Song } from "../api";
import { firstFreeDeck } from "../deck-load";
import { exactId } from "../rekordbox";
import { isComputer } from "../computer-rows";
import { onDeck, matchesDeck, sideNumber, type ClockDeck } from "./automation";
import { stale, master, type Desk, type State } from "./desk";
import { playable } from "./library";
import { hz, requireThat, type Args } from "./input";
import { allowMove, solo, type MixClock } from "./mix-clock";
import {
  matchPitch,
  sharesBeat,
  type MusicClock,
  type Moment,
} from "./mix-plan";
import { edit, moves, ready, permitted, until } from "./play";

const takeover = "The decks changed. You have control.";
const close = (a: number, b: number) => Math.abs(a - b) < 0.0001;
export function stageable(song: Song | undefined): song is Song {
  return (
    !!song &&
    playable(song) &&
    !isComputer(song.id) &&
    !song.friendPlay &&
    !song.supplier
  );
}
export function channel(state: State, i: Side) {
  const b = state.s.view.board,
    d = b.decks[i];
  requireThat(
    permitted(state, i) &&
      d.trim > 0.01 &&
      b.master > 0.01 &&
      (!d.assign || Math.abs(b.cross) < 0.05),
    "Check the routing, trim and master level on deck " + (i + 1) + ".",
  );
  allowMove(state, i, "fader");
  return d;
}
export function chooseDecks(desk: Desk, a: Args) {
  const state = desk.read(),
    { s, shown } = state;
  solo(state);
  const deck = s.view.board.decks;
  const playing = deck.findIndex((d) => d.playing) as Side;
  const free = shown.filter(
    (i) => firstFreeDeck(s, [i]) === i && permitted(state, i),
  );
  const source =
    a.sourceDeck != null
      ? sideNumber(a.sourceDeck)
      : playing >= 0
        ? playing
        : free[0];
  const target =
    a.targetDeck != null
      ? sideNumber(a.targetDeck)
      : free.find((i) => i !== source);
  requireThat(
    source != null &&
      target != null &&
      source !== target &&
      free.includes(target) &&
      (playing >= 0
        ? playing === source && master(state, source)
        : free.includes(source)) &&
      deck.every((d, i) => i === source || !d.playing),
    "Use one playing deck and one empty deck, or two empty decks.",
  );
  const first = channel(state, source);
  const second = channel(state, target);
  if (first.playing) {
    ready(desk, source);
    requireThat(
      !first.loop_out && first.fader > 0.01,
      "Exit the loop and bring up the playing deck.",
    );
  }
  return { source, target, first, second };
}
export function music(state: State, side: Side): MusicClock {
  const board = state.s.view.board,
    deck = board.decks[side];
  const track = state.songs[side];
  const speed =
    deck.marks.bpm > 0
      ? bpm(board, side) / deck.marks.bpm
      : 1 + deck.pitch / 100;
  requireThat(
    speed > 0.1 && speed <= 2,
    "Check the tempo on deck " + (side + 1) + ".",
  );
  return {
    deck,
    speed,
    drop: track?.id === deck.id ? (track.primary_drop ?? undefined) : undefined,
  };
}
// Keep identity, credits and visibility tied to the library entry. A freshly
// loaded deck can have more recent analysis than the catalog snapshot.
export function deckSong(desk: Desk, side: Side): Song {
  const state = desk.read();
  const d = state.s.view.board.decks[side];
  const song = desk.dir.read().track(d.id);
  requireThat(song, stale);
  const analyzed = state.songs[side];
  if (analyzed?.id !== d.id) return song;
  return {
    ...song,
    marks: d.marks,
    phrases: analyzed.phrases ?? song.phrases,
    primary_drop: analyzed.primary_drop ?? song.primary_drop,
  };
}
export type Watched = ClockDeck & {
  at: number;
  pos: number;
  playing: boolean;
  speed: number;
  fader: number;
  low: number;
  trim: number;
  pitch: number;
};
export function watch(state: State, side: Side): Watched {
  const { deck: d, speed } = music(state, side);
  return {
    ...onDeck(side, d),
    at: state.s.view.at,
    pos: d.pos,
    playing: d.playing,
    speed,
    fader: d.fader,
    low: d.low,
    trim: d.trim,
    pitch: d.pitch,
  };
}
export function verify(desk: Desk, w: Watched, mixing = false) {
  const state = desk.read();
  const d = ready(desk, w.side);
  channel(state, w.side);
  const expected = w.pos + (w.playing ? (state.s.view.at - w.at) * w.speed : 0);
  requireThat(
    matchesDeck(w, d) &&
      d.playing === w.playing &&
      !d.loop_out &&
      (mixing || close(w.trim, d.trim)) &&
      close(w.pitch, d.pitch) &&
      (mixing || (close(w.fader, d.fader) && close(w.low, d.low))) &&
      Math.abs(d.pos - expected) < hz / 8,
    takeover,
  );
  return d;
}
type Move = Parameters<typeof moves>[1][number];
function command(side: Side, d: Deck, op: string, value = 0): Move {
  return { ...edit(side, d), op, value, expected_playing: d.playing };
}
export class Transport {
  private desk: Desk;
  private clock: MixClock;
  constructor(desk: Desk, clock: MixClock) {
    this.desk = desk;
    this.clock = clock;
  }
  private async act(actions: Move[]) {
    const desk = this.desk;
    solo(desk.read());
    for (const a of actions) allowMove(desk.read(), a.side, a.op);
    await moves(desk, actions, this.clock.revision);
  }
  async stage(side: Side, song: Song) {
    const desk = this.desk;
    const id = await exactId(song.id);
    desk.account.valid();
    const state = desk.read();
    solo(state);
    const initial = channel(state, side);
    const now = desk.dir.read().track(song.id);
    requireThat(
      stageable(now) &&
        now.path === song.path &&
        firstFreeDeck(state.s, [side]) === side,
      stale,
    );
    requireThat(
      state.put(side, now, "stage"),
      "Could not stage the next track.",
    );
    await until(
      desk,
      () => {
        const state = desk.read(),
          d = state.s.view.board.decks[side];
        if (d.rev === initial.rev) return false;
        requireThat(d.id === id && !d.playing, takeover);
        return !!d.length && permitted(state, side);
      },
      20000,
    );
    return watch(desk.read(), side);
  }
  async discard(w: Watched) {
    const desk = this.desk;
    const d = verify(desk, w);
    requireThat(!d.playing, takeover);
    const actions = d.fader === 0 ? [] : [command(w.side, d, "fader", 0)];
    await this.act([...actions, command(w.side, d, "unload")]);
    await this.emptied(w.side);
  }
  private async emptied(i: Side) {
    const { desk } = this;
    await until(
      desk,
      () =>
        desk.read().s.view.board.decks[i].id === blank &&
        firstFreeDeck(desk.read().s, [i]) === i,
    );
  }
  async start(w: Watched) {
    const desk = this.desk,
      side = w.side;
    const d = verify(desk, w);
    const actions: Move[] = [];
    if (d.fader < 0.02) actions.push(command(side, d, "fader", 1));
    if (d.low === 0) actions.push(command(side, d, "low", 1));
    actions.push(command(side, d, "play"));
    await this.act(actions);
    await until(desk, () => {
      const now = ready(desk, side);
      requireThat(now.id === w.id && now.rev === w.rev, stale);
      return now.playing && master(desk.read(), side);
    });
    return watch(desk.read(), side);
  }
  async prepare(source: Watched, next: Watched, bass: boolean) {
    const desk = this.desk,
      i = next.side;
    verify(desk, source);
    const d = verify(desk, next);
    const state = desk.read();
    const tempo = bpm(state.s.view.board, source.side);
    const pitch = matchPitch(tempo, d);
    const incoming = music(state, i);
    if (pitch != null) incoming.speed = 1 + pitch / 100;
    const low = bass && sharesBeat(music(state, source.side), incoming) ? 0 : 1;
    const actions: Move[] = [];
    if (d.fader !== 0) actions.push(command(i, d, "fader", 0));
    if (pitch != null && !close(pitch, d.pitch))
      actions.push(command(i, d, "pitch", pitch));
    if (!close(d.low, low)) actions.push(command(i, d, "low", low));
    if (!actions.length) return next;
    await this.act(actions);
    await until(desk, () => {
      const now = ready(desk, i, d);
      return (
        now.fader === 0 &&
        close(now.low, low) &&
        (pitch == null || close(now.pitch, pitch))
      );
    });
    return watch(desk.read(), i);
  }
  async align(source: Watched, next: Watched, m: Moment) {
    const desk = this.desk;
    const a = verify(desk, source),
      b = verify(desk, next);
    requireThat(
      a.pos >= m.alignAfter && a.pos < m.begin && !b.playing && b.fader === 0,
      stale,
    );
    await this.act([
      {
        ...command(next.side, b, "align_point", m.target),
        align: { leader: source.side, id: a.id, rev: a.rev, at: m.source },
        expected_mix: [a.fader, a.low, b.fader, b.low],
      },
    ]);
    await until(desk, () => {
      const d = ready(desk, next.side);
      requireThat(d.id === next.id && d.rev === next.rev && !d.fader, takeover);
      return d.playing;
    });
    const on = watch(desk.read(), next.side);
    const ref = verify(desk, source);
    const error =
      (m.source - ref.pos) / source.speed - (m.target - on.pos) / on.speed;
    requireThat(
      Math.abs(error) < hz / 25,
      "The alignment changed. The incoming track is still muted.",
    );
    return on;
  }
  async retire(w: Watched, eject: boolean) {
    const desk = this.desk,
      i = w.side;
    await until(desk, () => {
      const now = ready(desk, i);
      requireThat(
        now.id === w.id && now.rev === w.rev && now.starts === w.starts,
        stale,
      );
      return now.fader === 0;
    });
    const d = ready(desk, i);
    const actions: Move[] = [];
    if (d.low === 0) actions.push(command(i, d, "low", 1));
    if (d.playing) actions.push(command(i, d, "pause"));
    if (actions.length) await this.act(actions);
    await until(desk, () => !ready(desk, i).playing);
    if (!eject) return;
    const muted = ready(desk, i);
    requireThat(
      muted.id === w.id &&
        muted.rev === w.rev &&
        !muted.playing &&
        muted.fader === 0,
      stale,
    );
    await this.act([command(i, muted, "unload")]);
    await this.emptied(i);
  }
}
