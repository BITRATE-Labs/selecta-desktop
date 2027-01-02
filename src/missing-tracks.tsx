import { setSetting, useSetting } from "./settings-store";
import type { Song } from "./api";
import { canDragSong } from "./deck-drop";

export const useMissing = () => useSetting("library.missing");
export const showMissing = (value: boolean) =>
  setSetting("library.missing", value);

const listed = (t: Song) => t.remote || t.friendIssue || canDragSong(t);
export function listedCount(rows: Song[]) {
  let count = 0;
  for (const row of rows) if (listed(row)) count++;
  return count;
}

/** The rows to list, and those with no file here and no way to get one. */
export function withoutMissing(rows: Song[], show: boolean) {
  const missing = rows.filter((t) => !listed(t));
  return {
    rows: show || !missing.length ? rows : rows.filter(listed),
    missing,
  };
}

export function MissingTracks({ id, count }: { id: string; count: number }) {
  const show = useMissing();
  if (!count) return null;
  const action = show ? "Hide" : "Show";
  return (
    <p className="missingTracks">
      {count.toLocaleString()} missing {count === 1 ? "track" : "tracks"}
      <button
        type="button"
        data-id={"missing-" + id}
        aria-label={action + " missing tracks"}
        onClick={() => showMissing(!show)}
      >
        {action}
      </button>
    </p>
  );
}
