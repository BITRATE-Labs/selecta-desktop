import { creditOf } from "./display-credits";
import { complain, offerUndo, type Library, type Song } from "./api";
import { Icon } from "./icons";
import {
  useFavorites,
  changeFavorites,
  useHidden,
  changeHidden,
} from "./use-hidden";

export type Favorites = ReturnType<typeof useFavorites>;

function toggleFavorites(index: Favorites, tracks: Song[], add: boolean) {
  try {
    const { count, undo } = changeFavorites(index.keys(tracks, add), add);
    if (count && (tracks.length > 1 || !add)) {
      const label = count === 1 ? "Track" : count + " tracks";
      offerUndo({
        text: label + (add ? " added to favorites" : " removed from favorites"),
        undo,
      });
    }
  } catch {
    complain("Couldn’t save favorites on this device.");
  }
}

const favoriteLabel = (on: boolean) =>
  on ? "Remove from favorites" : "Add to favorites";

export function TrackStar({
  song,
  favorites,
  active,
}: {
  song: Song;
  favorites: Favorites;
  active: boolean;
}) {
  const on = favorites.has(song);
  return (
    <button
      type="button"
      className="bare trackStar"
      aria-pressed={on}
      aria-label={"Favorite · " + creditOf(song).title}
      data-hint={favoriteLabel(on)}
      tabIndex={active ? 0 : -1}
      onClick={(e) => {
        if (e.detail <= 1) toggleFavorites(favorites, [song], !on);
      }}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") e.stopPropagation();
      }}
    >
      <Icon name="star" size={14} fill={on} />
    </button>
  );
}

function save(keys: Iterable<string>, hide: boolean) {
  try {
    const { count, undo } = changeHidden(keys, hide);
    if (!count) return;
    const tracks = count === 1 ? "Track" : count + " tracks";
    offerUndo({ text: tracks + (hide ? " hidden" : " unhidden"), undo });
  } catch {
    complain("Couldn’t save hidden tracks on this device.");
  }
}

export function TrackVisibility({
  lib,
  row,
  bulk,
  close,
}: {
  lib: Library;
  row: Song;
  bulk?: Song[];
  close: () => void;
}) {
  const hidden = useHidden(lib);
  const favorites = useFavorites(lib);
  const targets = bulk ?? [row];
  const allStarred = targets.every(favorites.has);
  const hide = !hidden.has(row);
  const action = hide ? "hide" : "unhide";
  return (
    <>
      <button
        type="button"
        className="bare"
        data-id={allStarred ? "unfavorite-tracks" : "favorite-tracks"}
        onClick={() => {
          close();
          toggleFavorites(favorites, targets, !allStarred);
        }}
      >
        <Icon name="star" size={14} fill={allStarred} />
        {favoriteLabel(allStarred)}
      </button>
      <button
        type="button"
        className="bare"
        data-id={action + "-tracks"}
        onClick={() => {
          close();
          save(hidden.keys(targets, hide), hide);
        }}
      >
        <Icon name={action} size={14} />
        {hide ? "Hide" : "Unhide"}
      </button>
    </>
  );
}

// Keep no copies of metadata from rooms or other computers after they go
// offline. The DJ can still undo those choices without reconnecting.
export function AbsentTracks({ keys }: { keys?: string[] }) {
  if (!keys?.length) return null;
  return (
    <button
      type="button"
      className="bare"
      data-id="unhide-offline"
      onClick={() => save(keys, false)}
    >
      <Icon name="unhide" size={14} /> Unhide offline tracks ({keys.length})
    </button>
  );
}
