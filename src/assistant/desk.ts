import type { Deck, Side, Song, Library, Snapshot } from "../api";
import { blank, bpm, external, mayUse } from "../api";
import { libraryIndex } from "../library-parts";
import { onMaster } from "../silence-rule";
import { queueKey } from "../smart-load";
import { savedMixes } from "../mix-context";
import { recordingHistory } from "../set-history";
import type { LocalTags } from "../local-tags";
import type { useLoads } from "../app/loads";
import type { useAutoMix } from "../use-auto-mix";
import { visible, Directory, type Index } from "./library";
import { requireThat, seconds } from "./input";
import { anchor, timing, type Music } from "./alignment";
import type { Account } from "./session";
import type { Observation } from "./events";
export type State = {
  s: Snapshot;
  lib: Library;
  shown: Side[];
  songs: (Song | undefined)[];
  auto: ReturnType<typeof useAutoMix>;
  put: ReturnType<typeof useLoads>["put"];
  reload: () => Promise<unknown>;
  setTags: (tags: Map<string, LocalTags>) => void;
  played: ReadonlySet<string>;
};
export type Desk = {
  dir: Directory;
  read: () => State;
  account: Account;
  signal: AbortSignal;
  record: (action: string) => void;
  progress?: (what: string) => void;
};
const cache = new WeakMap<Library, Index>();
export function collection(lib: Library) {
  let index = cache.get(lib);
  if (!index) {
    const { items, byList } = libraryIndex(lib);
    index = visible({ lib, rows: items, lists: byList });
    cache.set(lib, index);
  }
  return index;
}
export function taste({ lib, played }: State) {
  return {
    groups: savedMixes(),
    history: recordingHistory(libraryIndex(lib).recordingId),
    played,
  };
}
export const master = ({ s }: State, i: Side) =>
  onMaster(s.view.board, i, (j) => external(s.audio, j));
const counts = new WeakMap<Library, Map<string, number>>();
export function observe(state: State): Observation {
  const { s, auto, lib } = state;
  let lists = counts.get(lib);
  if (!lists) {
    lists = new Map(lib.catalog?.playlists.map((l) => [l.key, l.ids.length]));
    counts.set(lib, lists);
  }
  return {
    decks: s.view.board.decks.map((d, i) => ({
      id: d.id !== blank ? d.id : undefined,
      master: master(state, i as Side),
    })),
    room:
      s.room?.role === "solo"
        ? "solo"
        : s.room?.online
          ? "connected"
          : "offline",
    auto: auto.on,
    lists,
    settings: [
      s.deck_settings.smart_load,
      s.deck_settings.sync,
      s.deck_settings.lock,
      s.deck_settings.live_eject,
      s.deck_settings.studio,
    ].join("/"),
  };
}
export type DeckRow = Music & { side: Side };
export const deckRow = ({ s, songs }: State, side: Side): DeckRow => ({
  side,
  deck: s.view.board.decks[side],
  song: songs[side],
  tempo: bpm(s.view.board, side),
});
export const looping = (d: Deck) => d.loop_out > d.loop_in;
export const gridded = (d: Deck) =>
  d.has_grid !== false && !d.no_tempo && d.marks.bpm > 0;
const steady = (d: Deck) =>
  !looping(d) &&
  !(d.holding || d.jog?.touch || d.jog?.frames || d.jog?.reverse);
/** Another DJ's deck may be a timing reference. It never moves. */
export function usableDeck({ s, shown }: State, i: Side) {
  const d = s.view.board.decks[i];
  return (
    shown.includes(i) &&
    d.length > 0 &&
    gridded(d) &&
    steady(d) &&
    !external(s.audio, i) &&
    !s.copying?.[i] &&
    !s.checking?.[i]
  );
}
export const playingDecks = (state: State) =>
  state.shown
    .filter((i) => state.s.view.board.decks[i].playing && usableDeck(state, i))
    .map((i) => deckRow(state, i));
/** Beats late against the decks that agree. */
function deckTiming(state: State, side: Side) {
  const rows = playingDecks(state);
  const target = rows.find((r) => r.side === side);
  const base = anchor(rows, state.s.view.board.tempo_master);
  if (!target || !base || base === target) return;
  return { reference: base.side + 1, ...timing(base, target) };
}
export function deskSummary({ read, dir }: Desk) {
  const state = read(),
    { s, shown } = state,
    index = dir.read();
  const queue = index.lists.find((l) => l.key === queueKey);
  return {
    room: observe(state).room,
    autoMix: state.auto.on,
    queue: queue
      ? { playlist: dir.playlists.show(queue.key), count: queue.ids.length }
      : null,
    decks: shown.map((i) => {
      const d = s.view.board.decks[i];
      const t = index.track(d.id);
      const song = state.songs[i];
      const drop =
        (song?.id === d.id ? song.primary_drop : undefined) ?? d.marks.drop;
      return {
        deck: i + 1,
        track: t ? dir.describe(t) : d.id === blank ? null : "unavailable",
        available: mayUse(d, s) && !external(s.audio, i) && !d.offered,
        playing: d.playing,
        master: master(state, i),
        ...(t
          ? {
              position: seconds(d.pos),
              tempo:
                !d.no_tempo && d.marks.bpm > 0
                  ? bpm(s.view.board, i)
                  : undefined,
              primaryDrop: drop > 0 ? seconds(drop) : undefined,
              looping: d.loop_out > d.loop_in,
              duration: seconds(d.length),
              fader: d.fader,
              bass: d.low,
              mid: d.mid,
              high: d.high,
              trim: d.trim,
              ...(d.has_grid !== false && !d.no_tempo && d.marks.bpm > 0
                ? {
                    bar:
                      1 +
                      Math.floor(
                        ((d.pos - d.marks.grid) * d.marks.bpm) / (240 * 48000),
                      ),
                    firstBarAt: seconds(d.marks.grid),
                  }
                : {}),
              tempoSync: d.sync,
              pitch: d.pitch,
              timing: deckTiming(state, i),
            }
          : {}),
      };
    }),
  };
}
export const stale =
  "The selection changed. Check the current state before continuing.";
export function local(dir: Directory, ref: unknown) {
  const song = dir.track(ref);
  requireThat(
    song.path && !song.unavailable && !song.vaultEntry,
    "Choose a playable file on this computer.",
  );
  return song;
}
export const receipt = (text: string) => ({
  result: { completed: text },
  receipt: text,
});
export async function refresh(desk: Desk) {
  const previous = desk.read().lib;
  await desk.read().reload();
  // reload queues a render. Reading the old catalog here can lose the undo
  // row or the marker changes needed by the next step.
  const until = performance.now() + 3000;
  do {
    await new Promise<void>((resolve) => setTimeout(resolve, 16));
    desk.account.valid();
  } while (desk.read().lib === previous && performance.now() < until);
}
