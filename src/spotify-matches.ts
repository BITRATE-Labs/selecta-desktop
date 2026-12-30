import type { Library, Song } from "./api";
import {
  lockedRecording,
  conflictingCodes,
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

function available(song: Song) {
  if (song.remote || song.away !== undefined || lockedRecording(song))
    return false;
  if (song.beatport && /^bp:[1-9]\d{0,9}$/.test(song.id)) return true;
  return (
    !song.unavailable && (!!song.nativeRow || /^[a-f0-9]{64}$/i.test(song.id))
  );
}

function sameDuration(song: Song, seconds?: number) {
  const duration = Number(song.meta?.TotalTime);
  return !(duration > 0 && seconds && Math.abs(duration - seconds) > 2);
}

function match(
  row: PlaylistTrack,
  song: Song,
  label: string,
): Pick["reason"] | undefined {
  const spotify = song.meta?.SpotifyID,
    tidal = song.meta?.TIDALID,
    isrc = recordingCode(song.meta?.ISRC);
  if (conflictingCodes(row, { spotify, tidal, isrc })) return;
  if (!sameDuration(song, row.seconds)) return;
  if (label && label !== details(song.title, song.artist, song.meta?.Mix))
    return;

  const reason = exactReason(row, spotify, tidal, isrc);
  if (!label && !reason) return;
  if (song.id.startsWith("bp:")) return "Beatport";
  return reason ?? "Track details";
}

function exactReason(
  row: PlaylistTrack,
  spotify?: string,
  tidal?: string,
  isrc?: string,
) {
  if (spotify && row.spotify === spotify) return "Spotify ID";
  if (tidal && row.tidal === tidal) return "TIDAL ID";
  if (isrc && row.isrc === isrc) return "Recording code";
}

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
    if (seen.has(song.id) || !available(song)) continue;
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
      const reason = match(row, song, label);
      if (reason) picks.push({ song, reason });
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

function reference(row: PlaylistTrack, song?: Song) {
  if (song) return "ref:beatport:" + song.beatport!.id;
  if (row.spotify) return "ref:spotify:" + row.spotify;
  if (row.tidal) return "ref:tidal:" + row.tidal;
  return waiting();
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
    const id = reference(row, song);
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
