import { useLayoutEffect, useRef, useState } from "react";
import { send } from "./api";
import { publicCode } from "./room-link";
import { browserStage } from "./stage-live-adapter";
import { drawListenerLink } from "./stream-layout";
import type { VisualDesk } from "./visuals-control";

// Program outlives the Visuals workspace but not this app session. The room
// is never serialized into a layout, preset or preference.
type Invite = { room: string; join: boolean };
let publishedRoom: Invite | undefined;
export function useListenerLink(
  room: string | undefined,
  draft: boolean,
  program: boolean,
  warn: (text: string) => void,
) {
  const [chosen, choose] = useState(publishedRoom);
  const [granted, grant] = useState(publishedRoom);
  const preview = draft && chosen?.room === room ? chosen : undefined;
  const live = program && granted?.room === room ? granted : undefined;
  useLayoutEffect(() => {
    if (chosen && !preview) choose(undefined);
    if (granted && !live) grant(undefined);
    if (publishedRoom === live) return;
    publishedRoom = live;
    if (browserStage) {
      browserStage.listenerRoom = live?.room;
      browserStage.listenerJoin = live?.join;
      return;
    }
    void send("visuals", {
      action: "listener_link",
      room: live?.room ?? "",
      code: live && publicCode(live.room),
      join: live?.join,
    }).catch(() => {
      if (live !== publishedRoom) return;
      publishedRoom = undefined;
      grant(undefined);
      warn("Couldn’t update the room link. Try Take again.");
    });
  }, [chosen, granted, preview, live, warn]);
  return {
    available: !!room,
    code: preview && publicCode(preview.room),
    join: preview?.join ?? false,
    pending: preview?.room !== live?.room || preview?.join !== live?.join,
    enable: (on: boolean, join = false) =>
      choose(on && room ? { room, join } : undefined),
    commit: () => grant(preview),
  };
}

export function ListenerOption({ desk }: { desk: VisualDesk }) {
  const link = desk.listener;
  if (!desk.draft.streamPreset) return null;
  return (
    <div className="streamListener" data-agent-secret>
      <label className="check">
        <input
          type="checkbox"
          data-id="stream-listener"
          disabled={!link.available || desk.pending}
          checked={!!link.code}
          onChange={(e) => {
            desk.stopAuto();
            link.enable(e.target.checked);
          }}
        />
        Show room link
      </label>
      {link.code && (
        <div className="vjPaces" role="group" aria-label="Room link">
          {(["Watch", "OpenDex"] as const).map((label, i) => (
            <button
              key={label}
              type="button"
              data-id={i ? "stream-join" : "stream-watch"}
              aria-pressed={link.join === !!i}
              disabled={desk.pending}
              data-hint={i ? "Join as a DJ" : "Watch the decks as a listener"}
              onClick={() => {
                desk.stopAuto();
                link.enable(true, !!i);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {!link.available && <small>Public rooms only</small>}
      {link.pending && <small>Apply with Take</small>}
    </div>
  );
}

/** Only the private monitor gets a preview before Take. */
export function ListenerPreview({
  code,
  join,
}: {
  code: string;
  join: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    ctx.clearRect(0, 0, 1280, 720);
    drawListenerLink(ctx, code, join);
  }, [code, join]);
  return (
    <canvas
      className="streamPreview"
      width={1280}
      height={720}
      ref={canvas}
      aria-hidden
    />
  );
}
