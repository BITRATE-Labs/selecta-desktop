import { useMemo, useState } from "react";
import { type Library, send, songMap, complain } from "./api";
import type { Playlist } from "./music";
import { Icon } from "./icons";
import { Pop } from "./pop";
import { useHidden, getHidden } from "./use-hidden";

export type PlaylistLocks = {
  key: string;
  name: string;
  ids: string[];
  skipped: number;
};

function canUnlock(
  lib: Library,
  song: Library["songs"][number],
  hidden: ReturnType<typeof getHidden>,
) {
  const id = song.id;
  const cause = lib.catalog?.private_from?.[id];
  if (
    song.privateList ||
    (cause && lib.catalog?.private_lists?.includes(cause))
  )
    return false;
  return (
    !hidden.has(song) &&
    !song.unavailable &&
    !song.remote &&
    /^[a-f0-9]{64}$/i.test(id)
  );
}

function selection(
  lib: Library,
  list: Playlist,
  hidden: ReturnType<typeof getHidden>,
) {
  const tracks = songMap(lib.songs);
  const ids: string[] = [];
  let skipped = 0;
  for (const id of new Set(list.ids)) {
    const song = tracks.get(id);
    if (!song || (!song.privateTrack && !song.privateList)) continue;
    if (!canUnlock(lib, song, hidden)) skipped++;
    else ids.push(id);
  }
  return { key: list.key, name: list.name, ids, skipped };
}

export function UnlockOption({
  lib,
  list,
  open,
}: {
  lib: Library;
  list: Playlist;
  open: (job: PlaylistLocks) => void;
}) {
  const hidden = useHidden(lib);
  const job = useMemo(() => selection(lib, list, hidden), [lib, list, hidden]);
  if (!job.ids.length) return null;
  return (
    <button className="bare" data-id="unlock-tracks" onClick={() => open(job)}>
      <Icon name="unlock" /> Unlock tracks…{" "}
      <small>{job.ids.length.toLocaleString()}</small>
    </button>
  );
}

export function UnlockTracks({
  job,
  close,
  lib,
}: {
  job: PlaylistLocks;
  close: () => void;
  lib: Library;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = job.ids.length;
  const title =
    count === 1
      ? "Unlock 1 track?"
      : "Unlock " + count.toLocaleString() + " tracks?";
  async function apply() {
    if (busy) return;
    setBusy(true);
    try {
      const hidden = getHidden(lib);
      if (job.ids.some((id) => hidden.hasId(id)))
        throw Error("The selection changed. Review the playlist again.");
      await send("privacy", {
        action: "unlock_tracks",
        private: false,
        key: job.key,
        ids: job.ids,
      });
      complain(
        count === 1
          ? "Track unlocked"
          : count.toLocaleString() + " tracks unlocked",
      );
      close();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <Pop title={title} dismissal={busy ? "locked" : "any"} close={close}>
      <div className="unlockTracks">
        <strong>{job.name}</strong>
        <p>
          Unlocking applies across your library. Room previews and shared
          playlists can include {count === 1 ? "this track" : "these tracks"}.
        </p>
        {!!job.skipped && (
          <p>
            {job.skipped.toLocaleString()}{" "}
            {job.skipped === 1 ? "other track stays" : "other tracks stay"}{" "}
            private.
          </p>
        )}
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        <div className="line">
          <button disabled={busy} data-id="cancel-unlock" onClick={close}>
            Cancel
          </button>
          <span className="grow" />
          <button
            disabled={busy}
            className="primary"
            data-id="confirm-unlock"
            onClick={() => void apply()}
          >
            {busy
              ? "Unlocking…"
              : count === 1
                ? "Unlock track"
                : "Unlock tracks"}
          </button>
        </div>
      </div>
    </Pop>
  );
}
