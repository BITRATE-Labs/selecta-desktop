import type { Take } from "./api";
import { readSets } from "./set-history.ts";

export type SetSource = Pick<Take, "name" | "info"> & { complete?: boolean };
export type SetRange = { start: number; end: number };
export type Upload = {
  urn: string;
  title: string;
  sharing: "private" | "public" | null;
  duration: number | null;
  created: string | null;
};
export type Uploads = {
  account: { urn: string; name: string };
  linked: string | null;
  tracks: Upload[];
};

export function recordingKey({ name, info }: SetSource) {
  return { key: name, frames: info.frames, started: info.started ?? null };
}

// Never send a whole mix because the saved trim could not be read.
export function uploadRange(
  take: SetSource,
  range?: SetRange,
  history: () => (SetRange & { name: string; frames: number })[] = readSets,
): SetRange | undefined {
  const { frames } = take.info;
  try {
    const saved = range ?? history().find((s) => s.name === take.name);
    if (saved && "frames" in saved && saved.frames !== frames) return;
    const { start, end } = saved ?? { start: 0, end: frames };
    if (
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      start >= 0 &&
      start < end &&
      end <= frames
    )
      return { start, end };
  } catch {
    // The link browser still works. Only uploading needs a trustworthy range.
  }
}

export function uploadPage(tracks: Upload[], query: string, offset: number) {
  const text = query.trim().toLowerCase();
  const matches = text
    ? tracks.filter((t) => t.title.toLowerCase().includes(text))
    : tracks;
  return { count: matches.length, rows: matches.slice(offset, offset + 40) };
}

export function confirmUpload(title: string, range: SetRange, rights: boolean) {
  const text = title.trim();
  if (!rights || !text || text.length > 100 || /[\r\n]/.test(text)) return;
  return {
    title: text,
    start: range.start,
    end: range.end,
    rights,
    confirm: true,
  };
}

export function receivedUpload(
  collection: Uploads,
  track: Upload,
  saved: boolean,
): Uploads {
  return {
    ...collection,
    tracks: [track, ...collection.tracks.filter((t) => t.urn !== track.urn)],
    linked: saved ? track.urn : collection.linked,
  };
}
