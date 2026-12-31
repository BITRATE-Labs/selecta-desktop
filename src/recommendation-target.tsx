import { creditOf } from "./display-credits";
import { PlaylistTarget, type PlaylistChoice } from "./playlist-target";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { cssSide, knownBpm, type Board, type Side, type Song } from "./api";
import { useVisibleSides } from "./deck-count";
import { upcomingDrops } from "./discovery";
import { dropPairs } from "./drop-timing";
import { displayKey, keyboardNotes } from "./music";
import { Icon } from "./icons";

type Track = { id: string; title: string };
export function deckKey(board: Board, side: Side, song?: Song) {
  const d = board.decks[side];
  return song
    ? displayKey(
        song.key,
        true,
        d.key_pad ? keyboardNotes[d.key_pad - 1] : d.key_shift,
      )
    : "";
}
function trackAt(board: Board, songs: (Song | undefined)[], side: number) {
  const d = board.decks[side],
    song = songs[side];
  return d?.length && song?.id === d.id ? song : undefined;
}

// Capture what the DJ was matching at the moment of the click. A subsequent
// sync, seek or replacement on either deck must not change that question.
function pinTrack(board: Board, songs: (Song | undefined)[], side: Side) {
  const song = trackAt(board, songs, side);
  if (!song) return;
  return {
    side,
    title: creditOf(song).title,
    anchors: [song.id],
    key: deckKey(board, side, song),
    tempo: Math.round((knownBpm(board, side) ?? 0) * 2) / 2,
    artist: song.artist,
    energy: song.remote ? undefined : song.energy,
    styles: song.remote ? [] : (song.tagGroups?.map((tag) => tag.name) ?? []),
    genre: song.remote ? "" : (song.meta?.Genre ?? ""),
    delays: song.remote ? [] : dropPairs(song).map((p) => p.beats),
    drops: upcomingDrops(board.decks, songs, side),
  };
}
export type RecommendationPin = NonNullable<ReturnType<typeof pinTrack>>;
export const DeckTargets = createContext<{
  tracks: (Track | null)[];
  pin: (side: Side) => RecommendationPin | undefined;
}>({ tracks: [], pin: () => undefined });

export function useDeckTargets(board: Board, songs: (Song | undefined)[]) {
  const current = useRef({ board, songs });
  useLayoutEffect(() => {
    current.current = { board, songs };
  }, [board, songs]);
  // No playhead ticks or full waveforms in the library's render dependencies.
  const labels = JSON.stringify(
    board.decks.map((_, i) => {
      const song = trackAt(board, songs, i);
      return song && { id: song.id, title: creditOf(song).title };
    }),
  );
  return useMemo(
    () => ({
      tracks: JSON.parse(labels) as (Track | null)[],
      pin: (side: Side) =>
        pinTrack(current.current.board, current.current.songs, side),
    }),
    [labels],
  );
}

type Target = {
  playlist: PlaylistChoice;
  pinned?: RecommendationPin;
  choose: (pin?: RecommendationPin) => void;
};

export function RecommendationTarget({ pinned, choose, playlist }: Target) {
  const { tracks, pin } = useContext(DeckTargets);
  const sides = useVisibleSides();
  const pinnedHere =
    pinned &&
    sides.includes(pinned.side) &&
    tracks[pinned.side]?.id === pinned.anchors[0];
  const extra = sides.slice(4);
  const more = pinnedHere && pinned.side >= 4 ? pinned.side : undefined;
  const pick = (side: Side) => {
    const snapshot = pin(side);
    if (snapshot) choose(snapshot);
  };
  return (
    <div className="recommendFor" role="group" aria-label="Recommend for">
      <button
        type="button"
        aria-pressed={!pinned && !playlist.selection}
        aria-label="Follow Master"
        data-hint="Follow Master"
        onClick={() => choose()}
      >
        M
      </button>
      {sides.slice(0, 4).map((side) => {
        const track = tracks[side];
        const title = track
          ? "Pin deck " + (side + 1) + " · " + track.title
          : "Deck " + (side + 1) + " is empty";
        return (
          <button
            key={side}
            type="button"
            className={cssSide(side)}
            aria-label={title}
            data-hint={title}
            disabled={!track}
            aria-pressed={!!pinnedHere && pinned.side === side}
            onClick={() => pick(side)}
          >
            {side + 1}
          </button>
        );
      })}
      {extra.length > 0 && (
        <label
          className={
            "moreTargets " +
            (more === undefined ? "" : cssSide(more) + " active")
          }
          data-hint={
            more === undefined ? "More decks" : "Pinned · " + pinned?.title
          }
        >
          <span aria-hidden="true">{more === undefined ? "…" : more + 1}</span>
          <select
            aria-label="More decks"
            value={more ?? ""}
            onChange={(e) => pick(Number(e.currentTarget.value) as Side)}
          >
            <option value="" disabled>
              More decks
            </option>
            {extra.map((side) => (
              <option key={side} value={side} disabled={!tracks[side]}>
                Deck {side + 1} · {tracks[side]?.title || "Empty"}
              </option>
            ))}
          </select>
        </label>
      )}
      <PlaylistTarget {...playlist} />
      {pinned && !pinnedHere && (
        <span
          className={"heldTarget " + cssSide(pinned.side)}
          role="status"
          data-agent-secret
          data-hint={"Pinned · " + pinned.title}
        >
          <Icon name="pin" size={14} />
          <span>Pinned · {pinned.title}</span>
        </span>
      )}
    </div>
  );
}
