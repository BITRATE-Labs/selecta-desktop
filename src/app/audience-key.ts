import { useEffect, useRef } from "react";
import { complain, send, type Snapshot } from "../api";
import { audienceMic } from "../mic-rules";
import { AudienceSwitch } from "../shortcut-hold";
import { listenForActivation } from "../shortcut-input";

function canBroadcast({ room, plan, review }: Snapshot) {
  if (review || (plan?.mic && plan.mic.who !== room?.role)) return false;
  return !room || room.role === "solo" || (room.online && !room.group?.ended);
}

/** Always scoped to the current DJ and audience. Never reissue an open
 * from a delayed confirmation dialog after the key has been released. */
export function useAudienceKey(s: Snapshot | undefined, blocked: boolean) {
  const mic = s && audienceMic(s);
  const room = s?.room;
  const enabled =
    "__TAURI_INTERNALS__" in window &&
    !!mic &&
    !blocked &&
    !mic.other &&
    canBroadcast(s);
  const state = useRef(mic);
  state.current = mic;
  const control = useRef<AudienceSwitch | undefined>(undefined);
  const live = mic?.live;
  useEffect(() => {
    if (!enabled) return;
    const input = new AudienceSwitch(
      (value) => send("local_audio", { side: 0, name: "mic", value }),
      complain,
    );
    control.current = input;
    const key = listenForActivation(
      "audience",
      () =>
        !document.querySelector(
          "dialog[open],.menuList,.tempoMenu,:popover-open",
        ),
      (style) => {
        const current = state.current;
        if (current && !current.other)
          return input.press(style, current.live, current.mode);
      },
    );
    const close = () => key.cancel();
    window.addEventListener("beforetoggle", close, true);
    return () => {
      window.removeEventListener("beforetoggle", close, true);
      key.dispose();
      control.current = undefined;
    };
  }, [
    enabled,
    room?.role,
    room?.invite,
    s?.audio.choice.microphone,
    s?.audio.choice.asio?.mic,
  ]);
  useEffect(() => {
    if (live !== undefined) control.current?.sync(live);
  }, [live, s?.token]);
}
