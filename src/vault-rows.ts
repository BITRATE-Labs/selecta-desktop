import type { Song } from "./api";
import { fromFilename } from "./metadata-cleanup.ts";
import type { Folder, Stored } from "./selecta-data";

const origin = { key: "vault", name: "Selecta Vault" };
function fileTitle(row: Stored) {
  const file = row.name.split(/[\\/]/).pop() ?? row.name;
  return file.replace(/\.(wav|aiff?|aifc|flac|mp3|m4a|ogg)$/i, "");
}
export function cloudTrack(row: Stored): Song {
  const {
    artist = "",
    title = "",
    bpm,
    durationMs,
    musicalKey = "",
  } = row.credit ?? {};
  const credit = fromFilename(row.name, artist, title);
  return {
    id: row.id,
    vaultEntry: row.entry,
    ...(row.shareable && { vaultShareable: true }),
    ...(row.share && { vaultShare: row.share }),
    vaultFile: row.credit ? row.file : undefined,
    vaulted: true,
    remote: true,
    path: "",
    from: origin,
    artist: artist || credit?.artist || "",
    title: title || credit?.title || fileTitle(row),
    tagged: bpm !== undefined,
    key: musicalKey,
    ...(durationMs && { meta: { TotalTime: String(durationMs / 1000) } }),
    marks: { bpm: bpm ?? 120, cue: 0, drop: 0, grid: 0 },
  };
}

function localVersion(row: Stored, song?: Song) {
  if (!row.here || !song || song.unavailable || song.remote) return;
  return {
    ...song,
    vaulted: true,
    vaultFile: row.credit ? row.file : song.vaultFile,
    ...(row.share && { vaultShare: row.share }),
  };
}

/** Folder membership can overlap. Keep different edits and prefer an exact
 * local file, then an owned entry over somebody else's shared copy. */
export function vaultRows(
  folders: Folder[],
  songs: ReadonlyMap<string, Song>,
  filter: string,
) {
  const items = new Map<string, Song>();
  const entries = new Map<string, Stored>();
  const show = folders.filter(
    (_, i) => !filter.startsWith("folder-") || filter === "folder-" + i,
  );
  for (const f of [...show].sort(
    (a, b) => Number(!!a.owner) - Number(!!b.owner),
  )) {
    for (const row of f.entries) {
      if (items.has(row.id)) continue;
      const here = localVersion(row, songs.get(row.id));
      if ((filter === "cloud" && here) || (filter === "here" && !here))
        continue;
      items.set(row.id, here ?? cloudTrack(row));
      if (!here) entries.set(row.id, row);
    }
  }
  return { items, tracks: [...items.values()], entries: [...entries.values()] };
}
