import { DeskAnalytics } from "../analytics-ui";
import { desktopSetup } from "../first-run";
import { touchSetting } from "../settings-store";
import { RoomToast } from "../room-toast";
import { rememberSimple, simpleWanted, Visit } from "../heard";
import type { useLayout } from "../layout";
import { ListenDesk } from "../listen-desk";
import { ViewerDesk } from "../viewer-desk";
import { deskInvite } from "../room-link";
import { useState, useEffect } from "react";
import { type Snapshot, type Library, listening } from "../api";
import { RoomSetup } from "../session";
import { rejoining } from "../public-rooms";

import type { Panel, ShowPanel } from "./panels";
import type { deckSongs } from "./deck-tracks";

export function useListener() {
  const [visit] = useState(() => new Visit());
  // A six-character room link always joins as a listener.
  const [invited] = useState(() => deskInvite(location.hash)?.length === 6);
  // A link opens on the decks, whatever this device showed last time.
  const [simple, setSimple] = useState(() => !invited && simpleWanted());
  return { simple, setSimple, visit, invited };
}

export function useEndedRoom(
  s: Snapshot | undefined,
  menuOpen: (open: boolean) => void,
  show: ShowPanel,
) {
  const ended = s?.room?.group?.ended;
  useEffect(() => {
    if (ended) {
      menuOpen(false);
      show("room");
    }
  }, [ended, menuOpen, show]);
}

export function listenerMode(
  { simple, setSimple, visit, invited }: ReturnType<typeof useListener>,
  s: Snapshot | undefined,
  modal: Panel,
) {
  // Only on the website: the installed app keeps its library in view.
  const canSimplify =
    !desktopSetup &&
    !!s &&
    visit.simple(s, (invited && modal === "room") || rejoining(), simple);
  const chooseSimple = (on: boolean) => {
    if (rememberSimple(on)) touchSetting("listen.view");
    setSimple(on);
  };
  return {
    simple,
    canSimplify,
    chooseSimple,
    // Whoever came by a link watches. A DJ who listens from the app keeps the
    // whole desk, to play a track of their own once they are let in.
    simpleView: canSimplify && (simple || invited),
  };
}

export function roomState(s: Snapshot) {
  const { room, review } = s;
  const live = !!room && room.role !== "solo" && !review;
  const listener = live && !!listening(s);
  const joined = live && room?.group && !room.group.ended ? room : undefined;
  return { live, listener, joined, canEditTracks: !review && !listener };
}

export function Listener({
  s,
  songs,
  view,
  simple,
  chooseSimple,
  modal,
  close,
  lib,
  notice,
  say,
}: {
  s: Snapshot;
  songs: ReturnType<typeof deckSongs>;
  view: ReturnType<typeof useLayout>;
  simple: boolean;
  chooseSimple: (on: boolean) => void;
  modal: Panel;
  close: () => void;
  lib: Library;
  notice: string;
  say: (text: string) => void;
}) {
  const { room, review } = s,
    ended = room?.group?.ended;
  const live = !!room && room.role !== "solo" && !review;
  return (
    <>
      {simple || ended ? (
        <ListenDesk s={s} songs={songs} showDecks={() => chooseSimple(false)} />
      ) : (
        <ViewerDesk
          s={s}
          songs={songs}
          view={view}
          showPlayer={() => chooseSimple(true)}
        />
      )}
      {modal === "room" && room && !ended && (
        <RoomSetup close={close} s={s} lib={lib} />
      )}
      {live && room.online && <RoomToast room={room} hidden={!!notice} />}
      {notice && (
        <div className="toast" role="status" onClick={() => say("")}>
          {notice}
        </div>
      )}
      <DeskAnalytics snapshot={s} layout={simple ? "listen" : "watch"} />
    </>
  );
}
