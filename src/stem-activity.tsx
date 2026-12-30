import { useEffect, useId, useState } from "react";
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

type Work = {
  active: boolean;
  paused: boolean;
  status: string;
  problem: string;
};

export function BackgroundActivity({
  activity,
  decks,
  paused,
  library,
  preload,
  vault,
  onOpen,
}: {
  activity?: Stems["activity"];
  decks?: Stems["decks"];
  paused?: boolean;
  library: Work;
  preload?: Work;
  vault: Work;
  onOpen: () => void;
}) {
  const ribbon = useId();
  const queued =
    !paused &&
    decks?.some(
      (p) => p?.preparing && !p.paused && !p.waiting && !p.waiting_audio,
    );
  const handoff = useHandoff(!!activity, !!queued);
  const stems = !!activity || handoff || paused;
  const stemLabel = paused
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
  const syncing = vault.active || vault.paused || !!vault.problem;
  const scanning = library.active || library.paused;
  const running = !!activity || library.active || preload?.active;
  const held = paused || library.paused || preload?.paused;
  const description = [
    syncing && (vault.problem ? "Vault sync needs attention" : vault.status),
    stems && [stemLabel, detail].filter(Boolean).join(" · "),
    scanning &&
      (library.paused ? "Library · " + library.status : library.status),
    preload?.paused
      ? "Local track preloading paused"
      : preload?.active && preload.status,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      onClick={onOpen}
      className="stemActivity"
      data-id="background-work"
      data-vault={syncing || undefined}
      data-stems={stems || undefined}
      data-idle={(!running && !held && !handoff) || undefined}
      data-queued={(!running && (handoff || held)) || undefined}
      data-paused={held || undefined}
      aria-haspopup="dialog"
      aria-label="Background work"
      {...hint("Background work", description || undefined)}
    >
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        <circle cx="11" cy="11" r="9.5" fill="none" stroke="#607284" />
        <g className="stemOrbit" fill="currentColor">
          <path d="M2.6 6.6Q5.6 1 11 .8V2.2Q5.8 2.2 2.6 6.6" />
          <circle cx="11" cy="1.5" r="1.5" />
        </g>
        <defs>
          <clipPath id={ribbon}>
            <path d="M16 7.2 C17 8.6 15.1 10 13.9 8.8 C12.4 7.3 9.7 7.3 9.6 8.8 C9.4 10.5 15.7 10 15.3 13.8 C14.9 18.4 7.9 18.6 5.8 14.2 Q5.5 13.5 6.3 13.9 C8.7 15.8 12.5 15.6 12.7 13.8 C12.9 12 6.7 12.8 6.9 8.7 C7.1 4.7 13.4 3.9 16 7.2Z" />
          </clipPath>
          <pattern
            id={ribbon + "-colors"}
            patternUnits="userSpaceOnUse"
            width="22"
            height="22"
          >
            <rect width="22" height="22" fill="#ff9daa" />
            <rect y="4" width="22" height="4" fill="#ffd486" />
            <rect y="8" width="22" height="4" fill="#6beada" />
            <rect y="12" width="22" height="4" fill="#71c5ff" />
            <rect y="16" width="22" height="4" fill="#b5a7ff" />
          </pattern>
        </defs>
        <g clipPath={"url(#" + ribbon + ")"}>
          <rect
            className="stemRibbon"
            width="22"
            height="44"
            fill={"url(#" + ribbon + "-colors)"}
          />
        </g>
        {held && (
          <g>
            <circle cx="17.5" cy="17.5" r="4.5" fill="currentColor" />
            <path d="M16 15v5m3-5v5" stroke="#191e26" strokeWidth="1.6" />
          </g>
        )}
      </svg>
    </button>
  );
}
