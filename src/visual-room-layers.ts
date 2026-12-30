import { useLayoutEffect, useRef, useState } from "react";
import { send } from "./api";
import { publicCode } from "./room-link";
import { browserStage } from "./stage-live-adapter";
import type { Program, Venue, VisualScene } from "./visual-show";

// Program may change clips on its own. Only a DJ's Take can change where
// an invitation is displayed, unhide it or change its destination.
const layerKeys = new WeakMap<VisualScene, string | undefined>();
function layerKey(layout?: VisualScene) {
  if (!layout) return;
  if (layerKeys.has(layout)) return layerKeys.get(layout);
  // The desk serializes object fields in a different order. Compare actual
  // settings and paint order once per immutable layout, including after reload.
  const visible = layout.zones.flatMap((z, i) =>
    z.content === "room-code" && !z.bypassed && z.opacity !== 0
      ? [
          [
            i,
            Object.keys(z)
              .sort()
              .map((k) => [k, z[k]]),
          ],
        ]
      : [],
  );
  const key = visible.length ? JSON.stringify(visible) : undefined;
  layerKeys.set(layout, key);
  return key;
}

type Grant = { room: string; key: string; revision: number };
const approved: Partial<Record<Venue, Grant>> = {};

export function useRoomLayers(
  venue: Venue,
  room: string | undefined,
  program: Program | undefined,
  ready: boolean,
  warn: (message: string) => void,
) {
  const [grant, setGrant] = useState(approved[venue]);
  const currentRoom = useRef(room);
  const key = layerKey(program?.layout);
  const revision = program?.revision;
  useLayoutEffect(() => {
    currentRoom.current = room;
    if (!grant) return;
    if (room !== grant.room || (ready && key !== grant.key)) {
      delete approved[venue];
      setGrant(undefined);
      if (browserStage) {
        if (browserStage.roomLayers) delete browserStage.roomLayers[venue];
      } else if (room !== grant.room) {
        void send("visuals", {
          action: "listener_link",
          venue,
          room: "",
        }).catch(() => warn("Couldn’t hide the room code."));
      }
      return;
    }
    // On a fade the outgoing scene can only show the same unchanged layer.
    const link = browserStage?.roomLayers?.[venue];
    if (ready && revision && link && link.room === room && key === grant.key)
      link.last = revision;
  }, [venue, grant, room, ready, key, revision, warn]);

  function needsTake(layout: VisualScene) {
    const next = layerKey(layout);
    return !!(room && next && (next !== grant?.key || grant.room !== room));
  }

  async function commit(layout: VisualScene, revision: number) {
    const key = layerKey(layout);
    if (!room || !key || room !== currentRoom.current || !needsTake(layout))
      return;
    const code = publicCode(room);
    if (!code) return;
    const next = { room, key, revision };
    if (browserStage) {
      (browserStage.roomLayers ??= {})[venue] = {
        room,
        code,
        first: revision,
        last: revision,
      };
    } else {
      try {
        await send("visuals", {
          action: "listener_link",
          venue,
          room,
          code,
          revision,
        });
      } catch {
        warn("Couldn’t show the room code. Try Take again.");
        return;
      }
    }
    approved[venue] = next;
    setGrant(next);
  }
  return { needsTake, commit };
}
