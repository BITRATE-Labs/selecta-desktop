// Practice: the desktop UI (../../src) on the browser desk. A click starts
// the audio (browsers require one) and the worklet's desk, then the desktop
// app renders into #root as it does on Windows.
import { deskInvite } from "../../src/room-link";
import { useEffect, useCallback, useRef, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { unsupported } from "./room";
import {
  start,
  capture,
  captured,
  drop,
  invoke,
  proofs,
  sounds,
  timings,
  type Load,
} from "./tauri";
import "./practice.css";
import { setLogoSource } from "../../src/dj-logo";

setLogoSource((ref) => "/dj/" + ref);

// web/check-practice.mjs reads the desk and the audio-thread load, and
// records the mix. It plays only through the UI.
const hook = window as {
  selectaLoad?: Load[];
  selectaRead?: typeof invoke;
  selectaCapture?: typeof capture;
  selectaCaptured?: typeof captured;
  selectaTimings?: typeof timings;
  selectaContext?: AudioContext;
  selectaSounds?: typeof sounds;
  selectaRoomDrop?: typeof drop;
  selectaProofs?: typeof proofs;
};
hook.selectaLoad = [];
hook.selectaRead = invoke;
hook.selectaCapture = capture;
hook.selectaCaptured = captured;
hook.selectaTimings = timings;
hook.selectaSounds = sounds;
hook.selectaRoomDrop = drop;
hook.selectaProofs = proofs;

function Start() {
  const [state, set] = useState<"idle" | "preparing" | string>("idle");
  const problem = unsupported();
  const started = useRef(false);
  const invitation = deskInvite(location.hash);
  const go = useCallback(async () => {
    if (started.current) return;
    started.current = true;
    set("preparing");
    try {
      hook.selectaContext = await start((l) => hook.selectaLoad!.push(l));
      await import("../../src/main.tsx");
      root.unmount();
    } catch (e) {
      set(String(e instanceof Error ? e.message : e));
    }
  }, []);
  useEffect(() => {
    if (invitation && !problem) void go();
  }, [invitation, problem, go]);
  return (
    <>
      <h1>Selecta{import.meta.env.MODE === "candidate" && " Candidate"}</h1>
      {problem ? (
        <p role="alert">{problem}</p>
      ) : state === "idle" ? (
        <button data-id="practice-start" autoFocus onClick={go}>
          Open decks
        </button>
      ) : state === "preparing" ? (
        <p role="status">Opening the decks…</p>
      ) : (
        <p role="alert">{state}</p>
      )}
      <p>
        <a href="./">Listen to a room</a>
      </p>
    </>
  );
}
const root = createRoot(document.getElementById("start")!);
root.render(
  <StrictMode>
    <Start />
  </StrictMode>,
);
