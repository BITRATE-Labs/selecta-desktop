import type { Song } from "./api";
import { credits, title } from "./beatport-matches.ts";
import { providerReference } from "./deck-drop.ts";
import { spotifyTrack, tidalTrack } from "./spotify-playlists.ts";

export const fileIdPattern = /^(?!0{64})[a-f0-9]{64}$/;

export const recordingCode = (value?: string) =>
  value?.replace(/-/g, "").toUpperCase();

export function recordingDetails(
  name: string,
  artist: string,
  version?: string,
) {
  const by = credits(artist),
    track = title(name, version);
  return by && by !== "unknownartist" && track && track !== "unknowntitle"
    ? by + "/" + track
    : "";
}

export function isPlaylistReference(song: Song) {
  return !!(
    providerReference(song.id) ||
    /^(waiting:|bp:|cloud:)/.test(song.id) ||
    (song.nativeRow &&
      (song.meta?.TIDALID ||
        song.meta?.SpotifyID ||
        tidalTrack(song.meta?.Location) ||
        spotifyTrack(song.meta?.Location) ||
        /^spotify:(?:track:|\/\/)|^https:\/\/open\.spotify\.com\/track\//i.test(
          song.meta?.Location ?? "",
        )))
  );
}
