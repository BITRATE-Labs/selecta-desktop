import { useEffect, useState } from "react";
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
import { silence, silenceDelay } from "./silence-rule";

const notices = {
  trim: ["by trim", "Reset trim to 0 dB", 1],
  cross: ["by crossfader", "Center the crossfader", 0],
  master: ["by master", "Reset the master level", 0.8],
} as const;

/** Says why a playing deck is silent, and undoes it on click. */
export function DeckSilence({ s, i }: { s: Snapshot; i: Side }) {
  const b = s.view.board,
    d = b.decks[i];
  // Another DJ's headphones are private, so only judge decks this DJ can play.
  const now =
    s.review || roomInterruption(s.room) || !mayUse(d, s)
      ? undefined
      : silence(b, i, s.view.phones.cue[i] && monitoringCue(s), (n) =>
          external(s.audio, n),
        );
  const by = now?.by;
  const [settled, settle] = useState<typeof by>();
  useEffect(() => {
    settle(undefined);
    if (!by) return;
    const timer = window.setTimeout(() => settle(by), silenceDelay);
    return () => window.clearTimeout(timer);
  }, [by]);
  const locked = useLocked(controlKey(i, by ?? "cross"));
  if (!now || settled !== by) return null;
  const [cause, fix, value] = notices[now.by];
  return (
    <button
      className={"deckSilence" + (now.alone ? " alone" : "")}
      data-id={"silence-" + i}
      disabled={locked || (now.by !== "trim" && !!listening(s))}
      data-hint={locked ? "Use your controller" : fix}
      aria-label={"Muted " + cause + ". " + fix}
      onClick={() =>
        now.by === "trim"
          ? slide(i, d, "trim", value)
          : slide(0, b.decks[0], now.by, value)
      }
    >
      Muted <i>{cause}</i>
    </button>
  );
}
