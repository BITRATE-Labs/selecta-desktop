import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Room, RoomPointer } from "./api";
import type { Pane } from "./layout";
import { Icon } from "./icons";
import { Flyout } from "./library-menus";
import { savedName } from "./name-step";
import { annotationPlaces } from "./pointers";
import { onOwnPing, sendPing, useRoomFeed } from "./public-rooms";
import { roleName } from "./api";
import { PingPin } from "./room-annotations";
import { RoomPen } from "./room-drawing";
import { djColor } from "./room-identity";

type At = { x: number; y: number };
export const pingKeys = "Alt + click";

/** Whether other DJs can see a ping. */
export function useCanPing() {
  const { live, settings, access } = useRoomFeed();
  return live && !!settings?.annotations && access !== "listener";
}

/** In a right-click menu. It points at the spot under the menu's corner. */
export function PingRow({ at, close }: { at: At; close: () => void }) {
  if (!useCanPing()) return null;
  return (
    <button
      type="button"
      className="bare"
      data-id="ping-here"
      onClick={(e) => {
        const menu = e.currentTarget.closest("dialog")!;
        const places = annotationPlaces(at.x, at.y, menu);
        close();
        if (places) sendPing(places);
      }}
    >
      <Icon name="ping" size={14} />
      Ping <kbd>{pingKeys}</kbd>
    </button>
  );
}

/** A right-click on a part of the desk without a menu of its own. */
export function PaneMenu({
  pane,
  at,
  close,
  arrange,
}: {
  pane: Pane;
  at: At;
  close: () => void;
  arrange: () => void;
}) {
  return (
    <Flyout at={at} label={pane} close={close}>
      <div className="trackOptions">
        <PingRow at={at} close={close} />
        <button
          type="button"
          className="bare"
          data-id="pane-layout"
          onClick={() => {
            close();
            arrange();
          }}
        >
          <Icon name="settings" size={14} />
          {pane} layout…
        </button>
      </div>
    </Flyout>
  );
}

const nothing = () => {};
/** Alone, a ping only shows here. */
export const PingAlone = () => (
  <RoomPen
    alone
    me="solo"
    color={djColor({ role: "dj-1" })}
    visible={false}
    armed={null}
    arm={nothing}
    canPin={false}
    compose={nothing}
  />
);

/** Your own pings, at once. The room only sends you those of others. */
export function OwnPings({ room }: { room?: Room | null }) {
  const [pings, show] = useState<
    { id: number; places: RoomPointer["places"] }[]
  >([]);
  useEffect(() => {
    let id = 0;
    return onOwnPing((places) => {
      const ping = { id: ++id, places };
      show((old) => [...old, ping]);
      window.setTimeout(
        () => show((old) => old.filter((p) => p !== ping)),
        1600,
      );
    });
  }, []);
  const me = room?.group?.people.find((p) => p.role === room.role);
  return createPortal(
    <div className="roomMessages" data-agent-secret>
      {pings.map(({ id, places }) => (
        <PingPin
          key={id}
          places={places}
          color={djColor(me ?? { role: "dj-1" })}
          name={me ? roleName(me.role, room!.group) : savedName() || "You"}
        />
      ))}
    </div>,
    document.body,
  );
}
