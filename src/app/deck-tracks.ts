import { useAnalysis } from "../use-phrases";
import {
  type Song,
  type Side,
  type Snapshot,
  type Review,
  type Library,
  complain,
  roomTrack,
  external,
  incoming,
} from "../api";
import { isComputer } from "../computer-rows";
import { draggedRow, draggedVaultTrack } from "../track-drag";
import { deckTrack } from "../deck-drop";
import { type BrowserApi } from "../library";
import { canRequestLoad, loadBlock } from "../panels";
import { libraryIndex } from "../library-parts";
import { atDeck, fromList } from "../library-notes";

import type { RefObject } from "react";
import type { Deck } from "../api";
import type { useLoads } from "./loads";

type Songs = (Song | undefined)[];
type BrowserRef = RefObject<BrowserApi | null>;

function reviewTrack(
  track: Song,
  meta: Review | undefined,
  review: NonNullable<Snapshot["review"]>,
  d: Deck,
  i: number,
) {
  const saved = meta?.notes?.phrases?.findLast(
    (p) =>
      p.side === i && p.id === d.id && p.rev === d.rev && p.at <= review.cursor,
  );
  return {
    ...track,
    phraseReadOnly: true,
    phrases: saved?.markers,
    primary_drop: saved?.primary,
  };
}

export function deckSongs(
  s: Snapshot,
  analyzed: ReturnType<typeof useAnalysis>,
  byId: Map<string, Song>,
  meta: Review | undefined,
): Songs {
  const { room, review } = s;
  return s.view.board.decks.map((d, i) => {
    const file = analyzed[i] ?? byId.get(d.id);
    const card =
      incoming(room, i as Side) ??
      (review ? meta?.notes?.tracks.find((t) => t.id === d.id) : undefined);
    const track =
      (!file || file.unavailable || (review && card?.masked)) &&
      card?.id === d.id
        ? roomTrack(card, d)
        : file;
    if (!review || !track) return track;
    return reviewTrack(track, meta, review, d, i);
  });
}

function rowSong(
  lib: Library,
  t: Song | undefined,
  id?: string,
  drag?: DataTransfer,
) {
  const origin = draggedRow(drag);
  const list = origin && libraryIndex(lib).byList.get(origin.key);
  const at = list && origin ? (list.rows?.indexOf(origin.row) ?? -1) : -1;
  return t && list && at >= 0 && list.ids[at] === id
    ? fromList(t, list, at)
    : t;
}

function dropSong(
  id: string | undefined,
  browser: BrowserRef,
  byId: Map<string, Song>,
  lib: Library,
) {
  if (id?.startsWith("vault:")) return draggedVaultTrack(id);
  return id && (id.startsWith("room:") || isComputer(id))
    ? (browser.current?.roomDrop(id) ?? byId.get(id))
    : deckTrack(id, byId, lib.catalog?.native_ids, () =>
        browser.current?.track(),
      );
}

export function deckTracks(
  s: Snapshot,
  lib: Library,
  byId: Map<string, Song>,
  browser: BrowserRef,
  songs: Songs,
  { put, origins }: Pick<ReturnType<typeof useLoads>, "put" | "origins">,
) {
  const { review } = s,
    b = s.view.board;
  const can = (i: Side) =>
    !!canRequestLoad((s.plan || b).decks[i], s) &&
    !review &&
    !s.checking?.[i] &&
    !external(s.audio, i);
  const loadTrack = (
    i: Side,
    id?: string,
    align?: boolean,
    drag?: DataTransfer,
  ) => {
    if (id !== undefined && !can(i)) {
      complain(
        review
          ? "Exit review before loading a track"
          : loadBlock((s.plan || b).decks[i], s, i),
      );
      return;
    }
    const t = dropSong(id, browser, byId, lib);
    if (id !== undefined && !t) {
      complain("Could not find that track. Drop it again");
      return;
    }
    const item = rowSong(lib, t, id, drag);
    return put(
      i,
      item,
      align === false ? "paused" : align ? "drop" : undefined,
    );
  };
  const deckSong = (i: Side) => {
    const song = songs[i],
      origin = origins[i];
    if (!song || !origin || review) return song;
    const listRow = atDeck(
      origin,
      b.decks[i],
      libraryIndex(lib).byList.get(origin.key),
    );
    return listRow ? { ...song, listRow } : song;
  };
  return { can, loadTrack, deckSong };
}
