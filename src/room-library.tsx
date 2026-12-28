import { useEffect, useRef, useState } from "react";
import { complain, type Snapshot } from "./api";
import { desktop } from "./computers";
import { useRoomFeed } from "./public-rooms";
import {
  openSharing,
  setRoomShare,
  useRoomShare,
  useSharingRoom,
} from "./sharing";
import { Pop } from "./widgets";

function useChoice() {
  const room = useSharingRoom();
  const shared = useRoomShare();
  const [saving, set] = useState(false);
  const choose = async (on: boolean) => {
    set(true);
    try {
      await setRoomShare(on, room);
    } catch (e) {
      complain(e);
    } finally {
      set(false);
    }
  };
  return { room, shared, saving, choose };
}

export function PersonalLibrary() {
  const { room, shared, saving, choose } = useChoice();
  const { access, live } = useRoomFeed();
  if (!desktop() || !access || access === "listener" || !live) return null;
  return (
    <div className="myRoomLibrary" data-sharing={shared || undefined}>
      <h4>My library</h4>
      <label className="check">
        <input
          type="checkbox"
          data-id="room-library"
          disabled={!room || saving}
          checked={shared}
          onChange={(e) => void choose(e.target.checked)}
        />
        Share all unlocked tracks with DJs until I leave
      </label>
      <p>
        {shared
          ? "DJs can browse, preview and load tracks."
          : "You can still share individual tracks and playlists."}
      </p>
      <button type="button" className="bare" onClick={() => openSharing("all")}>
        Sharing permissions
      </button>
    </div>
  );
}

/** The host can invite. Only a local gesture can grant access. */
export function LibraryInvitation({ s, busy }: { s: Snapshot; busy: boolean }) {
  const { room, shared, saving, choose } = useChoice();
  const { access, live, settings } = useRoomFeed();
  const seen = useRef(0);
  const [invite, show] = useState(0);
  const ask = settings?.ask_library;
  const ready = !!room && !!s.room?.online && live && desktop();
  const dj =
    access === "member" || access === "moderator" || access === "owner";
  const playing = s.view.board.decks.some(
    (d) => d.playing && d.owner === s.room?.role,
  );
  useEffect(() => {
    if (!ready || !dj || seen.current === room || ask == null) return;
    // The owner's creation settings arrive just after the initial roster.
    if (access === "owner" && !ask) return;
    seen.current = room;
    if (ask && !shared && !playing) show(room);
  }, [room, ready, dj, access, ask, shared, playing]);
  useEffect(() => {
    if (!ready || !dj || !ask || shared || playing) show(0);
  }, [ready, dj, ask, shared, playing]);
  if (!ready || busy || !ask || !dj || invite !== room || shared || playing)
    return null;
  const close = () => show(0);
  return (
    <Pop title="Share your library with the DJs?" close={close}>
      <p>
        DJs can browse, preview and load unlocked tracks until you leave. This
        does not grant downloads or change saved permissions.
      </p>
      <div className="roomButtons">
        <button
          data-id="room-library-decline"
          onClick={close}
          disabled={saving}
        >
          No thanks
        </button>
        <button
          data-id="room-library-accept"
          onClick={() => void choose(true)}
          disabled={saving}
        >
          Share for this room
        </button>
      </div>
    </Pop>
  );
}
