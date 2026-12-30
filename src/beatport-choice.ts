import type { Song } from "./library-data";
import { tagKey } from "./local-tags.ts";
import { canSuggestListing, validStoreId } from "./beatport-listings.ts";

// null means the DJ dismissed the suggestion. undefined follows enrichment.
// Use a separate track key so older desks can still read every manual tag.
type StorageArea = Pick<Storage, "getItem" | "setItem">;
export type StoreChoice = string | null | undefined;
const key = "selecta-beatport-listings-v1";
function read(store: StorageArea): Map<string, string | null> {
  const saved = JSON.parse(store.getItem(key) ?? "[]");
  if (
    !Array.isArray(saved) ||
    !saved.every(
      (item) =>
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === "string" &&
        (item[1] === null || validStoreId(item[1])),
    )
  )
    throw Error("Couldn’t read saved Beatport links.");
  return new Map(saved);
}

export function savedChoice(store: StorageArea, song: Song): StoreChoice {
  if (!canSuggestListing(song)) return;
  try {
    return read(store).get(tagKey(song));
  } catch {
    // Keep the editor available. A write must still fail on damaged storage.
    return null;
  }
}
export function chooseListing(
  store: StorageArea,
  song: Song,
  choice: StoreChoice,
) {
  if (!canSuggestListing(song) || (choice != null && !validStoreId(choice)))
    throw Error("Choose an available track and a Beatport link.");
  const map = read(store);
  if (choice === undefined) map.delete(tagKey(song));
  else map.set(tagKey(song), choice);
  store.setItem(key, JSON.stringify([...map]));
}

export function suggestedId(
  song: Song,
  choice: StoreChoice,
): string | undefined {
  if (validStoreId(song.beatport?.id)) return song.beatport.id;
  if (!canSuggestListing(song) || choice === null) return;
  const items = song.beatportListings;
  const id = choice ?? (items?.length === 1 ? items[0].id : undefined);
  if (validStoreId(id)) return id;
}
