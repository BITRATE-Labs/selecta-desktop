import { complain, offerUndo, type Library, type Song } from "./api";
import { Icon } from "./icons";
import { useHidden, changeHidden } from "./use-hidden";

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
  const hide = !hidden.has(row);
  const action = hide ? "hide" : "unhide";
  return (
    <button
      type="button"
      className="bare"
      data-id={action + "-tracks"}
      onClick={() => {
        close();
        save(hidden.keys(bulk ?? [row], hide), hide);
      }}
    >
      <Icon name={action} size={14} />
      {hide ? "Hide" : "Unhide"}
    </button>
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
