import { useContext, useMemo } from "react";
import { complain, offerUndo, type Song } from "./api";
import { isFavorite } from "./favorite-mix";
import { Icon } from "./icons";
import { changeFavoriteMix, MixContext } from "./mix-context";
import { mixRows } from "./mix-rows";

const none: Parameters<typeof mixRows>[0] = [];

/** The favorite mixes as a list of tracks, newest mix first. */
export function useMixSource(
  source: string,
  library: ReadonlyMap<string, Song>,
) {
  const { groups } = useContext(MixContext);
  const enabled = source === "mixes";
  const mixes = enabled ? groups : none;
  return useMemo(
    () => (enabled ? mixRows(mixes.filter(isFavorite), library) : undefined),
    [enabled, mixes, library],
  );
}

export function MixStar({
  row: { mix },
  title,
  active,
}: {
  row: NonNullable<Song["mixRow"]>;
  title: string;
  active: boolean;
}) {
  function remove() {
    try {
      if (changeFavoriteMix(mix, false))
        offerUndo({
          text: "Mix removed from favorites",
          undo: async () => {
            changeFavoriteMix(mix, true);
          },
        });
    } catch {
      complain("Could not save the mix mark on this device");
    }
  }
  return (
    <button
      type="button"
      className="bare trackStar"
      aria-pressed
      aria-label={"Favorite mix · " + title}
      data-hint="Remove from favorites"
      tabIndex={active ? 0 : -1}
      onClick={remove}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") e.stopPropagation();
      }}
    >
      <Icon name="star" size={14} fill />
    </button>
  );
}
