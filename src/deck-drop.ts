import type { Song } from "./api";

export function deckTrack(
  id: string | undefined,
  songs: ReadonlyMap<string, Song>,
  bindings: Record<string, { id: string }> | undefined,
  selected: () => Song | undefined,
) {
  // Only a load button or shortcut may use the selection. An unreadable
  // DataTransfer returns an empty string, even if another row has focus.
  if (id === undefined) return selected();
  if (!id) return;
  // Preview can resolve a linked row while the pointer is crossing the desk.
  return songs.get(bindings?.[id]?.id ?? id);
}
