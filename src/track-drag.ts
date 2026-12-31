import { creditOf } from "./display-credits.ts";
import { writable } from "./master-playlist";
import { originalRow } from "./room-copies";
import { sharedOrigin, type ElsewhereList } from "./shared-browser";
import { uniqueAdds } from "./library-drop";
import { confirmAdditions } from "./playlist-duplicates";
import { complain, send, type Song } from "./api";
import { elsewhere } from "./deck-drop";
import { rowOf, type Row } from "./elsewhere";
import { sharedTracks } from "./sharing";
import { computerTracks } from "./computers";
import { isComputer } from "./computer-rows";
import { cloudReference } from "./playable-sources";
import { hasFiles, importDrop, dropSummary } from "./explorer";
import { exactId } from "./rekordbox";
import { freeName, playlistName, type Playlist } from "./music";
import { changeAdditions, type Placement } from "./playlist-additions";

export const musicType = "application/x-selecta-desktop-track";
const recoveryType = "application/x-selecta-missing-audio";
const heldType = "application/x-selecta-held-tracks";
const positionType = "application/x-selecta-desktop-occurrence";
const rowType = "application/x-selecta-playlist-row";
export function acceptPlaylistCopy(e: React.DragEvent) {
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  e.currentTarget.classList.add("dropping");
}

// Keep notes and playlist names out of the native drag payload.
export function draggedRow(data?: DataTransfer) {
  const value = data?.getData(rowType);
  if (!value) return;
  try {
    const row = JSON.parse(value);
    if (typeof row?.key === "string" && typeof row.row === "string")
      return { key: row.key as string, row: row.row as string };
  } catch {
    // Other applications may use the same drag type.
  }
}
const deckType = (i: number) => "application/x-selecta-desktop-deck-" + i;
// Native drag types are ASCII and case-insensitive, while XML list keys are not.
const listType = (key: string) =>
  "application/x-selecta-desktop-list-" +
  Array.from(new TextEncoder().encode(key), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
// An imported row keeps its place. Dropping it back into its own playlist
// would only add a second copy, so that playlist refuses the drag.
const fixedType = (key: string) => listType(key) + "-fixed";
type Origin =
  { list: Playlist; index: number; fixed?: boolean } | { deck: number };

// What a drag with `heldType` holds: tracks of another DJ or computer, several
// tracks, or a whole playlist of one.
type Held = { songs: Song[]; crate?: ElsewhereList };
let held: Held = { songs: [] };
const roomDrags = new WeakMap<DataTransfer, Song[]>();
export function draggedSongs(data: DataTransfer) {
  return roomDrags.get(data) ?? [];
}
export function draggedVaultTrack(id: string) {
  return held.songs.find((t) => t.vaultEntry && "vault:" + t.id === id);
}

export function acceptsTrack(data: DataTransfer, deck: number) {
  return (
    hasFiles(data) ||
    (data.types.includes(musicType) && !data.types.includes(deckType(deck)))
  );
}
export function acceptsPlaylist(data: DataTransfer, list: Playlist) {
  return (
    writable(list) &&
    (hasFiles(data) || data.types.includes(musicType) || holds(data)) &&
    !data.types.includes(recoveryType) &&
    !data.types.includes(fixedType(list.key))
  );
}
export const holds = (data: DataTransfer) => data.types.includes(heldType);
export function movingRow(data: DataTransfer, list: Playlist) {
  return data.types.includes(listType(list.key));
}

function dragCard(title: string, detail: string) {
  // Let the OS track the pointer, even if a long playlist is scrolling.
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const scale = Math.max(
    1,
    Math.min(
      1.6,
      parseFloat(getComputedStyle(document.documentElement).fontSize) / 12,
    ),
  );
  canvas.width = Math.round(268 * scale);
  canvas.height = Math.round(62 * scale);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.roundRect(1, 1, 266, 60, 7);
  ctx.fillStyle = "#101821";
  ctx.fill();
  ctx.strokeStyle = "#73ded5";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = "#78eade";
  for (const [index, height] of [8, 20, 30, 15, 23, 9].entries()) {
    ctx.fillRect(13 + index * 4, 31 - height / 2, 2.5, height);
  }
  const line = (text: string, y: number, font: string, color: string) => {
    ctx.font = font + ' "Segoe UI", sans-serif';
    ctx.fillStyle = color;
    const chars = Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 120);
    let value = chars.join("");
    while (ctx.measureText(value).width > 207 && chars.length) {
      chars.pop();
      value = chars.join("") + "…";
    }
    ctx.fillText(value, 47, y);
  };
  line(title || "Untitled", 26, "bold 15px", "#ffffff");
  line(detail, 46, "13px", "#b7c8dc");
  return canvas;
}

function dragOrigin(data: DataTransfer, songs: Song[], origin?: Origin) {
  data.effectAllowed = "copy";
  if (songs.some((t) => t.unavailable && !elsewhere(t))) {
    data.setData(recoveryType, "1");
  } else if (origin && "deck" in origin) {
    data.setData(deckType(origin.deck), "1");
  } else if (origin?.fixed) {
    data.setData(fixedType(origin.list.key), "1");
  } else if (origin) {
    data.effectAllowed = "copyMove";
    data.setData(listType(origin.list.key), "1");
    data.setData(positionType, String(origin.index));
  }
}

/** With several picked rows, a playlist takes all and a deck the one held. */
export function grabTrack(
  data: DataTransfer,
  song: Song,
  origin?: Origin,
  songs = [song],
) {
  roomDrags.set(data, songs);
  const room = sharedOrigin(song);
  data.setData(
    musicType,
    song.vaultEntry ? "vault:" + song.id : room?.token || song.id,
  );
  if (song.listRow) {
    const { key, row } = song.listRow;
    data.setData(rowType, JSON.stringify({ key, row }));
  }
  if (songs.length > 1 || elsewhere(song)) {
    held = { songs };
    data.setData(heldType, "1");
  }
  dragOrigin(data, songs, origin);
  if (song.room_row) data.effectAllowed = "copyMove";
  const shown = creditOf(song);
  const card =
    songs.length > 1
      ? dragCard(songs.length + " tracks", shown.title)
      : dragCard(shown.title, shown.artist || "Unknown artist");
  if (card) data.setDragImage(card, 8, 8);
  return card;
}
export function grabCrate(data: DataTransfer, crate: ElsewhereList) {
  held = { songs: [], crate };
  data.setData(heldType, "1");
  data.effectAllowed = "copy";
  return dragCard(crate.title, crate.name);
}
/** Say why nothing happened, unless it was put back where it came from. */
export function refused(from: Element, under: Element) {
  const at = under.closest(".songs,.sourceList" + (held.crate ? ",.deck" : ""));
  if (at && !from.contains(under)) complain("Drop on one of your playlists");
}

/** Own tracks by their file here. The others come with a label. */
async function resolve(selection: Song[]) {
  // Dragging keeps the playlist reference even while the deck can borrow it.
  const songs = selection.map(originalRow);
  const rows: Row[] = [];
  for (const t of songs) {
    if (t.vaultEntry || t.friendPlay) {
      const [id, label] = rowOf(t);
      rows.push([await cloudReference(t, id), label]);
    } else rows.push(elsewhere(t) ? rowOf(t) : [await exactId(t.id), {}]);
  }
  const own = songs.some((t) => elsewhere(t) || t.friendPlay || t.vaultEntry)
    ? await send<(string | null)[]>("playlist", { action: "own", rows })
    : rows.map(([id]) => id);
  return {
    ids: rows.map(([id], i) => own[i] ?? id),
    labels: Object.fromEntries(rows.filter((_, i) => own[i] === null)),
  };
}
/** Returns the rows that went in. */
export async function addRows(
  list: Playlist,
  songs: Song[],
  anchor?: Placement,
  duplicates: "ask" | "skip" = "ask",
) {
  const { ids: all, labels } = await resolve(songs);
  if (list.overlay && Object.keys(labels).length)
    throw Error("“" + list.name + "” takes only tracks on this computer");
  const ids =
    duplicates === "skip"
      ? uniqueAdds(list.ids, all)
      : await confirmAdditions(list, all);
  if (!ids.length) return ids;
  if (list.overlay) await saveAddition(list, ids, undefined, anchor);
  else
    await send("playlist", {
      action: "insert",
      key: list.key,
      ids,
      anchor,
      labels,
      allow_duplicates: uniqueAdds(list.ids, ids).length !== ids.length,
    });
  return ids;
}
async function heldTracks({ crate, songs }: Held) {
  if (!crate) return songs;
  if (crate.loaded === false) complain("Reading “" + crate.title + "”…");
  const tracks = isComputer(crate.owner)
    ? computerTracks(crate)
    : await sharedTracks(crate);
  if (!tracks.length) throw Error("No tracks in “" + crate.title + "”");
  return tracks;
}
/** Make a playlist of what was dropped beside the DJ's own. */
export async function newPlaylist(lists: Playlist[], from = held) {
  const { crate } = from;
  const { ids, labels } = await resolve(await heldTracks(from));
  const name = crate ? freeName(crate.title, lists) : playlistName(lists);
  await send("playlist", { action: "create", name, ids, labels });
  complain("Added “" + name + "”");
}

export async function saveAddition(
  list: Playlist,
  id: string | string[],
  from?: number,
  target?: Placement | "remove",
) {
  const rows = changeAdditions(list, id, from, target);
  const { source, stamp, revision } = list.overlay!;
  await send("playlist", {
    action: "additions",
    key: list.key,
    source,
    stamp,
    revision,
    rows,
  });
}

function added(list: Playlist, count: number) {
  const many = count === 1 ? "" : count + " tracks ";
  return (
    "Added " +
    many +
    "to " +
    list.name +
    (list.overlay ? " · Only in Selecta" : "")
  );
}

async function dropFiles(
  data: DataTransfer,
  list: Playlist,
  anchor?: Placement,
) {
  const result = await importDrop(data);
  const ids = await confirmAdditions(list, result.ids);
  if (!ids.length) return;
  try {
    if (list.overlay) await saveAddition(list, ids, undefined, anchor);
    else
      await send("playlist", {
        action: "insert",
        allow_duplicates: uniqueAdds(list.ids, ids).length !== ids.length,
        key: list.key,
        ids,
        anchor,
      });
  } catch (error) {
    throw Error(dropSummary(result) + ". " + String(error));
  }
  complain(dropSummary(result, added(list, ids.length)));
  return ids[0];
}

// Validate the occurrence before resolving a linked track. A second copy can
// have the same track ID and its own note, even if the list still looks equal.
function sourceRow(
  data: DataTransfer,
  list: Playlist,
  track: string,
  anchor?: Placement,
) {
  const from = movingRow(data, list)
    ? Number(data.getData(positionType))
    : undefined;
  const row = from === undefined ? undefined : draggedRow(data)?.row;
  if (
    (from !== undefined &&
      (list.ids[from] !== track || list.rows?.[from] !== row)) ||
    anchor?.index === -1
  )
    throw Error("The playlist changed. Drop the track again.");
  return { from, row };
}

export async function placeTrack(
  data: DataTransfer,
  list: Playlist,
  anchor?: Placement,
) {
  // Read the native drag payload before awaiting any background import.
  if (!acceptsPlaylist(data, list)) return;
  if (hasFiles(data)) return dropFiles(data, list, anchor);
  if (holds(data) && !movingRow(data, list)) {
    const ids = await addRows(list, await heldTracks(held), anchor);
    if (ids.length) complain(added(list, ids.length));
    return ids[0];
  }
  return placeSong(data, list, anchor);
}

async function placeSong(
  data: DataTransfer,
  list: Playlist,
  anchor?: Placement,
) {
  const track = data.getData(musicType);
  if (!track) return;
  const { from, row } = sourceRow(data, list, track, anchor);
  // Dropped back on itself.
  if (from !== undefined && anchor?.index === from) return;
  const id = await exactId(track);
  if (from === undefined && !(await confirmAdditions(list, [id], track)).length)
    return;
  if (list.overlay) await saveAddition(list, id, from, anchor);
  else
    await send("playlist", {
      action: "place",
      allow_duplicates: from === undefined && list.ids.includes(id),
      key: list.key,
      id,
      anchor,
      from,
      row,
    });
  complain(
    (from === undefined ? "Added to " : "Moved in ") +
      list.name +
      (list.overlay ? " · Only in Selecta" : ""),
  );
  return id;
}
