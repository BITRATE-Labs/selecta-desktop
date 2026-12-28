import { useEffect, useState } from "react";
import type { Snapshot } from "./api";
import { hint } from "./deck-hints";
import "./stem-activity.css";

type Stems = NonNullable<Snapshot["stems"]>;
// The scheduler wakes every 100 ms. Between sections, it may first have
// to publish the completed region before it can give the worker another.
const handoffMs = 300;

function useHandoff(running: boolean, queued: boolean) {
  const [recent, setRecent] = useState(running);
  useEffect(() => {
    if (running || !queued) {
      setRecent(running);
      return;
    }
    if (!recent) return;
    const timer = window.setTimeout(() => setRecent(false), handoffMs);
    return () => window.clearTimeout(timer);
  }, [running, queued, recent]);
  return recent && queued;
}

export function StemActivity({
  activity,
  decks,
  paused,
  onOpen,
}: {
  activity?: Stems["activity"];
  decks?: Stems["decks"];
  paused?: boolean;
  onOpen?: () => void;
}) {
  const queued =
    !paused &&
    decks?.some(
      (p) => p?.preparing && !p.paused && !p.waiting && !p.waiting_audio,
    );
  const handoff = useHandoff(!!activity, !!queued);
  if (!activity && !handoff && !paused) return null;
  const label = paused
    ? activity
      ? "Finishing current stem section"
      : "Stem generation paused"
    : activity
      ? "Generating stems"
      : "Stems queued";
  const cpu = activity?.cpu;
  const detail = !activity
    ? undefined
    : cpu === undefined
      ? "Measuring CPU usage…"
      : cpu === null
        ? "CPU usage unavailable"
        : `Using ${cpu}% of total CPU`;
  const Badge = onOpen ? "button" : "span";
  return (
    <Badge
      type={onOpen ? "button" : undefined}
      onClick={onOpen}
      className="stemActivity"
      data-id="stem-activity"
      data-queued={!activity || undefined}
      data-paused={paused || undefined}
      role={onOpen ? undefined : "img"}
      tabIndex={onOpen ? undefined : 0}
      aria-label={label}
      {...hint(label, detail)}
    >
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        <circle cx="11" cy="11" r="9.5" fill="none" stroke="#607284" />
        <g className="stemOrbit" fill="currentColor">
          <path d="M2.6 6.6Q5.6 1 11 .8V2.2Q5.8 2.2 2.6 6.6" />
          <circle cx="11" cy="1.5" r="1.5" />
        </g>
      </svg>
      <span className="stemRibbon" aria-hidden="true" />
      {paused && (
        <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
          <circle cx="17.5" cy="17.5" r="4.5" fill="currentColor" />
          <path d="M16 15v5m3-5v5" stroke="#191e26" strokeWidth="1.6" />
        </svg>
      )}
    </Badge>
  );
}
