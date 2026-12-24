import type { Side, Song } from "./api";

export function providerReference(id: string) {
  if (/^ref:soundcloud:[1-9]\d{0,18}$/.test(id)) return "SoundCloud";
  if (/^ref:beatport:[1-9]\d{0,9}$/.test(id)) return "Beatport";
}
export function canDragSong(song: Song) {
  return !song.unavailable || !!song.beatport || !!providerReference(song.id);
}

export function recoveryDeck(
  entry: { track?: string; deck?: Side },
  track: string | undefined,
  free?: Side,
) {
  return entry.track && entry.track === track ? (entry.deck ?? free) : free;
}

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
