import type { Song } from "./api";

export const qualities = {
  any: "Any quality",
  lossless: "Lossless",
  "320": "320 kbps or better",
  "256": "256 kbps or better",
  low: "Below 256 kbps",
  unknown: "Unknown quality",
};
export type AudioQuality = keyof typeof qualities;
export function matchesAudio(
  song: Song,
  local: boolean,
  quality: AudioQuality,
) {
  if (
    local &&
    (song.unavailable ||
      song.remote ||
      !song.path ||
      /^(?:https?|beatport|spotify|tidal):/i.test(song.path) ||
      (song.beatport && !["matched", "linked"].includes(song.beatport.state)))
  )
    return false;
  if (quality === "any") return true;
  const kind = song.meta?.Kind ?? "";
  const lossless =
    /\.(?:flac|aiff?|wav|alac|aifc|wave)$/i.test(song.path) ||
    /\b(?:FLAC|ALAC|AIFF?|WAV|WAVE|Apple Lossless|PCM)\b/i.test(kind);
  if (lossless) return quality !== "low" && quality !== "unknown";
  if (quality === "lossless") return false;
  const rate = Number.parseFloat(song.meta?.BitRate ?? "");
  if (!Number.isFinite(rate) || rate <= 0) return quality === "unknown";
  const kbps = rate > 10000 ? rate / 1000 : rate;
  return quality === "low" ? kbps < 256 : kbps >= Number(quality);
}
