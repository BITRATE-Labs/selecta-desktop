import type { Song } from "./api";
import { providerReference } from "./deck-drop.ts";
import { recordingCode, type Recording } from "./recording-match.ts";
import { spotifyTrack, tidalTrack } from "./spotify-playlists.ts";

export const fileIdPattern = /^(?!0{64})[a-f0-9]{64}$/;

export function lockedRecording(song: Song) {
  return !!(
    song.privateTrack ||
    song.privateList ||
    song.inheritedLock ||
    song.lockReason
  );
}

const storeState = (song: Song) =>
  song.beatport?.state ?? song.meta?.BeatportState;

function storeNumber(song: Song) {
  const own = /^(?:bp:|ref:beatport:)(.+)$/.exec(song.id)?.[1];
  const known =
    song.beatport?.id ?? song.meta?.BeatportID ?? song.meta?.BeatportTag;
  const number = own ?? known;
  if (/^(?:separate|review)$/.test(storeState(song) ?? "")) return;
  if (!number || !/^[1-9]\d{0,9}$/.test(number)) return;
  return known && known !== number ? undefined : number;
}

/** What the library knows about a row, for comparing recordings. */
export function recordingOf(song: Song): Recording {
  const { id, title, artist, meta } = song;
  const reference = (service: string) =>
    id.startsWith("ref:" + service + ":")
      ? id.slice(service.length + 5)
      : undefined;
  return {
    title,
    artist,
    mix: meta?.Mix,
    seconds: Number(meta?.TotalTime) || undefined,
    beatport: storeNumber(song),
    spotify:
      reference("spotify") ?? meta?.SpotifyID ?? spotifyTrack(meta?.Location),
    tidal: reference("tidal") ?? meta?.TIDALID ?? tidalTrack(meta?.Location),
    isrc: recordingCode(meta?.ISRC),
  };
}

/** The DJ said this store track is a different recording. */
export const setApart = (song: Song) => storeState(song) === "separate";

export function isPlaylistReference(song: Song) {
  if (setApart(song)) return false;
  return !!(
    providerReference(song.id) ||
    /^(waiting:|bp:|cloud:)/.test(song.id) ||
    (song.nativeRow &&
      (song.meta?.BeatportID ||
        song.meta?.TIDALID ||
        song.meta?.SpotifyID ||
        tidalTrack(song.meta?.Location) ||
        spotifyTrack(song.meta?.Location) ||
        /^spotify:(?:track:|\/\/)|^https:\/\/open\.spotify\.com\/track\//i.test(
          song.meta?.Location ?? "",
        )))
  );
}
