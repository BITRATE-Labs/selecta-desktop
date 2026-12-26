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

export const dateFields = {
  added: "Date added",
  released: "Release date",
  fallback: "Release or added",
};
export const periods = {
  any: "Any time",
  "7": "Last 7 days",
  "30": "Last 30 days",
  "90": "Last 90 days",
  "365": "Last 365 days",
};
export type DateField = keyof typeof dateFields;
export type Period = keyof typeof periods;

export function localDay(now = new Date()) {
  const date = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()),
  );
  return date.toISOString().slice(0, 10);
}

export function dateRange(period: Period, now = new Date()) {
  if (period === "any") return;
  const end = localDay(now);
  const date = new Date(end);
  date.setUTCDate(date.getUTCDate() - Number(period) + 1);
  return { start: date.toISOString().slice(0, 10), end };
}

function day(value?: string) {
  if (typeof value !== "string") return;
  const text = value.slice(0, 10);
  if (!text || !/^\d{4}-\d\d-\d\d$/.test(text)) return;
  const date = new Date(text);
  if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(text))
    return text;
}

export function matchesDate(
  song: Song,
  field: DateField,
  range: ReturnType<typeof dateRange>,
) {
  if (!range) return true;
  const meta = song.meta;
  const release = field === "added" ? undefined : day(meta?.ReleaseDate);
  const at =
    release ?? (field !== "released" ? day(meta?.DateAdded) : undefined);
  return !!at && at >= range.start && at <= range.end;
}
