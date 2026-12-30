import type { Library, Song } from "./api";
import {
  recordingCode,
  recordingDetails as details,
} from "./playlist-recording.ts";
import type { PlaylistTrack } from "./spotify-playlists.ts";

export type Pick = {
  song: Song;
  reason:
    "Spotify ID" | "TIDAL ID" | "Recording code" | "Track details" | "Beatport";
};
export type Choice = { row: PlaylistTrack; picks: Pick[]; selected?: Pick };

// Build once for the selected file. Never search the whole library per row.
// Don't infer a version from a title stem, genre or similar duration.
export function playlistLookup(library: Library) {
  const candidates = new Map<string, Song[]>();
  const seen = new Set(library.demos);
  const index = (key: string | undefined, song: Song) => {
    if (!key) return;
    const entries = candidates.get(key);
    if (entries) entries.push(song);
    else candidates.set(key, [song]);
  };
  for (const song of [...library.songs, ...(library.beatport?.tracks ?? [])]) {
    if (
      seen.has(song.id) ||
      song.remote ||
      song.away !== undefined ||
      song.privateTrack ||
      song.privateList
    )
      continue;
    const beatport = !!song.beatport && /^bp:[1-9]\d{0,9}$/.test(song.id);
    if (
      !beatport &&
      (song.unavailable ||
        (!song.nativeRow && !/^[a-f0-9]{64}$/i.test(song.id)))
    )
      continue;
    seen.add(song.id);
    index(song.meta?.SpotifyID, song);
    index(song.meta?.TIDALID, song);
    index(recordingCode(song.meta?.ISRC), song);
    index(details(song.title, song.artist, song.meta?.Mix), song);
  }
  return (row: PlaylistTrack): Choice => {
    const label = details(row.title, row.artist);
    const options = new Set<Song>();
    for (const key of [row.spotify, row.tidal, row.isrc, label]) {
      if (key) for (const song of candidates.get(key) ?? []) options.add(song);
    }
    const picks: Pick[] = [];
    for (const song of options) {
      const id = song.meta?.SpotifyID,
        code = recordingCode(song.meta?.ISRC);
      const duration = Number(song.meta?.TotalTime);
      if (row.isrc && code && row.isrc !== code) continue;
      if (id && row.spotify && id !== row.spotify) continue;
      if (row.tidal && song.meta?.TIDALID && song.meta.TIDALID !== row.tidal)
        continue;
      if (duration > 0 && row.seconds && Math.abs(duration - row.seconds) > 2)
        continue;
      if (label && label !== details(song.title, song.artist, song.meta?.Mix))
        continue;
      const provider =
        row.spotify && id === row.spotify
          ? "Spotify ID"
          : row.tidal && row.tidal === song.meta?.TIDALID
            ? "TIDAL ID"
            : undefined;
      const isrc = !!code && code === row.isrc;
      if (!label && !provider && !isrc) continue;
      const reason = song.id.startsWith("bp:")
        ? "Beatport"
        : (provider ?? (isrc ? "Recording code" : "Track details"));
      picks.push({ song, reason });
    }
    const exact = picks.filter(
      (p) =>
        p.reason === "Spotify ID" ||
        p.reason === "TIDAL ID" ||
        p.reason === "Recording code",
    );
    return { row, picks, selected: exact.length === 1 ? exact[0] : undefined };
  };
}

function waiting() {
  return (
    "waiting:" +
    Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export async function playlistRequest(
  name: string,
  rows: Choice[],
  resolve: (id: string) => Promise<string>,
  locked: boolean,
) {
  const labels: Record<string, Record<string, string>> = {};
  const ids: string[] = [];
  const resolved = new Map<string, string>();
  for (const { row, selected } of rows) {
    const song = selected?.song;
    if (song && !song.id.startsWith("bp:")) {
      let id = resolved.get(song.id);
      if (!id) {
        id = await resolve(song.id);
        if (!/^[a-f0-9]{64}$/i.test(id))
          throw Error(
            "A selected recording is no longer available. Review the playlist again.",
          );
        resolved.set(song.id, id);
      }
      ids.push(id);
      continue;
    }
    const id = song
      ? "ref:beatport:" + song.beatport!.id
      : row.spotify
        ? "ref:spotify:" + row.spotify
        : row.tidal
          ? "ref:tidal:" + row.tidal
          : waiting();
    ids.push(id);
    labels[id] = {
      title: row.title,
      artist: row.artist,
      ...(row.isrc && { isrc: row.isrc }),
      ...(row.seconds && { seconds: String(row.seconds) }),
    };
  }
  return {
    action: "create",
    name: name.trim(),
    ids,
    labels,
    local: true,
    private: locked,
  };
}
