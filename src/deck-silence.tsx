import { useLayoutEffect, useRef, useState } from "react";
import {
  external,
  listening,
  mayUse,
  monitoringCue,
  slide,
  type Side,
  type Snapshot,
} from "./api";
import { useLocked } from "./physical";
import { controlKey } from "./pickup-rules";
import { roomInterruption } from "./room-control";
import { watchSilence, type Silence, type SilenceWatch } from "./silence-rule";

const notices = {
  trim: ["by trim", "Reset trim to 0 dB", 1],
  cross: ["by crossfader", "Center the crossfader", 0],
  master: ["by master", "Reset the master level", 0.8],
} as const;

/** Says why a playing deck is silent, and undoes it on click. */
export function DeckSilence({ s, i }: { s: Snapshot; i: Side }) {
  const b = s.view.board,
    d = b.decks[i];
  const watch = useRef<SilenceWatch>({});
  const [shown, show] = useState<Silence>();
  // Another DJ's headphones are private, so only judge decks this DJ can play.
  const judged = !s.review && !roomInterruption(s.room) && mayUse(d, s);
  useLayoutEffect(() => {
    let timer = 0;
    const update = () => {
      const now = performance.now();
      watch.current = judged
        ? watchSilence(
            watch.current,
            b,
            i,
            s.view.phones.cue[i] && monitoringCue(s),
            (n) => external(s.audio, n),
            now,
          )
        : {};
      const { muted } = watch.current;
      const on = muted && now >= muted.from ? muted : undefined;
      show((old) =>
        old?.by === on?.by && old?.alone === on?.alone ? old : on,
      );
      const next = on ? on.until : muted?.from;
      if (next != null && next < Infinity)
        timer = window.setTimeout(update, next - now + 1);
    };
    update();
    return () => window.clearTimeout(timer);
  }, [s, b, i, judged]);
  const locked = useLocked(controlKey(i, shown?.by ?? "cross"));
  if (!shown) return null;
  const [cause, fix, value] = notices[shown.by];
  return (
    <button
      className={"deckSilence" + (shown.alone ? " alone" : "")}
      data-id={"silence-" + i}
      disabled={locked || (shown.by !== "trim" && !!listening(s))}
      data-hint={locked ? "Use your controller" : fix}
      aria-label={"Muted " + cause + ". " + fix}
      onClick={() =>
        shown.by === "trim"
          ? slide(i, d, "trim", value)
          : slide(0, b.decks[0], shown.by, value)
      }
    >
      Muted <i>{cause}</i>
    </button>
  );
}
