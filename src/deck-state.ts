import {
  act,
  blank,
  incoming,
  knownBpm,
  letter,
  mayAsk,
  mayUse,
  type Deck,
  type Snapshot,
  type Side,
  type Song,
} from "./api";
import { tempo } from "./music";
import type { Layout } from "./layout";
import { jogLayer } from "./deck-order";
import { roomInterruption } from "./room-control";
import { pressPlay, willPlay } from "./play-press";

export type StripProps = {
  s: Snapshot;
  i: Side;
  song?: Song;
  songs: (Song | undefined)[];
  edit: () => void;
  cue: (i: Side) => void;
  layout: Layout;
  stacked: boolean;
  load: (i: Side, id?: string, align?: boolean, drag?: DataTransfer) => void;
  openMenu: (at: { x: number; y: number }) => void;
  dropFiles: (
    i: Side,
    data: Pick<DataTransfer, "files">,
    available: boolean,
    align: boolean,
  ) => void;
  quant: boolean;
  setQuant: () => void;
  canLoad: boolean;
  replacement?: {
    title: string;
    inMix: boolean;
    choice: "load" | "mute" | "cancel";
    cancel: () => void;
    confirm: (mute: boolean) => void;
  };
  jumps: number[];
  settings: (page: number) => void;
  cues: () => void;
};

export function loadError(s: Snapshot, i: Side) {
  const d = s.view.board.decks[i],
    note = s.room?.loading_error[i];
  return note && note[0] === d.id && note[1] === d.rev ? note[2] : undefined;
}
// A failed transfer can stay marked waiting until a new selection arrives.
// Both waveforms must discard its provisional length and stop accepting seeks.
export function deckLoad(s: Snapshot, i: Side) {
  const d = s.view.board.decks[i];
  const incomingTrack = incoming(s.room, i);
  const current = incomingTrack?.id === d.id ? incomingTrack : undefined;
  const error =
    loadError(s, i) ??
    (!d.length && current?.failed
      ? "Track unavailable. Try another copy or reload it."
      : undefined);
  const transfer = error || current?.failed ? undefined : current;
  const waiting = !!transfer?.waiting;
  return { transfer, error, waiting, preparing: waiting && !transfer.pages };
}
export function owned(s: Snapshot, i: Side) {
  const d = s.view.board.decks[i];
  return !s.review && mayUse(d, s);
}

function controls(
  s: Snapshot,
  i: Side,
  d: Deck,
  ready: boolean,
  failed: boolean,
) {
  const { room } = s;
  const mine = owned(s, i);
  const asks = !s.review && mayAsk(d, s);
  const locked = !!room && room.role !== "solo" && !mayUse(d, s) && !asks;
  const interruption = roomInterruption(room);
  const unavailable = !!s.checking?.[i] || !!interruption;
  // Play and Cue also take a press while the track loads, and one that first
  // asks to join.
  const mayStart = mine || (asks && !d.playing);
  return {
    mine,
    locked,
    interruption,
    readOnly: unavailable || !ready || !mine,
    noStart: unavailable || d.id === blank || failed || !mayStart,
  };
}

// The fader can be parked while following, or stay behind when a synced
// deck takes over as master. Keep the displayed rate tied to the mix.
function tempoReading({ s, i }: StripProps, d: Deck, known: boolean) {
  const playing = known ? knownBpm(s.view.board, i) : undefined;
  const pitch =
    playing != null && d.marks.bpm > 0
      ? (playing / d.marks.bpm - 1) * 100
      : NaN;
  const outside =
    Math.abs(pitch) > d.range + 1e-7 ? (pitch < 0 ? "low" : "high") : undefined;
  const delta = outside
    ? (pitch < 0 ? "−" : "+") + Math.abs(pitch).toFixed(2) + "%"
    : undefined;
  const hint = outside
    ? tempo(playing) +
      " BPM · " +
      delta +
      " from " +
      tempo(d.marks.bpm) +
      " BPM · Outside ±" +
      d.range +
      "%"
    : undefined;
  // Not at the track's own tempo.
  const away = Math.abs(pitch) > 0.005;
  return { playing, pitch, away, outside, delta, hint };
}

// Each strip uses one snapshot for the deck, its controls and the revision
// sent by a gesture. Keep the original props and audio data by reference.
export function deckState(props: StripProps) {
  const { s, i, layout, stacked, quant } = props;
  const d = s.view.board.decks[i];
  const ready = !!d.length;
  const progress = deckLoad(s, i);
  const { mine, locked, interruption, readOnly, noStart } = controls(
    s,
    i,
    d,
    ready,
    !ready && !!progress.error,
  );
  const forecast = s.plan?.decks[i],
    pending =
      forecast && forecast.id === d.id && forecast.playing !== d.playing;
  const go = (op: string, v = 0) => act(i, d, op, v);
  const plays = willPlay(s, i);
  // The library knows a track before its sound is here.
  const known = ready || (d.id !== blank && !!props.song && !progress.error);
  return {
    props,
    d,
    name: letter(i),
    tempoReading: tempoReading(props, d, known),
    known,
    jog: jogLayer(i, s.pads.layer, !!s.review, s.midi_sides),
    ready,
    empty: d.id === blank,
    mine,
    locked,
    readOnly,
    noStart,
    interruption,
    running: d.playing && !interruption,
    // The button follows the press, the rest of the deck the sound.
    lit: plays && !interruption,
    awaited: plays !== d.playing,
    pressPlay: () => pressPlay(s, i, quant),
    pending,
    ...progress,
    noWave: stacked || !layout.detail,
    jumpsByTime: layout.markPosition === "time",
    go,
  };
}

export type DeckState = ReturnType<typeof deckState>;
