import { useLayoutEffect, useRef, useState } from "react";
import { send } from "./api";
import { publicCode } from "./room-link";
import { browserStage } from "./stage-live-adapter";
import { drawListenerLink } from "./stream-layout";
import type { VisualDesk } from "./visuals-control";

// Program outlives the Visuals workspace but not this app session. The room
// is never serialized into a layout, preset or preference.
let publishedRoom: string | undefined;
export function useListenerLink(
  room: string | undefined,
  draft: boolean,
  program: boolean,
  warn: (text: string) => void,
) {
  const [chosen, choose] = useState(publishedRoom);
  const [granted, grant] = useState(publishedRoom);
  const preview = draft && chosen === room ? chosen : undefined;
  const live = program && granted === room ? granted : undefined;
  useLayoutEffect(() => {
    if (chosen && !preview) choose(undefined);
    if (granted && !live) grant(undefined);
    if (publishedRoom === live) return;
    publishedRoom = live;
    if (browserStage) {
      browserStage.listenerRoom = live;
      return;
    }
    void send("visuals", {
      action: "listener_link",
      room: live ?? "",
      code: live && publicCode(live),
    }).catch(() => {
      if (live !== publishedRoom) return;
      publishedRoom = undefined;
      grant(undefined);
      warn("Couldn’t update the listener link. Check Program and try again.");
    });
  }, [chosen, granted, preview, live, warn]);
  return {
    available: !!room,
    code: preview && publicCode(preview),
    pending: preview !== live,
    enable: (on: boolean) => choose(on ? room : undefined),
    commit: () => grant(preview),
  };
}

export function ListenerOption({ desk }: { desk: VisualDesk }) {
  const link = desk.listener;
  if (!desk.draft.streamPreset) return null;
  return (
    <label className="check streamListener" data-agent-secret>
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
      Show listener link
      {!link.available && <small>Public rooms only</small>}
      {link.pending && <small>Apply with Take</small>}
    </label>
  );
}

/** Only the private monitor gets a preview before Take. */
export function ListenerPreview({ code }: { code: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    ctx.clearRect(0, 0, 1280, 720);
    drawListenerLink(ctx, code);
  }, [code]);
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
