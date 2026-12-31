import type { Board, Song, Library, Side } from "./api";
import type { Playlist } from "./music";
import type { RoomSource } from "./shared-browser";
import { onMaster } from "./silence-rule.ts";

// Keep references to tracks from the room small. Personal playlists can
// retain a label when no local recording is available.
export type Playing = string | Song;
export function playingOnMaster(
  board: Board,
  songs: (Song | undefined)[],
  external: (i: Side) => boolean,
) {
  const tracks: Playing[] = [];
  board.decks.forEach((d, i) => {
    if (!onMaster(board, i, external)) return;
    const song = songs[i];
    tracks.push(song?.remote && song.id === d.id ? song : d.id);
  });
  return tracks;
}

export function writable(playlist: Playlist) {
  return playlist.key.startsWith("mine-") || !!playlist.overlay;
}

function destination(playlist?: Playlist, remote?: RoomSource) {
  if (playlist && writable(playlist))
    return { ids: playlist.ids, own: !playlist.overlay };
  if (remote?.contribute)
    return {
      ids: remote.loaded ? remote.tracks.map((t) => t.id) : undefined,
      own: false,
    };
}

function accepts(song: Song, own: boolean, shared: boolean) {
  if (shared && (song.privateTrack || song.privateList)) return false;
  if (song.remote) return own && !song.unavailable;
  return !song.unavailable;
}

/** What the button adds. `done` when the list has every playing track already. */
export function masterAdditions(
  playing: Playing[],
  items: ReadonlyMap<string, Song>,
  bindings: NonNullable<Library["catalog"]>["native_ids"],
  hidden: { has(t: Song): boolean },
  playlist?: Playlist,
  remote?: RoomSource,
) {
  const list = destination(playlist, remote);
  if (!list) return;
  if (!playing.length || !list.ids) return { tracks: [], done: false };
  const { ids, own } = list;
  const seen = new Set(ids.map((id) => bindings?.[id]?.id ?? id));
  const tracks: Song[] = [];
  const done = playing.every((entry) => {
    const id = typeof entry === "string" ? entry : entry.id;
    return seen.has(id);
  });
  for (const entry of playing) {
    const song = typeof entry === "string" ? items.get(entry) : entry;
    if (!song || seen.has(song.id) || hidden.has(song)) continue;
    if (!accepts(song, own, !!remote)) continue;
    seen.add(song.id);
    tracks.push(song);
  }
  return { tracks, done };
}
