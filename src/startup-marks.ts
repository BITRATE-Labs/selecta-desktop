import { useEffect, useRef } from "react";
import { send } from "./api";

const now = () => performance.timeOrigin + performance.now();

/** Tell the log once when the decks and the tracks were first on screen, and
    when the linked libraries had opened. */
export function useStartMarks(
  decks: boolean,
  tracks: boolean,
  opened: boolean,
) {
  const marks = useRef<{ decks?: number; tracks?: number; told?: boolean }>({});
  useEffect(() => {
    if (!decks || marks.current.told) return;
    const id = requestAnimationFrame(() => {
      const m = marks.current;
      m.decks ??= now();
      if (tracks) m.tracks ??= now();
      if (!m.tracks || !opened) return;
      m.told = true;
      void send("log", {
        action: "started",
        page: performance.timeOrigin,
        decks: m.decks,
        tracks: m.tracks,
        linked: now(),
      }).catch(() => {});
    });
    return () => cancelAnimationFrame(id);
  }, [decks, tracks, opened]);
}
