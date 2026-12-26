import { sharedOrigin } from "./shared-browser";
import { uniqueAdds } from "./library-drop";
import { confirmAdditions } from "./playlist-duplicates";
import { complain, send, type Song } from "./api";
import { hasFiles, importDrop, dropSummary } from "./explorer";
import { exactId } from "./rekordbox";
import type { Playlist } from "./music";
import { changeAdditions, type Placement } from "./playlist-additions";

export const musicType = "application/x-selecta-desktop-track";
const recoveryType = "application/x-selecta-missing-audio";
const sharedType = "application/x-selecta-room-track";
const positionType = "application/x-selecta-desktop-occurrence";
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

export function acceptsTrack(data: DataTransfer, deck: number) {
  return (
    hasFiles(data) ||
    (data.types.includes(musicType) && !data.types.includes(deckType(deck)))
  );
}
export function acceptsPlaylist(data: DataTransfer, list: Playlist) {
  return (
    (list.overlay != null || list.key.startsWith("mine-")) &&
    (hasFiles(data) || data.types.includes(musicType)) &&
    !data.types.includes(recoveryType) &&
    !data.types.includes(sharedType) &&
    !data.types.includes(fixedType(list.key))
  );
}
export function movingRow(data: DataTransfer, list: Playlist) {
  return data.types.includes(listType(list.key));
}

function dragCard(t: Song) {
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
  line(t.title || "Untitled", 26, "bold 15px", "#ffffff");
  line(t.artist || "Unknown artist", 46, "13px", "#b7c8dc");
  return canvas;
}

export function grabTrack(data: DataTransfer, song: Song, origin?: Origin) {
  const room = sharedOrigin(song);
  data.setData(musicType, room?.token ?? song.id);
  if (song.remote) data.setData(sharedType, "1");
  data.effectAllowed = "copy";
  if (song.unavailable) {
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
  const card = dragCard(song);
  if (card) data.setDragImage(card, 8, 8);
  return card;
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

export async function placeTrack(
  data: DataTransfer,
  list: Playlist,
  anchor?: Placement,
) {
  // Read the native drag payload before awaiting any background import.
  if (!acceptsPlaylist(data, list)) return;
  if (hasFiles(data)) {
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
    complain(
      dropSummary(
        result,
        "Added " +
          (ids.length === 1 ? "" : ids.length + " tracks ") +
          "to " +
          list.name +
          (list.overlay ? " · Only in Selecta" : ""),
      ),
    );
    return ids[0];
  }
  const track = data.getData(musicType);
  if (!track) return;
  const from = movingRow(data, list)
    ? Number(data.getData(positionType))
    : undefined;
  if ((from !== undefined && list.ids[from] !== track) || anchor?.index === -1)
    throw Error("The playlist changed. Drop the track again.");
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
    });
  complain(
    (from === undefined ? "Added to " : "Moved in ") +
      list.name +
      (list.overlay ? " · Only in Selecta" : ""),
  );
  return id;
}
