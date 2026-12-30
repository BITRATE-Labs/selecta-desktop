import type { Library, Song } from "./api";
import type { HistoryCredit, SessionTracks } from "./session-loads";
import type { Folder, Stored } from "./selecta-data";
import { cloudTrack } from "./vault-rows.ts";
import { shownTitle } from "./track-columns.ts";

// A playlist stores an ordinary waiting row, never a friend's temporary load ID,
// permission or download URL. A fresh match is required on the next visit.
export async function cloudReference(song: Song, id: string) {
  if (song.vaultEntry) return song.fileId ?? id;
  if (!song.friendPlay || !id.startsWith("friend:")) return id;
  const data = new TextEncoder().encode(id);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return (
    "waiting:" +
    Array.from(bytes.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join(
      "",
    )
  );
}

export type SourceKind = "device" | "vault" | "friend" | "remote" | "missing";

// A reference can be useful for mixing without being a file the DJ owns.
// Permissions always travel with the selected source, never with its label.
export function sourceKind(song: Song): SourceKind {
  if (song.unavailable) return "missing";
  if (song.friendPlay) return "friend";
  if (song.vaultEntry) return "vault";
  if (song.remote || song.away !== undefined) return "remote";
  return "device";
}
export const onDevice = (song: Song) => sourceKind(song) === "device";
// Background scans count playable files in this library, never a temporary
// reference supplied by a room or another account.
export function libraryFile(song: Song) {
  return (
    !!song.id &&
    onDevice(song) &&
    !song.roomContribution &&
    song.supplier === undefined
  );
}
export const inCollection = (song: Song) =>
  !!song.vaultEntry ||
  !!song.friendPlay ||
  (!song.remote && song.away === undefined);
export function sourceAccess(song: Song) {
  const kind = sourceKind(song);
  const local = kind === "device";
  const canKeep = libraryFile(song);
  const canShare =
    canKeep && !song.privateTrack && !song.privateList && !song.inheritedLock;
  return {
    kind,
    canPlay: kind !== "missing",
    onDevice: local,
    canKeep,
    canShare,
  };
}

/** A direct download grant needs an owned source even when a room copy is playable. */
export function canOffer(song: Song, signedIn = true) {
  if (
    song.room_row !== undefined ||
    song.roomContribution ||
    song.supplier !== undefined ||
    song.lockReason ||
    song.privateTrack ||
    song.privateList ||
    song.inheritedLock ||
    song.friendPlay ||
    song.unavailable
  )
    return false;
  return song.vaultEntry
    ? signedIn && !!song.vaultShareable
    : libraryFile(song);
}

export function vaultIndex(folders: readonly Folder[]) {
  const byFile = new Map<string, Stored>(),
    byId = new Map<string, Stored>();
  // A shared folder can contain the exact same file as the signed-in DJ's Vault.
  for (const owned of [true, false])
    for (const folder of folders) {
      if (!folder.owner !== owned) continue;
      for (const item of folder.entries) {
        if (!byId.has(item.id)) byId.set(item.id, item);
        if (item.file && !byFile.has(item.file)) byFile.set(item.file, item);
      }
    }
  return { byFile, byId };
}

export function withCloudTracks(
  lib: Library,
  index: ReturnType<typeof vaultIndex>,
): Library {
  if (!index.byId.size) return lib;
  const seen = new Set<string>();
  let changed = false;
  const songs = lib.songs.map((row) => {
    seen.add(row.id);
    if (!row.unavailable || row.friendPlay || row.remote || row.vaultEntry)
      return row;
    const exact = row.fileId && index.byId.get(row.fileId);
    const entry =
      index.byId.get(row.id) ||
      exact ||
      (row.vaultFile && index.byFile.get(row.vaultFile));
    if (!entry) return row;
    changed = true;
    return {
      ...row,
      unavailable: undefined,
      remote: true,
      vaulted: true,
      vaultEntry: entry.entry,
      vaultFile: entry.file,
      fileId: entry.id,
    };
  });
  for (const [id, entry] of index.byId) {
    if (seen.has(id)) continue;
    changed = true;
    songs.push(cloudTrack(entry));
  }
  return changed ? { ...lib, songs } : lib;
}

function label(value: string) {
  return value.normalize().toLowerCase().trim().replace(/\s+/g, " ");
}
function artistTitle(artist: string, title: string) {
  const by = label(artist),
    text = label(title);
  if (!by || !text || /^(?:unknown( artist)?|various artists|n\/a)$/.test(by))
    return;
  return JSON.stringify([
    by,
    text.startsWith(by + " - ") ? text.slice(by.length + 3) : text,
  ]);
}
const preference = { device: 4, vault: 3, friend: 2, remote: 1, missing: 0 };
const priority = (s: Song) => preference[sourceKind(s)];
function duration(song: Song) {
  return Number(song.meta?.TotalTime) || 0;
}

// Only the exact identities can supply a playback grant. A room credit can
// also select an already playable copy when the edition is unambiguous.
export function sourceIndex(rows: ReadonlyMap<string, Song>) {
  const byFile = new Map<string, Song>();
  let byCredit: Map<string, Song[]> | undefined;
  for (const song of rows.values()) {
    if (!song.fileId || song.unavailable || song.friendPlay || song.away)
      continue;
    const prior = byFile.get(song.fileId);
    if (!prior || priority(prior) < priority(song))
      byFile.set(song.fileId, song);
  }
  function candidates() {
    if (byCredit) return byCredit;
    byCredit = new Map();
    for (const song of rows.values()) {
      if (
        song.unavailable ||
        song.privateTrack ||
        song.privateList ||
        song.inheritedLock ||
        !inCollection(song) ||
        !duration(song) ||
        song.beatport?.state === "separate"
      )
        continue;
      const key = artistTitle(song.artist, shownTitle(song));
      if (!key) continue;
      const choices = byCredit.get(key);
      if (choices) choices.push(song);
      else byCredit.set(key, [song]);
    }
    return byCredit;
  }
  return function resolve(id: string, detail?: HistoryCredit) {
    if (detail?.masked) return;
    const row = rows.get(id);
    const match = byFile.get(id);
    const direct =
      match && (!row || priority(match) > priority(row)) ? match : row;
    if (direct && !direct.unavailable) return direct;
    if (
      !detail ||
      !detail.frames ||
      detail.frames < 8 * 48000 ||
      direct?.privateList ||
      direct?.privateTrack ||
      direct?.inheritedLock ||
      direct?.beatport?.state === "separate"
    )
      return direct;
    const key = artistTitle(detail.artist, detail.title);
    if (!key) return direct;
    const choices = candidates().get(key);
    if (!choices) return direct;
    const seconds = detail.frames / 48000;
    let best: Song | undefined;
    for (const song of choices) {
      if (Math.abs(duration(song) - seconds) > 1) continue;
      if (
        best &&
        (best.recordingId ?? best.fileId ?? best.id) !==
          (song.recordingId ?? song.fileId ?? song.id)
      )
        return direct;
      if (!best || priority(song) > priority(best)) best = song;
    }
    return best ?? direct;
  };
}
export function historyTracks(
  list: SessionTracks,
  key: string,
  resolve: ReturnType<typeof sourceIndex>,
) {
  const items = new Map<string, Song>();
  const tracks = list.ids.map((id, index) => {
    const detail = list.details?.[index];
    const masked = detail?.masked;
    const song = resolve(id, detail) ?? {
      id: masked ? "masked:" + index : id,
      title: masked ? "Private track" : detail?.title || "Unavailable track",
      artist: masked ? "" : (detail?.artist ?? ""),
      key: masked ? "" : (detail?.key ?? ""),
      tagged: !masked && !!detail?.bpm,
      path: "",
      unavailable: masked
        ? "This track was private."
        : "This recording isn’t in the library.",
      privateTrack: masked,
      marks: {
        cue: 0,
        drop: 0,
        grid: 0,
        bpm: masked ? 120 : detail?.bpm || 120,
      },
      meta:
        !masked && detail?.frames
          ? { TotalTime: String(detail.frames / 48000) }
          : undefined,
    };
    items.set(song.id, song);
    return {
      ...song,
      historyDJ: detail?.dj,
      listRow: { key, index, row: String(index) },
    };
  });
  return { items, tracks };
}
